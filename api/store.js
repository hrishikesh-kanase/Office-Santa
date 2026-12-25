/* =========================================================================
 * Office Santa — Vercel Serverless Function backed by Neon Postgres
 * -------------------------------------------------------------------------
 * Routes:
 *   GET  /api/store?viewer=<email>
 *   POST /api/store  { action, ...payload }
 *
 * Security:
 * - Reads DATABASE_URL (or POSTGRES_URL) strictly from server env vars.
 * - Secret Santa privacy is enforced server-side:
 *   * Sender identity (`fromEmail`) of a secret nomination is NEVER sent
 *     to the recipient, Admin, or any other viewer.
 *   * Encrypted ciphertext (`encryptedMessage`) is ONLY sent to the exact
 *     recipient email (`toEmail`).
 *   * Replies to secret nominations route server-side via nominationId lookup
 *     so the recipient never learns the sender's email.
 *   * Admin mutations require `actorEmail` in ADMIN_EMAILS.
 * ========================================================================= */
import { neon } from '@neondatabase/serverless';

const ADMIN_EMAILS = new Set(['hrishikesh.k@quickinsure.co.in']);
const VALID_CATEGORIES = new Set(['team', 'floor', 'guardian', 'secret']);
const norm = (v) => String(v || '').trim().toLowerCase();
const clean = (v) => String(v || '').replace(/\s+/g, ' ').trim();
const uid = () =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

let _sql = null;
function getSql() {
  if (!_sql) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error('DATABASE_URL / POSTGRES_URL is not configured.');
    _sql = neon(url);
  }
  return _sql;
}

let _schemaReady = null;
async function ensureSchema() {
  if (!_schemaReady) {
    _schemaReady = (async () => {
      const sql = getSql();
      await sql`
        CREATE TABLE IF NOT EXISTS os_employees (
          email TEXT PRIMARY KEY,
          emp_id TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          team TEXT NOT NULL DEFAULT 'General',
          floor TEXT NOT NULL DEFAULT 'Main Floor',
          role TEXT NOT NULL DEFAULT '',
          manager TEXT NOT NULL DEFAULT '',
          doj TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS os_nominations (
          id TEXT PRIMARY KEY,
          from_email TEXT NOT NULL,
          to_email TEXT NOT NULL,
          category TEXT NOT NULL,
          is_secret BOOLEAN NOT NULL DEFAULT FALSE,
          message TEXT NOT NULL DEFAULT '',
          encrypted_message JSONB,
          batch_id TEXT NOT NULL,
          read BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS os_replies (
          id TEXT PRIMARY KEY,
          nomination_id TEXT NOT NULL,
          from_email TEXT NOT NULL,
          to_email TEXT NOT NULL,
          emoji TEXT NOT NULL DEFAULT '🙏',
          message TEXT NOT NULL,
          read BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS os_settings (
          id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
          allow_self_nomination BOOLEAN NOT NULL DEFAULT FALSE,
          show_leaderboard BOOLEAN NOT NULL DEFAULT TRUE,
          company_logo TEXT NOT NULL DEFAULT '',
          seeded BOOLEAN NOT NULL DEFAULT FALSE,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`INSERT INTO os_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`;
    })().catch((err) => {
      _schemaReady = null;
      throw err;
    });
  }
  return _schemaReady;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function assertAdmin(actorEmail) {
  return ADMIN_EMAILS.has(norm(actorEmail));
}

function mapEmployee(r) {
  return {
    empId: r.emp_id || '',
    name: r.name || '',
    email: norm(r.email),
    team: r.team || 'General',
    floor: r.floor || 'Main Floor',
    role: r.role || '',
    manager: r.manager || '',
    doj: r.doj || '',
  };
}

function mapSettings(r) {
  return {
    allowSelfNomination: !!r?.allow_self_nomination,
    showLeaderboard: r?.show_leaderboard !== false,
    companyLogo: r?.company_logo || '',
  };
}

export async function GET(request) {
  try {
    await ensureSchema();
    const sql = getSql();
    const url = new URL(request.url);
    const viewer = norm(url.searchParams.get('viewer'));

    const [empRows, nomRows, repRows, setRows] = await Promise.all([
      sql`SELECT email, emp_id, name, team, floor, role, manager, doj FROM os_employees ORDER BY team, name`,
      sql`SELECT id, from_email, to_email, category, is_secret, message, encrypted_message, batch_id, read, created_at FROM os_nominations ORDER BY created_at DESC`,
      sql`SELECT id, nomination_id, from_email, to_email, emoji, message, read, created_at FROM os_replies ORDER BY created_at DESC`,
      sql`SELECT allow_self_nomination, show_leaderboard, company_logo, seeded FROM os_settings WHERE id = 1`,
    ]);

    const secretNomIds = new Set();
    const nominations = nomRows.map((row) => {
      const fromEmail = norm(row.from_email);
      const toEmail = norm(row.to_email);
      const isSecret = !!row.is_secret || row.category === 'secret';
      if (isSecret) {
        secretNomIds.add(row.id);
        let exposedFrom = '[secret]';
        let encryptedMessage = null;
        if (viewer && viewer === toEmail) {
          exposedFrom = '[secret]';
          encryptedMessage = row.encrypted_message || null;
        } else if (viewer && viewer === fromEmail) {
          exposedFrom = fromEmail;
          encryptedMessage = null;
        }
        return {
          id: row.id,
          fromEmail: exposedFrom,
          toEmail,
          category: 'secret',
          isSecret: true,
          message: '',
          encryptedMessage,
          batchId: row.batch_id,
          read: !!row.read,
          createdAt: new Date(row.created_at).toISOString(),
        };
      }
      return {
        id: row.id,
        fromEmail,
        toEmail,
        category: row.category,
        isSecret: false,
        message: row.message || '',
        encryptedMessage: null,
        batchId: row.batch_id,
        read: !!row.read,
        createdAt: new Date(row.created_at).toISOString(),
      };
    });

    const replies = repRows.map((row) => {
      const fromEmail = norm(row.from_email);
      const toEmail = norm(row.to_email);
      const isSecretReply = secretNomIds.has(row.nomination_id);
      if (isSecretReply) {
        const isSender = viewer && viewer === fromEmail;
        const isRecipient = viewer && viewer === toEmail;
        return {
          id: row.id,
          nominationId: row.nomination_id,
          fromEmail,
          toEmail: isRecipient ? toEmail : '[secret]',
          emoji: row.emoji || '🙏',
          message: isSender || isRecipient ? row.message || '' : '',
          read: !!row.read,
          createdAt: new Date(row.created_at).toISOString(),
        };
      }
      return {
        id: row.id,
        nominationId: row.nomination_id,
        fromEmail,
        toEmail,
        emoji: row.emoji || '🙏',
        message: row.message || '',
        read: !!row.read,
        createdAt: new Date(row.created_at).toISOString(),
      };
    });

    const sRow = setRows[0];
    return json({
      ok: true,
      seeded: !!sRow?.seeded,
      employees: empRows.map(mapEmployee),
      nominations,
      replies,
      settings: mapSettings(sRow),
    });
  } catch (err) {
    console.error('[api/store GET]', err);
    return json({ ok: false, error: err.message || 'Database error' }, 500);
  }
}

async function upsertEmployeeBatch(sql, incoming) {
  let added = 0;
  let updated = 0;
  const existing = await sql`SELECT email FROM os_employees`;
  const existingSet = new Set(existing.map((r) => norm(r.email)));

  for (const raw of incoming) {
    const email = norm(raw.email);
    if (!email) continue;
    const empId = clean(raw.empId);
    const name = clean(raw.name);
    const team = clean(raw.team) || 'General';
    const floor = clean(raw.floor) || 'Main Floor';
    const role = clean(raw.role);
    const manager = clean(raw.manager);
    const doj = clean(raw.doj);
    if (existingSet.has(email)) updated++;
    else {
      added++;
      existingSet.add(email);
    }
    await sql`
      INSERT INTO os_employees (email, emp_id, name, team, floor, role, manager, doj, updated_at)
      VALUES (${email}, ${empId}, ${name}, ${team}, ${floor}, ${role}, ${manager}, ${doj}, NOW())
      ON CONFLICT (email) DO UPDATE SET
        emp_id = EXCLUDED.emp_id,
        name = EXCLUDED.name,
        team = EXCLUDED.team,
        floor = EXCLUDED.floor,
        role = EXCLUDED.role,
        manager = EXCLUDED.manager,
        doj = EXCLUDED.doj,
        updated_at = NOW()
    `;
  }
  const [{ cnt }] = await sql`SELECT COUNT(*)::int AS cnt FROM os_employees`;
  return { added, updated, total: cnt };
}

export async function POST(request) {
  try {
    await ensureSchema();
    const sql = getSql();
    const body = await request.json().catch(() => ({}));
    const action = body?.action;

    if (action === 'initSeed') {
      const [sRow] = await sql`SELECT seeded FROM os_settings WHERE id = 1`;
      const [{ cnt }] = await sql`SELECT COUNT(*)::int AS cnt FROM os_employees`;
      if (!sRow?.seeded || cnt === 0) {
        const list = Array.isArray(body.employees) ? body.employees : [];
        if (list.length) {
          for (const raw of list) {
            const email = norm(raw.email);
            if (!email) continue;
            await sql`
              INSERT INTO os_employees (email, emp_id, name, team, floor, role, manager, doj)
              VALUES (
                ${email},
                ${clean(raw.empId)},
                ${clean(raw.name)},
                ${clean(raw.team) || 'General'},
                ${clean(raw.floor) || 'Main Floor'},
                ${clean(raw.role)},
                ${clean(raw.manager)},
                ${clean(raw.doj)}
              )
              ON CONFLICT (email) DO NOTHING
            `;
          }
        }
        await sql`UPDATE os_settings SET seeded = TRUE, updated_at = NOW() WHERE id = 1`;
      }
      return json({ ok: true });
    }

    if (action === 'resetAll') {
      if (!assertAdmin(body.actorEmail)) return json({ ok: false, error: 'Admin access required.' }, 403);
      const list = Array.isArray(body.employees) ? body.employees : [];
      await sql`DELETE FROM os_replies`;
      await sql`DELETE FROM os_nominations`;
      await sql`DELETE FROM os_employees`;
      if (list.length) await upsertEmployeeBatch(sql, list);
      await sql`
        UPDATE os_settings
        SET allow_self_nomination = FALSE,
            show_leaderboard = TRUE,
            company_logo = '',
            seeded = TRUE,
            updated_at = NOW()
        WHERE id = 1
      `;
      return json({ ok: true });
    }

    if (action === 'upsertEmployees') {
      if (!assertAdmin(body.actorEmail)) return json({ ok: false, error: 'Admin access required.' }, 403);
      const incoming = Array.isArray(body.employees) ? body.employees : [];
      if (body.replace) await sql`DELETE FROM os_employees`;
      const result = await upsertEmployeeBatch(sql, incoming);
      return json({ ok: true, ...result });
    }

    if (action === 'deleteEmployee') {
      if (!assertAdmin(body.actorEmail)) return json({ ok: false, error: 'Admin access required.' }, 403);
      const email = norm(body.email);
      if (!email) return json({ ok: false, error: 'Email required.' }, 400);
      await sql`DELETE FROM os_employees WHERE email = ${email}`;
      return json({ ok: true });
    }

    if (action === 'addNominations') {
      const items = Array.isArray(body.items) ? body.items : [];
      const created = [];
      for (const n of items) {
        const fromEmail = norm(n.fromEmail);
        const toEmail = norm(n.toEmail);
        const category = VALID_CATEGORIES.has(n.category) ? n.category : 'floor';
        if (!fromEmail || !toEmail) continue;
        const isSecret = !!n.isSecret || category === 'secret';
        const id = n.id ? String(n.id) : uid();
        const batchId = n.batchId ? String(n.batchId) : id;
        const message = isSecret ? '' : String(n.message || '').slice(0, 500);
        const encMsg = isSecret && n.encryptedMessage ? JSON.stringify(n.encryptedMessage) : null;
        const inserted = await sql`
          INSERT INTO os_nominations (id, from_email, to_email, category, is_secret, message, encrypted_message, batch_id, read)
          SELECT ${id}, ${fromEmail}, ${toEmail}, ${category}, ${isSecret}, ${message}, ${encMsg}::jsonb, ${batchId}, FALSE
          WHERE NOT EXISTS (
            SELECT 1 FROM os_nominations
            WHERE from_email = ${fromEmail} AND to_email = ${toEmail} AND category = ${category}
          )
          RETURNING id, created_at
        `;
        if (inserted.length) {
          created.push({
            id: inserted[0].id,
            fromEmail,
            toEmail,
            category,
            isSecret,
            message,
            batchId,
            read: false,
            createdAt: new Date(inserted[0].created_at).toISOString(),
          });
        }
      }
      return json({ ok: true, created });
    }

    if (action === 'markNominationsRead') {
      const viewerEmail = norm(body.viewerEmail);
      const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
      if (viewerEmail && ids.length) {
        await sql`
          UPDATE os_nominations
          SET read = TRUE
          WHERE to_email = ${viewerEmail} AND id = ANY(${ids}::text[])
        `;
      }
      return json({ ok: true });
    }

    if (action === 'addReply') {
      const r = body.reply || {};
      const nominationId = String(r.nominationId || '');
      const fromEmail = norm(r.fromEmail);
      const emoji = String(r.emoji || '🙏').slice(0, 12);
      const message = String(r.message || '').trim().slice(0, 300);
      if (!nominationId || !fromEmail || !message) {
        return json({ ok: false, error: 'Invalid reply payload.' }, 400);
      }
      // Look up authoritative recipient (original nominator) on the server so
      // Secret Santa senders remain hidden from the replying browser.
      const nomRows = await sql`
        SELECT id, from_email, to_email FROM os_nominations WHERE id = ${nominationId} LIMIT 1
      `;
      if (!nomRows.length) return json({ ok: false, error: 'Nomination not found.' }, 404);
      const nom = nomRows[0];
      const toEmail = norm(nom.from_email);
      const id = r.id ? String(r.id) : uid();
      const inserted = await sql`
        INSERT INTO os_replies (id, nomination_id, from_email, to_email, emoji, message, read)
        VALUES (${id}, ${nominationId}, ${fromEmail}, ${toEmail}, ${emoji}, ${message}, FALSE)
        RETURNING id, created_at
      `;
      await sql`UPDATE os_nominations SET read = TRUE WHERE id = ${nominationId} AND to_email = ${fromEmail}`;
      return json({
        ok: true,
        reply: {
          id: inserted[0].id,
          nominationId,
          fromEmail,
          toEmail: '[secret]',
          emoji,
          message,
          read: false,
          createdAt: new Date(inserted[0].created_at).toISOString(),
        },
      });
    }

    if (action === 'markRepliesRead') {
      const viewerEmail = norm(body.viewerEmail);
      const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
      if (viewerEmail && ids.length) {
        await sql`
          UPDATE os_replies
          SET read = TRUE
          WHERE to_email = ${viewerEmail} AND id = ANY(${ids}::text[])
        `;
      }
      return json({ ok: true });
    }

    if (action === 'syncLocal') {
      const nominations = Array.isArray(body.nominations) ? body.nominations : [];
      const replies = Array.isArray(body.replies) ? body.replies : [];
      let syncedNominations = 0;
      let syncedReplies = 0;

      for (const n of nominations) {
        const fromEmail = norm(n?.fromEmail);
        const toEmail = norm(n?.toEmail);
        if (!fromEmail.includes('@') || !toEmail.includes('@')) continue;
        const category = VALID_CATEGORIES.has(n?.category) ? n.category : 'floor';
        const isSecret = !!n?.isSecret || category === 'secret';
        const id = n?.id ? String(n.id) : uid();
        const batchId = n?.batchId ? String(n.batchId) : id;
        const message = isSecret ? '' : String(n?.message || '').slice(0, 500);
        const encMsg = isSecret && n?.encryptedMessage ? JSON.stringify(n.encryptedMessage) : null;
        const read = !!n?.read;
        const parsedTime = n?.createdAt ? Date.parse(n.createdAt) : NaN;
        const createdAt = Number.isNaN(parsedTime) ? new Date().toISOString() : new Date(parsedTime).toISOString();

        const inserted = await sql`
          INSERT INTO os_nominations (id, from_email, to_email, category, is_secret, message, encrypted_message, batch_id, read, created_at)
          SELECT ${id}, ${fromEmail}, ${toEmail}, ${category}, ${isSecret}, ${message}, ${encMsg}::jsonb, ${batchId}, ${read}, ${createdAt}::timestamptz
          WHERE NOT EXISTS (
            SELECT 1 FROM os_nominations
            WHERE id = ${id} OR (from_email = ${fromEmail} AND to_email = ${toEmail} AND category = ${category})
          )
          RETURNING id
        `;
        if (inserted.length) syncedNominations++;
      }

      for (const r of replies) {
        const nominationId = String(r?.nominationId || '');
        const fromEmail = norm(r?.fromEmail);
        const emoji = String(r?.emoji || '🙏').slice(0, 12);
        const message = String(r?.message || '').trim().slice(0, 300);
        if (!nominationId || !fromEmail.includes('@') || !message) continue;
        const nomRows = await sql`
          SELECT from_email FROM os_nominations WHERE id = ${nominationId} LIMIT 1
        `;
        if (!nomRows.length) continue;
        const toEmail = norm(nomRows[0].from_email);
        const id = r?.id ? String(r.id) : uid();
        const read = !!r?.read;
        const parsedTime = r?.createdAt ? Date.parse(r.createdAt) : NaN;
        const createdAt = Number.isNaN(parsedTime) ? new Date().toISOString() : new Date(parsedTime).toISOString();

        const inserted = await sql`
          INSERT INTO os_replies (id, nomination_id, from_email, to_email, emoji, message, read, created_at)
          VALUES (${id}, ${nominationId}, ${fromEmail}, ${toEmail}, ${emoji}, ${message}, ${read}, ${createdAt}::timestamptz)
          ON CONFLICT (id) DO NOTHING
          RETURNING id
        `;
        if (inserted.length) syncedReplies++;
      }

      return json({ ok: true, syncedNominations, syncedReplies });
    }

    if (action === 'updateSettings') {
      if (!assertAdmin(body.actorEmail)) return json({ ok: false, error: 'Admin access required.' }, 403);
      const patch = body.patch || {};
      const [cur] = await sql`SELECT allow_self_nomination, show_leaderboard, company_logo FROM os_settings WHERE id = 1`;
      const allowSelf = typeof patch.allowSelfNomination === 'boolean' ? patch.allowSelfNomination : !!cur?.allow_self_nomination;
      const showLb = typeof patch.showLeaderboard === 'boolean' ? patch.showLeaderboard : cur?.show_leaderboard !== false;
      const logo = typeof patch.companyLogo === 'string' ? patch.companyLogo : cur?.company_logo || '';
      const [updated] = await sql`
        UPDATE os_settings
        SET allow_self_nomination = ${allowSelf},
            show_leaderboard = ${showLb},
            company_logo = ${logo},
            updated_at = NOW()
        WHERE id = 1
        RETURNING allow_self_nomination, show_leaderboard, company_logo
      `;
      return json({ ok: true, settings: mapSettings(updated) });
    }

    return json({ ok: false, error: `Unknown action: ${action}` }, 400);
  } catch (err) {
    console.error('[api/store POST]', err);
    return json({ ok: false, error: err.message || 'Database error' }, 500);
  }
}
