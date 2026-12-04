// Orientation portal API (Cloudflare Pages Functions + D1).
//   /api/public/*  used by the student orientation flow
//   /api/staff/*   used by the staff dashboard (protect with Cloudflare Access if you want a login later)
import { fillDocx, answerStrings } from '../_lib/docx.js';
import { graphEnabled, uploadFile, convertToPdf, sendMail } from '../_lib/graph.js';
import { postTeamsCard, postFlow } from '../_lib/notify.js';
import { DEFAULT_SETTINGS } from '../_lib/defaults.js';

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

/** Build the filled .docx for a submission. Returns { bytes, filename } or null for kinds without a template. */
async function buildDocx(env, origin, sub, student) {
  const data = parse(sub.data, {});
  const fields = {
    name: fullName(student), date: fmtDate(data.date || sub.created_at), course: data.course || `${student.course_code || ''} ${student.course_name || ''}`.trim(),
    student_number: student.student_number || '', ...(data.fields || {}),
  };
  const signaturePng = dataUrlBytes(sub.signature);
  const base = `${fullName(student)} - ${sub.kind === 'llnd' ? `LLND ${sub.form_code}` : 'Declaration'} - ${fields.date.replace(/\//g, '-')}`;
  if (sub.kind === 'llnd') {
    const forms = await loadForms(env, origin);
    const form = forms.find((f) => f.code === sub.form_code);
    if (!form) throw new Error(`Unknown LLND form ${sub.form_code}`);
    const tpl = await asset(env, origin, `/llnd/templates/${form.template}`);
    const marking = parse(sub.marking, {});
    const blob = await fillDocx(tpl, {
      fields, answers: answerStrings(form, data.answers || {}),
      marking: { ...marking, assessor_date: fmtDate(marking.assessor_date) },
      outcomes: parse(sub.outcomes, {}), signaturePng,
    });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), filename: `${base}.docx` };
  }
  if (sub.kind === 'declaration') {
    const tpl = await asset(env, origin, '/declaration/template.docx');
    const blob = await fillDocx(tpl, { fields, signaturePng });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), filename: `${base}.docx` };
  }
  return null;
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

// Creates the tables on first use, so no manual database step is needed after deploying.
let schemaReady = false;
async function ensureSchema(env, origin) {
  if (schemaReady) return;
  const ok = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='activity'").first();
  if (!ok) {
    const sql = await (await env.ASSETS.fetch(new URL('/schema.sql', origin))).text();
    const stmts = sql.split(';').map((x) => x.replace(/--.*$/gm, '').trim()).filter(Boolean);
    await env.DB.batch(stmts.map((x) => env.DB.prepare(x)));
  }
  schemaReady = true;
}

// ---------------------------------------------------------------- router
export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const origin = url.origin;
  const parts = (params.path || []).map(decodeURIComponent);
  const m = request.method;
  const [area, ...rest] = parts;
  if (!env.DB) return bad('D1 database binding "DB" is not configured. See README.', 500);
  try {
    await ensureSchema(env, origin);
    if (area === 'public') return await publicApi(context, rest, m, origin);
    if (area === 'staff') return await staffApi(context, rest, m, origin, url);
    return bad('Not found', 404);
  } catch (e) {
    if (/no such table/i.test(e.message)) return bad('Database tables are missing. Run schema.sql (see README).', 500);
    return bad(e.message || String(e), 500);
  }
}

async function publicApi({ request, env, waitUntil }, p, m, origin) {
  const s = await getSettings(env);
  if (p[0] === 'config' && m === 'GET') {
    return json({ orgName: s.orgName, logoUrl: s.logoUrl, welcome: s.welcome, ptr: s.ptr, videos: s.videos, listeningAudio: s.listeningAudio, courses: s.courses, steps: s.steps });
  }
  if (p[0] === 'students' && p.length === 1 && m === 'POST') {
    const b = await body(request);
    if (!b.first_name || !b.last_name) return bad('First and last name are required');
    const id = await insertRow(env, 'students', { ...b, orientation_date: b.orientation_date || new Date().toISOString().slice(0, 10), progress: { started: now() } }, STUDENT_FIELDS.concat('progress'));
    await log(env, id, 'orientation started', `${b.first_name} ${b.last_name} - ${b.course_code || ''}`);
    return json({ id });
  }
  const sid = p[1];
  if (p[0] !== 'students' || !sid) return bad('Not found', 404);
  const student = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(sid).first();
  if (!student) return bad('Student not found', 404);
  const progress = parse(student.progress, {});
  const setProgress = async (k, v) => { progress[k] = v; await env.DB.prepare("UPDATE students SET progress = ?, updated_at = datetime('now') WHERE id = ?").bind(JSON.stringify(progress), sid).run(); };

  if (p.length === 2 && m === 'GET') {
    return json({ id: sid, first_name: student.first_name, last_name: student.last_name, course_code: student.course_code, course_name: student.course_name, progress });
  }
  if (p[2] === 'progress' && m === 'POST') {
    const b = await body(request);
    if (b.key && /^[\w.-]{1,40}$/.test(b.key)) await setProgress(b.key, b.value ?? now());
    return json({ ok: true, progress });
  }
  if (p[2] === 'ptr' && m === 'POST') {
    const b = await body(request);
    const id = await insertRow(env, 'submissions', { student_id: sid, kind: 'ptr', data: { answers: b.answers || {}, mode: s.ptr?.mode, date: new Date().toISOString().slice(0, 10) } }, ['student_id', 'kind', 'data']);
    await setProgress('ptr', now());
    await log(env, sid, 'PTR submitted');
    waitUntil(deliver(env, origin, id).catch(() => {}));
    return json({ id, handover: handoverInfo(s, student) });
  }
  if (p[2] === 'declaration' && m === 'POST') {
    const b = await body(request);
    if (!b.accepted || !b.signature) return bad('Please tick the acknowledgement and sign');
    const id = await insertRow(env, 'submissions', { student_id: sid, kind: 'declaration', data: { accepted: true, date: new Date().toISOString().slice(0, 10) }, signature: b.signature }, ['student_id', 'kind', 'data', 'signature']);
    await setProgress('declaration', now());
    await log(env, sid, 'Declaration signed');
    waitUntil(deliver(env, origin, id).catch(() => {}));
    return json({ id });
  }
  if (p[2] === 'llnd' && m === 'POST') {
    const b = await body(request);
    const forms = await loadForms(env, origin);
    const form = forms.find((f) => f.code === b.code);
    if (!form) return bad('Unknown LLND form');
    const id = uid();
    const stmts = [];
    const answers = { ...(b.answers || {}) };
    for (const u of b.uploads || []) {
      const bytes = dataUrlBytes(u.dataUrl);
      if (!bytes) continue;
      if (bytes.length > MAX_UPLOAD) return bad(`File "${u.name}" is too large (max 1.8 MB)`);
      stmts.push(env.DB.prepare('INSERT INTO uploads (id, submission_id, student_id, question_id, filename, mime, size, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(uid(), id, sid, u.questionId, String(u.name).slice(0, 120), u.type || 'application/octet-stream', bytes.length, bytes));
    }
    stmts.unshift(env.DB.prepare('INSERT INTO submissions (id, student_id, kind, form_code, data, signature) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, sid, 'llnd', form.code, JSON.stringify({ answers, date: b.date || new Date().toISOString().slice(0, 10), course: form.title }), b.signature || null));
    await env.DB.batch(stmts);
    await setProgress('llnd', now());
    await log(env, sid, 'LLND submitted', form.code);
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

async function staffApi({ request, env, waitUntil }, p, m, origin, url) {
  const q = url.searchParams;
  const [res, id, sub, subId] = p;

  if (res === 'integrations' && m === 'GET') {
    return json({
      graph: graphEnabled(env), mailFrom: env.GRAPH_MAIL_FROM || null, notifyEmailsEnv: env.NOTIFY_EMAILS || null,
      drive: env.GRAPH_DRIVE_ID ? 'SharePoint library' : graphEnabled(env) ? `OneDrive of ${env.GRAPH_MAIL_FROM}` : null,
      teamsWebhook: !!env.TEAMS_WEBHOOK_URL, flowWebhook: !!env.FLOW_WEBHOOK_URL, gotenberg: !!env.GOTENBERG_URL,
      pdf: graphEnabled(env) ? 'Microsoft 365 (Word rendering)' : env.GOTENBERG_URL ? 'Gotenberg (LibreOffice)' : null,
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
        const nid = await insertRow(env, 'students', b, STUDENT_FIELDS);
        await log(env, nid, 'student added by staff');
        return json({ id: nid });
      }
    }
    const student = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(id).first();
    if (!student) return bad('Student not found', 404);
    if (!sub) {
      if (m === 'GET') {
        const [subs, plans, dates, act] = await Promise.all([
          env.DB.prepare('SELECT id, kind, form_code, status, notify, file_url, handover_at, created_at, updated_at FROM submissions WHERE student_id = ? ORDER BY created_at').bind(id).all(),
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
      await log(env, s.student_id, 'LLND marking saved', s.form_code);
      if (b.resend) waitUntil(deliver(env, origin, id).catch(() => {}));
      return json({ ok: true });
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
