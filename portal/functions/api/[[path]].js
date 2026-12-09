// Orientation portal API (Cloudflare Pages Functions + D1).
//   /api/public/*  used by the student orientation flow
//   /api/auth/*    staff login (master admin + staff accounts)
//   /api/staff/*   used by the staff dashboard (login required; some actions master admin only)
import { fillDocx, answerStrings } from '../_lib/docx.js';
import { graphEnabled, uploadFile, convertToPdf, sendMail } from '../_lib/graph.js';
import { postTeamsCard, postFlow } from '../_lib/notify.js';
import { DEFAULT_SETTINGS } from '../_lib/defaults.js';
import { hashPassword, verifyPassword, createSession, currentUser, endSession, passwordProblem, KEY_CATALOG, KEY_NAME, loadSecrets, mergeEnv, mask } from '../_lib/auth.js';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const MAX_UPLOAD = 1_800_000; // D1 rows hold up to ~2 MB

// ---------------------------------------------------------------- settings
async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const s = structuredClone(DEFAULT_SETTINGS);
  for (const r of results) s[r.key] = parse(r.value, s[r.key]);
  if (env.ORG_NAME && !results.find((r) => r.key === 'orgName')) s.orgName = env.ORG_NAME; // optional default from env
  return s;
}
async function saveSettings(env, patch) {
  const stmts = Object.entries(patch).map(([k, v]) =>
    env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, JSON.stringify(v)));
  if (stmts.length) await env.DB.batch(stmts);
}
async function log(env, student_id, action, detail = '') {
  await env.DB.prepare('INSERT INTO activity (student_id, action, detail) VALUES (?, ?, ?)').bind(student_id, action, String(detail).slice(0, 1000)).run();
}

// ---------------------------------------------------------------- forms / documents
let formsCache = null;
async function loadForms(env, origin) {
  if (formsCache) return formsCache;
  const r = await env.ASSETS.fetch(new URL('/llnd/forms.json', origin));
  formsCache = await r.json();
  return formsCache;
}
async function asset(env, origin, path) {
  const r = await env.ASSETS.fetch(new URL(path, origin));
  if (!r.ok) throw new Error(`Missing asset ${path}`);
  return new Uint8Array(await r.arrayBuffer());
}
function dataUrlBytes(dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:')) return null;
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const fmtDate = (iso) => { if (!iso) return ''; const [y, m, d] = iso.slice(0, 10).split('-'); return d ? `${d}/${m}/${y}` : iso; };
const fullName = (s) => `${s.first_name || ''} ${s.last_name || ''}`.trim();

let ptrFormCache = null;
async function loadPtrForm(env, origin) {
  if (!ptrFormCache) ptrFormCache = await (await env.ASSETS.fetch(new URL('/ptr/form.json', origin))).json();
  return ptrFormCache;
}
const DATE_KEYS = /(^|_)(date|dob)$/;
const fmtDates = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, DATE_KEYS.test(k) && typeof v === 'string' ? fmtDate(v) : v]));

/**
 * Everything needed to fill a submission's document, in Word (server) or PDF (browser, pdf-fill.js).
 * Returns null for submissions without a document template.
 */
async function fillData(env, origin, sub, student) {
  const data = parse(sub.data, {});
  const marking = parse(sub.marking, {});
  const date = fmtDate(data.date || '');
  const name = fullName(student);
  const fields = {
    name, date, course: data.course || `${student.course_code || ''} ${student.course_name || ''}`.trim(),
    student_number: student.student_number || '', ...(data.fields || {}),
  };
  const out = { kind: sub.kind, fields, answers: {}, marking: fmtDates(marking), outcomes: parse(sub.outcomes, {}), choices: {}, labels: {}, signature: sub.signature || null };
  if (sub.kind === 'llnd') {
    const forms = await loadForms(env, origin);
    const form = forms.find((f) => f.code === sub.form_code);
    if (!form) throw new Error(`Unknown LLND form ${sub.form_code}`);
    out.answers = answerStrings(form, data.answers || {});
    for (const sec of form.sections) for (const q of sec.questions) out.labels[q.id] = `${sec.title} - ${q.label}`;
    out.docx = `/llnd/templates/${form.template}`;
    out.pdf = `/llnd/pdf/${form.template.replace(/\.docx$/, '')}`;
    out.title = `LLND ${sub.form_code}`;
  } else if (sub.kind === 'ptr') {
    const a = data.answers || {};
    if (data.mode === 'link' || !a.full_name) return null; // completed outside the portal
    Object.assign(fields, fmtDates(a));
    fields.full_name = a.full_name || name;
    fields.student_date = fmtDate(a.student_date || data.date);
    fields.ack_date = fmtDate(marking.ack_date || a.student_date || data.date);
    out.choices = { ...a, ...marking };
    out.answers = { q3_10: a.q3_10 === 'yes' ? 'Yes' : a.q3_10 === 'no' ? 'No' : '' };
    out.docx = '/ptr/template.docx';
    out.pdf = '/ptr/template';
    out.title = 'PTR';
  } else if (sub.kind === 'declaration') {
    out.docx = '/declaration/template.docx';
    out.pdf = '/declaration/template';
    out.title = 'Declaration';
  } else return null;
  out.filename = `${name} - ${out.title} - ${(fields.date || '').replace(/\//g, '-')}`;
  return out;
}

/** Build the filled .docx for a submission. Returns { bytes, filename } or null for kinds without a template. */
async function buildDocx(env, origin, sub, student) {
  const fd = await fillData(env, origin, sub, student);
  if (!fd) return null;
  const tpl = await asset(env, origin, fd.docx);
  const blob = await fillDocx(tpl, { ...fd, signaturePng: dataUrlBytes(fd.signature) });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), filename: `${fd.filename}.docx` };
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Word -> PDF. Uses Microsoft Graph (exact Word rendering) or a Gotenberg server; null if neither is configured. */
async function makePdf(env, sub, student, doc) {
  if (graphEnabled(env)) {
    const item = await uploadFile(env, [student.course_code || 'General', fullName(student)], doc.filename, doc.bytes, DOCX);
    await env.DB.prepare('UPDATE submissions SET file_url = ?, file_item_id = ? WHERE id = ?').bind(item.webUrl, item.id, sub.id).run();
    return convertToPdf(env, item.id);
  }
  if (env.GOTENBERG_URL) {
    const fd = new FormData();
    fd.append('files', new Blob([doc.bytes], { type: DOCX }), 'document.docx');
    const headers = env.GOTENBERG_AUTH ? { authorization: env.GOTENBERG_AUTH } : {};
    const r = await fetch(`${env.GOTENBERG_URL.replace(/\/$/, '')}/forms/libreoffice/convert`, { method: 'POST', body: fd, headers });
    if (!r.ok) throw new Error(`Gotenberg ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }
  return null;
}

// ---------------------------------------------------------------- delivery to the team
async function deliver(env, origin, subId) {
  const sub = await env.DB.prepare('SELECT * FROM submissions WHERE id = ?').bind(subId).first();
  const student = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(sub.student_id).first();
  const settings = await getSettings(env);
  const result = { at: now() };
  const label = sub.kind === 'llnd' ? `LLND (${sub.form_code})` : sub.kind === 'ptr' ? 'Pre-Training Review (PTR)' : 'Student declaration';
  const portal = env.PORTAL_URL || origin;
  const studentUrl = `${portal}/staff.html#/student/${student.id}`;
  const files = [];
  let doc = null, pdf = null;
  try {
    doc = await buildDocx(env, origin, sub, student);
    if (doc) {
      files.push({ name: doc.filename, mime: DOCX, bytes: doc.bytes });
      try {
        pdf = await makePdf(env, sub, student, doc);
        if (pdf) files.push({ name: doc.filename.replace(/\.docx$/, '.pdf'), mime: 'application/pdf', bytes: pdf });
      } catch (e) { result.pdf = `failed: ${e.message}`; }
    }
    if (sub.kind === 'llnd') {
      const { results } = await env.DB.prepare('SELECT filename, mime, data FROM uploads WHERE submission_id = ?').bind(sub.id).all();
      for (const u of results) files.push({ name: u.filename, mime: u.mime, bytes: new Uint8Array(u.data) });
    }
  } catch (e) { result.document = `failed: ${e.message}`; }

  const fresh = await env.DB.prepare('SELECT file_url FROM submissions WHERE id = ?').bind(sub.id).first();
  const facts = [
    { title: 'Student', value: fullName(student) },
    { title: 'Student ID', value: student.student_number },
    { title: 'Course', value: `${student.course_code || ''} ${student.course_name || ''}` },
    { title: 'Email', value: student.email },
    { title: 'Phone', value: student.phone },
    { title: 'Submitted', value: sub.created_at },
  ];
  const n = settings.notify || {};
  if (n[sub.kind] === false) { result.skipped = true; }
  else {
    const to = settings.notifyEmails || env.NOTIFY_EMAILS;
    if (graphEnabled(env) && to) {
      try {
        const rows = facts.filter((f) => f.value).map((f) => `<tr><td style="padding:4px 12px 4px 0;color:#555">${f.title}</td><td><b>${esc(f.value)}</b></td></tr>`).join('');
        await sendMail(env, {
          to,
          subject: `${label} submitted: ${fullName(student)} - ${student.course_code || ''}`,
          html: `<p>A new ${label} was submitted in the orientation portal.</p><table>${rows}</table>
            <p>The completed document is attached${fresh?.file_url ? ` and saved <a href="${fresh.file_url}">here (editable in Word)</a>` : ''}.</p>
            <p><a href="${studentUrl}">Open the student in the portal</a></p>`,
          attachments: files,
        });
        result.email = 'sent';
      } catch (e) { result.email = `failed: ${e.message}`; }
    }
    const actions = [{ title: 'Open in portal', url: studentUrl }];
    if (doc) actions.push({ title: 'Download PDF', url: `${portal}/api/staff/submissions/${sub.id}/pdf` }, { title: 'Download Word', url: `${portal}/api/staff/submissions/${sub.id}/docx` });
    if (fresh?.file_url) actions.push({ title: 'Edit in Word', url: fresh.file_url });
    if (env.TEAMS_WEBHOOK_URL) {
      try {
        await postTeamsCard(env.TEAMS_WEBHOOK_URL, { title: `${label} submitted: ${fullName(student)}`, facts, actions });
        result.teams = 'sent';
      } catch (e) { result.teams = `failed: ${e.message}`; }
    }
    if (env.FLOW_WEBHOOK_URL) {
      try {
        await postFlow(env.FLOW_WEBHOOK_URL, {
          kind: sub.kind, label, submissionId: sub.id, formCode: sub.form_code,
          student: { id: student.id, name: fullName(student), firstName: student.first_name, lastName: student.last_name, email: student.email, phone: student.phone, studentNumber: student.student_number, courseCode: student.course_code, courseName: student.course_name },
          links: { portal: studentUrl, pdf: doc ? `${portal}/api/staff/submissions/${sub.id}/pdf` : null, docx: doc ? `${portal}/api/staff/submissions/${sub.id}/docx` : null, file: fresh?.file_url || null },
          answers: sub.kind === 'ptr' ? parse(sub.data, {}).answers : undefined,
        }, files);
        result.flow = 'sent';
      } catch (e) { result.flow = `failed: ${e.message}`; }
    }
    if (!graphEnabled(env) && !env.TEAMS_WEBHOOK_URL && !env.FLOW_WEBHOOK_URL) result.note = 'No Teams/Outlook integration configured yet';
  }
  await env.DB.prepare('UPDATE submissions SET notify = ? WHERE id = ?').bind(JSON.stringify(result), sub.id).run();
  const sent = ['email', 'teams', 'flow'].filter((k) => result[k] === 'sent');
  const failed = ['email', 'teams', 'flow', 'pdf', 'document'].filter((k) => String(result[k] || '').startsWith('failed'));
  if (sent.length || failed.length) await log(env, student.id, `${label} sent to team${failed.length ? ' (with errors)' : ''}`, [sent.length && `sent: ${sent.join(', ')}`, failed.length && `failed: ${failed.join(', ')}`].filter(Boolean).join('; '));
  return result;
}
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------------------------------------------------------- helpers
async function body(request) { try { return await request.json(); } catch { return {}; } }
const STUDENT_FIELDS = ['first_name', 'last_name', 'email', 'phone', 'dob', 'student_number', 'usi', 'nationality', 'address', 'course_code', 'course_name', 'orientation_date', 'enrol_start', 'enrol_end', 'timetable_id', 'status', 'notes'];

async function updateRow(env, table, id, data, allowed) {
  const keys = Object.keys(data).filter((k) => allowed.includes(k));
  if (!keys.length) return;
  const vals = keys.map((k) => (data[k] !== null && typeof data[k] === 'object' ? JSON.stringify(data[k]) : data[k]));
  const extra = table === 'students' ? ", updated_at = datetime('now')" : '';
  await env.DB.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}${extra} WHERE id = ?`).bind(...vals, id).run();
}
async function insertRow(env, table, data, allowed) {
  const keys = ['id', ...Object.keys(data).filter((k) => allowed.includes(k))];
  const id = data.id || uid();
  const vals = [id, ...keys.slice(1).map((k) => (data[k] !== null && typeof data[k] === 'object' ? JSON.stringify(data[k]) : data[k]))];
  await env.DB.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).bind(...vals).run();
  return id;
}
function csv(rows, cols) {
  const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.map((c) => cell(c.label)).join(','), ...rows.map((r) => cols.map((c) => cell(typeof c.get === 'function' ? c.get(r) : r[c.key])).join(','))].join('\r\n');
}
function download(bytes, filename, mime) {
  return new Response(bytes, { headers: { 'content-type': mime, 'content-disposition': `attachment; filename="${filename.replace(/[^\w .()-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`, 'cache-control': 'no-store' } });
}

// Creates and upgrades the tables on first use, so no manual database step is needed after deploying.
let schemaReady = false;
async function ensureSchema(env, origin) {
  if (schemaReady) return;
  const have = async (table) => !!(await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").bind(table).first());
  if (!(await have('media'))) {
    const sql = await (await env.ASSETS.fetch(new URL('/schema.sql', origin))).text();
    const stmts = sql.split(';').map((x) => x.replace(/--.*$/gm, '').trim()).filter(Boolean);
    const cols = new Set((await env.DB.prepare('PRAGMA table_info(students)').all()).results.map((c) => c.name));
    // older databases: add the access-code columns before anything indexes them
    if (cols.size) {
      for (const c of ['access_code', 'code_expires', 'code_created_at', 'code_last_used']) {
        if (!cols.has(c)) await env.DB.prepare(`ALTER TABLE students ADD COLUMN ${c} TEXT`).run();
      }
    }
    await env.DB.batch(stmts.map((x) => env.DB.prepare(x)));
  }
  await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_students_code ON students(access_code)').run();
  schemaReady = true;
}

// ---------------------------------------------------------------- router
export async function onRequest(context) {
  const { request, params } = context;
  let env = context.env;
  const url = new URL(request.url);
  const origin = url.origin;
  const parts = (params.path || []).map(decodeURIComponent);
  const m = request.method;
  const [area, ...rest] = parts;
  if (!env.DB) return bad('D1 database binding "DB" is not configured. See README.', 500);
  try {
    await ensureSchema(env, origin);
    const rawEnv = env;
    env = mergeEnv(env, await loadSecrets(env)); // API keys saved in the portal; Cloudflare variables win
    context = { ...context, env, rawEnv };
    if (area === 'public') return await publicApi(context, rest, m, origin);
    if (area === 'auth') return await authApi(context, rest, m, url);
    if (area === 'staff') {
      const user = await currentUser(env, request);
      if (!user) return json({ error: 'login-required' }, 401);
      context.user = user;
      const [res, , sub] = rest;
      const masterOnly = (res === 'settings' && m !== 'GET') || res === 'users' || res === 'keys'
        || (m === 'DELETE' && ((res === 'students' && !sub) || res === 'timetables'));
      if (masterOnly && user.role !== 'master') return bad('Only the master admin can do this', 403);
      return await staffApi(context, rest, m, origin, url);
    }
    return bad('Not found', 404);
  } catch (e) {
    if (/no such table/i.test(e.message)) return bad('Database tables are missing. Run schema.sql (see README).', 500);
    return bad(e.message || String(e), 500);
  }
}

// ---------------------------------------------------------------- staff login
async function authApi({ request, env }, p, m, url) {
  const secure = url.protocol === 'https:';
  const users = (await env.DB.prepare('SELECT COUNT(*) n FROM users').first()).n;
  if (p[0] === 'me' && m === 'GET') {
    const user = await currentUser(env, request);
    return json({ user, setup: users === 0 }, user ? 200 : 401);
  }
  if (p[0] === 'setup' && m === 'POST') { // first visit only: create the master admin
    if (users > 0) return bad('Setup is already complete', 403);
    const b = await body(request);
    if (!b.name || !/^\S+@\S+\.\S+$/.test(b.email || '')) return bad('Enter your name and email');
    const prob = passwordProblem(b.password); if (prob) return bad(prob);
    const { hash, salt } = await hashPassword(b.password);
    const id = uid();
    await env.DB.prepare("INSERT INTO users (id, email, name, role, pass_hash, salt) VALUES (?, ?, ?, 'master', ?, ?)").bind(id, b.email.trim().toLowerCase(), b.name.trim(), hash, salt).run();
    await log(env, null, 'master admin created', b.email);
    return json({ ok: true }, 200, { 'set-cookie': await createSession(env, id, secure) });
  }
  if (p[0] === 'login' && m === 'POST') {
    const b = await body(request);
    const ip = `login:${request.headers.get('cf-connecting-ip') || 'local'}`;
    if ((await env.DB.prepare("SELECT COUNT(*) n FROM access_attempts WHERE ip = ? AND at > datetime('now', '-15 minutes')").bind(ip).first()).n >= 10) {
      return bad('Too many sign-in attempts. Please wait 15 minutes and try again.', 429);
    }
    // Sign in with the email address or the name on the account (any capitals, extra spaces ignored)
    const id = String(b.email || '').trim().replace(/\s+/g, ' ').toLowerCase();
    let u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(id).first();
    if (!u && id) {
      const { results } = await env.DB.prepare('SELECT * FROM users WHERE lower(name) = ?').bind(id).all();
      if (results.length === 1) u = results[0];
    }
    const pw = String(b.password || '');
    // passwords pasted or autofilled on another device sometimes carry a space at the end
    const okPw = u && u.active && ((await verifyPassword(pw, u)) || (pw !== pw.trim() && (await verifyPassword(pw.trim(), u))));
    if (!okPw) {
      await env.DB.prepare('INSERT INTO access_attempts (ip) VALUES (?)').bind(ip).run();
      return bad(!u ? 'No staff account found with that email or name' : !u.active ? 'This login has been disabled. Ask the master admin.' : 'The password is incorrect', 401);
    }
    return json({ ok: true }, 200, { 'set-cookie': await createSession(env, u.id, secure) });
  }
  if (p[0] === 'logout' && m === 'POST') return json({ ok: true }, 200, { 'set-cookie': await endSession(env, request, secure) });
  if (p[0] === 'password' && m === 'POST') {
    const me = await currentUser(env, request);
    if (!me) return json({ error: 'login-required' }, 401);
    const b = await body(request);
    const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(me.id).first();
    if (!(await verifyPassword(String(b.current || ''), u))) return bad('Current password is incorrect');
    const prob = passwordProblem(b.password); if (prob) return bad(prob);
    const { hash, salt } = await hashPassword(b.password);
    await env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(hash, salt, me.id).run();
    return json({ ok: true });
  }
  return bad('Not found', 404);
}

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const codeExpiry = (days) => { const d = Math.min(365, Math.max(1, Number(days) || 30)); return new Date(Date.now() + d * 864e5).toISOString().replace('T', ' ').slice(0, 19); };
const normCode = (raw) => String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmtCode = (c) => (c ? `${c.slice(0, 4)}-${c.slice(4)}` : '');
function newCode() {
  const r = crypto.getRandomValues(new Uint32Array(8));
  return Array.from(r, (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}

// ---------------------------------------------------------------- media (audio / video uploaded by staff)
// small parts keep each request well inside the Workers free-plan CPU limit
const D1_CHUNK = 512 * 1024;
const R2_CHUNK = 8 * 1024 * 1024;
async function readChunk(env, media, n) {
  if (media.storage === 'r2') {
    const o = await env.MEDIA.get(`${media.id}/${n}`);
    return o ? new Uint8Array(await o.arrayBuffer()) : null;
  }
  const row = await env.DB.prepare('SELECT data FROM media_chunks WHERE media_id = ? AND n = ?').bind(media.id, n).first();
  return row ? new Uint8Array(row.data) : null;
}
async function serveMedia(env, request, id) {
  const media = await env.DB.prepare("SELECT * FROM media WHERE id = ? AND status = 'ready'").bind(id).first();
  if (!media) return bad('Not found', 404);
  const size = media.size, cs = media.chunk_size;
  const head = { 'content-type': media.mime, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600', 'content-disposition': 'inline', 'x-content-type-options': 'nosniff' };
  const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
  let start = 0, end = size - 1, partial = false;
  if (range) {
    partial = true;
    if (range[1] === '') { start = Math.max(0, size - Number(range[2])); } else { start = Number(range[1]); if (range[2] !== '') end = Math.min(Number(range[2]), size - 1); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    // open-ended requests get a couple of chunks at a time; the player asks for more as it plays
    if (range[2] === '') end = Math.min(size - 1, (Math.floor(start / cs) + Math.max(2, Math.ceil(2_000_000 / cs))) * cs - 1);
  }
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: { ...head, 'content-length': String(size) } });
  const first = Math.floor(start / cs), last = Math.floor(end / cs);
  let n = first;
  const stream = new ReadableStream({
    async pull(ctrl) {
      if (n > last) return ctrl.close();
      const c = await readChunk(env, media, n);
      if (!c) { ctrl.error(new Error('missing chunk')); return; }
      const from = n === first ? start - n * cs : 0;
      const to = n === last ? end - n * cs + 1 : c.length;
      ctrl.enqueue(c.subarray(from, to));
      n++;
    },
  });
  return new Response(stream, {
    status: partial ? 206 : 200,
    headers: { ...head, 'content-length': String(end - start + 1), ...(partial ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) },
  });
}

async function publicApi({ request, env, waitUntil }, p, m, origin) {
  const s = await getSettings(env);
  if (p[0] === 'config' && m === 'GET') {
    return json({ orgName: s.orgName, logoUrl: s.logoUrl, welcome: s.welcome, ptr: s.ptr, videos: s.videos, listeningAudio: s.listeningAudio, courses: s.courses, steps: s.steps });
  }
  if (p[0] === 'media' && p[1] && (m === 'GET' || m === 'HEAD')) return serveMedia(env, request, p[1]);

  // Students unlock their portal with the access code staff gave them. Every student call carries it.
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const tooMany = async () => (await env.DB.prepare("SELECT COUNT(*) n FROM access_attempts WHERE ip = ? AND at > datetime('now', '-15 minutes')").bind(ip).first()).n >= 15;
  const failed = async () => {
    await env.DB.batch([env.DB.prepare('INSERT INTO access_attempts (ip) VALUES (?)').bind(ip), env.DB.prepare("DELETE FROM access_attempts WHERE at < datetime('now', '-1 day')")]);
    return json({ error: 'That access code is not valid. Check it with the staff member who gave it to you.', code: 'code-invalid' }, 401);
  };
  const byCode = async (raw) => {
    const code = normCode(raw);
    if (code.length !== 8) return null;
    const st = await env.DB.prepare('SELECT * FROM students WHERE access_code = ?').bind(code).first();
    if (!st) return null;
    if (st.code_expires && st.code_expires < now()) return { expired: true };
    return st;
  };
  if (p[0] === 'access' && m === 'POST') {
    if (await tooMany()) return bad('Too many attempts. Please wait 15 minutes and try again.', 429);
    const st = await byCode((await body(request)).code);
    if (st?.expired) return bad('This access code has expired. Ask staff for a new one.', 401);
    if (!st) return failed();
    await env.DB.prepare("UPDATE students SET code_last_used = datetime('now') WHERE id = ?").bind(st.id).run();
    const pr = parse(st.progress, {});
    if (!pr.started) {
      pr.started = now();
      await env.DB.prepare('UPDATE students SET progress = ? WHERE id = ?').bind(JSON.stringify(pr), st.id).run();
      await log(env, st.id, 'student portal unlocked with access code');
    }
    return json({ ok: true, first_name: st.first_name });
  }
  if (p[0] !== 'me') return bad('Not found', 404);
  if (await tooMany()) return bad('Too many attempts. Please wait 15 minutes and try again.', 429);
  const student = await byCode(request.headers.get('x-access-code'));
  if (student?.expired) return json({ error: 'This access code has expired. Ask staff for a new one.', code: 'code-expired' }, 401);
  if (!student) return failed();
  const sid = student.id;
  p = ['students', sid, ...p.slice(1)];
  const progress = parse(student.progress, {});
  const setProgress = async (k, v) => { progress[k] = v; await env.DB.prepare("UPDATE students SET progress = ?, updated_at = datetime('now') WHERE id = ?").bind(JSON.stringify(progress), sid).run(); };

  // A student can go back and correct their details; re-submitted forms replace the earlier copy.
  if (p.length === 2 && m === 'PUT') {
    const b = await body(request);
    await updateRow(env, 'students', sid, b, ['first_name', 'last_name', 'email', 'phone', 'dob', 'student_number', 'usi', 'nationality', 'course_code', 'course_name', 'orientation_date']);
    const first = !progress.details;
    await setProgress('details', now());
    await log(env, sid, first ? 'details confirmed by student' : 'details updated by student');
    return json({ ok: true, progress });
  }
  const existing = async (kind) => (await env.DB.prepare('SELECT id FROM submissions WHERE student_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1').bind(sid, kind).first())?.id;
  const saveSubmission = async (kind, data, signature = null, form_code = null) => {
    const old = await existing(kind);
    if (old) {
      await env.DB.prepare("UPDATE submissions SET data = ?, signature = ?, form_code = ?, notify = '{}', updated_at = datetime('now') WHERE id = ?")
        .bind(JSON.stringify(data), signature, form_code, old).run();
      return { id: old, updated: true };
    }
    return { id: await insertRow(env, 'submissions', { student_id: sid, kind, data, signature, form_code }, ['student_id', 'kind', 'data', 'signature', 'form_code']), updated: false };
  };

  if (p.length === 2 && m === 'GET') {
    const pick = ['first_name', 'last_name', 'email', 'phone', 'dob', 'student_number', 'usi', 'nationality', 'course_code', 'course_name', 'orientation_date'];
    return json({ id: sid, ...Object.fromEntries(pick.map((k) => [k, student[k] || ''])), progress });
  }
  if (p[2] === 'progress' && m === 'POST') {
    const b = await body(request);
    // students can only record video progress here; forms are recorded when they are submitted
    if (b.key && /^(video\d{1,2}|completed)$/.test(b.key)) await setProgress(b.key, now());
    return json({ ok: true, progress });
  }
  if (p[2] === 'ptr' && m === 'POST') {
    const b = await body(request);
    const a = b.answers || {};
    const { id, updated } = await saveSubmission('ptr', { answers: a, mode: b.mode || (a.full_name ? 'document' : s.ptr?.mode), date: a.student_date || b.date || '' }, b.signature || null);
    await setProgress('ptr', now());
    await log(env, sid, updated ? 'PTR updated' : 'PTR submitted');
    waitUntil(deliver(env, origin, id).catch(() => {}));
    return json({ id, handover: handoverInfo(s, student) });
  }
  if (p[2] === 'declaration' && m === 'POST') {
    const b = await body(request);
    if (!b.accepted || !b.signature) return bad('Please tick the acknowledgement and sign');
    if (!b.date) return bad('Please enter the date');
    const { id, updated } = await saveSubmission('declaration', { accepted: true, date: b.date }, b.signature);
    await setProgress('declaration', now());
    await log(env, sid, updated ? 'Declaration re-signed' : 'Declaration signed');
    waitUntil(deliver(env, origin, id).catch(() => {}));
    return json({ id });
  }
  if (p[2] === 'llnd' && m === 'POST') {
    const b = await body(request);
    const forms = await loadForms(env, origin);
    const form = forms.find((f) => f.code === b.code);
    if (!form) return bad('Unknown LLND form');
    const old = await existing('llnd');
    const id = old || uid();
    const stmts = [];
    const answers = { ...(b.answers || {}) };
    if (old) stmts.push(env.DB.prepare('DELETE FROM uploads WHERE submission_id = ? AND question_id IN (SELECT value FROM json_each(?))').bind(old, JSON.stringify([...new Set((b.uploads || []).map((u) => u.questionId))])));
    for (const u of b.uploads || []) {
      const bytes = dataUrlBytes(u.dataUrl);
      if (!bytes) continue;
      if (bytes.length > MAX_UPLOAD) return bad(`File "${u.name}" is too large (max 1.8 MB)`);
      stmts.push(env.DB.prepare('INSERT INTO uploads (id, submission_id, student_id, question_id, filename, mime, size, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(uid(), id, sid, u.questionId, String(u.name).slice(0, 120), u.type || 'application/octet-stream', bytes.length, bytes));
    }
    const llndData = JSON.stringify({ answers, date: b.date || '', course: form.title });
    stmts.unshift(old
      ? env.DB.prepare("UPDATE submissions SET form_code = ?, data = ?, signature = ?, notify = '{}', status = 'submitted', updated_at = datetime('now') WHERE id = ?").bind(form.code, llndData, b.signature || null, old)
      : env.DB.prepare('INSERT INTO submissions (id, student_id, kind, form_code, data, signature) VALUES (?, ?, ?, ?, ?, ?)').bind(id, sid, 'llnd', form.code, llndData, b.signature || null));
    await env.DB.batch(stmts);
    await setProgress('llnd', now());
    await log(env, sid, old ? 'LLND updated' : 'LLND submitted', form.code);
    waitUntil(deliver(env, origin, id).catch(() => {}));
    return json({ id });
  }
  return bad('Not found', 404);
}

function handoverInfo(s, student) {
  const h = s.handover || {};
  const vars = { name: fullName(student), firstName: student.first_name, lastName: student.last_name, course: `${student.course_code || ''} ${student.course_name || ''}`.trim(), studentNumber: student.student_number || '', email: student.email || '' };
  const message = String(h.template || '').replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  return { message, chatLink: h.chatLink || '', users: h.users || '', topic: h.topic || '', showOnStudentScreen: !!h.showOnStudentScreen };
}

async function staffApi({ request, env, rawEnv, waitUntil, user }, p, m, origin, url) {
  const q = url.searchParams;
  const [res, id, sub, subId] = p;

  // ---- audio and video library
  if (res === 'media') {
    if (!id && m === 'GET') {
      // tidy away uploads that were abandoned more than 3 days ago, so they don't fill the storage
      const stale = (await env.DB.prepare("SELECT id, storage, chunks FROM media WHERE status = 'uploading' AND created_at < datetime('now', '-3 days') LIMIT 5").all()).results;
      for (const x of stale) {
        if (x.storage === 'r2' && env.MEDIA) { const keys = Array.from({ length: x.chunks }, (_, n) => `${x.id}/${n}`); for (let i = 0; i < keys.length; i += 500) await env.MEDIA.delete(keys.slice(i, i + 500)); }
        await env.DB.batch([env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(x.id), env.DB.prepare('DELETE FROM media WHERE id = ?').bind(x.id)]);
      }
      const { results } = await env.DB.prepare("SELECT id, kind, title, filename, mime, size, storage, status, created_by, created_at FROM media ORDER BY created_at DESC").all();
      return json({ items: results, storage: env.MEDIA ? 'r2' : 'd1', maxBytes: env.MEDIA ? 4_000_000_000 : 300_000_000 });
    }
    if (!id && m === 'POST') {
      const b = await body(request);
      const mime = String(b.mime || '');
      if (!/^(video|audio)\//.test(mime)) return bad('Upload a video (.mp4, .webm) or audio file (.mp3, .m4a, .wav)');
      const size = Number(b.size);
      const r2 = !!env.MEDIA;
      if (!(size > 0)) return bad('The file is empty');
      if (size > (r2 ? 4_000_000_000 : 300_000_000)) return bad(r2 ? 'Files can be up to 4 GB' : 'Files can be up to 300 MB with database storage. Turn on Cloudflare R2 for larger videos (see README).');
      const cs = r2 ? R2_CHUNK : D1_CHUNK;
      const mid = await insertRow(env, 'media', { kind: mime.startsWith('video') ? 'video' : 'audio', title: String(b.title || b.filename || 'Untitled').slice(0, 150), filename: String(b.filename || '').slice(0, 150),
        mime, size, chunk_size: cs, chunks: Math.ceil(size / cs), storage: r2 ? 'r2' : 'd1', created_by: user.email },
        ['kind', 'title', 'filename', 'mime', 'size', 'chunk_size', 'chunks', 'storage', 'created_by']);
      return json({ id: mid, chunkSize: cs, chunks: Math.ceil(size / cs) });
    }
    const media = id && await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
    if (!media) return bad('Media not found', 404);
    if (sub === 'parts' && m === 'GET') { // which parts are already stored, so an upload can resume
      let have = [];
      if (media.storage === 'r2') {
        let cursor;
        do { const l = await env.MEDIA.list({ prefix: `${id}/`, cursor }); have.push(...l.objects.map((o) => Number(o.key.split('/')[1]))); cursor = l.truncated ? l.cursor : null; } while (cursor);
      } else have = (await env.DB.prepare('SELECT n FROM media_chunks WHERE media_id = ?').bind(id).all()).results.map((r) => r.n);
      return json({ status: env.MEDIA && media.storage !== 'r2' ? 'restart' : media.status, size: media.size, chunkSize: media.chunk_size, chunks: media.chunks, have });
    }
    if (sub === 'chunk' && m === 'PUT') {
      const n = Number(subId);
      if (!(n >= 0 && n < media.chunks)) return bad('Bad chunk number');
      const bytes = await request.arrayBuffer();
      const expect = n === media.chunks - 1 ? media.size - n * media.chunk_size : media.chunk_size;
      if (bytes.byteLength !== expect) return bad(`Part ${n + 1} should be ${expect} bytes but ${bytes.byteLength} arrived. Please upload again.`);
      try {
        if (media.storage === 'r2') await env.MEDIA.put(`${id}/${n}`, bytes);
        else await env.DB.prepare('INSERT OR REPLACE INTO media_chunks (media_id, n, data) VALUES (?, ?, ?)').bind(id, n, bytes).run();
      } catch (e) {
        console.error('media chunk store failed', id, n, e);
        return json({ error: `Storage error on part ${n + 1}: ${String(e?.message || e).slice(0, 200)}` }, 500);
      }
      return json({ ok: true });
    }
    if (sub === 'complete' && m === 'POST') {
      let have;
      if (media.storage === 'r2') {
        have = 0; let cursor;
        do { const l = await env.MEDIA.list({ prefix: `${id}/`, cursor }); have += l.objects.length; cursor = l.truncated ? l.cursor : null; } while (cursor);
      } else have = (await env.DB.prepare('SELECT COUNT(*) n FROM media_chunks WHERE media_id = ?').bind(id).first()).n;
      if (have !== media.chunks) return bad(`Upload incomplete (${have} of ${media.chunks} parts). Please upload again.`);
      await env.DB.prepare("UPDATE media SET status = 'ready' WHERE id = ?").bind(id).run();
      return json({ ok: true, url: `/api/public/media/${id}` });
    }
    if (!sub && m === 'PUT') {
      const b = await body(request);
      if (b.title) await env.DB.prepare('UPDATE media SET title = ? WHERE id = ?').bind(String(b.title).slice(0, 150), id).run();
      return json({ ok: true });
    }
    if (!sub && m === 'DELETE') {
      if (media.storage === 'r2') {
        const keys = Array.from({ length: media.chunks }, (_, n) => `${id}/${n}`);
        for (let i = 0; i < keys.length; i += 500) await env.MEDIA.delete(keys.slice(i, i + 500));
      }
      await env.DB.batch([env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(id), env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id)]);
      return json({ ok: true });
    }
  }

  // ---- user accounts (master admin)
  if (res === 'users') {
    if (!id && m === 'GET') return json((await env.DB.prepare('SELECT id, email, name, role, active, last_login, created_at FROM users ORDER BY role, name').all()).results);
    if (!id && m === 'POST') {
      const b = await body(request);
      if (!b.name || !/^\S+@\S+\.\S+$/.test(b.email || '')) return bad('Enter a name and a valid email');
      const prob = passwordProblem(b.password); if (prob) return bad(prob);
      const { hash, salt } = await hashPassword(b.password);
      try {
        await env.DB.prepare('INSERT INTO users (id, email, name, role, pass_hash, salt) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(uid(), b.email.trim().toLowerCase(), b.name.trim(), b.role === 'master' ? 'master' : 'staff', hash, salt).run();
      } catch { return bad('A user with this email already exists'); }
      await log(env, null, 'user added', `${b.email} (${b.role})`);
      return json({ ok: true });
    }
    const target = id && await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (!target) return bad('User not found', 404);
    const masters = (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE role = 'master' AND active = 1").first()).n;
    const lastMaster = target.role === 'master' && target.active && masters <= 1;
    if (m === 'PUT') {
      const b = await body(request);
      if (lastMaster && (b.role === 'staff' || b.active === 0)) return bad('Keep at least one active master admin');
      if (b.name) await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(String(b.name).trim(), id).run();
      if (b.role) await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role === 'master' ? 'master' : 'staff', id).run();
      if (b.active === 0 || b.active === 1) {
        await env.DB.prepare('UPDATE users SET active = ? WHERE id = ?').bind(b.active, id).run();
        if (!b.active) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
      }
      if (b.password) {
        const prob = passwordProblem(b.password); if (prob) return bad(prob);
        const { hash, salt } = await hashPassword(b.password);
        await env.DB.batch([env.DB.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').bind(hash, salt, id), env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id)]);
      }
      return json({ ok: true });
    }
    if (m === 'DELETE') {
      if (lastMaster || target.id === user.id) return bad(target.id === user.id ? 'You cannot delete your own account' : 'Keep at least one active master admin');
      await env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id), env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id)]);
      await log(env, null, 'user deleted', target.email);
      return json({ ok: true });
    }
  }

  // ---- API keys (master admin). Values are never sent back in full.
  if (res === 'keys') {
    const { results } = await env.DB.prepare('SELECT key, value, updated_by, updated_at FROM secrets').all();
    const saved = Object.fromEntries(results.map((r) => [r.key, r]));
    if (m === 'GET') {
      const known = new Set(KEY_CATALOG.flatMap((g) => g.keys.map((k) => k[0])));
      const view = (k, label, secret) => ({ key: k, label, secret: !!secret, saved: !!saved[k], preview: saved[k] ? (secret ? mask(saved[k].value) : saved[k].value) : '',
        fromCloudflare: !!(rawEnv && rawEnv[k] && typeof rawEnv[k] === 'string'), updated_by: saved[k]?.updated_by || '', updated_at: saved[k]?.updated_at || '' });
      return json({
        groups: KEY_CATALOG.map((g) => ({ group: g.group, keys: g.keys.map(([k, l, sec]) => view(k, l, sec)) })),
        custom: results.filter((r) => !known.has(r.key)).map((r) => view(r.key, r.key, true)),
      });
    }
    if (m === 'PUT') {
      const b = await body(request); // { KEY: 'value' | '' (delete) }
      const stmts = [];
      for (const [k, v] of Object.entries(b || {})) {
        if (!KEY_NAME.test(k)) return bad(`"${k}" is not a valid key name (use CAPITALS, digits and _)`);
        if (v === null || v === '') stmts.push(env.DB.prepare('DELETE FROM secrets WHERE key = ?').bind(k));
        else stmts.push(env.DB.prepare("INSERT INTO secrets (key, value, updated_by, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at")
          .bind(k, String(v).trim(), user.email));
      }
      if (stmts.length) await env.DB.batch(stmts);
      await log(env, null, 'API keys updated', Object.keys(b || {}).join(', '));
      return json({ ok: true });
    }
  }

  if (res === 'integrations' && m === 'GET') {
    return json({
      graph: graphEnabled(env), mailFrom: env.GRAPH_MAIL_FROM || null, notifyEmailsEnv: env.NOTIFY_EMAILS || null,
      drive: env.GRAPH_DRIVE_ID ? 'SharePoint library' : graphEnabled(env) ? `OneDrive of ${env.GRAPH_MAIL_FROM}` : null,
      teamsWebhook: !!env.TEAMS_WEBHOOK_URL, flowWebhook: !!env.FLOW_WEBHOOK_URL, gotenberg: !!env.GOTENBERG_URL,
      pdf: graphEnabled(env) ? 'Microsoft 365 (Word rendering)' : env.GOTENBERG_URL ? 'Gotenberg (LibreOffice)' : null,
      ai: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'].filter((k) => env[k]).map((k) => k.split('_')[0][0] + k.split('_')[0].slice(1).toLowerCase()),
      user,
    });
  }
  if (res === 'settings') {
    if (m === 'GET') return json(await getSettings(env));
    if (m === 'PUT') { await saveSettings(env, await body(request)); return json(await getSettings(env)); }
  }
  if (res === 'dashboard' && m === 'GET') {
    const today = new Date().toISOString().slice(0, 10);
    const in30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const [todayCount, total, llndCount, pending, upcoming, recent, activity] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) n FROM students WHERE orientation_date = ?').bind(today).first(),
      env.DB.prepare('SELECT COUNT(*) n FROM students').first(),
      env.DB.prepare("SELECT COUNT(*) n FROM submissions WHERE kind = 'llnd'").first(),
      env.DB.prepare("SELECT s.id sub_id, s.created_at, st.id, st.first_name, st.last_name, st.course_code, st.course_name, st.student_number FROM submissions s JOIN students st ON st.id = s.student_id WHERE s.kind = 'ptr' AND s.handover_at IS NULL ORDER BY s.created_at DESC LIMIT 50").all(),
      env.DB.prepare('SELECT k.*, st.first_name, st.last_name FROM key_dates k JOIN students st ON st.id = k.student_id WHERE k.done = 0 AND k.date BETWEEN ? AND ? ORDER BY k.date LIMIT 50').bind(today, in30).all(),
      env.DB.prepare('SELECT id, first_name, last_name, course_code, course_name, orientation_date, progress, created_at FROM students ORDER BY created_at DESC LIMIT 12').all(),
      env.DB.prepare('SELECT a.*, st.first_name, st.last_name FROM activity a LEFT JOIN students st ON st.id = a.student_id ORDER BY a.id DESC LIMIT 15').all(),
    ]);
    const s = await getSettings(env);
    return json({
      today: todayCount.n, total: total.n, llnd: llndCount.n,
      pendingHandover: pending.results.map((r) => ({ ...r, handover: handoverInfo(s, r) })),
      upcoming: upcoming.results, recent: recent.results.map((r) => ({ ...r, progress: parse(r.progress, {}) })), activity: activity.results,
    });
  }

  // ---- students
  if (res === 'students') {
    if (!id) {
      if (m === 'GET') {
        const where = [], binds = [];
        if (q.get('q')) { where.push("(first_name || ' ' || last_name LIKE ? OR email LIKE ? OR student_number LIKE ? OR phone LIKE ?)"); const v = `%${q.get('q')}%`; binds.push(v, v, v, v); }
        if (q.get('course')) { where.push('course_code = ?'); binds.push(q.get('course')); }
        if (q.get('from')) { where.push('orientation_date >= ?'); binds.push(q.get('from')); }
        if (q.get('to')) { where.push('orientation_date <= ?'); binds.push(q.get('to')); }
        if (q.get('status')) { where.push('status = ?'); binds.push(q.get('status')); }
        const { results } = await env.DB.prepare(`SELECT * FROM students ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT 1000`).bind(...binds).all();
        return json(results.map((r) => ({ ...r, progress: parse(r.progress, {}) })));
      }
      if (m === 'POST') {
        const b = await body(request);
        if (!b.first_name || !b.last_name) return bad('First and last name are required');
        const extra = b.generate_code ? { access_code: newCode(), code_created_at: now(), code_expires: codeExpiry(b.code_days) } : {};
        const nid = await insertRow(env, 'students', { ...b, ...extra }, STUDENT_FIELDS.concat(Object.keys(extra)));
        await log(env, nid, 'student added by staff', extra.access_code ? 'access code created' : '');
        return json({ id: nid, access_code: fmtCode(extra.access_code) });
      }
    }
    const student = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(id).first();
    if (!student) return bad('Student not found', 404);
    if (sub === 'code') {
      if (m === 'POST') {
        const b = await body(request);
        for (let i = 0; i < 5; i++) {
          const code = newCode();
          try {
            await env.DB.prepare("UPDATE students SET access_code = ?, code_created_at = datetime('now'), code_expires = ?, code_last_used = NULL WHERE id = ?").bind(code, codeExpiry(b.days), id).run();
            await log(env, id, student.access_code ? 'access code regenerated' : 'access code created', `by ${user.email}`);
            return json({ access_code: fmtCode(code), code_expires: codeExpiry(b.days) });
          } catch { /* code collision: try another */ }
        }
        return bad('Could not create a code, please try again', 500);
      }
      if (m === 'DELETE') {
        await env.DB.prepare('UPDATE students SET access_code = NULL, code_expires = NULL WHERE id = ?').bind(id).run();
        await log(env, id, 'access code revoked', `by ${user.email}`);
        return json({ ok: true });
      }
    }
    if (!sub) {
      if (m === 'GET') {
        const [subs, plans, dates, act] = await Promise.all([
          env.DB.prepare("SELECT id, kind, form_code, status, notify, file_url, handover_at, created_at, updated_at, CASE WHEN kind = 'ptr' THEN data END AS data FROM submissions WHERE student_id = ? ORDER BY created_at").bind(id).all(),
          env.DB.prepare('SELECT * FROM payment_plans WHERE student_id = ? ORDER BY created_at DESC').bind(id).all(),
          env.DB.prepare('SELECT * FROM key_dates WHERE student_id = ? ORDER BY date').bind(id).all(),
          env.DB.prepare('SELECT * FROM activity WHERE student_id = ? ORDER BY id DESC LIMIT 50').bind(id).all(),
        ]);
        const timetable = student.timetable_id ? await env.DB.prepare('SELECT * FROM timetables WHERE id = ?').bind(student.timetable_id).first() : null;
        const s = await getSettings(env);
        return json({
          ...student, progress: parse(student.progress, {}),
          submissions: subs.results.map((r) => ({ ...r, notify: parse(r.notify, {}) })),
          plans: plans.results.map((r) => ({ ...r, schedule: parse(r.schedule, []) })),
          keyDates: dates.results, activity: act.results,
          timetable: timetable && { ...timetable, sessions: parse(timetable.sessions, []), breaks: parse(timetable.breaks, []) },
          handover: handoverInfo(s, student),
        });
      }
      if (m === 'PUT') { await updateRow(env, 'students', id, await body(request), STUDENT_FIELDS); await log(env, id, 'details updated'); return json({ ok: true }); }
      if (m === 'DELETE') {
        await env.DB.batch(['submissions', 'uploads', 'payment_plans', 'key_dates'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE student_id = ?`).bind(id))
          .concat(env.DB.prepare('DELETE FROM students WHERE id = ?').bind(id)));
        return json({ ok: true });
      }
    }
    if (sub === 'plans') {
      const allowed = ['student_id', 'title', 'total', 'deposit', 'frequency', 'count', 'start_date', 'schedule', 'request_notes', 'status'];
      if (m === 'POST' && !subId) { const pid = await insertRow(env, 'payment_plans', { ...(await body(request)), student_id: id }, allowed); await log(env, id, 'payment plan saved'); return json({ id: pid }); }
      if (m === 'PUT' && subId) { await updateRow(env, 'payment_plans', subId, await body(request), allowed.slice(1)); return json({ ok: true }); }
      if (m === 'DELETE' && subId) { await env.DB.prepare('DELETE FROM payment_plans WHERE id = ? AND student_id = ?').bind(subId, id).run(); return json({ ok: true }); }
    }
    if (sub === 'dates') {
      const allowed = ['student_id', 'title', 'date', 'category', 'notes', 'done'];
      if (m === 'POST' && !subId) {
        const b = await body(request);
        if (!b.title || !b.date) return bad('Title and date are required');
        const did = await insertRow(env, 'key_dates', { ...b, student_id: id }, allowed); await log(env, id, 'key date added', `${b.title} ${b.date}`); return json({ id: did });
      }
      if (m === 'PUT' && subId) { await updateRow(env, 'key_dates', subId, await body(request), allowed.slice(1)); return json({ ok: true }); }
      if (m === 'DELETE' && subId) { await env.DB.prepare('DELETE FROM key_dates WHERE id = ? AND student_id = ?').bind(subId, id).run(); return json({ ok: true }); }
    }
    if (sub === 'timetable.ics' && m === 'GET') {
      if (!student.timetable_id) return bad('No timetable linked to this student', 404);
      const tt = await env.DB.prepare('SELECT * FROM timetables WHERE id = ?').bind(student.timetable_id).first();
      const ics = buildIcs(student, tt);
      return download(new TextEncoder().encode(ics), `${fullName(student)} - Timetable.ics`, 'text/calendar');
    }
  }

  // ---- submissions
  if (res === 'submissions' && id) {
    const s = await env.DB.prepare('SELECT * FROM submissions WHERE id = ?').bind(id).first();
    if (!s) return bad('Submission not found', 404);
    const student = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(s.student_id).first();
    if (!sub && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT id, question_id, filename, mime, size FROM uploads WHERE submission_id = ?').bind(id).all();
      return json({ ...s, data: parse(s.data, {}), marking: parse(s.marking, {}), outcomes: parse(s.outcomes, {}), notify: parse(s.notify, {}), uploads: results, student });
    }
    if (sub === 'marking' && m === 'PUT') {
      const b = await body(request);
      await env.DB.prepare("UPDATE submissions SET marking = ?, outcomes = ?, status = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(JSON.stringify(b.marking || {}), JSON.stringify(b.outcomes || {}), b.status || 'marked', id).run();
      await log(env, s.student_id, s.kind === 'ptr' ? 'PTR office section saved' : 'LLND marking saved', s.form_code || '');
      if (b.resend) waitUntil(deliver(env, origin, id).catch(() => {}));
      return json({ ok: true });
    }
    if (sub === 'fill' && m === 'GET') {
      const fd = await fillData(env, origin, s, student);
      if (!fd) return bad('This submission has no document template', 404);
      return json(fd);
    }
    if (sub === 'docx' && m === 'GET') {
      const doc = await buildDocx(env, origin, s, student);
      if (!doc) return bad('This submission has no document template', 404);
      return download(doc.bytes, doc.filename, DOCX);
    }
    if (sub === 'pdf' && m === 'GET') {
      const doc = await buildDocx(env, origin, s, student);
      if (!doc) return bad('This submission has no document template', 404);
      const pdf = await makePdf(env, s, student, doc);
      if (!pdf) return json({ error: 'pdf-not-configured', fallback: `/staff.html#/print/${id}` }, 501);
      return download(pdf, doc.filename.replace(/\.docx$/, '.pdf'), 'application/pdf');
    }
    if (sub === 'resend' && m === 'POST') return json(await deliver(env, origin, id));
    if (sub === 'handover' && m === 'POST') {
      await env.DB.prepare("UPDATE submissions SET handover_at = datetime('now') WHERE id = ?").bind(id).run();
      await log(env, s.student_id, 'LMS handover message typed');
      return json({ ok: true });
    }
  }
  if (res === 'uploads' && id && m === 'GET') {
    const u = await env.DB.prepare('SELECT * FROM uploads WHERE id = ?').bind(id).first();
    if (!u) return bad('Not found', 404);
    return download(new Uint8Array(u.data), u.filename, u.mime);
  }

  // ---- timetables
  if (res === 'timetables') {
    const allowed = ['name', 'course_code', 'location', 'start_date', 'end_date', 'sessions', 'breaks', 'notes'];
    if (!id && m === 'GET') {
      const { results } = await env.DB.prepare('SELECT t.*, (SELECT COUNT(*) FROM students s WHERE s.timetable_id = t.id) students FROM timetables t ORDER BY start_date DESC').all();
      return json(results.map((r) => ({ ...r, sessions: parse(r.sessions, []), breaks: parse(r.breaks, []) })));
    }
    if (!id && m === 'POST') { const b = await body(request); if (!b.name) return bad('Name is required'); return json({ id: await insertRow(env, 'timetables', b, allowed) }); }
    if (id && m === 'PUT') { await updateRow(env, 'timetables', id, await body(request), allowed); return json({ ok: true }); }
    if (id && m === 'DELETE') { await env.DB.prepare('DELETE FROM timetables WHERE id = ?').bind(id).run(); return json({ ok: true }); }
  }

  // ---- key dates (all students)
  if (res === 'dates' && m === 'GET') {
    const from = q.get('from') || '0000', to = q.get('to') || '9999';
    const { results } = await env.DB.prepare('SELECT k.*, st.first_name, st.last_name, st.course_code FROM key_dates k JOIN students st ON st.id = k.student_id WHERE k.date BETWEEN ? AND ? ORDER BY k.date').bind(from, to).all();
    return json(results);
  }

  // ---- reports (CSV)
  if (res === 'reports' && id && m === 'GET') {
    const from = q.get('from') || '0000-00-00', to = q.get('to') || '9999-12-31';
    const course = q.get('course');
    const cf = course ? ' AND st.course_code = ?' : '';
    const binds = course ? [from, to, course] : [from, to];
    let rows, cols, name;
    if (id === 'students') {
      ({ results: rows } = await env.DB.prepare(`SELECT st.*, (SELECT title FROM payment_plans p WHERE p.student_id = st.id ORDER BY created_at DESC LIMIT 1) plan FROM students st WHERE st.orientation_date BETWEEN ? AND ?${cf} ORDER BY st.orientation_date`).bind(...binds).all());
      const pr = (r, k) => parse(r.progress, {})[k] ? 'Yes' : 'No';
      cols = [['first_name', 'First name'], ['last_name', 'Last name'], ['student_number', 'Student ID'], ['email', 'Email'], ['phone', 'Phone'], ['dob', 'Date of birth'], ['usi', 'USI'], ['nationality', 'Nationality'], ['course_code', 'Course code'], ['course_name', 'Course'], ['orientation_date', 'Orientation date'], ['enrol_start', 'Enrolment start'], ['enrol_end', 'Enrolment end'], ['status', 'Status']]
        .map(([key, label]) => ({ key, label }))
        .concat([{ label: 'PTR done', get: (r) => pr(r, 'ptr') }, { label: 'LLND done', get: (r) => pr(r, 'llnd') }, { label: 'Declaration signed', get: (r) => pr(r, 'declaration') }, { label: 'Videos watched', get: (r) => Object.keys(parse(r.progress, {})).filter((k) => k.startsWith('video')).length }, { key: 'plan', label: 'Payment plan' }, { key: 'notes', label: 'Notes' }]);
      name = 'students';
    } else if (id === 'submissions') {
      ({ results: rows } = await env.DB.prepare(`SELECT s.*, st.first_name, st.last_name, st.student_number, st.course_code FROM submissions s JOIN students st ON st.id = s.student_id WHERE substr(s.created_at,1,10) BETWEEN ? AND ?${cf} ORDER BY s.created_at`).bind(...binds).all());
      cols = [{ key: 'created_at', label: 'Submitted' }, { key: 'first_name', label: 'First name' }, { key: 'last_name', label: 'Last name' }, { key: 'student_number', label: 'Student ID' }, { key: 'course_code', label: 'Course' }, { key: 'kind', label: 'Type' }, { key: 'form_code', label: 'Form' }, { key: 'status', label: 'Status' },
        ...['learning', 'reading', 'writing', 'numeracy', 'oral_communication', 'digital_literacy'].map((k) => ({ label: `${k.replace('_', ' ')} level`, get: (r) => parse(r.marking, {})[`${k}_level`] || '' })),
        { label: 'Delivered', get: (r) => Object.entries(parse(r.notify, {})).filter(([k]) => ['email', 'teams', 'flow'].includes(k)).map(([k, v]) => `${k}: ${v}`).join('; ') }, { key: 'handover_at', label: 'LMS handover typed' }, { key: 'file_url', label: 'Document link' }];
      name = 'submissions';
    } else if (id === 'payments') {
      ({ results: rows } = await env.DB.prepare(`SELECT p.*, st.first_name, st.last_name, st.student_number, st.course_code FROM payment_plans p JOIN students st ON st.id = p.student_id WHERE substr(p.created_at,1,10) BETWEEN ? AND ?${cf} ORDER BY p.created_at`).bind(...binds).all());
      const flat = [];
      for (const r of rows) for (const i of parse(r.schedule, [])) flat.push({ ...r, n: i.n, due: i.due, amount: i.amount, paid: i.paid ? 'Yes' : 'No' });
      rows = flat;
      cols = ['first_name:First name', 'last_name:Last name', 'student_number:Student ID', 'course_code:Course', 'title:Plan', 'total:Total fee', 'deposit:Deposit', 'frequency:Frequency', 'n:Instalment', 'due:Due date', 'amount:Amount', 'paid:Paid', 'status:Plan status'].map((s) => { const [key, label] = s.split(':'); return { key, label }; });
      name = 'payment-plans';
    } else if (id === 'dates') {
      ({ results: rows } = await env.DB.prepare(`SELECT k.*, st.first_name, st.last_name, st.student_number, st.course_code FROM key_dates k JOIN students st ON st.id = k.student_id WHERE k.date BETWEEN ? AND ?${cf} ORDER BY k.date`).bind(...binds).all());
      cols = ['date:Date', 'title:Key date', 'category:Category', 'first_name:First name', 'last_name:Last name', 'student_number:Student ID', 'course_code:Course', 'notes:Notes'].map((s) => { const [key, label] = s.split(':'); return { key, label }; }).concat({ label: 'Done', get: (r) => (r.done ? 'Yes' : 'No') });
      name = 'key-dates';
    } else if (id === 'ptr') {
      ({ results: rows } = await env.DB.prepare(`SELECT s.*, st.first_name, st.last_name, st.student_number, st.course_code FROM submissions s JOIN students st ON st.id = s.student_id WHERE s.kind = 'ptr' AND substr(s.created_at,1,10) BETWEEN ? AND ?${cf} ORDER BY s.created_at`).bind(...binds).all());
      const keys = [...new Set(rows.flatMap((r) => Object.keys(parse(r.data, {}).answers || {})))];
      cols = [{ key: 'created_at', label: 'Submitted' }, { key: 'first_name', label: 'First name' }, { key: 'last_name', label: 'Last name' }, { key: 'student_number', label: 'Student ID' }, { key: 'course_code', label: 'Course' }]
        .concat(keys.map((k) => ({ label: k, get: (r) => { const v = (parse(r.data, {}).answers || {})[k]; return Array.isArray(v) ? v.join('; ') : v; } })));
      name = 'ptr';
    } else return bad('Unknown report', 404);
    return download(new TextEncoder().encode('﻿' + csv(rows, cols)), `${name}-${from.slice(0, 10)}-to-${to.slice(0, 10)}.csv`.replace(/0000-00-00|9999-12-31/g, 'all'), 'text/csv; charset=utf-8');
  }
  return bad('Not found', 404);
}

// ---------------------------------------------------------------- timetable -> calendar
function buildIcs(student, tt) {
  const sessions = parse(tt.sessions, []);
  const breaks = parse(tt.breaks, []);
  const start = new Date((student.enrol_start || tt.start_date) + 'T00:00:00Z');
  const end = new Date((student.enrol_end || tt.end_date) + 'T00:00:00Z');
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Orientation Portal//Timetable//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${fullName(student)} timetable`];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const icsEsc = (s) => String(s || '').replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
  let n = 0;
  if (isNaN(start) || isNaN(end)) return lines.concat('END:VCALENDAR').join('\r\n');
  for (let d = new Date(start); d <= end && n < 2000; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10);
    if (breaks.some((b) => b.from && b.to && iso >= b.from && iso <= b.to)) continue;
    for (const s of sessions) {
      if (s.day !== days[d.getUTCDay()]) continue;
      const ds = iso.replace(/-/g, '');
      lines.push('BEGIN:VEVENT', `UID:${tt.id}-${ds}-${n++}@orientation-portal`, `DTSTAMP:${stamp}`,
        `DTSTART:${ds}T${(s.start || '09:00').replace(':', '')}00`, `DTEND:${ds}T${(s.end || '17:00').replace(':', '')}00`,
        `SUMMARY:${icsEsc(s.unit || tt.name)}`, `LOCATION:${icsEsc([s.room, tt.location].filter(Boolean).join(', '))}`,
        `DESCRIPTION:${icsEsc([s.trainer && `Trainer: ${s.trainer}`, s.mode && `Mode: ${s.mode}`].filter(Boolean).join('\n'))}`, 'END:VEVENT');
    }
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
