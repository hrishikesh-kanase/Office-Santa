/* =========================================================================
 * Office Santa — Data layer
 * -------------------------------------------------------------------------
 * Uses the Vercel Serverless API (`/api/store`, backed by Neon Postgres)
 * whenever available so all employees and Admin share live data across
 * devices. Automatically falls back to localStorage when opened offline
 * or via a static-only server (e.g. file://).
 *
 * Data model
 *   Employee   { empId, name, email, team, floor, role, manager, doj }
 *   Nomination { id, fromEmail, toEmail, category: 'team'|'floor'|'guardian'|'secret',
 *                message, isSecret, encryptedMessage, batchId, createdAt, read }
 *   Reply      { id, nominationId, fromEmail, toEmail, emoji, message,
 *                createdAt, read }
 *   Settings   { allowSelfNomination, showLeaderboard, companyLogo }
 * ========================================================================= */
(function (global) {
  'use strict';

  const PREFIX = 'officeSanta.v2.';
  const KEYS = {
    employees: PREFIX + 'employees',
    nominations: PREFIX + 'nominations',
    replies: PREFIX + 'replies',
    settings: PREFIX + 'settings',
    seeded: PREFIX + 'seeded',
    session: PREFIX + 'session',
  };
  const DEFAULT_SETTINGS = { allowSelfNomination: false, showLeaderboard: true, companyLogo: '' };
  const MIGRATED_KEY = PREFIX + 'migratedToDb';
  const API_URL = '/api/store';

  const uid = () =>
    global.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const norm = (e) => String(e || '').trim().toLowerCase();
  const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim();

  /* ---------- LocalStorage Adapter (offline fallback) --------------------- */
  class LocalStorageAdapter {
    async get(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (_) {
        return fallback;
      }
    }
    async set(key, value) {
      localStorage.setItem(key, JSON.stringify(value));
    }
    async remove(key) {
      localStorage.removeItem(key);
    }
  }

  // Session is per-browser-tab so you can test two employees side by side.
  const session = {
    get: () => sessionStorage.getItem(KEYS.session),
    set: (v) => sessionStorage.setItem(KEYS.session, v),
    clear: () => sessionStorage.removeItem(KEYS.session),
  };

  /* ---------- API helpers ------------------------------------------------- */
  async function apiGet(viewerEmail) {
    const q = viewerEmail ? `?viewer=${encodeURIComponent(norm(viewerEmail))}` : '';
    const res = await fetch(API_URL + q, { cache: 'no-store' });
    if (!res.ok) throw new Error(`API GET failed (${res.status})`);
    const data = await res.json();
    if (!data || !data.ok) throw new Error(data?.error || 'API GET failed');
    return data;
  }

  async function apiPost(payload) {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data?.error || `API POST failed (${res.status})`);
    return data;
  }

  /* ---------- Store ------------------------------------------------------- */
  function createStore(adapter) {
    const list = (key) => adapter.get(key, []);
    let mode = 'local'; // 'api' | 'local'
    let cached = null;
    let lastSync = { nominations: 0, replies: 0 };

    async function localLoadAll() {
      const [employees, nominations, replies, settings] = await Promise.all([
        list(KEYS.employees),
        list(KEYS.nominations),
        list(KEYS.replies),
        adapter.get(KEYS.settings, {}),
      ]);
      return {
        employees,
        nominations,
        replies,
        settings: { ...DEFAULT_SETTINGS, ...settings },
      };
    }

    return {
      PREFIX,
      uid,
      get mode() {
        return mode;
      },
      get lastSync() {
        return lastSync;
      },

      async init(seed) {
        if (location.protocol === 'http:' || location.protocol === 'https:') {
          try {
            const probe = await apiGet(session.get());
            mode = 'api';
            if (!probe.seeded && seed) {
              await apiPost({ action: 'initSeed', employees: seed.employees });
              cached = await apiGet(session.get());
            } else {
              cached = probe;
            }
            // One-time automatic migration of any earlier browser-local nominations/replies to Neon Postgres
            try {
              if (!localStorage.getItem(MIGRATED_KEY)) {
                const rawNoms = await adapter.get(KEYS.nominations, []);
                const rawReps = await adapter.get(KEYS.replies, []);
                const localNoms = Array.isArray(rawNoms)
                  ? rawNoms.filter((n) => norm(n?.fromEmail).includes('@') && norm(n?.toEmail).includes('@'))
                  : [];
                const localReps = Array.isArray(rawReps) ? rawReps : [];
                if (localNoms.length || localReps.length) {
                  const syncRes = await apiPost({
                    action: 'syncLocal',
                    nominations: localNoms,
                    replies: localReps,
                  });
                  lastSync = {
                    nominations: syncRes.syncedNominations || 0,
                    replies: syncRes.syncedReplies || 0,
                  };
                  localStorage.setItem(MIGRATED_KEY, new Date().toISOString());
                  cached = await apiGet(session.get());
                } else {
                  localStorage.setItem(MIGRATED_KEY, 'none');
                }
              }
            } catch (syncErr) {
              console.warn('[DataStore] Local-to-Neon migration deferred:', syncErr.message);
            }
            return;
          } catch (err) {
            console.warn('[DataStore] /api/store unavailable, falling back to localStorage:', err.message);
          }
        }
        mode = 'local';
        const seeded = await adapter.get(KEYS.seeded, false);
        if (!seeded && seed) await this.resetAll(seed);
      },

      async loadAll(viewerEmail) {
        if (mode === 'api') {
          if (cached && viewerEmail === undefined) {
            const c = cached;
            cached = null;
            return c;
          }
          cached = null;
          return apiGet(viewerEmail ?? session.get());
        }
        return localLoadAll();
      },

      async resetAll(seed) {
        if (mode === 'api') {
          await apiPost({
            action: 'resetAll',
            actorEmail: session.get(),
            employees: seed.employees.map((e) => ({ ...e, email: norm(e.email) })),
          });
          cached = null;
          return;
        }
        await adapter.set(KEYS.employees, seed.employees.map((e) => ({ ...e, email: norm(e.email) })));
        await adapter.set(KEYS.nominations, seed.buildNominations(uid));
        await adapter.set(KEYS.replies, seed.buildReplies ? seed.buildReplies(uid) : []);
        await adapter.set(KEYS.settings, { ...DEFAULT_SETTINGS });
        await adapter.set(KEYS.seeded, true);
      },

      /* Employees */
      async getEmployees() {
        if (mode === 'api') return (await apiGet(session.get())).employees;
        return list(KEYS.employees);
      },

      async upsertEmployees(incoming, { replace = false } = {}) {
        if (mode === 'api') {
          const r = await apiPost({
            action: 'upsertEmployees',
            actorEmail: session.get(),
            employees: incoming,
            replace,
          });
          return { added: r.added, updated: r.updated, total: r.total };
        }
        const current = replace ? [] : await list(KEYS.employees);
        const map = new Map(current.map((e) => [norm(e.email), e]));
        let added = 0;
        let updated = 0;
        for (const raw of incoming) {
          const email = norm(raw.email);
          if (!email) continue;
          const emp = {
            empId: clean(raw.empId),
            name: clean(raw.name),
            email,
            team: clean(raw.team) || 'General',
            floor: clean(raw.floor) || 'Main Floor',
            role: clean(raw.role),
            manager: clean(raw.manager),
            doj: clean(raw.doj),
          };
          if (map.has(email)) updated++;
          else added++;
          map.set(email, emp);
        }
        const all = [...map.values()];
        await adapter.set(KEYS.employees, all);
        return { added, updated, total: all.length };
      },

      async deleteEmployee(email) {
        if (mode === 'api') {
          await apiPost({ action: 'deleteEmployee', actorEmail: session.get(), email: norm(email) });
          return;
        }
        const all = await list(KEYS.employees);
        await adapter.set(KEYS.employees, all.filter((e) => norm(e.email) !== norm(email)));
      },

      /* Nominations */
      async getNominations() {
        if (mode === 'api') return (await apiGet(session.get())).nominations;
        return list(KEYS.nominations);
      },

      async addNominations(items) {
        if (mode === 'api') {
          const r = await apiPost({ action: 'addNominations', items });
          return r.created || [];
        }
        const all = await list(KEYS.nominations);
        const now = new Date().toISOString();
        const created = items.map((n) => ({
          id: uid(),
          createdAt: now,
          read: false,
          ...n,
          fromEmail: norm(n.fromEmail),
          toEmail: norm(n.toEmail),
        }));
        await adapter.set(KEYS.nominations, all.concat(created));
        return created;
      },

      async markNominationsRead(ids) {
        if (mode === 'api') {
          await apiPost({ action: 'markNominationsRead', viewerEmail: session.get(), ids });
          return;
        }
        const set = new Set(ids);
        const all = await list(KEYS.nominations);
        await adapter.set(KEYS.nominations, all.map((n) => (set.has(n.id) ? { ...n, read: true } : n)));
      },

      /* Thank-you-back replies */
      async getReplies() {
        if (mode === 'api') return (await apiGet(session.get())).replies;
        return list(KEYS.replies);
      },

      async addReply(reply) {
        if (mode === 'api') {
          const r = await apiPost({ action: 'addReply', reply });
          return r.reply;
        }
        const all = await list(KEYS.replies);
        const created = {
          id: uid(),
          createdAt: new Date().toISOString(),
          read: false,
          ...reply,
          fromEmail: norm(reply.fromEmail),
          toEmail: norm(reply.toEmail),
        };
        all.push(created);
        await adapter.set(KEYS.replies, all);
        return created;
      },

      async markRepliesRead(ids) {
        if (mode === 'api') {
          await apiPost({ action: 'markRepliesRead', viewerEmail: session.get(), ids });
          return;
        }
        const set = new Set(ids);
        const all = await list(KEYS.replies);
        await adapter.set(KEYS.replies, all.map((r) => (set.has(r.id) ? { ...r, read: true } : r)));
      },

      /* Settings */
      async getSettings() {
        if (mode === 'api') return { ...DEFAULT_SETTINGS, ...(await apiGet(session.get())).settings };
        return { ...DEFAULT_SETTINGS, ...(await adapter.get(KEYS.settings, {})) };
      },
      async updateSettings(patch) {
        if (mode === 'api') {
          const r = await apiPost({ action: 'updateSettings', actorEmail: session.get(), patch });
          return { ...DEFAULT_SETTINGS, ...r.settings };
        }
        const next = { ...(await this.getSettings()), ...patch };
        await adapter.set(KEYS.settings, next);
        return next;
      },

      /* Session */
      async getSession() {
        return session.get();
      },
      async setSession(email) {
        session.set(norm(email));
      },
      async clearSession() {
        session.clear();
      },
    };
  }

  global.createStore = createStore;
  global.DataStore = createStore(new LocalStorageAdapter());
})(window);
