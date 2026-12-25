/* =========================================================================
 * Office Santa — Data layer
 * -------------------------------------------------------------------------
 * All persistence goes through `DataStore`, which talks to a small async
 * key/value *adapter*. The default adapter uses localStorage, so the app works
 * offline with zero setup. To move to a real backend, implement the same
 * adapter interface (get / set / remove) or replace the DataStore methods with
 * table-level calls — the UI only ever uses the async DataStore API below.
 *
 *   DataStore.getEmployees()                     -> Employee[]
 *   DataStore.upsertEmployees(list, {replace})   -> {added, updated, total}
 *   DataStore.deleteEmployee(email)
 *   DataStore.getNominations() / addNominations(list) / markNominationsRead(ids)
 *   DataStore.getReplies()     / addReply(reply)       / markRepliesRead(ids)
 *   DataStore.getSettings()    / updateSettings(patch)
 *   DataStore.getSession()     / setSession(email) / clearSession()
 *   DataStore.resetAll(seed)
 *
 * Data model
 *   Employee   { empId, name, email, team, floor, role, manager, doj }
 *   Nomination { id, fromEmail, toEmail, category: 'team'|'floor'|'guardian'|'secret',
 *                message, isSecret, encryptedMessage, batchId, createdAt, read }
 *   Reply      { id, nominationId, fromEmail, toEmail, emoji, message,
 *                createdAt, read }
 *   Settings   { allowSelfNomination, showLeaderboard }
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

  const uid = () =>
    global.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const norm = (e) => String(e || '').trim().toLowerCase();

  /* ---------- Adapters ---------------------------------------------------- */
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

  /*
   * Example: Supabase-backed adapter (drop-in, document-style storage).
   * Create table `kv (key text primary key, value jsonb)` and then:
   *
   * class SupabaseAdapter {
   *   constructor(client) { this.db = client; }
   *   async get(key, fallback) {
   *     const { data } = await this.db.from('kv').select('value').eq('key', key).maybeSingle();
   *     return data ? data.value : fallback;
   *   }
   *   async set(key, value) { await this.db.from('kv').upsert({ key, value }); }
   *   async remove(key) { await this.db.from('kv').delete().eq('key', key); }
   * }
   * window.DataStore = createStore(new SupabaseAdapter(supabase.createClient(URL, ANON_KEY)));
   *
   * For production, prefer proper tables (employees / nominations / replies)
   * with row-level security and swap the method bodies in createStore().
   */

  // Session is per-browser-tab so you can test two employees side by side.
  const session = {
    get: () => sessionStorage.getItem(KEYS.session),
    set: (v) => sessionStorage.setItem(KEYS.session, v),
    clear: () => sessionStorage.removeItem(KEYS.session),
  };

  /* ---------- Store ------------------------------------------------------- */
  function createStore(adapter) {
    const list = (key) => adapter.get(key, []);

    return {
      PREFIX,
      uid,

      async init(seed) {
        const seeded = await adapter.get(KEYS.seeded, false);
        if (!seeded && seed) await this.resetAll(seed);
      },

      async resetAll(seed) {
        await adapter.set(KEYS.employees, seed.employees.map((e) => ({ ...e, email: norm(e.email) })));
        await adapter.set(KEYS.nominations, seed.buildNominations(uid));
        await adapter.set(KEYS.replies, seed.buildReplies ? seed.buildReplies(uid) : []);
        await adapter.set(KEYS.settings, { ...DEFAULT_SETTINGS });
        await adapter.set(KEYS.seeded, true);
      },

      /* Employees */
      getEmployees: () => list(KEYS.employees),

      async upsertEmployees(incoming, { replace = false } = {}) {
        const current = replace ? [] : await list(KEYS.employees);
        const map = new Map(current.map((e) => [norm(e.email), e]));
        let added = 0;
        let updated = 0;
        for (const raw of incoming) {
          const email = norm(raw.email);
          if (!email) continue;
          const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim();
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
        const all = await list(KEYS.employees);
        await adapter.set(KEYS.employees, all.filter((e) => norm(e.email) !== norm(email)));
      },

      /* Nominations */
      getNominations: () => list(KEYS.nominations),

      async addNominations(items) {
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
        const set = new Set(ids);
        const all = await list(KEYS.nominations);
        await adapter.set(KEYS.nominations, all.map((n) => (set.has(n.id) ? { ...n, read: true } : n)));
      },

      /* Thank-you-back replies */
      getReplies: () => list(KEYS.replies),

      async addReply(reply) {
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
        const set = new Set(ids);
        const all = await list(KEYS.replies);
        await adapter.set(KEYS.replies, all.map((r) => (set.has(r.id) ? { ...r, read: true } : r)));
      },

      /* Settings */
      async getSettings() {
        return { ...DEFAULT_SETTINGS, ...(await adapter.get(KEYS.settings, {})) };
      },
      async updateSettings(patch) {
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
