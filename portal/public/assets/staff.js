// Staff dashboard: students, documents, LLND marking, LMS handover, timetables, payment plans, key dates, reports, settings.
import { $, $$, esc, api, toast, today, fmtDate, fmtDateTime, money, renderLines, openHandover, teamsHandoverLink } from './common.js';
import { fillPdf } from './pdf-fill.js';

const app = $('#app');
let settings = null, forms = null, integrations = null, me = null;
const isMaster = () => me?.role === 'master';

async function boot() {
  const auth = await fetch('/api/auth/me').then((r) => r.json()).catch(() => ({}));
  if (!auth.user) return loginView(auth.setup);
  me = auth.user;
  $('#me').innerHTML = `<span class="me-chip" title="${esc(me.email)}">${esc(me.name)} <span class="badge ${isMaster() ? 'ok' : ''}">${isMaster() ? 'Master admin' : 'Staff'}</span></span><a href="#" id="logout">Log out</a>`;
  $('#logout').onclick = async (e) => { e.preventDefault(); await api('auth/logout', { method: 'POST' }); location.href = '/staff.html'; };
  try {
    [settings, forms, integrations] = await Promise.all([api('staff/settings'), fetch('/llnd/forms.json').then((r) => r.json()), api('staff/integrations')]);
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>Portal not ready</h2><p>${esc(e.message)}</p></div>`;
    return;
  }
  applyBrand();
  window.addEventListener('hashchange', route);
  route();
}
// ------------------------------------------------------------------ login / first-run setup
function loginView(setup) {
  document.body.classList.add('login-page');
  $('#nav').style.display = 'none';
  app.innerHTML = `<div class="login-card card">
    <img src="/assets/img/logo.png" alt="Stanford Institute of Technology" class="login-logo">
    <h2>${setup ? 'Create the master admin account' : 'Staff sign in'}</h2>
    <p class="muted small">${setup ? 'This is the first sign in. The master admin can add staff logins, change settings and add API keys.' : 'Orientation portal staff area'}</p>
    <form id="lf" novalidate>
      ${setup ? '<label class="field"><span>Your name</span><input type="text" name="name" autocomplete="name" required></label>' : ''}
      <label class="field"><span>${setup ? 'Email' : 'Email or name'}</span><input type="${setup ? 'email' : 'text'}" name="email" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
      <label class="field"><span>Password</span><input type="password" name="password" autocomplete="${setup ? 'new-password' : 'current-password'}" required></label>
      ${setup ? '<label class="field"><span>Confirm password</span><input type="password" name="confirm" autocomplete="new-password" required></label><p class="muted small">At least 10 characters, with letters and numbers.</p>' : ''}
      <button class="btn lg" style="width:100%" id="lgo">${setup ? 'Create account and sign in' : 'Sign in'}</button>
    </form>
    ${setup ? '' : '<p class="muted small" style="margin-top:14px">Forgot your password? Ask the master admin to reset it.</p>'}</div>`;
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.target));
    if (setup && b.password !== b.confirm) return toast('The passwords do not match', true);
    $('#lgo').disabled = true;
    try { await api(setup ? 'auth/setup' : 'auth/login', { method: 'POST', body: b }); location.reload(); }
    catch (err) { toast(err.message, true); $('#lgo').disabled = false; }
  };
}

function applyBrand() {
  $('#org').textContent = settings.orgName;
  if (settings.logoUrl) $('#logo').outerHTML = `<img id="logo" src="${esc(settings.logoUrl)}" alt="">`;
  else $('#logo').textContent = (settings.orgName || 'O')[0];
}

function route() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const parts = path.split('/').filter(Boolean);
  const qs = new URLSearchParams(query);
  $$('#nav a[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === (parts[0] === 'student' || parts[0] === 'submission' ? 'students' : parts[0] || '')));
  window.scrollTo(0, 0);
  const views = { media: mediaView, '': dashboard, students: studentsView, student: studentView, submission: submissionView, timetables: timetablesView, dates: datesView, reports: reportsView, settings: settingsView, 'print-timetable': printTimetableView, 'print-plan': printPlanView };
  const fn = views[parts[0] || ''] || dashboard;
  // keep the dashboard and student list up to date while students work in their portal
  clearInterval(window.__live);
  if (['', 'students'].includes(parts[0] || '')) {
    window.__live = setInterval(() => {
      if (document.visibilityState === 'visible' && !document.activeElement?.matches('input, select, textarea') && !$('#app .card h2')?.textContent.includes('Add student')) {
        Promise.resolve(fn(parts.slice(1), qs)).catch(() => {});
      }
    }, 30000);
  }
  app.innerHTML = '<div class="empty"><span class="spinner dark"></span></div>';
  Promise.resolve(fn(parts.slice(1), qs)).catch((e) => { if (e.message === 'login-required') return loginView(false); app.innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="muted">${esc(e.message)}</p></div>`; });
}

const codeBadge = (s) => (s.access_code ? `<span class="badge brand" title="Student portal access code">${s.access_code.slice(0, 4)}-${s.access_code.slice(4)}</span>` : '<span class="badge warn">No code</span>');
const progressBadges = (p = {}) => {
  const items = [['details', 'Details'], ['ptr', 'PTR'], ['llnd', 'LLND'], ['declaration', 'Declaration']];
  const vids = Object.keys(p).filter((k) => /^video\d/.test(k)).length;
  return items.map(([k, l]) => `<span class="badge ${p[k] ? 'ok' : ''}">${p[k] ? '&#10003; ' : ''}${l}</span>`).join(' ') + ` <span class="badge ${vids >= (settings.videos?.length || 2) ? 'ok' : ''}">Videos ${vids}/${settings.videos?.length || 2}</span>`;
};
const kindLabel = (s) => (s.kind === 'llnd' ? `LLND – ${s.form_code}` : s.kind === 'ptr' ? 'Pre-Training Review (PTR)' : 'Attendance & extension declaration');
const courseOptions = (sel) => `<option value="">All courses</option>${settings.courses.map((c) => `<option value="${esc(c.code)}" ${sel === c.code ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}</option>`).join('')}`;

function deliveryBadges(n = {}) {
  const out = [];
  for (const k of ['email', 'teams', 'flow']) if (n[k]) out.push(`<span class="badge ${n[k] === 'sent' ? 'ok' : 'err'}" title="${esc(n[k])}">${k === 'email' ? 'Outlook' : k === 'teams' ? 'Teams' : 'Flow'}: ${n[k] === 'sent' ? 'sent' : 'failed'}</span>`);
  if (n.note) out.push(`<span class="badge warn" title="${esc(n.note)}">Not sent: no integration set up</span>`);
  if (!Object.keys(n).length) out.push('<span class="badge">Sending…</span>');
  return out.join(' ');
}

async function downloadFile(url, fallbackRoute) {
  toast('Preparing download…');
  const res = await fetch(url);
  if (res.status === 501 && fallbackRoute) { location.hash = fallbackRoute; return; }
  if (!res.ok) { let m = `Download failed (${res.status})`; try { m = (await res.json()).error || m; } catch { /* */ } return toast(m, true); }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') || '';
  const name = decodeURIComponent((cd.match(/filename\*=UTF-8''([^;]+)/) || [])[1] || (cd.match(/filename="([^"]+)"/) || [])[1] || 'download');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
// PDF = the original document (pre-rendered page for page) with the answers written on it, built in the browser.
const hasDoc = (x) => { if (x.kind !== 'ptr') return true; const d = typeof x.data === 'string' ? JSON.parse(x.data || '{}') : x.data || {}; return !!d.answers?.full_name; };
let pdfFont = null;
const bytesOf = (dataUrl) => { if (!dataUrl?.startsWith('data:')) return null; const b = atob(dataUrl.split(',')[1]); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
async function downloadPdf(id) {
  toast('Preparing PDF…');
  try {
    const fd = await api(`staff/submissions/${id}/fill`);
    const get = async (u, how) => { const r = await fetch(u); if (!r.ok) throw new Error(`Missing ${u}`); return r[how](); };
    const [template, map, font] = await Promise.all([get(`${fd.pdf}.pdf`, 'arrayBuffer'), get(`${fd.pdf}.json`, 'json'), pdfFont || get('/assets/fonts/Carlito-Regular.ttf', 'arrayBuffer')]);
    pdfFont = font;
    const out = await fillPdf({ template, map, fontBytes: new Uint8Array(font), values: { ...fd, signaturePng: bytesOf(fd.signature) } });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([out], { type: 'application/pdf' })); a.download = `${fd.filename}.pdf`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { toast(e.message || 'Could not build the PDF', true); }
}
document.addEventListener('click', (e) => {
  const p = e.target.closest('[data-pdf]');
  if (p) { e.preventDefault(); downloadPdf(p.dataset.pdf); return; }
  const b = e.target.closest('[data-dl]');
  if (!b) return;
  e.preventDefault();
  downloadFile(b.dataset.dl, b.dataset.fallback);
});

// ------------------------------------------------------------------ dashboard
async function dashboard() {
  const d = await api('staff/dashboard');
  const setupMissing = !integrations.graph && !integrations.teamsWebhook && !integrations.flowWebhook;
  app.innerHTML = `
    <div class="card-head"><h1>Dashboard</h1><a class="btn" href="#/students?new=1">Add student</a></div>
    ${setupMissing ? `<div class="notice warn"><b>Teams and Outlook are not connected yet.</b> Submissions are saved and downloadable, but nothing is sent to the team until you add the Microsoft 365 settings described in the README. <a href="#/settings?tab=integrations">See integration status</a></div>` : ''}
    <div class="grid g3">
      <div class="card stat"><div class="n">${d.today}</div><div class="l">Orientations today</div></div>
      <div class="card stat"><div class="n">${d.total}</div><div class="l">Students in the portal</div></div>
      <div class="card stat"><div class="n">${d.llnd}</div><div class="l">LLND forms submitted</div></div>
    </div>
    <div class="grid g2">
      <div class="card">
        <div class="card-head"><h3>LMS handover to type</h3><span class="badge brand">${d.pendingHandover.length}</span></div>
        <p class="muted small">Students who submitted the PTR. The button opens the LMS handover chat in Teams with the message typed, ready for you to send.</p>
        ${d.pendingHandover.length ? `<ul class="list-plain">${d.pendingHandover.map((r) => `
          <li><div class="space"><a href="#/student/${r.id}"><b>${esc(r.first_name)} ${esc(r.last_name)}</b></a><div class="small muted">${esc(r.course_code || '')} · PTR ${fmtDateTime(r.created_at)}</div></div>
          <button class="btn small teams-btn" data-handover="${r.sub_id}">Type in Teams</button></li>`).join('')}</ul>` : '<div class="empty small">Nothing waiting.</div>'}
      </div>
      <div class="card">
        <div class="card-head"><h3>Key dates in the next 30 days</h3><a href="#/dates" class="small">All key dates</a></div>
        ${d.upcoming.length ? `<ul class="list-plain">${d.upcoming.map((k) => `<li><span class="badge brand">${fmtDate(k.date)}</span><div class="space"><b>${esc(k.title)}</b> <span class="muted small">${esc(k.category || '')}</span><div class="small"><a href="#/student/${k.student_id}">${esc(k.first_name)} ${esc(k.last_name)}</a></div></div></li>`).join('')}</ul>` : '<div class="empty small">No upcoming key dates.</div>'}
      </div>
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-head"><h3>Recent orientations</h3><a href="#/students" class="small">All students</a></div>
        ${d.recent.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Student</th><th>Course</th><th>Progress</th></tr></thead><tbody>${d.recent.map((s) => `<tr class="click" data-href="#/student/${s.id}"><td><b>${esc(s.first_name)} ${esc(s.last_name)}</b><div class="small muted">${fmtDate(s.orientation_date)}</div></td><td>${esc(s.course_code || '')}</td><td>${progressBadges(s.progress)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty small">No students yet. Add a student to create their access code.</div>'}
      </div>
      <div class="card"><h3>Latest activity</h3>
        ${d.activity.length ? `<ul class="list-plain">${d.activity.map((a) => `<li class="small"><span class="muted" style="min-width:130px">${fmtDateTime(a.at)}</span><span>${a.first_name ? `<a href="#/student/${a.student_id}">${esc(a.first_name)} ${esc(a.last_name)}</a>: ` : ''}${esc(a.action)}</span></li>`).join('')}</ul>` : '<div class="empty small">No activity yet.</div>'}
      </div>
    </div>`;
  bindRowLinks();
  const map = Object.fromEntries(d.pendingHandover.map((r) => [r.sub_id, r]));
  $$('[data-handover]').forEach((b) => b.onclick = async () => {
    const r = map[b.dataset.handover];
    await openHandover(r.handover);
    if (confirm('Mark this LMS handover message as typed? (It will leave this list.)')) { await api(`staff/submissions/${b.dataset.handover}/handover`, { method: 'POST' }); route(); }
  });
}
function bindRowLinks() { $$('tr[data-href]').forEach((tr) => tr.onclick = (e) => { if (!e.target.closest('a,button,input,select')) location.hash = tr.dataset.href; }); }

// ------------------------------------------------------------------ students list
async function studentsView(_, qs) {
  const f = { q: qs.get('q') || '', course: qs.get('course') || '', from: qs.get('from') || '', to: qs.get('to') || '' };
  const list = await api(`staff/students?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`);
  app.innerHTML = `
    <div class="card-head"><h1>Students</h1><button class="btn" id="add">Add student</button></div>
    <form class="card" id="filters"><div class="grid g4">
      <label class="field"><span>Search</span><input type="search" name="q" placeholder="Name, email, phone or ID" value="${esc(f.q)}"></label>
      <label class="field"><span>Course</span><select name="course">${courseOptions(f.course)}</select></label>
      <label class="field"><span>Orientation from</span><input type="date" name="from" value="${esc(f.from)}"></label>
      <label class="field"><span>Orientation to</span><input type="date" name="to" value="${esc(f.to)}"></label>
    </div><div class="inline"><button class="btn secondary">Apply filters</button><a href="#/students" class="btn ghost">Clear</a><span class="space"></span>
      <a class="btn secondary" href="/api/staff/reports/students?${new URLSearchParams({ ...(f.from && { from: f.from }), ...(f.to && { to: f.to }), ...(f.course && { course: f.course }) })}">Export CSV</a></div></form>
    <div class="card" style="padding:0">${list.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Student</th><th>Contact</th><th>Course</th><th>Orientation</th><th>Progress</th></tr></thead><tbody>
      ${list.map((s) => `<tr class="click" data-href="#/student/${s.id}"><td><b>${esc(s.first_name)} ${esc(s.last_name)}</b><div class="small muted">${esc(s.student_number || '')}</div></td><td class="small">${esc(s.email || '')}<br>${esc(s.phone || '')}</td><td>${esc(s.course_code || '')}<div class="small muted">${esc(s.course_name || '')}</div></td><td>${fmtDate(s.orientation_date)}<div style="margin-top:4px">${codeBadge(s)}</div></td><td>${progressBadges(s.progress)}</td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">No students match.</div>'}</div>`;
  bindRowLinks();
  $('#filters').onsubmit = (e) => { e.preventDefault(); const p = new URLSearchParams([...new FormData(e.target)].filter(([, v]) => v)); location.hash = `#/students?${p}`; };
  $('#add').onclick = addStudentDialog;
  if (qs.get('new')) addStudentDialog();
}

function addStudentDialog() {
  const box = document.createElement('div');
  box.className = 'card';
  box.innerHTML = `<h2>Add student</h2><p class="muted small">Add the student, then give them the access code so they can open the student portal.</p>${studentFormFields({})}
    <label class="choice selected"><input type="checkbox" id="gcode" checked><span>Create a student portal access code (valid for 30 days)</span></label><div class="row-actions"><button class="btn secondary" id="cx">Cancel</button><button class="btn" id="sv">Save</button></div>`;
  app.prepend(box);
  box.scrollIntoView();
  $('#cx', box).onclick = () => box.remove();
  $('#sv', box).onclick = async () => {
    const data = readStudentForm(box);
    if (!data.first_name || !data.last_name) return toast('First and last name are required', true);
    const { id, access_code: code } = await api('staff/students', { method: 'POST', body: { ...data, generate_code: $('#gcode', box).checked, code_days: 30 } });
    if (code) toast(`Student added. Access code: ${code}`);
    location.hash = `#/student/${id}`;
  };
}
function studentFormFields(s) {
  const f = (name, label, type = 'text') => `<label class="field"><span>${label}</span><input type="${type}" name="${name}" value="${esc(s[name] || '')}"></label>`;
  return `<div class="grid g3">${f('first_name', 'First name')}${f('last_name', 'Last name')}${f('student_number', 'Student ID')}${f('email', 'Email', 'email')}${f('phone', 'Mobile', 'tel')}${f('dob', 'Date of birth', 'date')}${f('usi', 'USI')}${f('nationality', 'Nationality')}${f('orientation_date', 'Orientation date', 'date')}</div>
    <div class="grid g2"><label class="field"><span>Course</span><select name="course_code"><option value="">Select</option>${settings.courses.map((c) => `<option value="${esc(c.code)}" ${s.course_code === c.code ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}</option>`).join('')}</select></label>
    <label class="field"><span>Status</span><select name="status">${['orientation', 'enrolled', 'active', 'deferred', 'withdrawn', 'completed'].map((x) => `<option ${s.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label></div>
    <label class="field"><span>Address</span><input type="text" name="address" value="${esc(s.address || '')}"></label>
    <label class="field"><span>Notes</span><textarea name="notes" style="min-height:70px">${esc(s.notes || '')}</textarea></label>`;
}
function readStudentForm(root) {
  const data = {};
  $$('input[name],select[name],textarea[name]', root).forEach((el) => { data[el.name] = el.value.trim(); });
  const c = settings.courses.find((x) => x.code === data.course_code);
  if (c) data.course_name = c.name;
  return data;
}

// ------------------------------------------------------------------ single student
async function studentView([id], qs) {
  const s = await api(`staff/students/${id}`);
  const tab = qs.get('tab') || 'overview';
  const tabs = [['overview', 'Overview'], ['documents', `Documents (${s.submissions.length})`], ['enrolment', 'Enrolment & timetable'], ['payments', 'Payment plan'], ['dates', `Key dates (${s.keyDates.length})`], ['activity', 'Activity']];
  app.innerHTML = `
    <div class="card-head"><div><a href="#/students" class="small">&larr; Students</a><h1 style="margin:4px 0 0">${esc(s.first_name)} ${esc(s.last_name)}</h1>
      <div class="muted">${esc(s.course_code || 'No course')} ${esc(s.course_name || '')} · Orientation ${fmtDate(s.orientation_date)}</div></div>
      <div>${progressBadges(s.progress)}</div></div>
    <div class="tabs">${tabs.map(([k, l]) => `<a href="#/student/${id}?tab=${k}" class="${tab === k ? 'active' : ''}">${l}</a>`).join('')}</div>
    <div id="tab"></div>`;
  const el = $('#tab');
  ({ overview: tabOverview, documents: tabDocuments, enrolment: tabEnrolment, payments: tabPayments, dates: tabDates, activity: tabActivity })[tab]?.(el, s);
}

const fmtCode = (c) => (c ? `${c.slice(0, 4)}-${c.slice(4)}` : '');
function codeCard(s) {
  const expired = s.code_expires && s.code_expires < new Date().toISOString().replace('T', ' ').slice(0, 19);
  const portal = `${location.origin}/`;
  return `<div class="card code-box"><div class="card-head"><div><h3 style="margin:0">Student portal access code</h3>
      <p class="muted small" style="margin:4px 0 0">Give this code to the student. They open <b>${esc(portal)}</b> and enter it to start their orientation. Everything they submit appears here.</p></div></div>
    ${s.access_code ? `<div class="code-show"><span class="code-big" id="codeval">${esc(fmtCode(s.access_code))}</span>
        <div class="small">${expired ? '<span class="badge err">Expired</span>' : '<span class="badge ok">Active</span>'} Valid until ${esc(fmtDateTime(s.code_expires))}${s.code_last_used ? ` · last used ${esc(fmtDateTime(s.code_last_used))}` : ' · not used yet'}</div></div>
      <div class="inline"><button class="btn small" id="ccopy">Copy code</button><button class="btn small secondary" id="cmsg">Copy message for the student</button>
        <button class="btn small secondary" id="cnew">New code</button><button class="btn small ghost" id="crev">Revoke</button></div>`
    : `<div class="inline"><label class="inline small">Valid for <select id="cdays"><option>7</option><option>14</option><option selected>30</option><option>60</option><option>90</option></select> days</label><button class="btn" id="cnew">Generate access code</button></div>`}
  </div>`;
}
function bindCodeCard(s) {
  const portal = `${location.origin}/`;
  const copy = (t, msg) => navigator.clipboard.writeText(t).then(() => toast(msg)).catch(() => prompt('Copy this:', t));
  $('#ccopy') && ($('#ccopy').onclick = () => copy(fmtCode(s.access_code), 'Code copied'));
  $('#cmsg') && ($('#cmsg').onclick = () => copy(`Hi ${s.first_name}, welcome to ${settings.orgName}! Please complete your orientation online.\n1. Open ${portal}\n2. Enter your access code: ${fmtCode(s.access_code)}\nThe code is valid until ${fmtDateTime(s.code_expires)}.`, 'Message copied. Paste it into an email or SMS.'));
  $('#cnew').onclick = async () => {
    if (s.access_code && !confirm('Create a new code? The old code will stop working.')) return;
    const r = await api(`staff/students/${s.id}/code`, { method: 'POST', body: { days: $('#cdays')?.value || 30 } });
    toast(`Access code ${r.access_code} created`); route();
  };
  $('#crev') && ($('#crev').onclick = async () => { if (!confirm('Revoke this code? The student will not be able to open the portal until you create a new one.')) return; await api(`staff/students/${s.id}/code`, { method: 'DELETE' }); toast('Code revoked'); route(); });
}

function tabOverview(el, s) {
  const ptr = s.submissions.filter((x) => x.kind === 'ptr').at(-1);
  el.innerHTML = `${codeCard(s)}
    ${ptr ? `<div class="card"><div class="card-head"><h3>LMS handover</h3>${ptr.handover_at ? `<span class="badge ok">Typed ${fmtDateTime(ptr.handover_at)}</span>` : '<span class="badge warn">Not typed yet</span>'}</div>
      <div class="notice">${esc(s.handover.message)}</div>
      <div class="inline"><button class="btn teams-btn" id="ho">Type message in LMS handover group</button>${!ptr.handover_at ? '<button class="btn secondary" id="hodone">Mark as typed</button>' : ''}
      ${!teamsHandoverLink(s.handover) ? '<span class="small muted">Set the LMS handover chat in <a href="#/settings?tab=handover">Settings</a> so Teams opens automatically.</span>' : ''}</div></div>` : ''}
    <div class="card"><h3>Student details</h3>${studentFormFields(s)}
      <div class="row-actions"><button class="btn danger" id="del">Delete student</button><span class="space"></span><button class="btn" id="sv">Save details</button></div></div>`;
  bindCodeCard(s);
  $('#sv').onclick = async () => { await api(`staff/students/${s.id}`, { method: 'PUT', body: readStudentForm(el) }); toast('Saved'); route(); };
  $('#del').onclick = async () => { if (!confirm(`Delete ${s.first_name} ${s.last_name} and all their forms, plans and dates? This cannot be undone.`)) return; await api(`staff/students/${s.id}`, { method: 'DELETE' }); location.hash = '#/students'; };
  if (ptr) {
    $('#ho').onclick = () => openHandover(s.handover);
    $('#hodone') && ($('#hodone').onclick = async () => { await api(`staff/submissions/${ptr.id}/handover`, { method: 'POST' }); route(); });
  }
}

function tabDocuments(el, s) {
  el.innerHTML = `<div class="card" style="padding:0">${s.submissions.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Document</th><th>Submitted</th><th>Sent to team</th><th></th></tr></thead><tbody>
    ${s.submissions.map((x) => `<tr><td><a href="#/submission/${x.id}"><b>${esc(kindLabel(x))}</b></a>${x.kind === 'llnd' ? ` <span class="badge ${x.status === 'marked' ? 'ok' : 'warn'}">${x.status === 'marked' ? 'Marked' : 'To mark'}</span>` : ''}${x.file_url ? `<div class="small"><a href="${esc(x.file_url)}" target="_blank">Open in Word (SharePoint)</a></div>` : ''}</td>
      <td>${fmtDateTime(x.created_at)}</td><td>${deliveryBadges(x.notify)}</td>
      <td style="white-space:nowrap">${hasDoc(x) ? `<button class="btn small" data-pdf="${x.id}">PDF</button> <button class="btn small secondary" data-dl="/api/staff/submissions/${x.id}/docx">Word</button>` : ''}
      <a class="btn small secondary" href="#/submission/${x.id}">${x.kind === 'llnd' ? 'View & mark' : 'View'}</a> <button class="btn small ghost" data-resend="${x.id}">Resend</button></td></tr>`).join('')}
  </tbody></table></div>` : '<div class="empty">No forms submitted yet.</div>'}</div>
  <p class="muted small">PDF and Word downloads are generated from the original documents (PTR, LLND, declaration) with the student's answers filled in. "Resend" sends the latest copy to the team again.</p>`;
  $$('[data-resend]').forEach((b) => b.onclick = async () => { b.disabled = true; const r = await api(`staff/submissions/${b.dataset.resend}/resend`, { method: 'POST' }); toast(r.note || `Email: ${r.email || 'not set up'} · Teams: ${r.teams || 'not set up'}`); route(); });
}

// ---- enrolment + timetable
async function tabEnrolment(el, s) {
  const tts = await api('staff/timetables');
  const tt = s.timetable;
  el.innerHTML = `<div class="grid g2">
    <div class="card"><h3>Enrolment</h3>
      <div class="grid g2"><label class="field"><span>Enrolment start</span><input type="date" id="es" value="${esc(s.enrol_start || '')}"></label>
      <label class="field"><span>Enrolment end</span><input type="date" id="ee" value="${esc(s.enrol_end || '')}"></label></div>
      <label class="field"><span>Timetable</span><select id="tt"><option value="">No timetable</option>${tts.map((t) => `<option value="${t.id}" ${s.timetable_id === t.id ? 'selected' : ''}>${esc(t.name)}${t.course_code ? ` (${esc(t.course_code)})` : ''}</option>`).join('')}</select></label>
      <p class="small muted">Timetables are set up under <a href="#/timetables">Timetables</a>. ${tts.filter((t) => t.course_code === s.course_code).length ? '' : `None exist for ${esc(s.course_code || 'this course')} yet.`}</p>
      <div class="row-actions"><button class="btn secondary" id="std">Add standard key dates</button><button class="btn" id="sv">Save enrolment</button></div></div>
    <div class="card"><h3>Student timetable</h3>
      ${tt ? `<dl class="kv"><dt>Timetable</dt><dd>${esc(tt.name)}</dd><dt>Location</dt><dd>${esc(tt.location || '-')}</dd><dt>Dates</dt><dd>${fmtDate(s.enrol_start || tt.start_date)} – ${fmtDate(s.enrol_end || tt.end_date)}</dd></dl>
        <table class="table" style="margin-top:10px"><thead><tr><th>Day</th><th>Time</th><th>Unit / class</th><th>Room</th></tr></thead><tbody>${tt.sessions.map((x) => `<tr><td>${esc(x.day)}</td><td>${esc(x.start)}–${esc(x.end)}</td><td>${esc(x.unit)}${x.trainer ? `<div class="small muted">${esc(x.trainer)}</div>` : ''}</td><td>${esc(x.room || '')}</td></tr>`).join('')}</tbody></table>
        <div class="row-actions"><a class="btn secondary" href="/api/staff/students/${s.id}/timetable.ics">Calendar file (.ics)</a><a class="btn" href="#/print-timetable/${s.id}">Download PDF</a>
        ${s.email ? `<a class="btn ghost" href="mailto:${esc(s.email)}?subject=${encodeURIComponent('Your class timetable')}&body=${encodeURIComponent(`Hi ${s.first_name},\n\nPlease find your class timetable attached.\n\nKind regards`)}">Email student</a>` : ''}</div>`
      : '<div class="empty small">Link a timetable to this student to download it.</div>'}</div></div>`;
  $('#sv').onclick = async () => { await api(`staff/students/${s.id}`, { method: 'PUT', body: { enrol_start: $('#es').value, enrol_end: $('#ee').value, timetable_id: $('#tt').value || null, status: s.status === 'orientation' ? 'enrolled' : s.status } }); toast('Enrolment saved'); route(); };
  $('#std').onclick = async () => {
    const add = [['Orientation', s.orientation_date, 'Orientation'], ['Course start', $('#es').value, 'Course start'], ['Course end', $('#ee').value, 'Course end']].filter((x) => x[1]);
    for (const [title, date, category] of add) if (!s.keyDates.some((k) => k.title === title && k.date === date)) await api(`staff/students/${s.id}/dates`, { method: 'POST', body: { title, date, category } });
    toast(`${add.length} key dates added`); location.hash = `#/student/${s.id}?tab=dates`;
  };
}

// ---- payment plans
function buildSchedule({ total, deposit, frequency, count, start_date, amount }) {
  const remaining = Math.max(0, (Number(total) || 0) - (Number(deposit) || 0));
  let n = Number(count) || 0;
  if (amount && Number(amount) > 0) n = Math.ceil(remaining / Number(amount));
  if (!n || !start_date) return [];
  const base = amount && Number(amount) > 0 ? Number(amount) : Math.floor((remaining / n) * 100) / 100;
  const out = [];
  let d = new Date(`${start_date}T00:00:00`);
  const startDay = d.getDate();
  let sum = 0;
  for (let i = 1; i <= n; i++) {
    const amt = i === n ? Math.round((remaining - sum) * 100) / 100 : base;
    sum += amt;
    out.push({ n: i, due: d.toISOString().slice(0, 10), amount: amt, paid: false });
    if (frequency === 'weekly') d.setDate(d.getDate() + 7);
    else if (frequency === 'fortnightly') d.setDate(d.getDate() + 14);
    else { const m = d.getMonth() + (frequency === 'quarterly' ? 3 : 1); d = new Date(d.getFullYear(), m, 1); d.setDate(Math.min(startDay, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
  }
  return out;
}

function tabPayments(el, s) {
  const plan = { title: `${s.course_code || ''} tuition payment plan`.trim(), total: '', deposit: '', frequency: 'monthly', count: 6, start_date: today(), schedule: [], request_notes: '', status: 'draft' };
  let editing = null;
  const render = () => {
    const p = editing || plan;
    el.innerHTML = `<div class="grid g2" style="align-items:start">
      <div class="card"><h3>${editing?.id ? 'Edit payment plan' : 'New payment plan'}</h3>
        <label class="field"><span>Student's payment request</span><textarea id="rq" placeholder="e.g. Student asked to pay $500 per month starting after their first pay day">${esc(p.request_notes || '')}</textarea></label>
        <label class="field"><span>Plan name</span><input type="text" id="ti" value="${esc(p.title || '')}"></label>
        <div class="grid g2">
          <label class="field"><span>Total fee (AUD)</span><input type="number" step="0.01" id="to" value="${esc(p.total ?? '')}"></label>
          <label class="field"><span>Deposit / paid upfront</span><input type="number" step="0.01" id="de" value="${esc(p.deposit ?? '')}"></label>
          <label class="field"><span>Frequency</span><select id="fr">${['weekly', 'fortnightly', 'monthly', 'quarterly'].map((f) => `<option ${p.frequency === f ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
          <label class="field"><span>First instalment date</span><input type="date" id="sd" value="${esc(p.start_date || '')}"></label>
          <label class="field"><span>Number of instalments</span><input type="number" min="1" id="co" value="${esc(p.count ?? '')}"></label>
          <label class="field"><span>Or fixed amount each time</span><input type="number" step="0.01" id="am" placeholder="optional"></label>
        </div>
        <div class="row-actions" style="justify-content:flex-start"><button class="btn secondary" id="gen">Calculate schedule</button></div>
        <div id="sch"></div>
        <label class="field"><span>Status</span><select id="st">${['draft', 'sent to student', 'agreed', 'completed', 'cancelled'].map((x) => `<option ${p.status === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <div class="row-actions">${editing?.id ? '<button class="btn ghost" id="cancel">New plan instead</button>' : ''}<button class="btn" id="save">Save plan</button></div>
      </div>
      <div class="card"><h3>Saved plans</h3>${s.plans.length ? s.plans.map((x) => `
        <div class="card flat" style="margin-bottom:10px"><div class="card-head" style="margin:0"><div><b>${esc(x.title || 'Payment plan')}</b><div class="small muted">${money(x.total)} total · ${x.schedule.length} × ${esc(x.frequency)} · <span class="badge">${esc(x.status)}</span></div></div>
        <div class="inline"><a class="btn small" href="#/print-plan/${s.id}/${x.id}">PDF</a><button class="btn small secondary" data-edit="${x.id}">Edit</button><button class="btn small danger" data-del="${x.id}">Delete</button></div></div></div>`).join('') : '<div class="empty small">No payment plans yet.</div>'}</div></div>`;
    const sch = $('#sch', el);
    const drawSchedule = () => {
      const rows = p.schedule || [];
      const sum = rows.reduce((a, r) => a + (Number(r.amount) || 0), 0);
      sch.innerHTML = rows.length ? `<table class="table"><thead><tr><th>#</th><th>Due date</th><th>Amount</th><th>Paid</th><th></th></tr></thead><tbody>
        ${rows.map((r, i) => `<tr><td>${r.n}</td><td><input type="date" data-k="due" data-i="${i}" value="${esc(r.due)}"></td><td><input type="number" step="0.01" data-k="amount" data-i="${i}" value="${esc(r.amount)}"></td><td><input type="checkbox" data-k="paid" data-i="${i}" ${r.paid ? 'checked' : ''}></td><td><button class="btn small ghost" data-rm="${i}">&times;</button></td></tr>`).join('')}
        </tbody></table><div class="inline small"><button class="btn small ghost" id="addrow">+ Add instalment</button><span class="space"></span><span>Deposit ${money(p.deposit)} + instalments ${money(sum)} = <b>${money((Number(p.deposit) || 0) + sum)}</b> ${Math.abs((Number(p.deposit) || 0) + sum - (Number(p.total) || 0)) > 0.009 ? `<span class="badge err">Does not match total ${money(p.total)}</span>` : '<span class="badge ok">Matches total</span>'}</span></div>` : '<p class="muted small">Enter the fee and options, then calculate the schedule.</p>';
      $$('[data-k]', sch).forEach((inp) => inp.onchange = () => { const r = p.schedule[inp.dataset.i]; r[inp.dataset.k] = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' ? Number(inp.value) : inp.value; drawSchedule(); });
      $$('[data-rm]', sch).forEach((b) => b.onclick = () => { p.schedule.splice(Number(b.dataset.rm), 1); p.schedule.forEach((r, i) => { r.n = i + 1; }); drawSchedule(); });
      $('#addrow', sch) && ($('#addrow', sch).onclick = () => { const last = p.schedule.at(-1); p.schedule.push({ n: p.schedule.length + 1, due: last?.due || today(), amount: 0, paid: false }); drawSchedule(); });
    };
    const readForm = () => Object.assign(p, { request_notes: $('#rq').value, title: $('#ti').value, total: Number($('#to').value) || 0, deposit: Number($('#de').value) || 0, frequency: $('#fr').value, start_date: $('#sd').value, count: Number($('#co').value) || 0, status: $('#st').value });
    drawSchedule();
    $('#gen').onclick = () => { readForm(); if (!p.total) return toast('Enter the total fee', true); p.schedule = buildSchedule({ ...p, amount: $('#am').value }); p.count = p.schedule.length; $('#co').value = p.count; drawSchedule(); };
    $('#save').onclick = async () => {
      readForm();
      if (!p.schedule.length) return toast('Calculate the schedule first', true);
      if (p.id) await api(`staff/students/${s.id}/plans/${p.id}`, { method: 'PUT', body: p });
      else await api(`staff/students/${s.id}/plans`, { method: 'POST', body: p });
      if (confirm('Plan saved. Add the instalment due dates to this student\'s key dates?')) {
        for (const r of p.schedule) await api(`staff/students/${s.id}/dates`, { method: 'POST', body: { title: `Payment ${r.n}: ${money(r.amount)}`, date: r.due, category: 'Payment due' } });
      }
      toast('Payment plan saved'); route();
    };
    $('#cancel') && ($('#cancel').onclick = () => { editing = null; render(); });
    $$('[data-edit]', el).forEach((b) => b.onclick = () => { editing = structuredClone(s.plans.find((x) => x.id === b.dataset.edit)); render(); });
    $$('[data-del]', el).forEach((b) => b.onclick = async () => { if (confirm('Delete this payment plan?')) { await api(`staff/students/${s.id}/plans/${b.dataset.del}`, { method: 'DELETE' }); route(); } });
  };
  render();
}

// ---- key dates
function tabDates(el, s) {
  el.innerHTML = `<div class="grid g2" style="align-items:start">
    <div class="card"><h3>Add a compulsory / key date</h3>
      <label class="field"><span>What is it?</span><input type="text" id="kt" placeholder="e.g. Census date, Visa expiry, Assessment due"></label>
      <div class="grid g2"><label class="field"><span>Date</span><input type="date" id="kd"></label>
      <label class="field"><span>Category</span><select id="kc">${(settings.keyDateCategories || []).map((c) => `<option>${esc(c)}</option>`).join('')}</select></label></div>
      <label class="field"><span>Notes</span><input type="text" id="kn"></label>
      <div class="row-actions"><button class="btn" id="kadd">Add date</button></div></div>
    <div class="card" style="padding:0">${s.keyDates.length ? `<table class="table"><thead><tr><th>Date</th><th>Key date</th><th>Done</th><th></th></tr></thead><tbody>${s.keyDates.map((k) => `<tr><td style="white-space:nowrap">${fmtDate(k.date)}</td><td><b>${esc(k.title)}</b><div class="small muted">${esc(k.category || '')}${k.notes ? ` · ${esc(k.notes)}` : ''}</div></td><td><input type="checkbox" data-done="${k.id}" ${k.done ? 'checked' : ''}></td><td><button class="btn small ghost" data-kdel="${k.id}">&times;</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No key dates yet.</div>'}</div></div>`;
  $('#kadd').onclick = async () => {
    const body = { title: $('#kt').value.trim(), date: $('#kd').value, category: $('#kc').value, notes: $('#kn').value };
    if (!body.title || !body.date) return toast('Enter a title and date', true);
    await api(`staff/students/${s.id}/dates`, { method: 'POST', body }); route();
  };
  $$('[data-done]', el).forEach((c) => c.onchange = () => api(`staff/students/${s.id}/dates/${c.dataset.done}`, { method: 'PUT', body: { done: c.checked ? 1 : 0 } }));
  $$('[data-kdel]', el).forEach((b) => b.onclick = async () => { await api(`staff/students/${s.id}/dates/${b.dataset.kdel}`, { method: 'DELETE' }); route(); });
}

function tabActivity(el, s) {
  el.innerHTML = `<div class="card">${s.activity.length ? `<ul class="list-plain">${s.activity.map((a) => `<li class="small"><span class="muted" style="min-width:150px">${fmtDateTime(a.at)}</span><span><b>${esc(a.action)}</b> ${a.detail && !a.detail.startsWith('{') ? `<span class="muted">${esc(a.detail.slice(0, 160))}</span>` : ''}</span></li>`).join('')}</ul>` : '<div class="empty">No activity.</div>'}</div>`;
}

// ------------------------------------------------------------------ submission view + LLND marking
async function submissionView([id]) {
  const sub = await api(`staff/submissions/${id}`);
  const st = sub.student;
  const head = `<div class="card-head"><div><a href="#/student/${st.id}?tab=documents" class="small">&larr; ${esc(st.first_name)} ${esc(st.last_name)}</a><h1 style="margin:4px 0 0">${esc(kindLabel(sub))}</h1><div class="muted">Submitted ${fmtDateTime(sub.created_at)}</div></div>
    <div class="inline">${hasDoc(sub) ? `<button class="btn" data-pdf="${id}">Download PDF</button><button class="btn secondary" data-dl="/api/staff/submissions/${id}/docx">Download Word</button>` : ''}${sub.file_url ? `<a class="btn ghost" target="_blank" href="${esc(sub.file_url)}">Open in SharePoint</a>` : ''}</div></div>
    <div class="card flat small"><b>Sent to team:</b> ${deliveryBadges(sub.notify)} ${Object.entries(sub.notify).filter(([k, v]) => String(v).startsWith('failed')).map(([k, v]) => `<div class="err-msg">${esc(k)}: ${esc(v)}</div>`).join('')}</div>`;

  if (sub.kind === 'ptr') return ptrView(sub, head);
  if (sub.kind === 'declaration') {
    app.innerHTML = `${head}<div class="card"><p>Signed declaration (attendance and assessment extension fee).</p>${sub.signature ? `<img src="${sub.signature}" alt="Signature" style="max-width:320px;border:1px solid var(--line);border-radius:8px">` : ''}</div>`;
    return;
  }
  const form = forms.find((f) => f.code === sub.form_code);
  const ans = sub.data.answers || {};
  const out = sub.outcomes || {};
  const mk = sub.marking || {};
  const ansText = (q) => {
    const v = ans[q.id];
    if (v == null || v === '') return '<span class="muted">No answer</span>';
    if (q.type === 'choice') { const o = q.options[Number(v)]; return esc(o ? `${o.letter ? `${o.letter}. ` : ''}${o.text}` : v); }
    if (q.type === 'match') return q.items.map((it, i) => { const c = q.choices[Number(v[i])]; return `${esc(it)} &rarr; ${c ? esc(`${c.letter}. ${c.text}`) : '-'}`; }).join('<br>');
    if (typeof v === 'object') return esc(v.text || '').replace(/\n/g, '<br>');
    return esc(v).replace(/\n/g, '<br>');
  };
  const uploadsFor = (qid) => sub.uploads.filter((u) => u.question_id === qid).map((u) => `<button class="btn small secondary" data-dl="/api/staff/uploads/${u.id}">&#128206; ${esc(u.filename)}</button>`).join(' ');
  const skills = form?.marking || ['learning', 'reading', 'writing', 'numeracy', 'oral_communication', 'digital_literacy'];
  const label = (k) => k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  app.innerHTML = `${head}
    ${form ? form.sections.map((sec) => `<div class="section-banner">${esc(sec.title)}</div>${sec.questions.map((q) => q.type === 'oral' ? `<div class="q"><div class="q-head"><span class="lbl">${esc(q.label)}</span> ${esc(q.text.map((l) => l.t).join(' '))} <span class="badge">asked by trainer</span></div></div>` : `
      <div class="q"><div class="q-head" style="display:flex;gap:14px"><div class="space"><div class="lbl">${esc(q.label)}</div>${renderLines(q.text)}${q.options ? `<div class="small muted">${q.options.map((o) => `${esc(o.letter ? `${o.letter}. ` : '')}${esc(o.text)}`).join(' · ')}</div>` : ''}</div>
        <div style="min-width:150px"><div class="small" style="font-weight:600">Question Outcome</div>
        <label class="inline small"><input type="radio" name="o_${q.id}" value="y" ${out[q.id] === 'y' ? 'checked' : ''}> Yes</label>
        <label class="inline small"><input type="radio" name="o_${q.id}" value="n" ${out[q.id] === 'n' ? 'checked' : ''}> No</label></div></div>
      <div class="q-body">${ansText(q)} ${uploadsFor(q.id) ? `<div style="margin-top:8px">${uploadsFor(q.id)}</div>` : ''}</div></div>`).join('')}`).join('') : '<div class="notice warn">Form definition not found.</div>'}
    ${sub.signature ? `<div class="card"><b>Student signature</b><br><img src="${sub.signature}" alt="" style="max-width:300px"></div>` : ''}
    <div class="card" id="marking"><h2>LLND Marking Sheet <span class="badge">For trainer use only</span></h2>
      <table class="table"><thead><tr><th>Skill area</th><th>ACSF / ADCF level assigned</th><th>Support required? Y/N</th></tr></thead><tbody>
      ${skills.map((k) => `<tr><td><b>${label(k)}</b></td><td><select data-m="${k}_level"><option value=""></option>${['1', '2', '3', '4', '5'].map((n) => `<option ${mk[`${k}_level`] === n ? 'selected' : ''}>${n}</option>`).join('')}</select></td><td><select data-m="${k}_support"><option value=""></option>${['Y', 'N'].map((n) => `<option ${mk[`${k}_support`] === n ? 'selected' : ''}>${n}</option>`).join('')}</select></td></tr>`).join('')}
      </tbody></table>
      <label class="field"><span>Additional Support/Referral Plan</span><textarea data-m="support_plan">${esc(mk.support_plan || '')}</textarea></label>
      <h3>Assessor Declaration</h3><p class="muted small">I confirm that this LLND assessment was conducted fairly, and the ACSF levels and support needs identified are accurate based on learner performance and evidence.</p>
      <div class="grid g2"><label class="field"><span>Assessor Name</span><input type="text" data-m="assessor_name" value="${esc(mk.assessor_name || '')}"></label>
      <label class="field"><span>Date</span><input type="date" data-m="assessor_date" value="${esc(mk.assessor_date || '')}"></label></div>
      <div class="row-actions"><button class="btn secondary" id="save">Save marking</button><button class="btn" id="saveSend">Save and send updated copy to team</button></div></div>`;
  const collect = () => {
    const marking = {}; $$('[data-m]').forEach((e) => { marking[e.dataset.m] = e.value; });
    const outcomes = {}; $$('input[type=radio][name^="o_"]:checked').forEach((r) => { outcomes[r.name.slice(2)] = r.value; });
    return { marking, outcomes };
  };
  $('#save').onclick = async () => { await api(`staff/submissions/${id}/marking`, { method: 'PUT', body: collect() }); toast('Marking saved. Downloads now include it.'); };
  $('#saveSend').onclick = async () => { await api(`staff/submissions/${id}/marking`, { method: 'PUT', body: { ...collect(), resend: true } }); toast('Saved. Sending updated copy to the team.'); setTimeout(route, 2500); };
}

// ------------------------------------------------------------------ PTR: student answers + office use sections
let ptrForm = null;
async function ptrView(sub, head) {
  ptrForm = ptrForm || await fetch('/ptr/form.json').then((r) => r.json());
  const a = sub.data.answers || {};
  const mk = sub.marking || {};
  const id = sub.id;
  const show = (q) => {
    const v = a[q.id];
    if (q.type === 'signature') return sub.signature ? `<img src="${sub.signature}" alt="Signature" style="max-width:260px">` : '<span class="muted">Not signed</span>';
    if (q.options && typeof q.options[0] === 'object') return esc(q.options.find((o) => o.v === v)?.t || v || '');
    return esc(q.type === 'date' ? fmtDate(v) : v ?? '');
  };
  const legacy = !a.full_name;
  const studentPart = legacy
    ? `<div class="card"><table class="table"><tbody>${Object.entries(a).map(([k, v]) => `<tr><th style="width:40%;text-transform:none;font-size:.9rem">${esc(k)}</th><td>${esc(Array.isArray(v) ? v.join(', ') : v)}</td></tr>`).join('')}</tbody></table></div>`
    : ptrForm.pages.map((pg) => `<div class="section-banner">${esc(pg.title)}</div><div class="card"><table class="table"><tbody>${pg.questions.filter((q) => q.type !== 'heading').map((q) => `<tr><th style="width:55%;text-transform:none;font-size:.9rem;font-weight:500">${esc(q.label)}</th><td><b>${show(q)}</b></td></tr>`).join('')}</tbody></table></div>`).join('');
  const input = (q) => {
    const v = mk[q.id] ?? '';
    if (q.type === 'heading') return `<h3 style="margin:14px 0 6px">${esc(q.label)}</h3>`;
    if (q.type === 'choice') return `<div class="field"><span class="field-label">${esc(q.label)}</span>${q.help ? `<p class="muted small">${esc(q.help)}</p>` : ''}<div class="inline">${q.options.map((o) => `<label class="inline small"><input type="radio" name="pm_${q.id}" data-pm="${q.id}" value="${o.v}" ${v === o.v ? 'checked' : ''}> ${esc(o.t)}</label>`).join(' ')}</div></div>`;
    const tag = q.type === 'textarea' ? `<textarea data-pm="${q.id}">${esc(v)}</textarea>` : `<input type="${q.type === 'date' ? 'date' : 'text'}" data-pm="${q.id}" value="${esc(v)}">`;
    return `<label class="field"><span>${esc(q.label)}</span>${q.help ? `<span class="muted small">${esc(q.help)}</span>` : ''}${tag}</label>`;
  };
  app.innerHTML = `${head}${studentPart}
    ${legacy ? '' : `<div class="card" id="office"><h2>Office use only <span class="badge">Staff</span></h2><p class="muted small">These sections are printed on the PTR document (Sections 5, 7, 8 and Evaluator Details).</p>
      ${ptrForm.office.map((sec) => `<div class="section-banner">${esc(sec.title)}</div>${sec.text ? `<p class="muted">${esc(sec.text)}</p>` : ''}${sec.questions.map(input).join('')}`).join('')}
      <div class="row-actions"><button class="btn secondary" id="save">Save</button><button class="btn" id="saveSend">Save and send updated copy to team</button></div></div>`}`;
  if (legacy) return;
  const collect = () => {
    const marking = {};
    $$('#office [data-pm]').forEach((e) => { if (e.type === 'radio') { if (e.checked) marking[e.dataset.pm] = e.value; } else marking[e.dataset.pm] = e.value; });
    return { marking, outcomes: {}, status: 'reviewed' };
  };
  $('#save').onclick = async () => { await api(`staff/submissions/${id}/marking`, { method: 'PUT', body: collect() }); toast('Saved. Downloads now include it.'); };
  $('#saveSend').onclick = async () => { await api(`staff/submissions/${id}/marking`, { method: 'PUT', body: { ...collect(), resend: true } }); toast('Saved. Sending updated copy to the team.'); setTimeout(route, 2500); };
}

// ------------------------------------------------------------------ media library (audio + video stored in the portal)
const fmtSize = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`);
async function uploadMedia(file, title, onProgress) {
  // resume an earlier attempt at the same file if one was interrupted
  const rkey = `sit-upload:${file.name}:${file.size}:${file.lastModified}`;
  let info = null, have = new Set();
  const prevId = localStorage.getItem(rkey);
  if (prevId) {
    try {
      const pr = await api(`staff/media/${prevId}/parts`);
      if (pr.status === 'uploading' && pr.size === file.size) { info = { id: prevId, chunkSize: pr.chunkSize, chunks: pr.chunks }; have = new Set(pr.have); }
    } catch { /* start again */ }
  }
  if (!info) {
    info = await api('staff/media', { method: 'POST', body: { title, filename: file.name, mime: file.type || (/\.mp3$/i.test(file.name) ? 'audio/mpeg' : 'video/mp4'), size: file.size } });
    localStorage.setItem(rkey, info.id);
  }
  let done = have.size;
  onProgress(done / info.chunks);
  const putChunk = async (n) => {
    const blob = file.slice(n * info.chunkSize, Math.min(file.size, (n + 1) * info.chunkSize));
    let last = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      let r;
      try { r = await fetch(`/api/staff/media/${info.id}/chunk/${n}`, { method: 'PUT', body: blob, credentials: 'same-origin' }); }
      catch (e) { last = 'network error'; r = null; }
      if (r?.ok) { done++; onProgress(done / info.chunks); return; }
      if (r) {
        const j = await r.json().catch(() => ({}));
        last = j.error || `server answered ${r.status}`;
        if (r.status === 401) throw new Error('Your login has expired. Log in again and retry the upload.');
        if (r.status < 500 && r.status !== 429) throw new Error(last);
      }
      await new Promise((res) => setTimeout(res, Math.min(20000, 1000 * 2 ** attempt)));
    }
    throw new Error(`Upload paused on part ${n + 1} of ${info.chunks} (${last}). Click Upload again with the same file to carry on from where it stopped.`);
  };
  const queue = Array.from({ length: info.chunks }, (_, n) => n).filter((n) => !have.has(n));
  await Promise.all(Array.from({ length: 2 }, async () => { while (queue.length) await putChunk(queue.shift()); }));
  const res = await api(`staff/media/${info.id}/complete`, { method: 'POST' });
  localStorage.removeItem(rkey);
  return res;
}
let mediaCache = null;
async function mediaList(force) { if (!mediaCache || force) mediaCache = await api('staff/media'); return mediaCache; }

async function mediaView() {
  const m = await mediaList(true);
  const items = m.items.filter((x) => x.status === 'ready');
  app.innerHTML = `<div class="card-head"><h1>Audio &amp; video</h1></div>
    <div class="card"><h3 style="margin-top:0">Upload</h3>
      <p class="muted small">Videos and audio are stored in the portal and play inside the student portal (no links or new tabs). Orientation videos can't be skipped or fast-forwarded by students.
        Use MP4 (H.264) for video and MP3 for audio. Maximum ${fmtSize(m.maxBytes)} per file${m.storage === 'd1' ? ' (database storage; turn on Cloudflare R2 for bigger files, see README)' : ' (Cloudflare R2 storage)'}.</p>
      <div class="grid g2"><label class="field"><span>Title</span><input type="text" id="mt" placeholder="e.g. Welcome to Stanford Institute"></label>
      <label class="field"><span>File</span><input type="file" id="mf" accept="video/mp4,video/webm,video/quicktime,audio/mpeg,audio/mp4,audio/wav,audio/x-m4a,.mp3,.m4a,.wav,.mp4,.webm,.mov"></label></div>
      <div id="mprog" class="hidden"><div class="lms-progress"><div class="bar"><span id="mbar" style="width:0%"></span></div><b id="mpct">0%</b></div><p class="muted small">Keep this page open until the upload finishes.</p></div>
      <div class="row-actions" style="justify-content:flex-start"><button class="btn" id="mup">Upload</button></div></div>
    <div class="card" style="padding:0">${items.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Title</th><th>Type</th><th>Size</th><th>Uploaded</th><th>Preview</th><th></th></tr></thead><tbody>
      ${items.map((x) => `<tr><td><input type="text" value="${esc(x.title)}" data-mt="${x.id}"></td><td>${x.kind === 'video' ? 'Video' : 'Audio'}</td><td class="small">${fmtSize(x.size)}</td>
        <td class="small">${fmtDateTime(x.created_at)}<div class="muted">${esc(x.created_by || '')}</div></td>
        <td>${x.kind === 'video' ? `<video src="/api/public/media/${x.id}" preload="none" controls style="width:220px;border-radius:8px;background:#000"></video>` : `<audio src="/api/public/media/${x.id}" preload="none" controls style="width:220px"></audio>`}</td>
        <td style="white-space:nowrap"><button class="btn small ghost" data-mdel="${x.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty">No audio or video uploaded yet.</div>'}</div>
    <p class="muted small">After uploading, choose the videos in <a href="#/settings?tab=videos">Settings &gt; Videos &amp; audio</a>.</p>`;
  $('#mup').onclick = async () => {
    const f = $('#mf').files[0];
    if (!f) return toast('Choose a file first', true);
    $('#mup').disabled = true; $('#mprog').classList.remove('hidden');
    try {
      await uploadMedia(f, $('#mt').value.trim() || f.name.replace(/\.[^.]+$/, ''), (r) => { $('#mbar').style.width = `${Math.round(r * 100)}%`; $('#mpct').textContent = `${Math.round(r * 100)}%`; });
      toast('Uploaded'); mediaCache = null; route();
    } catch (e) { toast(e.message, true); $('#mup').disabled = false; }
  };
  $$('[data-mt]').forEach((i) => { i.onchange = async () => { await api(`staff/media/${i.dataset.mt}`, { method: 'PUT', body: { title: i.value } }); toast('Title saved'); mediaCache = null; }; });
  $$('[data-mdel]').forEach((b) => { b.onclick = async () => { if (!confirm('Delete this file? Students will no longer see it.')) return; await api(`staff/media/${b.dataset.mdel}`, { method: 'DELETE' }); mediaCache = null; route(); }; });
}

// ------------------------------------------------------------------ printable timetable / payment plan
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function docHeader(title) {
  return `<div style="display:flex;align-items:center;justify-content:space-between;border-bottom:3px solid var(--brand);padding-bottom:12px;margin-bottom:18px">
    <div style="display:flex;align-items:center;gap:12px">${settings.logoUrl ? `<img src="${esc(settings.logoUrl)}" style="height:46px">` : ''}<b style="font-size:1.1rem">${esc(settings.orgName)}</b></div>
    <h1 style="margin:0;font-size:1.35rem">${esc(title)}</h1></div>`;
}
const printBar = (back) => `<div class="no-print row-actions" style="max-width:900px;margin:0 auto 14px"><a class="btn secondary" href="${back}">Back</a><button class="btn" onclick="window.print()">Download PDF / Print</button></div>`;

async function printTimetableView([sid]) {
  const s = await api(`staff/students/${sid}`);
  const tt = s.timetable;
  if (!tt) throw new Error('No timetable linked to this student');
  const start = s.enrol_start || tt.start_date, end = s.enrol_end || tt.end_date;
  const rows = [];
  if (start && end) {
    for (let d = new Date(`${start}T00:00:00`); d <= new Date(`${end}T00:00:00`) && rows.length < 1500; d.setDate(d.getDate() + 1)) {
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const br = tt.breaks.find((b) => b.from && b.to && iso >= b.from && iso <= b.to);
      if (br) { if (!rows.length || rows.at(-1).brk !== br) rows.push({ brk: br, date: iso }); continue; }
      for (const x of tt.sessions.filter((x) => x.day === days[d.getDay()])) rows.push({ date: iso, ...x });
    }
  }
  app.innerHTML = `${printBar(`#/student/${sid}?tab=enrolment`)}<div class="doc-sheet">${docHeader('Student Timetable')}
    <table><tbody><tr><th>Student</th><td>${esc(s.first_name)} ${esc(s.last_name)}</td><th>Student ID</th><td>${esc(s.student_number || '')}</td></tr>
    <tr><th>Course</th><td colspan="3">${esc(s.course_code || '')} ${esc(s.course_name || '')}</td></tr>
    <tr><th>Timetable</th><td>${esc(tt.name)}</td><th>Location</th><td>${esc(tt.location || '')}</td></tr>
    <tr><th>Start</th><td>${fmtDate(start)}</td><th>End</th><td>${fmtDate(end)}</td></tr></tbody></table>
    <h3>Weekly classes</h3><table><thead><tr><th>Day</th><th>Time</th><th>Unit / class</th><th>Trainer</th><th>Room</th><th>Mode</th></tr></thead><tbody>
    ${tt.sessions.map((x) => `<tr><td>${esc(x.day)}</td><td>${esc(x.start)}–${esc(x.end)}</td><td>${esc(x.unit)}</td><td>${esc(x.trainer || '')}</td><td>${esc(x.room || '')}</td><td>${esc(x.mode || '')}</td></tr>`).join('')}</tbody></table>
    ${tt.breaks.length ? `<h3>Breaks and holidays</h3><table><tbody>${tt.breaks.map((b) => `<tr><td>${esc(b.label || 'Break')}</td><td>${fmtDate(b.from)} – ${fmtDate(b.to)}</td></tr>`).join('')}</tbody></table>` : ''}
    ${rows.length ? `<h3>Class dates</h3><table><thead><tr><th>Date</th><th>Day</th><th>Time</th><th>Unit / class</th><th>Room</th></tr></thead><tbody>${rows.map((r) => r.brk ? `<tr><td>${fmtDate(r.date)}</td><td colspan="4"><i>${esc(r.brk.label || 'Break')} until ${fmtDate(r.brk.to)}</i></td></tr>` : `<tr><td>${fmtDate(r.date)}</td><td>${esc(r.day)}</td><td>${esc(r.start)}–${esc(r.end)}</td><td>${esc(r.unit)}</td><td>${esc(r.room || '')}</td></tr>`).join('')}</tbody></table>` : ''}
    ${tt.notes ? `<p><b>Notes:</b> ${esc(tt.notes)}</p>` : ''}
    <p class="small muted">Attendance at all scheduled classes is mandatory. Generated ${fmtDate(today())}.</p></div>`;
}

async function printPlanView([sid, pid]) {
  const s = await api(`staff/students/${sid}`);
  const p = s.plans.find((x) => x.id === pid);
  if (!p) throw new Error('Payment plan not found');
  const sum = p.schedule.reduce((a, r) => a + Number(r.amount || 0), 0);
  app.innerHTML = `${printBar(`#/student/${sid}?tab=payments`)}<div class="doc-sheet">${docHeader('Payment Plan Agreement')}
    <table><tbody><tr><th>Student</th><td>${esc(s.first_name)} ${esc(s.last_name)}</td><th>Student ID</th><td>${esc(s.student_number || '')}</td></tr>
    <tr><th>Course</th><td colspan="3">${esc(s.course_code || '')} ${esc(s.course_name || '')}</td></tr>
    <tr><th>Plan</th><td>${esc(p.title || '')}</td><th>Frequency</th><td>${esc(p.frequency)}</td></tr>
    <tr><th>Total fee</th><td>${money(p.total)}</td><th>Deposit / paid upfront</th><td>${money(p.deposit)}</td></tr></tbody></table>
    ${p.request_notes ? `<p><b>Student request:</b> ${esc(p.request_notes)}</p>` : ''}
    <h3>Instalment schedule</h3><table><thead><tr><th>#</th><th>Due date</th><th>Amount</th><th>Paid</th></tr></thead><tbody>
    ${p.schedule.map((r) => `<tr><td>${r.n}</td><td>${fmtDate(r.due)}</td><td>${money(r.amount)}</td><td>${r.paid ? 'Yes' : ''}</td></tr>`).join('')}
    <tr><th colspan="2">Total of instalments</th><th>${money(sum)}</th><th></th></tr></tbody></table>
    <p>I agree to pay the amounts above on or before each due date. I understand that missed payments may affect my enrolment.</p>
    <div class="sign-lines"><div>Student signature &amp; date</div><div>Authorised staff signature &amp; date</div></div></div>`;
}

// ------------------------------------------------------------------ timetables
async function timetablesView() {
  const list = await api('staff/timetables');
  let edit = null;
  const render = () => {
    const t = edit;
    app.innerHTML = `<div class="card-head"><h1>Timetables</h1><button class="btn" id="new">New timetable</button></div>
      ${t ? `<div class="card"><h3>${t.id ? 'Edit timetable' : 'New timetable'}</h3>
        <div class="grid g3"><label class="field"><span>Name</span><input type="text" id="nm" value="${esc(t.name || '')}" placeholder="e.g. Commercial Cookery – Term 1 2027 – Mon/Tue"></label>
        <label class="field"><span>Course</span><select id="cc"><option value="">Any</option>${settings.courses.map((c) => `<option value="${esc(c.code)}" ${t.course_code === c.code ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}</option>`).join('')}</select></label>
        <label class="field"><span>Campus / location</span><input type="text" id="lo" value="${esc(t.location || '')}"></label>
        <label class="field"><span>Start date</span><input type="date" id="sd" value="${esc(t.start_date || '')}"></label>
        <label class="field"><span>End date</span><input type="date" id="ed" value="${esc(t.end_date || '')}"></label></div>
        <h4>Weekly classes</h4><div class="table-wrap"><table class="table"><thead><tr><th>Day</th><th>Start</th><th>End</th><th>Unit / class</th><th>Trainer</th><th>Room</th><th>Mode</th><th></th></tr></thead><tbody id="ses"></tbody></table></div>
        <button class="btn small ghost" id="addses">+ Add class</button>
        <h4 style="margin-top:16px">Breaks and holidays</h4><div class="table-wrap"><table class="table"><thead><tr><th>Label</th><th>From</th><th>To</th><th></th></tr></thead><tbody id="brk"></tbody></table></div>
        <button class="btn small ghost" id="addbrk">+ Add break</button>
        <label class="field" style="margin-top:12px"><span>Notes</span><textarea id="no" style="min-height:60px">${esc(t.notes || '')}</textarea></label>
        <div class="row-actions">${t.id ? '<button class="btn danger" id="del">Delete</button><span class="space"></span>' : ''}<button class="btn secondary" id="cx">Cancel</button><button class="btn" id="sv">Save timetable</button></div></div>` : ''}
      <div class="card" style="padding:0">${list.length ? `<table class="table"><thead><tr><th>Timetable</th><th>Course</th><th>Dates</th><th>Classes</th><th>Students</th><th></th></tr></thead><tbody>${list.map((x) => `<tr><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.location || '')}</div></td><td>${esc(x.course_code || 'Any')}</td><td class="small">${fmtDate(x.start_date)} – ${fmtDate(x.end_date)}</td><td class="small">${x.sessions.map((s) => `${esc(s.day.slice(0, 3))} ${esc(s.start)}`).join(', ')}</td><td>${x.students}</td><td><button class="btn small secondary" data-edit="${x.id}">Edit</button> <button class="btn small ghost" data-copy="${x.id}">Copy</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No timetables yet. Create one, then link it to students on their Enrolment tab.</div>'}</div>`;
    $('#new').onclick = () => { edit = { name: '', sessions: [{ day: 'Monday', start: '09:00', end: '15:00', unit: '', trainer: '', room: '', mode: 'Face to face' }], breaks: [] }; render(); };
    $$('[data-edit]').forEach((b) => b.onclick = () => { edit = structuredClone(list.find((x) => x.id === b.dataset.edit)); render(); });
    $$('[data-copy]').forEach((b) => b.onclick = () => { edit = structuredClone(list.find((x) => x.id === b.dataset.copy)); delete edit.id; edit.name += ' (copy)'; render(); });
    if (!t) return;
    const ses = $('#ses'), brk = $('#brk');
    const drawS = () => {
      ses.innerHTML = t.sessions.map((s, i) => `<tr><td><select data-s="${i}" data-k="day">${days.slice(1).concat('Sunday').map((d) => `<option ${s.day === d ? 'selected' : ''}>${d}</option>`).join('')}</select></td>
        <td><input type="time" data-s="${i}" data-k="start" value="${esc(s.start)}"></td><td><input type="time" data-s="${i}" data-k="end" value="${esc(s.end)}"></td>
        <td><input type="text" data-s="${i}" data-k="unit" value="${esc(s.unit)}"></td><td><input type="text" data-s="${i}" data-k="trainer" value="${esc(s.trainer || '')}"></td>
        <td><input type="text" data-s="${i}" data-k="room" value="${esc(s.room || '')}"></td><td><select data-s="${i}" data-k="mode">${['Face to face', 'Online', 'Work placement', 'Blended'].map((m) => `<option ${s.mode === m ? 'selected' : ''}>${m}</option>`).join('')}</select></td>
        <td><button class="btn small ghost" data-srm="${i}">&times;</button></td></tr>`).join('');
      $$('[data-s]', ses).forEach((el) => el.onchange = () => { t.sessions[el.dataset.s][el.dataset.k] = el.value; });
      $$('[data-srm]', ses).forEach((b) => b.onclick = () => { t.sessions.splice(Number(b.dataset.srm), 1); drawS(); });
    };
    const drawB = () => {
      brk.innerHTML = t.breaks.map((b, i) => `<tr><td><input type="text" data-b="${i}" data-k="label" value="${esc(b.label || '')}"></td><td><input type="date" data-b="${i}" data-k="from" value="${esc(b.from || '')}"></td><td><input type="date" data-b="${i}" data-k="to" value="${esc(b.to || '')}"></td><td><button class="btn small ghost" data-brm="${i}">&times;</button></td></tr>`).join('');
      $$('[data-b]', brk).forEach((el) => el.onchange = () => { t.breaks[el.dataset.b][el.dataset.k] = el.value; });
      $$('[data-brm]', brk).forEach((b) => b.onclick = () => { t.breaks.splice(Number(b.dataset.brm), 1); drawB(); });
    };
    drawS(); drawB();
    $('#addses').onclick = () => { t.sessions.push({ day: 'Monday', start: '09:00', end: '15:00', unit: '', mode: 'Face to face' }); drawS(); };
    $('#addbrk').onclick = () => { t.breaks.push({ label: 'Term break', from: '', to: '' }); drawB(); };
    $('#cx').onclick = () => { edit = null; render(); };
    $('#sv').onclick = async () => {
      Object.assign(t, { name: $('#nm').value.trim(), course_code: $('#cc').value, location: $('#lo').value, start_date: $('#sd').value, end_date: $('#ed').value, notes: $('#no').value });
      if (!t.name) return toast('Give the timetable a name', true);
      const body = { name: t.name, course_code: t.course_code, location: t.location, start_date: t.start_date, end_date: t.end_date, notes: t.notes, sessions: t.sessions, breaks: t.breaks };
      if (t.id) await api(`staff/timetables/${t.id}`, { method: 'PUT', body }); else await api('staff/timetables', { method: 'POST', body });
      toast('Timetable saved'); route();
    };
    $('#del') && ($('#del').onclick = async () => { if (confirm('Delete this timetable? Students linked to it will no longer have a timetable.')) { await api(`staff/timetables/${t.id}`, { method: 'DELETE' }); route(); } });
  };
  render();
}

// ------------------------------------------------------------------ key dates (all students)
async function datesView(_, qs) {
  const from = qs.get('from') || today();
  const to = qs.get('to') || new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
  const list = await api(`staff/dates?from=${from}&to=${to}`);
  app.innerHTML = `<div class="card-head"><h1>Key dates</h1><a class="btn secondary" href="/api/staff/reports/dates?from=${from}&to=${to}">Export CSV</a></div>
    <form class="card inline" id="f"><label class="field" style="margin:0"><span>From</span><input type="date" name="from" value="${from}"></label><label class="field" style="margin:0"><span>To</span><input type="date" name="to" value="${to}"></label><button class="btn secondary" style="align-self:flex-end">Show</button></form>
    <div class="card" style="padding:0">${list.length ? `<table class="table"><thead><tr><th>Date</th><th>Key date</th><th>Student</th><th>Course</th><th>Status</th></tr></thead><tbody>${list.map((k) => `<tr class="click" data-href="#/student/${k.student_id}?tab=dates"><td>${fmtDate(k.date)}</td><td><b>${esc(k.title)}</b><div class="small muted">${esc(k.category || '')}</div></td><td>${esc(k.first_name)} ${esc(k.last_name)}</td><td>${esc(k.course_code || '')}</td><td>${k.done ? '<span class="badge ok">Done</span>' : k.date < today() ? '<span class="badge err">Overdue</span>' : '<span class="badge">Upcoming</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No key dates in this range.</div>'}</div>`;
  bindRowLinks();
  $('#f').onsubmit = (e) => { e.preventDefault(); location.hash = `#/dates?${new URLSearchParams(new FormData(e.target))}`; };
}

// ------------------------------------------------------------------ reports
async function reportsView() {
  const all = await api('staff/students');
  const byCourse = {};
  for (const s of all) {
    const c = byCourse[s.course_code || 'None'] ||= { n: 0, ptr: 0, llnd: 0, decl: 0 };
    c.n++; if (s.progress.ptr) c.ptr++; if (s.progress.llnd) c.llnd++; if (s.progress.declaration) c.decl++;
  }
  app.innerHTML = `<h1>Reports</h1>
    <div class="card"><h3>Export</h3><p class="muted small">Anyone in the organisation can download these as CSV files (they open in Excel).</p>
      <div class="grid g3"><label class="field"><span>From</span><input type="date" id="rf"></label><label class="field"><span>To</span><input type="date" id="rt"></label><label class="field"><span>Course</span><select id="rc">${courseOptions('')}</select></label></div>
      <div class="inline">${[['students', 'Students & orientation progress'], ['submissions', 'Submitted forms & LLND levels'], ['ptr', 'PTR answers'], ['payments', 'Payment plans (instalments)'], ['dates', 'Key dates']].map(([k, l]) => `<button class="btn secondary" data-rep="${k}">${l}</button>`).join('')}</div></div>
    <div class="card" style="padding:0"><table class="table"><thead><tr><th>Course</th><th>Students</th><th>PTR done</th><th>LLND done</th><th>Declaration signed</th></tr></thead><tbody>
    ${Object.entries(byCourse).map(([c, v]) => `<tr><td><b>${esc(c)}</b> <span class="muted small">${esc(settings.courses.find((x) => x.code === c)?.name || '')}</span></td><td>${v.n}</td><td>${v.ptr}</td><td>${v.llnd}</td><td>${v.decl}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No data yet</td></tr>'}</tbody></table></div>`;
  $$('[data-rep]').forEach((b) => b.onclick = () => {
    const p = new URLSearchParams();
    if ($('#rf').value) p.set('from', $('#rf').value);
    if ($('#rt').value) p.set('to', $('#rt').value);
    if ($('#rc').value) p.set('course', $('#rc').value);
    location.href = `/api/staff/reports/${b.dataset.rep}?${p}`;
  });
}

// ------------------------------------------------------------------ settings
async function settingsView(_, qs) {
  const tab = qs.get('tab') || 'general';
  const s = structuredClone(settings);
  const all = [['general', 'General'], ['ptr', 'PTR form'], ['videos', 'Videos & audio'], ['handover', 'LMS handover (Teams)'], ['notify', 'Notifications'], ['users', 'Users & logins'], ['keys', 'API keys'], ['integrations', 'Integration status'], ['account', 'My password']];
  const tabs = isMaster() ? all : all.filter(([k]) => ['integrations', 'account'].includes(k));
  if (!tabs.find(([k]) => k === tab)) { location.hash = `#/settings?tab=${tabs[0][0]}`; return; }
  app.innerHTML = `<h1>Settings</h1><div class="tabs">${tabs.map(([k, l]) => `<a href="#/settings?tab=${k}" class="${tab === k ? 'active' : ''}">${l}</a>`).join('')}</div><div id="tab" class="card"></div>`;
  const el = $('#tab');
  const saveBtn = '<div class="row-actions"><button class="btn" id="save">Save settings</button></div>';
  const saveWith = (fn) => { $('#save').onclick = async () => { const patch = fn(); if (!patch) return; settings = await api('staff/settings', { method: 'PUT', body: patch }); applyBrand(); toast('Settings saved'); }; };

  if (tab === 'general') {
    el.innerHTML = `<label class="field"><span>Organisation / portal name</span><input type="text" id="on" value="${esc(s.orgName)}"></label>
      <label class="field"><span>Logo URL <span class="muted small">(optional, e.g. /logo.png placed in the public folder)</span></span><input type="text" id="lg" value="${esc(s.logoUrl || '')}"></label>
      <label class="field"><span>Welcome text for students</span><textarea id="wl">${esc(s.welcome)}</textarea></label>
      <div class="field"><span class="field-label">Orientation steps (in order)</span>${['ptr', 'llnd', 'declaration', 'videos'].map((k) => `<label class="choice"><input type="checkbox" data-step="${k}" ${s.steps.includes(k) ? 'checked' : ''}><span>${{ ptr: 'Pre-Training Review (PTR)', llnd: 'LLND assessment', declaration: 'Attendance & extension declaration', videos: 'Orientation videos' }[k]}</span></label>`).join('')}</div>
      <div class="field"><span class="field-label">Courses</span><p class="muted small">"LLND form" must match one of the uploaded LLND documents (${forms.map((f) => f.code).join(', ')}). Leave blank if the course has no LLND form yet.</p>
      <table class="table"><thead><tr><th>Code</th><th>Name</th><th>LLND form</th><th></th></tr></thead><tbody id="cr"></tbody></table><button class="btn small ghost" id="addc">+ Add course</button></div>
      <label class="field"><span>Key date categories (one per line)</span><textarea id="kc">${esc((s.keyDateCategories || []).join('\n'))}</textarea></label>${saveBtn}`;
    const draw = () => {
      $('#cr').innerHTML = s.courses.map((c, i) => `<tr><td><input type="text" data-c="${i}" data-k="code" value="${esc(c.code)}"></td><td><input type="text" data-c="${i}" data-k="name" value="${esc(c.name)}"></td><td><select data-c="${i}" data-k="llnd"><option value="">None</option>${forms.map((f) => `<option ${c.llnd === f.code ? 'selected' : ''}>${f.code}</option>`).join('')}</select></td><td><button class="btn small ghost" data-crm="${i}">&times;</button></td></tr>`).join('');
      $$('[data-c]').forEach((e) => e.onchange = () => { s.courses[e.dataset.c][e.dataset.k] = e.value || null; });
      $$('[data-crm]').forEach((b) => b.onclick = () => { s.courses.splice(Number(b.dataset.crm), 1); draw(); });
    };
    draw();
    $('#addc').onclick = () => { s.courses.push({ code: '', name: '', llnd: null }); draw(); };
    saveWith(() => ({ orgName: $('#on').value.trim(), logoUrl: $('#lg').value.trim(), welcome: $('#wl').value, steps: ['ptr', 'llnd', 'declaration', 'videos'].filter((k) => $(`[data-step="${k}"]`).checked), courses: s.courses.filter((c) => c.code), keyDateCategories: $('#kc').value.split('\n').map((x) => x.trim()).filter(Boolean) }));
  }

  if (tab === 'ptr') {
    const p = s.ptr;
    el.innerHTML = `<p class="muted">Students complete the institute's <b>Pre-Training Review Form</b> in the portal, page by page. Staff download it as PDF or Word in the original layout, and fill in the office use sections on the submission page.</p>
      <label class="field"><span>Title</span><input type="text" id="pt" value="${esc(p.title || '')}"></label>
      <label class="field"><span>Instructions shown to students</span><textarea id="pi" style="min-height:70px">${esc(p.instructions || '')}</textarea></label>
      <div class="field"><span class="field-label">How should students complete the PTR?</span>
        <label class="choice"><input type="radio" name="pm" value="form" ${p.mode !== 'link' ? 'checked' : ''}><span><b>PTR document form in this portal</b> (recommended) – the full Pre-Training Review Form, downloadable as the original document</span></label>
        <label class="choice"><input type="radio" name="pm" value="link" ${p.mode === 'link' ? 'checked' : ''}><span><b>External link</b> – e.g. your Zoho or Microsoft Forms PTR; students confirm when done</span></label></div>
      <div id="linkbox"><label class="field"><span>PTR form link</span><input type="url" id="pu" value="${esc(p.url || '')}" placeholder="https://"></label>
        <label class="choice"><input type="checkbox" id="pe" ${p.embed ? 'checked' : ''}><span>Show the form inside the portal (only works if the form site allows embedding)</span></label></div>
      <div id="formbox"><span class="field-label">Questions</span><div class="table-wrap"><table class="table"><thead><tr><th>Question</th><th>Type</th><th>Options (one per line)</th><th>Required</th><th></th></tr></thead><tbody id="pf"></tbody></table></div><button class="btn small ghost" id="addf">+ Add question</button></div>${saveBtn}`;
    const types = [['text', 'Short text'], ['textarea', 'Long text'], ['select', 'Dropdown'], ['radio', 'Single choice'], ['multi', 'Multiple choice'], ['checkbox', 'Tick box'], ['date', 'Date'], ['heading', 'Heading']];
    const draw = () => {
      $('#pf').innerHTML = p.fields.map((f, i) => `<tr><td><input type="text" data-f="${i}" data-k="label" value="${esc(f.label)}"></td><td><select data-f="${i}" data-k="type">${types.map(([v, l]) => `<option value="${v}" ${f.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td><textarea data-f="${i}" data-k="options" style="min-height:44px" ${['select', 'radio', 'multi'].includes(f.type) ? '' : 'disabled'}>${esc((f.options || []).join('\n'))}</textarea></td><td><input type="checkbox" data-f="${i}" data-k="required" ${f.required ? 'checked' : ''}></td>
        <td style="white-space:nowrap"><button class="btn small ghost" data-up="${i}">&uarr;</button><button class="btn small ghost" data-frm="${i}">&times;</button></td></tr>`).join('');
      $$('[data-f]').forEach((e) => e.onchange = () => { const f = p.fields[e.dataset.f]; f[e.dataset.k] = e.type === 'checkbox' ? e.checked : e.dataset.k === 'options' ? e.value.split('\n').map((x) => x.trim()).filter(Boolean) : e.value; if (e.dataset.k === 'type') draw(); });
      $$('[data-frm]').forEach((b) => b.onclick = () => { p.fields.splice(Number(b.dataset.frm), 1); draw(); });
      $$('[data-up]').forEach((b) => b.onclick = () => { const i = Number(b.dataset.up); if (i > 0) { [p.fields[i - 1], p.fields[i]] = [p.fields[i], p.fields[i - 1]]; draw(); } });
    };
    const toggle = () => { const link = $('[name=pm]:checked').value === 'link'; $('#linkbox').classList.toggle('hidden', !link); $('#formbox').classList.add('hidden'); };
    $$('[name=pm]').forEach((r) => r.onchange = toggle);
    draw(); toggle();
    $('#addf').onclick = () => { p.fields.push({ id: `q${Date.now().toString(36)}`, label: '', type: 'text', required: false }); draw(); };
    saveWith(() => ({ ptr: { ...p, title: $('#pt').value, instructions: $('#pi').value, mode: $('[name=pm]:checked').value, url: $('#pu').value.trim(), embed: $('#pe').checked, fields: p.fields.filter((f) => f.label.trim()).map((f) => ({ ...f, id: f.id || f.label.toLowerCase().replace(/\W+/g, '_') })) } }));
  }

  if (tab === 'videos') {
    const lib = (await mediaList(true)).items.filter((x) => x.status === 'ready');
    const vids = lib.filter((x) => x.kind === 'video'), auds = lib.filter((x) => x.kind === 'audio');
    const mediaUrl = (id) => `/api/public/media/${id}`;
    const opt = (list, cur) => `<option value="">Choose…</option>${list.map((x) => `<option value="${mediaUrl(x.id)}" ${cur === mediaUrl(x.id) ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}`;
    const isLib = (u) => /^\/api\/public\/media\//.test(u || '');
    const audioField = (key, label, cur) => `<div class="grid g2" style="align-items:end"><label class="field"><span>${label}</span><select data-aus="${key}">${opt(auds, cur)}<option value="__link" ${cur && !isLib(cur) ? 'selected' : ''}>Use a link instead</option></select></label>
      <label class="field ${cur && !isLib(cur) ? '' : 'hidden'}" data-aulw="${key}"><span>Audio link</span><input type="url" data-aul="${key}" value="${cur && !isLib(cur) ? esc(cur) : ''}"></label></div>`;
    const stale = s.videos.filter((v) => v.url && !isLib(v.url) && !/youtu\.?be/i.test(v.url));
    el.innerHTML = `${stale.length ? `<div class="notice err"><b>${stale.length === 1 ? 'One video uses' : `${stale.length} videos use`} a SharePoint or other link that can't play inside the portal</b> (${stale.map((v) => esc(v.title || 'untitled')).join(', ')}). Students don't see ${stale.length === 1 ? 'it' : 'them'} until you fix this: download the file from SharePoint, upload it in <a href="#/media">Audio &amp; video</a>, then choose it below and save.</div>` : ''}<h3>Orientation videos</h3>
      <p class="muted small">Upload videos in <a href="#/media">Audio &amp; video</a>, then choose them here. Uploaded videos and YouTube videos can't be skipped or fast-forwarded by students. ${vids.length ? '' : '<b>No videos uploaded yet.</b>'}</p>
      <div id="vl"></div><button class="btn small ghost" id="addv">+ Add video</button>
      <h3 style="margin-top:22px">LLND listening audio</h3><p class="muted small">Plays inside the LLND Oral Communication section. Leave empty if the trainer plays it in class.</p>
      ${audioField('default', 'Default audio (all courses)', s.listeningAudio?.default || '')}
      <details><summary class="small">Different audio for a specific course</summary>${forms.map((f) => audioField(f.code, f.code, s.listeningAudio?.[f.code] || '')).join('')}</details>${saveBtn}`;
    const draw = () => {
      $('#vl').innerHTML = s.videos.map((v, i) => {
        const lib1 = isLib(v.url) || !v.url;
        return `<div class="card flat"><div class="grid g2"><label class="field"><span>Title</span><input type="text" data-v="${i}" data-k="title" value="${esc(v.title)}"></label>
          <label class="field"><span>Video</span><select data-vs="${i}">${opt(vids, v.url)}<option value="__yt" ${!lib1 ? 'selected' : ''}>YouTube link</option></select></label></div>
          <label class="field ${lib1 ? 'hidden' : ''}" data-vyw="${i}"><span>YouTube link</span><input type="url" data-v="${i}" data-k="url" value="${lib1 ? '' : esc(v.url)}" placeholder="https://www.youtube.com/watch?v=..."></label>
          <label class="field"><span>Description</span><input type="text" data-v="${i}" data-k="description" value="${esc(v.description || '')}"></label>
          <div class="inline"><button class="btn small ghost" data-vup="${i}">&uarr; Move up</button><button class="btn small danger" data-vrm="${i}">Remove</button></div></div>`;
      }).join('');
      $$('[data-v]').forEach((e) => { e.onchange = () => { s.videos[e.dataset.v][e.dataset.k] = e.value.trim(); }; });
      $$('[data-vs]').forEach((e) => { e.onchange = () => { const i = e.dataset.vs; const yt = e.value === '__yt'; $(`[data-vyw="${i}"]`).classList.toggle('hidden', !yt); s.videos[i].url = yt ? '' : e.value; if (!s.videos[i].title && !yt) s.videos[i].title = e.selectedOptions[0].textContent; draw(); if (yt) $(`[data-vyw="${i}"]`).classList.remove('hidden'); }; });
      $$('[data-vrm]').forEach((b) => { b.onclick = () => { s.videos.splice(Number(b.dataset.vrm), 1); draw(); }; });
      $$('[data-vup]').forEach((b) => { b.onclick = () => { const i = Number(b.dataset.vup); if (i > 0) { [s.videos[i - 1], s.videos[i]] = [s.videos[i], s.videos[i - 1]]; draw(); } }; });
    };
    draw();
    $$('[data-aus]').forEach((e) => { e.onchange = () => $(`[data-aulw="${e.dataset.aus}"]`).classList.toggle('hidden', e.value !== '__link'); });
    $('#addv').onclick = () => { s.videos.push({ title: '', url: '', description: '' }); draw(); };
    const blocked = (u) => /sharepoint\.com|onedrive\.|1drv\.ms|stream\.microsoft\.com|teams\.microsoft\.com/i.test(u || '');
    saveWith(() => {
      const la = {};
      $$('[data-aus]').forEach((e) => { const k = e.dataset.aus; const v = e.value === '__link' ? $(`[data-aul="${k}"]`).value.trim() : e.value; if (v) la[k] = v; });
      if (!la.default) la.default = '';
      const bad = s.videos.find((v) => v.url && (blocked(v.url) || (!isLib(v.url) && !/youtu\.?be/i.test(v.url))));
      if (bad) { toast(`"${bad.title || 'A video'}" uses a SharePoint or other link that can't play inside the portal. Download it, upload it in Audio & video, then choose it here.`, true); return null; }
      if (Object.values(la).some(blocked)) { toast('SharePoint and OneDrive audio links can\'t play inside the portal. Upload the audio in Audio & video and choose it here.', true); return null; }
      return { videos: s.videos.filter((v) => v.title || v.url), listeningAudio: la };
    });
  }

  if (tab === 'handover') {
    const h = s.handover;
    el.innerHTML = `<div class="notice"><b>How this works:</b> Microsoft Teams does not let any app save a draft message in a chat. So when a student submits the PTR, the portal lists them on the Dashboard with a <b>Type in Teams</b> button. It opens the LMS handover chat with the message already typed in the box (not sent), and copies it to the clipboard as a backup. You review it and press Send.</div>
      <label class="field"><span>Members of the LMS handover group chat (emails, comma separated)</span><input type="text" id="hu" value="${esc(h.users || '')}" placeholder="name1@college.edu.au, name2@college.edu.au">
        <span class="muted small" style="font-weight:400">Teams opens the existing group chat with exactly these people and types the message. List everyone in the group except yourself.</span></label>
      <label class="field"><span>Group chat name</span><input type="text" id="ht" value="${esc(h.topic || '')}"></label>
      <label class="field"><span>Or: link to the chat <span class="muted small">(in Teams, right-click the chat &gt; Copy link). Used when no emails are set; opens the chat and you paste the copied message.</span></span><input type="url" id="hl" value="${esc(h.chatLink || '')}"></label>
      <label class="field"><span>Message template</span><textarea id="hm" style="min-height:80px">${esc(h.template || '')}</textarea><span class="muted small" style="font-weight:400">Placeholders: {name} {firstName} {lastName} {course} {studentNumber} {email}</span></label>
      <label class="choice"><input type="checkbox" id="hs" ${h.showOnStudentScreen ? 'checked' : ''}><span>Also show the "Type in Teams" button on the student's screen after the PTR (useful when staff run orientation on the same computer)</span></label>
      <div class="inline" style="margin-top:12px"><button class="btn secondary teams-btn" id="test" style="color:#fff">Test: open Teams with a sample message</button></div>${saveBtn}`;
    const read = () => ({ users: $('#hu').value.trim(), topic: $('#ht').value.trim(), chatLink: $('#hl').value.trim(), template: $('#hm').value, showOnStudentScreen: $('#hs').checked });
    $('#test').onclick = () => { const v = read(); openHandover({ ...v, message: v.template.replace(/\{(\w+)\}/g, (_, k) => ({ name: 'Sample Student', firstName: 'Sample', lastName: 'Student', course: 'SIT30821 Certificate III in Commercial Cookery', studentNumber: 'S12345', email: 'sample@example.com' }[k] || '')) }); };
    saveWith(() => ({ handover: read() }));
  }

  if (tab === 'notify') {
    el.innerHTML = `<label class="field"><span>Send completed forms to (Outlook email addresses of the Indian team, comma separated)</span><input type="text" id="ne" value="${esc(s.notifyEmails || '')}" placeholder="${esc(integrations.notifyEmailsEnv || 'team@college.edu.au')}"></label>
      <div class="field"><span class="field-label">Send these to the team (email, Teams and/or Power Automate)</span>
      ${[['llnd', 'LLND forms (PDF + Word attached)'], ['ptr', 'PTR submissions'], ['declaration', 'Signed attendance & extension declarations']].map(([k, l]) => `<label class="choice"><input type="checkbox" data-n="${k}" ${s.notify?.[k] !== false ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>${saveBtn}`;
    saveWith(() => { const n = {}; $$('[data-n]').forEach((c) => { n[c.dataset.n] = c.checked; }); return { notifyEmails: $('#ne').value.trim(), notify: n }; });
  }

  if (tab === 'account') {
    el.innerHTML = `<h3>Change my password</h3><p class="muted small">Signed in as ${esc(me.name)} (${esc(me.email)}).</p>
      <div class="grid g2" style="max-width:640px"><label class="field"><span>Current password</span><input type="password" id="pc" autocomplete="current-password"></label><span></span>
      <label class="field"><span>New password</span><input type="password" id="pn" autocomplete="new-password"></label>
      <label class="field"><span>Confirm new password</span><input type="password" id="pn2" autocomplete="new-password"></label></div>
      <div class="row-actions" style="justify-content:flex-start"><button class="btn" id="pw">Update password</button></div>`;
    $('#pw').onclick = async () => {
      if ($('#pn').value !== $('#pn2').value) return toast('The new passwords do not match', true);
      try { await api('auth/password', { method: 'POST', body: { current: $('#pc').value, password: $('#pn').value } }); toast('Password updated'); $$('#tab input').forEach((i) => { i.value = ''; }); } catch (e) { toast(e.message, true); }
    };
    return;
  }

  if (tab === 'users') {
    const users = await api('staff/users');
    el.innerHTML = `<div class="card-head"><div><h3 style="margin:0">Users and logins</h3><p class="muted small" style="margin:4px 0 0"><b>Master admin</b>: everything, including settings, users, API keys and deleting records. <b>Staff</b>: students, forms, marking, timetables, payment plans, key dates and reports.</p></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign in</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr><td><b>${esc(u.name)}</b>${u.id === me.id ? ' <span class="badge">You</span>' : ''}</td><td>${esc(u.email)}</td>
        <td><select data-role="${u.id}"><option value="staff" ${u.role === 'staff' ? 'selected' : ''}>Staff</option><option value="master" ${u.role === 'master' ? 'selected' : ''}>Master admin</option></select></td>
        <td>${u.active ? '<span class="badge ok">Active</span>' : '<span class="badge err">Disabled</span>'}</td><td class="small">${u.last_login ? fmtDateTime(u.last_login) : '<span class="muted">Never</span>'}</td>
        <td style="white-space:nowrap"><button class="btn small secondary" data-reset="${u.id}">Reset password</button> <button class="btn small ghost" data-act="${u.id}" data-v="${u.active ? 0 : 1}">${u.active ? 'Disable' : 'Enable'}</button>${u.id !== me.id ? ` <button class="btn small ghost" data-udel="${u.id}">Delete</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div>
      <h3 style="margin-top:22px">Add a login</h3>
      <div class="grid g2"><label class="field"><span>Name</span><input type="text" id="un"></label><label class="field"><span>Email</span><input type="email" id="ue"></label>
      <label class="field"><span>Temporary password</span><input type="text" id="up" placeholder="At least 10 characters, letters and numbers"></label>
      <label class="field"><span>Role</span><select id="ur"><option value="staff">Staff</option><option value="master">Master admin</option></select></label></div>
      <div class="row-actions" style="justify-content:flex-start"><button class="btn" id="uadd">Add login</button><button class="btn ghost" id="ugen">Suggest a password</button></div>
      <p class="muted small">Share the temporary password with the person directly. They can change it in Settings &gt; My password.</p>`;
    const gen = () => { const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; const r = crypto.getRandomValues(new Uint32Array(12)); return Array.from(r, (x) => c[x % c.length]).join('') + (r[0] % 10); };
    $('#ugen').onclick = () => { $('#up').value = gen(); };
    $('#uadd').onclick = async () => {
      try { await api('staff/users', { method: 'POST', body: { name: $('#un').value, email: $('#ue').value, password: $('#up').value, role: $('#ur').value } }); toast('Login added'); route(); } catch (e) { toast(e.message, true); }
    };
    const upd = async (id, body, msg) => { try { await api(`staff/users/${id}`, { method: 'PUT', body }); toast(msg); route(); } catch (e) { toast(e.message, true); route(); } };
    $$('[data-role]', el).forEach((x) => x.onchange = () => upd(x.dataset.role, { role: x.value }, 'Role updated'));
    $$('[data-act]', el).forEach((x) => x.onclick = () => upd(x.dataset.act, { active: Number(x.dataset.v) }, x.dataset.v === '1' ? 'Login enabled' : 'Login disabled'));
    $$('[data-reset]', el).forEach((x) => x.onclick = () => { const pw = prompt('New temporary password for this user (at least 10 characters, letters and numbers):', gen()); if (pw) upd(x.dataset.reset, { password: pw }, 'Password reset. Share it with the user.'); });
    $$('[data-udel]', el).forEach((x) => x.onclick = async () => { if (!confirm('Delete this login? This cannot be undone.')) return; try { await api(`staff/users/${x.dataset.udel}`, { method: 'DELETE' }); toast('Login deleted'); route(); } catch (e) { toast(e.message, true); } });
    return;
  }

  if (tab === 'keys') {
    const k = await api('staff/keys');
    const keyRow = (x) => `<div class="key-row"><div class="key-label"><b>${esc(x.label)}</b><div class="small muted"><code>${esc(x.key)}</code>${x.fromCloudflare ? ' · <span class="badge">set in Cloudflare (takes priority)</span>' : ''}${x.saved ? ` · saved ${esc(fmtDateTime(x.updated_at))}${x.updated_by ? ` by ${esc(x.updated_by)}` : ''}` : ''}</div></div>
      <div class="key-input"><input type="${x.secret ? 'password' : 'text'}" data-key="${esc(x.key)}" placeholder="${x.saved ? esc(x.preview) + (x.secret ? '  (saved, type to replace)' : '') : 'Not set'}" value="${x.secret ? '' : esc(x.preview)}" autocomplete="off">
      ${x.saved ? `<button class="btn small ghost" data-kclear="${esc(x.key)}" title="Remove">&times;</button>` : ''}</div></div>`;
    el.innerHTML = `<h3 style="margin-top:0">API keys and connections</h3>
      <p class="muted small">Keys are stored in the portal database and are never shown again in full. Values set as Cloudflare variables take priority. Only the master admin can see this page.</p>
      ${k.groups.map((g) => `<div class="section-banner">${esc(g.group)}</div>${g.keys.map(keyRow).join('')}`).join('')}
      <div class="section-banner">Other APIs</div>${k.custom.map(keyRow).join('') || '<p class="muted small">No other keys yet.</p>'}
      <div class="grid g2" style="align-items:end"><label class="field"><span>New key name</span><input type="text" id="cn" placeholder="e.g. ZOHO_API_KEY"></label><label class="field"><span>Value</span><input type="password" id="cv" autocomplete="off"></label></div>
      <div class="row-actions"><button class="btn" id="ksave">Save API keys</button></div>`;
    $('#ksave').onclick = async () => {
      const patch = {};
      $$('[data-key]', el).forEach((i) => { const orig = i.type === 'password' ? '' : (k.groups.flatMap((g) => g.keys).find((x) => x.key === i.dataset.key)?.preview || ''); if (i.value.trim() !== orig) patch[i.dataset.key] = i.value.trim(); });
      const cn = $('#cn').value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      if (cn && $('#cv').value) patch[cn] = $('#cv').value;
      if (!Object.keys(patch).length) return toast('Nothing changed');
      try { await api('staff/keys', { method: 'PUT', body: patch }); integrations = await api('staff/integrations'); toast('API keys saved'); route(); } catch (e) { toast(e.message, true); }
    };
    $$('[data-kclear]', el).forEach((b) => b.onclick = async () => { if (!confirm(`Remove ${b.dataset.kclear}?`)) return; await api('staff/keys', { method: 'PUT', body: { [b.dataset.kclear]: '' } }); integrations = await api('staff/integrations'); toast('Key removed'); route(); });
    return;
  }

  if (tab === 'integrations') {
    const row = (ok, name, detail) => `<li><span class="badge ${ok ? 'ok' : 'warn'}">${ok ? 'Connected' : 'Not set'}</span><div class="space"><b>${name}</b><div class="small muted">${detail}</div></div></li>`;
    el.innerHTML = `<p class="muted">Add these in <a href="#/settings?tab=keys">Settings &gt; API keys</a> (master admin), or as variables in Cloudflare (Workers &gt; sit-orientation &gt; Settings &gt; Variables and Secrets). See the README for step-by-step setup.</p>
      <ul class="list-plain">
        ${row(integrations.graph, 'Microsoft 365 (Outlook email, SharePoint, PDF)', integrations.graph ? `Sending from ${esc(integrations.mailFrom)}. Files saved to ${esc(integrations.drive)}.` : 'GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET, GRAPH_MAIL_FROM')}
        ${row(integrations.teamsWebhook, 'Teams channel/chat notifications', integrations.teamsWebhook ? 'Posting a card for each submission.' : 'TEAMS_WEBHOOK_URL (Teams Workflows webhook)')}
        ${row(integrations.flowWebhook, 'Power Automate flow (optional)', integrations.flowWebhook ? 'Each submission is posted to your flow with the files.' : 'FLOW_WEBHOOK_URL')}
        ${row(true, 'PDF downloads', 'Built in: PDF downloads are made in your browser from the original documents (no setup needed). Microsoft 365 or Gotenberg, if added, also attach a PDF to the emails.')}
        ${row((integrations.ai || []).length > 0, 'AI tools', (integrations.ai || []).length ? `Keys saved: ${esc(integrations.ai.join(', '))}` : 'Add an Anthropic, OpenAI or Gemini key in Settings &gt; API keys.')}
      </ul>`;
  }
}

boot();
