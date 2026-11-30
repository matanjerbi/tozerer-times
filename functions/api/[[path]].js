// Cloudflare Pages Function – API for multi-user hours tracking.
// Every data query is scoped to the user resolved from the session token,
// so a user can never read or write another user's data.

const SESSION_DAYS = 365;
const PBKDF2_ITER = 100000;
const MAX_DATA_BYTES = 1_000_000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
const err = (msg, status = 400) => json({ error: msg }, status);

const enc = new TextEncoder();
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const randHex = n => toHex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return toHex(bits);
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const USERNAME_RE = /^[\p{L}\p{N}._-]{3,30}$/u;

async function createSession(env, userId) {
  const token = randHex(32);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, now, now + SESSION_DAYS * 864e5).run();
  return token;
}

async function getUser(request, env) {
  const auth = request.headers.get('authorization') || '';
  const m = auth.match(/^Bearer ([a-f0-9]{64})$/);
  if (!m) return null;
  const row = await env.DB.prepare(
    'SELECT u.id, u.username, u.display_name, u.is_admin, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
  ).bind(await sha256(m[1])).first();
  if (!row || row.expires_at < Date.now()) return null;
  const tokenHash = await sha256(m[1]);
  // Sliding expiry: every use (at most once a day) pushes expiry a full period forward,
  // so a user who opens the app now and then stays signed in indefinitely.
  const now = Date.now();
  if (row.expires_at - now < SESSION_DAYS * 864e5 - 864e5) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(now + SESSION_DAYS * 864e5, tokenHash).run();
  }
  return { ...row, tokenHash };
}

async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}

export async function onRequest({ request, env, params }) {
  const path = '/' + (params.path || []).join('/');
  const method = request.method;

  try {
    // ---- Register ----
    if (path === '/register' && method === 'POST') {
      const b = await readBody(request);
      const username = String(b?.username || '').trim();
      const password = String(b?.password || '');
      const displayName = String(b?.displayName || '').trim().slice(0, 50) || username;
      if (!USERNAME_RE.test(username)) return err('שם משתמש: 3–30 תווים, אותיות/ספרות/נקודה/מקף בלבד');
      if (password.length < 6) return err('הסיסמה צריכה להיות לפחות 6 תווים');
      const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
      if (exists) return err('שם המשתמש תפוס', 409);
      const salt = randHex(16);
      const hash = await hashPassword(password, salt);
      const res = await env.DB.prepare('INSERT INTO users (username, display_name, pass_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(username, displayName, hash, salt, Date.now()).run();
      const userId = res.meta.last_row_id;
      const token = await createSession(env, userId);
      return json({ token, user: { username, displayName, isAdmin: false } });
    }

    // ---- Login ----
    if (path === '/login' && method === 'POST') {
      const b = await readBody(request);
      const username = String(b?.username || '').trim();
      const password = String(b?.password || '');
      const u = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first();
      // Always hash to keep timing similar whether or not the user exists
      const hash = await hashPassword(password, u?.salt || '00'.repeat(16));
      if (!u || !safeEqual(hash, u.pass_hash)) return err('שם משתמש או סיסמה שגויים', 401);
      const token = await createSession(env, u.id);
      // Opportunistic cleanup of expired sessions
      await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()).run();
      return json({ token, user: { username: u.username, displayName: u.display_name || u.username, isAdmin: !!u.is_admin } });
    }

    // ---- Everything below requires a valid session ----
    const user = await getUser(request, env);
    if (!user) return err('צריך להתחבר מחדש', 401);

    if (path === '/me' && method === 'GET') {
      return json({ user: { username: user.username, displayName: user.display_name || user.username, isAdmin: !!user.is_admin } });
    }

    if (path === '/logout' && method === 'POST') {
      await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(user.tokenHash).run();
      return json({ ok: true });
    }

    if (path === '/data' && method === 'GET') {
      const row = await env.DB.prepare('SELECT data, updated_at FROM user_data WHERE user_id = ?').bind(user.id).first();
      return json({ data: row ? JSON.parse(row.data) : null, updatedAt: row?.updated_at || null });
    }

    if (path === '/data' && method === 'PUT') {
      const text = await request.text();
      if (text.length > MAX_DATA_BYTES) return err('יותר מדי נתונים', 413);
      let b; try { b = JSON.parse(text); } catch { return err('JSON לא תקין'); }
      const d = b?.data;
      if (!d || typeof d !== 'object' || !Array.isArray(d.entries) || !Array.isArray(d.types) || typeof d.settings !== 'object')
        return err('מבנה נתונים לא תקין');
      const now = Date.now();
      await env.DB.prepare(
        'INSERT INTO user_data (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
      ).bind(user.id, JSON.stringify(d), now).run();
      return json({ ok: true, updatedAt: now });
    }

    if (path === '/password' && method === 'POST') {
      const b = await readBody(request);
      const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
      const oldHash = await hashPassword(String(b?.oldPassword || ''), u.salt);
      if (!safeEqual(oldHash, u.pass_hash)) return err('הסיסמה הנוכחית שגויה', 401);
      const np = String(b?.newPassword || '');
      if (np.length < 6) return err('הסיסמה החדשה צריכה להיות לפחות 6 תווים');
      const salt = randHex(16);
      await env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(await hashPassword(np, salt), salt, user.id).run();
      // Sign out all other devices
      await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, user.tokenHash).run();
      return json({ ok: true });
    }

    if (path === '/account' && method === 'DELETE') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM user_data WHERE user_id = ?').bind(user.id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
        env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
      ]);
      return json({ ok: true });
    }

    if (path.startsWith('/admin/')) return adminRoute(path, method, request, env, user);

    return err('לא נמצא', 404);
  } catch (e) {
    return err('שגיאת שרת', 500);
  }
}

// ================= Admin =================
function summarize(data) {
  if (!data) return { total: 0, entries: 0, target: 240, start: null, end: null, lastEntry: null };
  const st = data.settings || {};
  const ents = Array.isArray(data.entries) ? data.entries : [];
  const inR = e => (!st.start || e.date >= st.start) && (!st.end || e.date <= st.end);
  const total = ents.filter(inR).reduce((a, e) => a + (Number(e.hours) || 0), 0);
  const lastEntry = ents.reduce((m, e) => (e.date > (m || '') ? e.date : m), null);
  return { total: Math.round(total * 100) / 100, entries: ents.length, target: Number(st.target) || 240, start: st.start || null, end: st.end || null, lastEntry };
}

async function adminRoute(path, method, request, env, me) {
  if (!me.is_admin) return err('אין הרשאה', 403);
  const parts = path.split('/').filter(Boolean); // ['admin', 'users', id?, action?]

  if (parts[1] === 'users' && parts.length === 2 && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.username, u.display_name, u.is_admin, u.created_at, d.data, d.updated_at,
              (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS sessions
       FROM users u LEFT JOIN user_data d ON d.user_id = u.id ORDER BY u.created_at`
    ).bind(Date.now()).all();
    return json({ users: results.map(r => ({
      id: r.id, username: r.username, displayName: r.display_name || r.username, isAdmin: !!r.is_admin,
      createdAt: r.created_at, updatedAt: r.updated_at, sessions: r.sessions,
      ...summarize(r.data ? JSON.parse(r.data) : null),
    })) });
  }

  const id = Number(parts[2]);
  if (parts[1] !== 'users' || !Number.isInteger(id)) return err('לא נמצא', 404);
  const target = await env.DB.prepare('SELECT id, username, display_name, is_admin, created_at FROM users WHERE id = ?').bind(id).first();
  if (!target) return err('משתמש לא נמצא', 404);
  const action = parts[3] || '';

  if (!action && method === 'GET') {
    const row = await env.DB.prepare('SELECT data, updated_at FROM user_data WHERE user_id = ?').bind(id).first();
    return json({ user: { id: target.id, username: target.username, displayName: target.display_name || target.username, isAdmin: !!target.is_admin, createdAt: target.created_at },
                  data: row ? JSON.parse(row.data) : null, updatedAt: row?.updated_at || null });
  }
  if (action === 'data' && method === 'PUT') {
    const b = await readBody(request); const d = b?.data;
    if (!d || !Array.isArray(d.entries) || !Array.isArray(d.types) || typeof d.settings !== 'object') return err('מבנה נתונים לא תקין');
    const now = Date.now();
    await env.DB.prepare('INSERT INTO user_data (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
      .bind(id, JSON.stringify(d), now).run();
    return json({ ok: true, updatedAt: now });
  }
  if (action === 'reset-password' && method === 'POST') {
    const temp = randHex(4); // 8 hex chars
    const salt = randHex(16);
    await env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(await hashPassword(temp, salt), salt, id).run();
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
    return json({ ok: true, tempPassword: temp });
  }
  if (action === 'logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
    return json({ ok: true });
  }
  if (!action && method === 'PATCH') {
    const b = await readBody(request);
    if (typeof b?.displayName === 'string' && b.displayName.trim())
      await env.DB.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind(b.displayName.trim().slice(0, 50), id).run();
    if (typeof b?.isAdmin === 'boolean') {
      if (id === me.id && !b.isAdmin) return err('אי אפשר להסיר הרשאת מנהל מעצמך');
      await env.DB.prepare('UPDATE users SET is_admin = ? WHERE id = ?').bind(b.isAdmin ? 1 : 0, id).run();
    }
    return json({ ok: true });
  }
  if (!action && method === 'DELETE') {
    if (id === me.id) return err('אי אפשר למחוק את עצמך מכאן');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM user_data WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
    ]);
    return json({ ok: true });
  }
  return err('לא נמצא', 404);
}
