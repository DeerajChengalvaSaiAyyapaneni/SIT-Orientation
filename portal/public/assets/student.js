// Student portal (LMS style): unlock with the access code from staff, then modules in order:
// Your details -> PTR -> LLND -> Declaration -> Orientation videos (cannot be skipped or fast-forwarded).
import { $, $$, esc, api, toast, today, signaturePad, sigHtml, fileToDataUrl, videoEmbed, renderLines, wordCount, openHandover, fmtDate } from './common.js';

const app = $('#app');
const KEY = 'sit-student-v2';
let config, forms, declaration, ptrForm, me = null;
let state = load();
const memFiles = {}; // uploads stay in memory (too big for localStorage)

// every call to the student API carries the access code
const sapi = (path, opts = {}) => api(`public/me${path}`, { ...opts, headers: { 'x-access-code': state.code || '' } })
  .catch((e) => { if (e.status === 401) { lockOut(e.message); } throw e; });
function lockOut(msg) { const keep = {}; state = keep; save(); me = null; renderCode(msg); }
function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
function reset() { state = {}; save(); }

const STEP_META = {
  details: { title: 'Your details' },
  ptr: { title: 'Pre-Training Review' },
  llnd: { title: 'LLND assessment' },
  declaration: { title: 'Declaration' },
  videos: { title: 'Orientation videos' },
};
const steps = () => ['details', ...(config.steps || ['ptr', 'llnd', 'declaration', 'videos'])];
const course = () => config.courses.find((c) => c.code === state.course);
const form = () => forms.find((f) => f.code === course()?.llnd);

async function init() {
  try {
    [config, forms, declaration] = await Promise.all([
      api('public/config'),
      fetch('/llnd/forms.json').then((r) => r.json()),
      fetch('/declaration/declaration.json').then((r) => r.json()),
    ]);
    ptrForm = await fetch('/ptr/form.json').then((r) => r.json()).catch(() => null);
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>Portal not ready</h2><p class="muted">${esc(e.message)}</p></div>`;
    return;
  }
  $('#org').textContent = config.orgName;
  document.title = `${config.orgName} - Orientation`;
  if (config.logoUrl) $('#logo').outerHTML = `<img src="${esc(config.logoUrl)}" alt="">`;
  else $('#logo').textContent = (config.orgName || 'O')[0];
  bindChoiceStyles(app);
  // stepper: jump back to any step already reached
  app.addEventListener('click', (e) => {
    if (e.target.closest('[data-home]')) { e.preventDefault(); go('home'); }
  });
  app.addEventListener('input', (e) => { if (state.step === 'llnd' && e.target.tagName === 'TEXTAREA') onAnswer(e.target); });
  app.addEventListener('change', (e) => {
    if (state.step === 'llnd' && e.target.tagName !== 'TEXTAREA') onAnswer(e.target);
  });
  if (!state.code) return renderCode();
  try { await refreshMe(); } catch { return; }
  route();
}
async function refreshMe() {
  me = await sapi('');
  if (state.studentId && state.studentId !== me.id) { state = { code: state.code }; }
  state.studentId = me.id;
  state.course = me.course_code;
  state.details = { ...(state.details || {}), ...Object.fromEntries(Object.entries(me).filter(([k]) => k !== 'progress')) };
  save();
}

// ------------------------------------------------------------------ access code screen
function renderCode(msg) {
  window.scrollTo(0, 0);
  app.innerHTML = `
    <section class="hero code-hero">
      <div class="hero-logo"><img src="/assets/img/logo.png" alt="${esc(config.orgName)}"></div>
      <h1>Student orientation</h1>
      <p>Enter the access code you received from our staff to open your orientation.</p>
    </section>
    <form class="card code-card" id="cf" novalidate>
      <h2>Enter your access code</h2>
      ${msg ? `<div class="notice err">${esc(msg)}</div>` : ''}
      <label class="field"><span>Access code</span><input type="text" id="code" class="code-input" placeholder="XXXX-XXXX" maxlength="9" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" autofocus></label>
      <button class="btn lg" id="go" style="width:100%">Open my orientation</button>
      <p class="muted small" style="margin-top:12px">Don't have a code? Please ask the staff member at reception or your trainer.</p>
    </form>`;
  const inp = $('#code');
  inp.addEventListener('input', () => { const v = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); inp.value = v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v; });
  $('#cf').onsubmit = async (e) => {
    e.preventDefault();
    const code = inp.value.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (code.length !== 8) { inp.classList.add('invalid'); return toast('The code has 8 letters and numbers', true); }
    $('#go').disabled = true;
    try {
      await api('public/access', { method: 'POST', body: { code } });
      if (state.code !== code) state = {};
      state.code = code; save();
      await refreshMe();
      go('home');
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
}

// ------------------------------------------------------------------ modules
const MODULE_INFO = {
  details: { title: 'Your details', desc: 'Check your name, contact details and course', icon: '&#128100;' },
  ptr: { title: 'Pre-Training Review', desc: 'The Pre-Training Review Form (about 10 minutes)', icon: '&#128203;' },
  llnd: { title: 'LLND assessment', desc: 'Reading, writing, numeracy, digital literacy and oral communication', icon: '&#9998;' },
  declaration: { title: 'Declaration', desc: 'Attendance and assessment extension conditions', icon: '&#9997;' },
  videos: { title: 'Orientation videos', desc: 'Watch each video to the end', icon: '&#9654;' },
};
const modules = () => steps();
const llndRequired = () => !!form();
function isDone(k) {
  const p = me?.progress || {};
  if (k === 'llnd' && !llndRequired()) return true;
  if (k === 'videos') return !!p.completed;
  return !!p[k];
}
const isUnlocked = (k) => { const l = modules(); const i = l.indexOf(k); return l.slice(0, i).every(isDone); };
const pct = () => { const l = modules(); return Math.round((l.filter(isDone).length / l.length) * 100); };
const progressBar = () => `<div class="lms-progress"><div class="bar"><span style="width:${pct()}%"></span></div><b>${pct()}% complete</b></div>`;

function route() {
  window.scrollTo(0, 0);
  if (!state.code || !me) return renderCode();
  const s = state.step || 'home';
  if (s.startsWith('done:')) return renderModuleDone(s.slice(5));
  if (s !== 'home' && MODULE_INFO[s] && !isUnlocked(s)) return go('home');
  if (s === 'details') return renderDetails();
  if (s === 'ptr') return renderPtr();
  if (s === 'llnd') return renderLlnd();
  if (s === 'declaration') return renderDeclaration();
  if (s === 'videos') return renderVideos();
  return renderHome();
}
function go(step) { state.step = step; save(); route(); }
// a module was submitted: refresh progress from the server, then show the completion screen
async function next() {
  const k = state.step;
  try { await refreshMe(); } catch { /* shown */ }
  go(`done:${k}`);
}
function prev() { go('home'); }
const backBtn = (id = 'back') => `<button type="button" class="btn secondary" id="${id}">&larr; Back</button>`;
function bindBack(id = 'back') { const b = document.getElementById(id); if (b) b.onclick = prev; }

// header shown on every module page
function stepper(current) {
  const l = modules();
  const i = l.indexOf(current);
  const info = MODULE_INFO[current] || {};
  return `<div class="module-head">
    <a href="#" data-home class="small">&larr; My orientation</a>
    <div class="module-title"><span class="module-num">Module ${i + 1} of ${l.length}</span><h1>${info.title || ''}</h1></div>
    ${progressBar()}
  </div>`;
}

function renderHome() {
  const l = modules();
  const allDone = l.every(isDone);
  const nextKey = l.find((k) => !isDone(k));
  app.innerHTML = `
    <section class="hero home-hero">
      <div class="hero-row"><div>
        <h1>Welcome${me.first_name ? `, ${esc(me.first_name)}` : ''}</h1>
        <p>${esc(me.course_code || '')} ${esc(me.course_name || '')}</p>
      </div><div class="hero-logo"><img src="/assets/img/logo.png" alt=""></div></div>
      ${progressBar()}
    </section>
    ${allDone ? `<div class="card done-card"><div class="big-tick">&#10003;</div><h2>Orientation complete</h2><p class="muted">Thank you. Your forms have been sent to our team. A staff member will contact you about your timetable and next steps. You can still open any module to review it.</p></div>`
      : `<div class="card"><div class="card-head"><div><h2 style="margin:0">Your orientation modules</h2><p class="muted small" style="margin:4px 0 0">Complete each module in order. The next module unlocks when you finish the one before it.</p></div>
        <button class="btn lg" data-open="${nextKey}">${l.filter(isDone).length ? 'Continue' : 'Start'}: ${MODULE_INFO[nextKey].title} &rarr;</button></div></div>`}
    <div class="modules">${l.map((k, i) => {
      const done = isDone(k), open = isUnlocked(k), current = k === nextKey;
      const notReq = k === 'llnd' && !llndRequired();
      const status = done ? (notReq ? 'Not required' : 'Completed') : current ? 'Up next' : 'Locked';
      return `<div class="module ${done ? 'done' : current ? 'current' : 'locked'}">
        <div class="m-icon">${done ? '&#10003;' : open ? MODULE_INFO[k].icon : '&#128274;'}</div>
        <div class="m-body"><div class="m-num">Module ${i + 1}</div><h3>${MODULE_INFO[k].title}</h3><p class="muted small">${MODULE_INFO[k].desc}</p></div>
        <div class="m-side"><span class="badge ${done ? 'ok' : current ? 'brand' : ''}">${status}</span>
        ${open && !notReq ? `<button class="btn small ${done ? 'secondary' : ''}" data-open="${k}">${done ? 'Review' : 'Start'}</button>` : ''}</div></div>`;
    }).join('')}</div>
    <p class="muted small" style="text-align:center;margin-top:18px">Not you? <a href="#" id="signout">Use a different access code</a></p>`;
  $$('[data-open]').forEach((b) => b.onclick = () => go(b.dataset.open));
  $('#signout').onclick = (e) => { e.preventDefault(); state = {}; save(); me = null; renderCode(); };
}

function renderModuleDone(k) {
  const l = modules();
  const nextKey = l.slice(l.indexOf(k) + 1).find((x) => !isDone(x)) || l.find((x) => !isDone(x));
  const allDone = l.every(isDone);
  app.innerHTML = `<div class="card done-card">
    <div class="big-tick">&#10003;</div>
    <h2>${MODULE_INFO[k]?.title || 'Module'} completed</h2>
    <p class="muted">${allDone ? 'You have finished every module of your orientation. Thank you!' : `Next: <b>${MODULE_INFO[nextKey].title}</b>`}</p>
    ${progressBar()}
    <div class="row-actions" style="justify-content:center">
      <button class="btn secondary" data-open="home">My orientation</button>
      ${allDone ? '' : `<button class="btn lg" data-open="${nextKey}">Continue &rarr;</button>`}
    </div></div>`;
  $$('[data-open]').forEach((b) => b.onclick = () => go(b.dataset.open));
}

// ------------------------------------------------------------------ welcome + details
function renderDetails() {
  const d = state.details || {};
  app.innerHTML = `${stepper('details')}
    <form class="card" id="f" novalidate>
      <p class="muted">Please check your details. Correct anything that is wrong, then confirm.</p>
      <div class="grid g2">
        <label class="field"><span>First name<b class="req">*</b></span><input type="text" name="first_name" required autocomplete="given-name" value="${esc(d.first_name)}"></label>
        <label class="field"><span>Last name<b class="req">*</b></span><input type="text" name="last_name" required autocomplete="family-name" value="${esc(d.last_name)}"></label>
        <label class="field"><span>Email<b class="req">*</b></span><input type="email" name="email" required autocomplete="email" value="${esc(d.email)}"></label>
        <label class="field"><span>Mobile number<b class="req">*</b></span><input type="tel" name="phone" required autocomplete="tel" value="${esc(d.phone)}"></label>
        <label class="field"><span>Date of birth<b class="req">*</b></span><input type="date" name="dob" required value="${esc(d.dob)}"></label>
        <label class="field"><span>Student ID <span class="muted small">(if you have one)</span></span><input type="text" name="student_number" value="${esc(d.student_number)}"></label>
        <label class="field"><span>USI <span class="muted small">(Unique Student Identifier, if known)</span></span><input type="text" name="usi" value="${esc(d.usi)}"></label>
        <label class="field"><span>Nationality</span><input type="text" name="nationality" value="${esc(d.nationality)}"></label>
        <label class="field"><span>Orientation date<b class="req">*</b></span><input type="date" name="orientation_date" required value="${esc(d.orientation_date)}"></label>
      </div>
      <label class="field"><span>Course code and Name<b class="req">*</b></span>
        <select name="course_code" required><option value="">Select your course</option>
          ${config.courses.map((c) => `<option value="${esc(c.code)}" ${d.course_code === c.code ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}</option>`).join('')}
        </select></label>
      <div class="row-actions"><button type="button" class="btn secondary" id="back">Back</button><button class="btn" id="go">Confirm my details</button></div>
    </form>`;
  $('#back').onclick = prev;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const data = Object.fromEntries(new FormData(f));
    let ok = true;
    $$('[required]', f).forEach((el) => { const bad = !el.value.trim() || (el.type === 'email' && !/^\S+@\S+\.\S+$/.test(el.value)); el.classList.toggle('invalid', bad); if (bad) ok = false; });
    if (!ok) return toast('Please complete the highlighted fields', true);
    const c = config.courses.find((x) => x.code === data.course_code);
    data.course_name = c?.name || '';
    $('#go').disabled = true;
    try {
      await sapi('', { method: 'PUT', body: data });
      if (state.course !== data.course_code) delete state.llnd;
      Object.assign(state, { details: data, course: data.course_code });
      save();
      next();
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
}

// ------------------------------------------------------------------ PTR (the institute's Pre-Training Review Form, page by page)
function renderPtr() {
  const p = config.ptr || {};
  if ((p.mode === 'link' && p.url) || !ptrForm) return renderPtrLegacy();
  const d = state.details || {};
  const c = course() || {};
  state.ptr = state.ptr || { page: 0, answers: {} };
  const P = state.ptr;
  const A = P.answers;
  const pre = { full_name: `${d.first_name || ''} ${d.last_name || ''}`.trim(), dob: d.dob, email: d.email, phone: d.phone, course_code: c.code, course_title: c.name };
  for (const [k, v] of Object.entries(pre)) if (A[k] == null && v) A[k] = v;
  const pages = ptrForm.pages;
  const page = pages[P.page];
  const pageSteps = `<div class="stepper" style="margin-bottom:14px">${pages.map((pg, i) => `<div class="s ${i < P.page ? 'done' : i === P.page ? 'current' : ''}"><div class="dot">${i < P.page ? '&#10003;' : i + 1}</div>${esc(pg.title.replace(/^Section \d+: /, ''))}</div>`).join('')}</div>`;
  const qHtml = (q) => {
    const v = A[q.id];
    const req = q.required ? '<b class="req">*</b>' : '';
    if (q.type === 'heading') return `<h3 style="margin:18px 0 8px">${esc(q.label)}</h3>`;
    if (q.type === 'signature') return `<div class="field" data-pq="${q.id}"><span class="field-label">${esc(q.label)}${req}</span>${sigHtml('sig')}${state.ptrSigned ? '<p class="muted small">Please sign again if you changed anything.</p>' : ''}</div>`;
    if (q.type === 'choice') {
      const compact = q.options.length <= 2 || /^(info|svc|fee)/.test(q.id);
      return `<div class="q ${compact ? 'q-compact' : ''}" data-pq="${q.id}"><div class="q-head"><div>${esc(q.label)}${req}</div>${q.help ? `<div class="muted small">${esc(q.help)}</div>` : ''}</div>
        <div class="q-body opts">${q.options.map((o) => `<label class="choice ${v === o.v ? 'selected' : ''}"><input type="radio" name="p_${q.id}" data-p="${q.id}" value="${o.v}" ${v === o.v ? 'checked' : ''}><span>${esc(o.t)}</span></label>`).join('')}</div></div>`;
    }
    let input;
    if (q.type === 'select') input = `<select data-p="${q.id}"><option value="">Select</option>${q.options.map((o) => `<option ${v === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    else input = `<input type="${q.type === 'date' ? 'date' : q.type === 'email' ? 'email' : 'text'}" data-p="${q.id}" value="${esc(v || '')}">`;
    return `<label class="field" data-pq="${q.id}"><span>${esc(q.label)}${req}</span>${input}</label>`;
  };
  const grid = page.questions.every((q) => q.field || q.type === 'signature');
  app.innerHTML = `${stepper('ptr')}${pageSteps}<form id="f" novalidate>
    ${P.page === 0 ? `<div class="card"><h2>${esc(ptrForm.title)}</h2>${ptrForm.intro.map((t) => `<p class="muted">${esc(t)}</p>`).join('')}</div>` : ''}
    <div class="section-banner">${esc(page.title)}</div>
    <div class="card">${page.text ? `<p>${esc(page.text)}</p>` : ''}
      ${grid ? `<div class="grid g2">${page.questions.filter((q) => q.type !== 'signature').map(qHtml).join('')}</div>${page.questions.filter((q) => q.type === 'signature').map(qHtml).join('')}` : page.questions.map(qHtml).join('')}
    </div>
    <div class="card"><div class="row-actions" style="margin:0">${backBtn('pback')}<span class="space"></span><span class="muted small" style="align-self:center">Page ${P.page + 1} of ${pages.length}</span>
      <button class="btn" id="go">${P.page === pages.length - 1 ? 'Submit PTR' : 'Next'}</button></div></div></form>`;
  let pad = null;
  if ($('#sig')) { pad = signaturePad($('#sig')); $('[data-clear-sig]').onclick = () => pad.clear(); }
  $$('[data-p]').forEach((el) => el.addEventListener(el.tagName === 'SELECT' || el.type === 'radio' || el.type === 'date' ? 'change' : 'input', () => {
    A[el.dataset.p] = el.value; save();
    $(`[data-pq="${el.dataset.p}"]`)?.classList.remove('invalid');
  }));
  $('#pback').onclick = () => { if (P.page > 0) { P.page--; save(); renderPtr(); window.scrollTo(0, 0); } else prev(); };
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    let first = null;
    for (const q of page.questions) {
      if (!q.required || q.type === 'heading') continue;
      const ok = q.type === 'signature' ? !pad.isEmpty() : !!String(A[q.id] || '').trim() && (q.type !== 'email' || /^\S+@\S+\.\S+$/.test(A[q.id]));
      const el = $(`[data-pq="${q.id}"]`);
      el?.classList.toggle('invalid', !ok);
      if (!ok && !first) first = el;
    }
    if (first) { first.scrollIntoView({ behavior: 'smooth', block: 'center' }); return toast('Please complete the highlighted questions', true); }
    if (P.page < pages.length - 1) { P.page++; save(); renderPtr(); window.scrollTo(0, 0); return; }
    $('#go').disabled = true;
    try {
      const r = await sapi('/ptr', { method: 'POST', body: { answers: A, signature: pad.toDataURL() } });
      state.ptrSigned = true; P.page = 0; save();
      ptrDone(r);
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
}

// ------------------------------------------------------------------ PTR
function renderPtrLegacy() {
  const p = config.ptr || {};
  const fields = p.fields || [];
  const isLink = p.mode === 'link' && p.url;
  app.innerHTML = `${stepper('ptr')}
    <form class="card" id="f" novalidate>
      <h2>${esc(p.title || 'Pre-Training Review (PTR)')}</h2>
      ${p.instructions ? `<p class="muted">${esc(p.instructions)}</p>` : ''}
      ${isLink ? `
        <div class="notice">Open the PTR form, complete it, and then come back to this page.</div>
        <p><a class="btn" href="${esc(p.url)}" target="_blank" rel="noopener">Open the PTR form</a></p>
        ${p.embed ? `<iframe src="${esc(p.url)}" style="width:100%;height:900px;border:1px solid var(--line);border-radius:10px"></iframe>` : ''}
        <label class="choice"><input type="checkbox" name="__done" required> <span>I have completed and submitted the PTR form.</span></label>`
      : fields.map(fieldHtml).join('')}
      <div class="row-actions">${backBtn()}<button class="btn" id="go">Submit PTR</button></div>
    </form>`;
  bindBack();
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const answers = {};
    let ok = true;
    if (isLink) {
      const cb = $('[name=__done]');
      if (!cb.checked) { ok = false; cb.closest('.choice').classList.add('invalid'); }
      answers['Completed via link'] = p.url;
    } else {
      for (const fd of fields) {
        const v = readField(fd);
        const empty = v == null || v === '' || (Array.isArray(v) && !v.length) || v === false;
        $(`[data-field="${fd.id}"]`)?.classList.toggle('invalid', !!(fd.required && empty));
        if (fd.required && empty) ok = false;
        answers[fd.label] = v === true ? 'Yes' : v === false ? 'No' : v;
      }
    }
    if (!ok) return toast('Please answer all required questions', true);
    $('#go').disabled = true;
    try {
      const r = await sapi('/ptr', { method: 'POST', body: { answers, mode: 'link' } });
      ptrDone(r);
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
}

function ptrDone(r) {
      if (r.handover?.showOnStudentScreen && r.handover.message) {
        app.innerHTML = `${stepper('ptr')}<div class="card"><h2>PTR submitted</h2>
          <p>Staff: open the LMS handover chat with the message ready to send.</p>
          <div class="notice">${esc(r.handover.message)}</div>
          <div class="row-actions"><button class="btn teams-btn" id="ho">Type message in LMS handover</button><button class="btn" id="nx">Continue</button></div></div>`;
        $('#ho').onclick = () => openHandover(r.handover);
        $('#nx').onclick = next;
      } else { toast('PTR submitted'); next(); }
}

function fieldHtml(f) {
  const req = f.required ? '<b class="req">*</b>' : '';
  const name = `ptr_${f.id}`;
  let input;
  switch (f.type) {
    case 'textarea': input = `<textarea name="${name}"></textarea>`; break;
    case 'select': input = `<select name="${name}"><option value="">Select</option>${(f.options || []).map((o) => `<option>${esc(o)}</option>`).join('')}</select>`; break;
    case 'radio': input = (f.options || []).map((o) => `<label class="choice"><input type="radio" name="${name}" value="${esc(o)}"><span>${esc(o)}</span></label>`).join(''); break;
    case 'multi': input = (f.options || []).map((o) => `<label class="choice"><input type="checkbox" name="${name}" value="${esc(o)}"><span>${esc(o)}</span></label>`).join(''); break;
    case 'checkbox': return `<div class="field" data-field="${f.id}"><label class="choice"><input type="checkbox" name="${name}"><span>${esc(f.label)}${req}</span></label></div>`;
    case 'date': input = `<input type="date" name="${name}">`; break;
    case 'heading': return `<h3 style="margin-top:18px">${esc(f.label)}</h3>${f.help ? `<p class="muted">${esc(f.help)}</p>` : ''}`;
    default: input = `<input type="text" name="${name}">`;
  }
  return `<div class="field" data-field="${f.id}"><span class="field-label">${esc(f.label)}${req}</span>${f.help ? `<p class="muted small">${esc(f.help)}</p>` : ''}${input}</div>`;
}
function readField(f) {
  const name = `ptr_${f.id}`;
  if (f.type === 'heading') return undefined;
  if (f.type === 'radio') return $(`[name="${name}"]:checked`)?.value || '';
  if (f.type === 'multi') return $$(`[name="${name}"]:checked`).map((x) => x.value);
  if (f.type === 'checkbox') return $(`[name="${name}"]`).checked;
  return $(`[name="${name}"]`)?.value.trim() || '';
}
function bindChoiceStyles(root) {
  root.addEventListener('change', (e) => {
    if (!e.target.matches('.choice input')) return;
    const name = e.target.name;
    $$(`.choice input[name="${CSS.escape(name)}"]`, root).forEach((i) => i.closest('.choice').classList.toggle('selected', i.checked));
  });
}

// ------------------------------------------------------------------ LLND (same page structure as the Zoho form)
const LLND_PAGES = [
  { key: 'instructions', title: 'Instruction' },
  { key: 'questions', title: 'Questions', sections: ['reading', 'writing', 'numeracy'] },
  { key: 'digital', title: 'Digital Literacy', sections: ['digital'] },
  { key: 'oral', title: 'Oral Communication Section', sections: ['listening', 'speaking'] },
  { key: 'declaration', title: 'Student Declaration' },
];

function renderLlnd() {
  const f = form();
  if (!f) {
    app.innerHTML = `${stepper('llnd')}<div class="card"><h2>LLND assessment</h2>
      <div class="notice warn">An LLND form for ${esc(course()?.code)} has not been added to the portal yet. Please let a staff member know.</div>
      <div class="row-actions"><button class="btn" id="skip">Continue</button></div></div>`;
    $('#skip').onclick = next;
    return;
  }
  state.llnd = state.llnd || { page: 0, answers: {}, date: '' };
  const L = state.llnd;
  const page = LLND_PAGES[L.page];
  const pageSteps = `<div class="stepper" style="margin-bottom:14px">${LLND_PAGES.map((p, i) => `<div class="s ${i < L.page ? 'done' : i === L.page ? 'current' : ''}"><div class="dot">${i < L.page ? '&#10003;' : i + 1}</div>${p.title}</div>`).join('')}</div>`;
  let inner = '';
  if (page.key === 'instructions') {
    const d = state.details || {};
    inner = `
      <div class="card">
        <h2>${esc(f.title)} – LLND</h2>
        <div class="grid g2">
          <div class="field"><span class="field-label">Applicant Name</span><input type="text" value="${esc(`${d.first_name} ${d.last_name}`)}" disabled></div>
          <div class="field" data-qwrap="__date"><span class="field-label">Date<b class="req">*</b></span><input type="date" id="ldate" value="${esc(L.date || '')}"></div>
        </div>
        <div class="field"><span class="field-label">Course code and Name</span><input type="text" value="${esc(f.title)}" disabled></div>
        <div class="q-instr">${renderLines(f.intro)}</div>
      </div>`;
  } else if (page.key === 'declaration') {
    inner = `
      <div class="card">
        <h2>Student Declaration</h2>
        <p><b>I declare that:</b></p>
        <ul>${(f.declaration || []).map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
        <label class="choice" id="acc-wrap"><input type="checkbox" id="acc" ${L.accepted ? 'checked' : ''}><span>I accept the declaration above.</span></label>
        <div class="grid g2" style="margin-top:12px">
          <div class="field"><span class="field-label">Student Full Name</span><input type="text" value="${esc(`${state.details.first_name} ${state.details.last_name}`)}" disabled></div>
          <div class="field" data-qwrap="__date"><span class="field-label">Date<b class="req">*</b></span><input type="date" id="ldate" value="${esc(L.date || '')}"></div>
        </div>
        <div class="field"><span class="field-label">Signature<b class="req">*</b></span>${sigHtml('sig')}</div>
      </div>`;
  } else {
    for (const key of page.sections) {
      const sec = f.sections.find((s) => s.key === key);
      if (!sec) continue;
      inner += `<div class="section-banner">${esc(sec.title)}</div>`;
      if (sec.intro?.length) {
        const intro = key === 'listening' ? sec.intro.filter((l) => !/^Listen to the audio/.test(l.t)) : sec.intro;
        if (intro.length) inner += `<details class="instructions" ${key === 'reading' ? 'open' : ''}><summary>Section instructions</summary>${renderLines(intro)}</details>`;
      }
      if (key === 'listening') {
        const audio = config.listeningAudio?.[f.code] || config.listeningAudio?.default;
        inner += `<div class="card flat"><b>Listen to the audio and answer the questions.</b>
          ${audio ? (/\.(mp3|m4a|wav|ogg)(\?|$)/i.test(audio) || /^\/api\/public\/media\//.test(audio) ? `<audio controls controlslist="nodownload" src="${esc(audio)}" style="width:100%;margin-top:10px"></audio>` : /sharepoint\.com|onedrive\.|1drv\.ms|stream\.microsoft\.com|teams\.microsoft\.com/i.test(audio) ? '<p class="muted" style="margin:8px 0 0">Your trainer will play the audio recording for you.</p>' : `<p style="margin-top:10px"><a class="btn secondary" href="${esc(audio)}" target="_blank" rel="noopener">Play the audio</a></p>`)
          : '<p class="muted" style="margin:8px 0 0">Your trainer will play the audio recording for you.</p>'}</div>`;
      }
      if (key === 'speaking') {
        inner += `<div class="card flat"><p class="muted">Your trainer or assessor will ask you these questions in person. You do not need to type anything here.</p>
          <ol>${sec.questions.map((q) => `<li>${esc(q.text.map((l) => l.t).join(' '))}</li>`).join('')}</ol></div>`;
        continue;
      }
      inner += sec.questions.map((q) => questionHtml(q, L.answers[q.id])).join('');
    }
  }
  app.innerHTML = `${stepper('llnd')}${pageSteps}<form id="f" novalidate>${inner}
    <div class="card"><div class="row-actions" style="margin:0">
      <button type="button" class="btn secondary" id="prev">&larr; Back</button>
      <span class="space"></span><span class="muted small" style="align-self:center">Page ${L.page + 1} of ${LLND_PAGES.length}</span>
      <button class="btn" id="go">${L.page === LLND_PAGES.length - 1 ? 'Submit LLND' : 'Next'}</button></div></div></form>`;

  let pad = null;
  if (page.key === 'declaration') {
    pad = signaturePad($('#sig'));
    $('[data-clear-sig]').onclick = () => pad.clear();
  }
  $$('textarea[data-words]').forEach(updateWordCount);
  $('#prev').addEventListener('click', () => { if (L.page === 0) return prev(); L.page--; save(); renderLlnd(); window.scrollTo(0, 0); });
  $('#ldate')?.addEventListener('change', (e) => { L.date = e.target.value; save(); e.target.closest('.field').classList.remove('invalid'); });
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#ldate') && !L.date) { $('#ldate').closest('.field').classList.add('invalid'); $('#ldate').focus(); return toast('Please enter the date', true); }
    if (page.key === 'declaration') {
      if (!$('#acc').checked) { $('#acc-wrap').classList.add('invalid'); return toast('Please accept the declaration', true); }
      if (pad.isEmpty()) return toast('Please sign in the signature box', true);
      L.accepted = true;
      return submitLlnd(f, pad.toDataURL());
    }
    if (page.sections && !validatePage(f, page)) return;
    L.page++; save(); renderLlnd(); window.scrollTo(0, 0);
  };
}

function questionHtml(q, val) {
  let body = '';
  const name = `q_${q.id}`;
  if (q.type === 'choice') {
    body = q.options.map((o, i) => `<label class="choice ${String(val) === String(i) ? 'selected' : ''}"><input type="radio" name="${name}" value="${i}" data-q="${q.id}" ${String(val) === String(i) ? 'checked' : ''}><span>${o.letter ? `${esc(o.letter)}. ` : ''}${esc(o.text)}</span></label>`).join('');
  } else if (q.type === 'match') {
    body = `<div class="grid" style="grid-template-columns:minmax(120px,1fr) 2fr;gap:10px;align-items:center">${q.items.map((it, i) => `
      <b>${esc(it)}</b><select data-q="${q.id}" data-i="${i}"><option value="">Select the matching option</option>
      ${q.choices.map((c, ci) => `<option value="${ci}" ${String(val?.[i]) === String(ci) ? 'selected' : ''}>${esc(c.letter)}. ${esc(c.text)}</option>`).join('')}</select>`).join('')}</div>`;
  } else {
    const text = typeof val === 'object' && val ? val.text : val;
    const words = q.words ? `data-words="${q.words.join('-')}"` : '';
    body = `<textarea data-q="${q.id}" ${words} placeholder="Type your answer here" ${q.type === 'text' && !q.words && !q.upload ? 'rows="3" style="min-height:80px"' : ''}>${esc(text || '')}</textarea>
      ${q.words ? `<div class="wordcount" data-wc="${q.id}"></div>` : ''}`;
    if (q.upload) {
      const files = memFiles[q.id] || [];
      body += `<div class="field" style="margin-top:10px"><span class="field-label">Upload file <span class="muted small">(Word document, screenshot or photo, max 1.8 MB each)</span></span>
        <input type="file" data-upload="${q.id}" multiple accept=".doc,.docx,.pdf,.png,.jpg,.jpeg,.gif,.webp,image/*">
        <div class="small muted" data-files="${q.id}">${files.map((x) => esc(x.name)).join(', ')}</div></div>`;
    }
  }
  return `<div class="q" data-qwrap="${q.id}"><div class="q-head"><div class="lbl">${esc(q.label)}</div>${renderLines(q.text)}</div><div class="q-body">${body}</div></div>`;
}

function updateWordCount(ta) {
  const [lo, hi] = ta.dataset.words.split('-').map(Number);
  const n = wordCount(ta.value);
  const el = $(`[data-wc="${ta.dataset.q}"]`);
  if (el) { el.textContent = `${n} words (aim for ${lo}–${hi})`; el.classList.toggle('bad', n > 0 && (n < lo || n > hi)); }
}

async function onAnswer(el) {
  const L = state.llnd;
  if (!L) return;
  if (el.dataset.upload) {
    const qid = el.dataset.upload;
    try {
      const list = memFiles[qid] || [];
      for (const file of el.files) list.push(await fileToDataUrl(file));
      memFiles[qid] = list;
      $(`[data-files="${qid}"]`).textContent = list.map((x) => x.name).join(', ');
      setAns(qid, (cur) => ({ text: typeof cur === 'object' && cur ? cur.text : cur || '', files: list.map((x) => x.name) }));
    } catch (e) { toast(e.message, true); el.value = ''; }
    return;
  }
  const qid = el.dataset.q;
  if (!qid) return;
  if (el.type === 'radio') setAns(qid, () => Number(el.value));
  else if (el.tagName === 'SELECT' && el.dataset.i != null) setAns(qid, (cur) => ({ ...(cur || {}), [el.dataset.i]: el.value === '' ? undefined : Number(el.value) }));
  else if (el.tagName === 'TEXTAREA') {
    const q = form().sections.flatMap((s) => s.questions).find((x) => x.id === qid);
    if (q?.upload) setAns(qid, (cur) => ({ text: el.value, files: (memFiles[qid] || []).map((x) => x.name) }));
    else setAns(qid, () => el.value);
    if (el.dataset.words) updateWordCount(el);
  }
  const w = $(`[data-qwrap="${qid}"]`);
  if (w) { w.classList.remove('invalid'); w.style.borderColor = ''; }
}
function setAns(qid, fn) { state.llnd.answers[qid] = fn(state.llnd.answers[qid]); save(); }

function answered(q, v) {
  if (q.type === 'choice') return v !== undefined && v !== null && v !== '';
  if (q.type === 'match') return v && q.items.every((_, i) => v[i] !== undefined && v[i] !== null);
  if (q.upload) return !!(v && ((v.text || '').trim() || (memFiles[q.id] || []).length));
  return !!String(v || '').trim();
}
function validatePage(f, page) {
  let first = null;
  for (const key of page.sections) {
    const sec = f.sections.find((s) => s.key === key);
    for (const q of sec?.questions || []) {
      if (q.type === 'oral') continue;
      const ok = answered(q, state.llnd.answers[q.id]);
      const el = $(`[data-qwrap="${q.id}"]`);
      el?.classList.toggle('invalid', !ok);
      if (el) el.style.borderColor = ok ? '' : 'var(--err)';
      if (!ok && !first) first = el;
    }
  }
  if (first) { first.scrollIntoView({ behavior: 'smooth', block: 'center' }); toast('Please answer every question on this page', true); return false; }
  return true;
}

async function submitLlnd(f, signature) {
  const L = state.llnd;
  const btn = $('#go');
  L.code = f.code;
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Submitting…';
  const uploads = Object.entries(memFiles).flatMap(([questionId, list]) => list.map((x) => ({ questionId, name: x.name, type: x.type, dataUrl: x.dataUrl })));
  try {
    await sapi('/llnd', { method: 'POST', body: { code: f.code, answers: L.answers, date: L.date, signature, uploads } });
    state.llndDone = true; L.page = 0; save();
    toast('LLND submitted. Thank you!');
    next();
  } catch (e) {
    toast(e.message, true); btn.disabled = false; btn.textContent = 'Submit LLND';
  }
}

// ------------------------------------------------------------------ attendance / extension declaration
function renderDeclaration() {
  const d = declaration;
  app.innerHTML = `${stepper('declaration')}
    <form class="card" id="f" novalidate>
      <h2>${esc(d.title)}</h2>
      <p class="muted">${esc(d.intro)}</p>
      <ul>${d.items.map((t) => `<li style="margin-bottom:6px">${esc(t)}</li>`).join('')}</ul>
      <label class="choice" id="acc-wrap"><input type="checkbox" id="acc"><span><b>${esc(d.acknowledgement)}</b></span></label>
      <div class="grid g2" style="margin-top:12px">
        <div class="field"><span class="field-label">Student Full Name</span><input type="text" value="${esc(`${state.details.first_name} ${state.details.last_name}`)}" disabled></div>
        <div class="field" id="ddate-wrap"><span class="field-label">Date<b class="req">*</b></span><input type="date" id="ddate" value="${esc(state.declDate || '')}"></div>
      </div>
      <div class="field"><span class="field-label">Signature<b class="req">*</b></span>${sigHtml('sig')}</div>
      <div class="row-actions">${backBtn()}<button class="btn" id="go">Sign and continue</button></div>
    </form>`;
  bindBack();
  $('#ddate').onchange = (e) => { state.declDate = e.target.value; save(); $('#ddate-wrap').classList.remove('invalid'); };
  const pad = signaturePad($('#sig'));
  $('[data-clear-sig]').onclick = () => pad.clear();
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    if (!$('#acc').checked) { $('#acc-wrap').classList.add('invalid'); return toast('Please tick the acknowledgement', true); }
    if (!state.declDate) { $('#ddate-wrap').classList.add('invalid'); return toast('Please enter the date', true); }
    if (pad.isEmpty()) return toast('Please sign in the signature box', true);
    $('#go').disabled = true;
    try {
      await sapi('/declaration', { method: 'POST', body: { accepted: true, date: state.declDate, signature: pad.toDataURL() } });
      toast('Declaration signed'); next();
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
}

// ------------------------------------------------------------------ videos (LMS style: cannot be skipped or fast-forwarded)
const fmtT = (t) => { t = Math.max(0, Math.floor(t || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const ytId = (u) => (String(u).match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/) || [])[1];
const isFile = (u) => /^\/api\/public\/media\//.test(u) || /\.(mp4|webm|m4v|mov|ogg)(\?|$)/i.test(u);
let ytReady = null;
function loadYt() {
  if (ytReady) return ytReady;
  ytReady = new Promise((res) => {
    window.onYouTubeIframeAPIReady = res;
    const sc = document.createElement('script');
    sc.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(sc);
  });
  return ytReady;
}

function renderVideos() {
  const playable = (u) => isFile(u) || !!ytId(u) || videoEmbed(u)?.kind === 'iframe';
  const vids = (config.videos || []).filter((v) => v.url && playable(v.url));
  state.videos = state.videos || {};
  state.vpos = state.vpos || {};
  vids.forEach((_, i) => { if (me.progress[`video${i + 1}`]) state.videos[i] = true; });
  const watchedAll = () => vids.every((_, i) => state.videos[i]);
  app.innerHTML = `${stepper('videos')}
    <div class="card"><p style="margin:0">Watch each video to the end. You can pause and go back, but you can't skip ahead or change the speed. Your place is saved if you leave and come back.</p></div>
    ${vids.length ? vids.map((v, i) => {
      const file = isFile(v.url), yt = ytId(v.url);
      const media = file ? `<video playsinline preload="metadata" controlslist="nodownload noplaybackrate noremoteplayback" disablepictureinpicture src="${esc(v.url)}"></video>`
        : yt ? `<div class="yt" id="yt${i}"></div>`
        : `<iframe src="${esc(videoEmbed(v.url)?.src || v.url)}" allow="autoplay; encrypted-media; fullscreen" allowfullscreen></iframe>`;
      return `<div class="card"><div class="card-head"><h3>${i + 1}. ${esc(v.title)}</h3><span class="badge ${state.videos[i] ? 'ok' : ''}" data-vbadge="${i}">${state.videos[i] ? '&#10003; Watched' : 'Not watched yet'}</span></div>
        ${v.description ? `<p class="muted">${esc(v.description)}</p>` : ''}
        <div class="lms-video" data-v="${i}" data-kind="${file ? 'file' : yt ? 'yt' : 'other'}">
          <div class="lv-stage">${media}${file || yt ? '<div class="lv-shield"></div>' : ''}</div>
          ${file || yt ? `<div class="lv-controls"><button type="button" class="lv-play" aria-label="Play">&#9654;</button>
            <div class="lv-bar" title="You can go back, but not ahead of what you have watched"><span class="lv-watched"></span><span class="lv-pos"></span></div>
            <span class="lv-time">0:00 / 0:00</span><button type="button" class="lv-fs" aria-label="Full screen">&#x26F6;</button></div>`
          : `<label class="choice" style="margin-top:10px"><input type="checkbox" data-watch="${i}" ${state.videos[i] ? 'checked' : ''}><span>I have watched this video</span></label>`}
        </div></div>`;
    }).join('') : '<div class="card"><div class="placeholder">No videos have been added yet. Please continue.</div></div>'}
    <div class="card"><div class="row-actions" style="margin:0">${backBtn()}<span class="space"></span><button class="btn" id="go" ${watchedAll() ? '' : 'disabled'}>Finish orientation</button></div>
    <p class="muted small" id="gohint" style="text-align:right;margin:8px 0 0">${watchedAll() ? '' : 'The Finish button unlocks after you have watched every video.'}</p></div>`;
  bindBack();
  const markWatched = (i) => {
    if (state.videos[i]) return;
    state.videos[i] = true; save();
    sapi('/progress', { method: 'POST', body: { key: `video${i + 1}` } }).catch(() => {});
    const bd = $(`[data-vbadge="${i}"]`);
    if (bd) { bd.className = 'badge ok'; bd.innerHTML = '&#10003; Watched'; }
    if (watchedAll()) { $('#go').disabled = false; $('#gohint').textContent = ''; toast('All videos watched. You can finish your orientation.'); }
  };
  $$('[data-watch]').forEach((cb) => { cb.onchange = () => { if (cb.checked) markWatched(Number(cb.dataset.watch)); }; });
  $$('.lms-video').forEach((wrap) => {
    const i = Number(wrap.dataset.v);
    if (wrap.dataset.kind === 'file') setupPlayer(wrap, i, fileAdapter(wrap.querySelector('video')), markWatched);
    if (wrap.dataset.kind === 'yt') loadYt().then(() => setupPlayer(wrap, i, ytAdapter(`yt${i}`, ytId(vids[i].url)), markWatched));
  });
  $('#go').onclick = async () => {
    if (!watchedAll()) return toast('Please watch every video to the end', true);
    $('#go').disabled = true;
    try { await sapi('/progress', { method: 'POST', body: { key: 'completed' } }); next(); }
    catch (e) { toast(e.message, true); $('#go').disabled = false; }
  };
}

function fileAdapter(v) {
  v.addEventListener('contextmenu', (e) => e.preventDefault());
  v.addEventListener('ratechange', () => { if (v.playbackRate !== 1) v.playbackRate = 1; });
  const endCbs = [];
  v.addEventListener('ended', () => endCbs.forEach((f) => f()));
  return {
    ready: (cb) => (v.readyState >= 1 ? cb() : v.addEventListener('loadedmetadata', cb, { once: true })),
    play: () => v.play(), pause: () => v.pause(), paused: () => v.paused,
    time: () => v.currentTime, duration: () => v.duration || 0, seek: (t) => { v.currentTime = t; },
    onEnd: (fn) => endCbs.push(fn),
    onState: (fn) => { v.addEventListener('play', fn); v.addEventListener('pause', fn); },
    onSeeking: (fn) => v.addEventListener('seeking', fn),
  };
}

function ytAdapter(elId, id) {
  const readyCbs = [], endCbs = [], stateCbs = [];
  let isReady = false;
  const player = new YT.Player(elId, {
    videoId: id,
    playerVars: { controls: 0, disablekb: 1, rel: 0, modestbranding: 1, playsinline: 1, fs: 0, iv_load_policy: 3 },
    events: {
      onReady: () => { isReady = true; readyCbs.forEach((f) => f()); },
      onStateChange: (e) => { stateCbs.forEach((f) => f()); if (e.data === 0) endCbs.forEach((f) => f()); },
      onPlaybackRateChange: () => { if (player.getPlaybackRate() !== 1) player.setPlaybackRate(1); },
    },
  });
  return {
    ready: (cb) => (isReady ? cb() : readyCbs.push(cb)),
    play: () => player.playVideo(), pause: () => player.pauseVideo(), paused: () => player.getPlayerState?.() !== 1,
    time: () => player.getCurrentTime?.() || 0, duration: () => player.getDuration?.() || 0, seek: (t) => player.seekTo(t, true),
    onEnd: (fn) => endCbs.push(fn),
    onState: (fn) => stateCbs.push(fn),
    onSeeking: () => {},
  };
}

// Shared LMS controls: play/pause, progress bar (backwards only), full screen. Forward seeking is blocked.
function setupPlayer(wrap, i, P, markWatched) {
  const done = () => !!state.videos[i];
  let max = done() ? Infinity : Number(state.vpos[i] || 0);
  const play = wrap.querySelector('.lv-play'), bar = wrap.querySelector('.lv-bar'), time = wrap.querySelector('.lv-time');
  const pos = wrap.querySelector('.lv-pos'), watched = wrap.querySelector('.lv-watched');
  let lastSave = 0;
  const draw = () => {
    const d = P.duration(), t = P.time();
    if (d) { pos.style.width = `${(t / d) * 100}%`; watched.style.width = `${(Math.min(max, d) / d) * 100}%`; }
    time.textContent = `${fmtT(t)} / ${fmtT(d)}`;
    play.innerHTML = P.paused() ? '&#9654;' : '&#10074;&#10074;';
  };
  const tick = () => {
    if (!document.body.contains(wrap)) { clearInterval(timer); return; }
    const t = P.time();
    if (!done()) {
      if (t > max + 1.5) { P.seek(max); toast("You can't skip ahead in this video"); }
      else if (!P.paused()) max = Math.max(max, t);
      if (Date.now() - lastSave > 3000) { state.vpos[i] = max; save(); lastSave = Date.now(); }
    }
    draw();
  };
  P.ready(() => { if (!done() && max > 0) P.seek(Math.min(max, Math.max(0, P.duration() - 2))); draw(); });
  P.onSeeking(() => { if (!done() && P.time() > max + 1.5) P.seek(max); });
  P.onState(draw);
  P.onEnd(() => {
    const d = P.duration();
    if (done() || max >= d - 2.5) { max = Infinity; markWatched(i); } else P.seek(max);
    draw();
  });
  const timer = setInterval(tick, 400);
  const toggle = () => (P.paused() ? P.play() : P.pause());
  play.onclick = toggle;
  wrap.querySelector('.lv-shield').onclick = toggle;
  bar.onclick = (e) => {
    const r = bar.getBoundingClientRect(), d = P.duration();
    const target = ((e.clientX - r.left) / r.width) * d;
    if (done() || target <= max) P.seek(target);
    else toast("You can only go back to parts you've already watched");
  };
  wrap.querySelector('.lv-fs').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : wrap.requestFullscreen?.());
}

init();
