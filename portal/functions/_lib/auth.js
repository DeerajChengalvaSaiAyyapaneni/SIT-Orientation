// Staff logins: PBKDF2 password hashes (WebCrypto) and an HttpOnly session cookie.
// Roles: 'master' (master admin: settings, users, API keys, deleting records) and 'staff'.

const ITER = 60000; // Cloudflare caps PBKDF2 at 100k; 60k keeps logins fast on the free plan.
const COOKIE = 'sit_session';
const DAYS = 7;
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function hashPassword(password, saltB64) {
  const salt = saltB64 ? fromB64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, key, 256);
  return { hash: b64(bits), salt: b64(salt) };
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function verifyPassword(password, user) {
  const { hash } = await hashPassword(password, user.salt);
  return safeEqual(hash, user.pass_hash);
}

const sha = async (s) => b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export async function createSession(env, userId, secure) {
  const raw = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' }[c]));
  const expires = new Date(Date.now() + DAYS * 864e5).toISOString().replace('T', ' ').slice(0, 19);
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha(raw), userId, expires).run();
  await env.DB.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").bind(userId).run();
  return `${COOKIE}=${raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secure ? '; Secure' : ''}`;
}

function cookieValue(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}

export async function currentUser(env, request) {
  const raw = cookieValue(request);
  if (!raw) return null;
  const row = await env.DB.prepare(
    "SELECT u.id, u.email, u.name, u.role, u.active FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > datetime('now')",
  ).bind(await sha(raw)).first();
  return row && row.active ? row : null;
}

export async function endSession(env, request, secure) {
  const raw = cookieValue(request);
  if (raw) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(await sha(raw)).run();
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run();
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function passwordProblem(pw) {
  if (!pw || pw.length < 10) return 'Use at least 10 characters for the password';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Use letters and numbers in the password';
  return null;
}

// ---------------------------------------------------------------- API keys stored in the portal
export const KEY_CATALOG = [
  { group: 'Microsoft 365 (Outlook email + Word to PDF + SharePoint)', keys: [
    ['GRAPH_TENANT_ID', 'Tenant ID'], ['GRAPH_CLIENT_ID', 'App (client) ID'], ['GRAPH_CLIENT_SECRET', 'Client secret', true],
    ['GRAPH_MAIL_FROM', 'Send emails from (mailbox)'], ['NOTIFY_EMAILS', 'Send forms to (Indian team emails, comma separated)'],
    ['GRAPH_DRIVE_ID', 'SharePoint document library ID (optional)'], ['GRAPH_FOLDER', 'Folder name (optional)']] },
  { group: 'Microsoft Teams and Power Automate', keys: [
    ['TEAMS_WEBHOOK_URL', 'Teams Workflows webhook URL', true], ['FLOW_WEBHOOK_URL', 'Power Automate HTTP flow URL', true]] },
  { group: 'AI tools', keys: [
    ['ANTHROPIC_API_KEY', 'Anthropic (Claude) API key', true], ['OPENAI_API_KEY', 'OpenAI API key', true], ['GEMINI_API_KEY', 'Google Gemini API key', true]] },
  { group: 'Other', keys: [
    ['GOTENBERG_URL', 'Gotenberg PDF server URL (optional)'], ['GOTENBERG_AUTH', 'Gotenberg auth header (optional)', true], ['PORTAL_URL', 'Public portal address (for links in emails)']] },
];
export const KEY_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export async function loadSecrets(env) {
  try {
    const { results } = await env.DB.prepare('SELECT key, value FROM secrets').all();
    return Object.fromEntries(results.map((r) => [r.key, r.value]));
  } catch { return {}; }
}

/** Environment for this request: Cloudflare variables win, then keys saved in the portal. */
export function mergeEnv(env, secrets) {
  const out = { ...secrets };
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v !== null && v !== '') out[k] = v;
  return out;
}

export const mask = (v) => (!v ? '' : v.length <= 8 ? '••••' : `${v.slice(0, 4)}••••${v.slice(-4)}`);
