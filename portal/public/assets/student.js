// Student orientation flow: details -> PTR -> LLND -> declaration -> videos -> done.
import { $, $$, esc, api, toast, today, signaturePad, sigHtml, fileToDataUrl, videoEmbed, renderLines, wordCount, openHandover, fmtDate } from './common.js';

const app = $('#app');
const KEY = 'orientation-v1';
let config, forms, declaration;
let state = load();
const memFiles = {}; // uploads stay in memory (too big for localStorage)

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
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>Portal not ready</h2><p class="muted">${esc(e.message)}</p></div>`;
    return;
  }
  $('#org').textContent = config.orgName;
  document.title = `${config.orgName} - Orientation`;
  if (config.logoUrl) $('#logo').outerHTML = `<img src="${esc(config.logoUrl)}" alt="">`;
  else $('#logo').textContent = (config.orgName || 'O')[0];
  bindChoiceStyles(app);
  app.addEventListener('input', (e) => { if (state.step === 'llnd' && e.target.tagName === 'TEXTAREA') onAnswer(e.target); });
  app.addEventListener('change', (e) => {
    if (state.step === 'llnd' && e.target.tagName !== 'TEXTAREA') onAnswer(e.target);
    const i = e.target.dataset.watch;
    if (i == null) return;
    state.videos[i] = e.target.checked; save();
    if (e.target.checked) api(`public/students/${state.studentId}/progress`, { method: 'POST', body: { key: `video${Number(i) + 1}` } }).catch(() => {});
  });
  route();
}

function route() {
  window.scrollTo(0, 0);
  if (!state.studentId) return state.step === 'details' ? renderDetails() : renderWelcome();
  const s = state.step || 'ptr';
  if (s === 'ptr') return renderPtr();
  if (s === 'llnd') return renderLlnd();
  if (s === 'declaration') return renderDeclaration();
  if (s === 'videos') return renderVideos();
  if (s === 'done') return renderDone();
  return renderWelcome();
}
function go(step) { state.step = step; save(); route(); }
function next() {
  const list = steps();
  const i = list.indexOf(state.step);
  go(list[i + 1] || 'done');
}

function stepper(current) {
  const list = steps();
  const ci = current === 'done' ? list.length : list.indexOf(current);
  return `<div class="stepper">${list.map((s, i) => `<div class="s ${i < ci ? 'done' : i === ci ? 'current' : ''}"><div class="dot">${i < ci ? '&#10003;' : i + 1}</div>${STEP_META[s].title}</div>`).join('')}</div>`;
}

// ------------------------------------------------------------------ welcome + details
function renderWelcome() {
  const list = steps().slice(1);
  app.innerHTML = `
    <section class="hero">
      <h1>Welcome to your orientation</h1>
      <p>${esc(config.welcome)}</p>
      <div class="steps-list">
        <div class="it"><b>1. Your details</b><span class="small">Name, contact and course</span></div>
        ${list.map((s, i) => `<div class="it"><b>${i + 2}. ${STEP_META[s].title}</b><span class="small">${{ ptr: 'Tell us about your study goals', llnd: 'Reading, writing, numeracy, digital and oral', declaration: 'Attendance and extension conditions', videos: 'Watch the orientation videos' }[s]}</span></div>`).join('')}
      </div>
    </section>
    <div class="card">
      <h2>Ready to begin?</h2>
      <p class="muted">Your progress is saved on this device, so you can continue if the page is closed.</p>
      <div class="row-actions" style="justify-content:flex-start"><button class="btn lg" id="start">Start orientation</button></div>
    </div>`;
  $('#start').onclick = () => go('details');
}

function renderDetails() {
  const d = state.details || {};
  app.innerHTML = `${stepper('details')}
    <form class="card" id="f" novalidate>
      <h2>Your details</h2>
      <p class="muted">Please enter your details exactly as they appear on your enrolment.</p>
      <div class="grid g2">
        <label class="field"><span>First name<b class="req">*</b></span><input type="text" name="first_name" required autocomplete="given-name" value="${esc(d.first_name)}"></label>
        <label class="field"><span>Last name<b class="req">*</b></span><input type="text" name="last_name" required autocomplete="family-name" value="${esc(d.last_name)}"></label>
        <label class="field"><span>Email<b class="req">*</b></span><input type="email" name="email" required autocomplete="email" value="${esc(d.email)}"></label>
        <label class="field"><span>Mobile number<b class="req">*</b></span><input type="tel" name="phone" required autocomplete="tel" value="${esc(d.phone)}"></label>
        <label class="field"><span>Date of birth<b class="req">*</b></span><input type="date" name="dob" required value="${esc(d.dob)}"></label>
        <label class="field"><span>Student ID <span class="muted small">(if you have one)</span></span><input type="text" name="student_number" value="${esc(d.student_number)}"></label>
        <label class="field"><span>USI <span class="muted small">(Unique Student Identifier, if known)</span></span><input type="text" name="usi" value="${esc(d.usi)}"></label>
        <label class="field"><span>Nationality</span><input type="text" name="nationality" value="${esc(d.nationality)}"></label>
      </div>
      <label class="field"><span>Course code and Name<b class="req">*</b></span>
        <select name="course_code" required><option value="">Select your course</option>
          ${config.courses.map((c) => `<option value="${esc(c.code)}" ${d.course_code === c.code ? 'selected' : ''}>${esc(c.code)} – ${esc(c.name)}</option>`).join('')}
        </select></label>
      <div class="row-actions"><button type="button" class="btn secondary" id="back">Back</button><button class="btn" id="go">Continue</button></div>
    </form>`;
  $('#back').onclick = () => { state.step = null; save(); route(); };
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
      const { id } = await api('public/students', { method: 'POST', body: data });
      state = { studentId: id, details: data, course: data.course_code, step: steps()[1] };
      save(); route();
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
}

// ------------------------------------------------------------------ PTR
function renderPtr() {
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
      <div class="row-actions"><button class="btn" id="go">Submit PTR</button></div>
    </form>`;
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
      const r = await api(`public/students/${state.studentId}/ptr`, { method: 'POST', body: { answers } });
      if (r.handover?.showOnStudentScreen && r.handover.message) {
        app.innerHTML = `${stepper('ptr')}<div class="card"><h2>PTR submitted</h2>
          <p>Staff: open the LMS handover chat with the message ready to send.</p>
          <div class="notice">${esc(r.handover.message)}</div>
          <div class="row-actions"><button class="btn teams-btn" id="ho">Type message in LMS handover</button><button class="btn" id="nx">Continue</button></div></div>`;
        $('#ho').onclick = () => openHandover(r.handover);
        $('#nx').onclick = next;
      } else { toast('PTR submitted'); next(); }
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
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
  state.llnd = state.llnd || { page: 0, answers: {}, date: today() };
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
          <div class="field"><span class="field-label">Date</span><input type="text" value="${esc(fmtDate(L.date))}" disabled></div>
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
          <div class="field"><span class="field-label">Date</span><input type="text" value="${esc(fmtDate(L.date))}" disabled></div>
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
          ${audio ? (/\.(mp3|m4a|wav|ogg)(\?|$)/i.test(audio) ? `<audio controls src="${esc(audio)}" style="width:100%;margin-top:10px"></audio>` : `<p style="margin-top:10px"><a class="btn secondary" href="${esc(audio)}" target="_blank" rel="noopener">Play the audio</a></p>`)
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
      ${L.page > 0 ? '<button type="button" class="btn secondary" id="prev">Back</button>' : ''}
      <span class="space"></span><span class="muted small" style="align-self:center">Page ${L.page + 1} of ${LLND_PAGES.length}</span>
      <button class="btn" id="go">${L.page === LLND_PAGES.length - 1 ? 'Submit LLND' : 'Next'}</button></div></div></form>`;

  let pad = null;
  if (page.key === 'declaration') {
    pad = signaturePad($('#sig'));
    $('[data-clear-sig]').onclick = () => pad.clear();
  }
  $$('textarea[data-words]').forEach(updateWordCount);
  $('#prev')?.addEventListener('click', () => { L.page--; save(); renderLlnd(); window.scrollTo(0, 0); });
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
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
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Submitting…';
  const uploads = Object.entries(memFiles).flatMap(([questionId, list]) => list.map((x) => ({ questionId, name: x.name, type: x.type, dataUrl: x.dataUrl })));
  try {
    await api(`public/students/${state.studentId}/llnd`, { method: 'POST', body: { code: f.code, answers: L.answers, date: L.date, signature, uploads } });
    state.llndDone = true; delete state.llnd; save();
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
        <div class="field"><span class="field-label">Date</span><input type="text" value="${esc(fmtDate(today()))}" disabled></div>
      </div>
      <div class="field"><span class="field-label">Signature<b class="req">*</b></span>${sigHtml('sig')}</div>
      <div class="row-actions"><button class="btn" id="go">Sign and continue</button></div>
    </form>`;
  const pad = signaturePad($('#sig'));
  $('[data-clear-sig]').onclick = () => pad.clear();
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    if (!$('#acc').checked) { $('#acc-wrap').classList.add('invalid'); return toast('Please tick the acknowledgement', true); }
    if (pad.isEmpty()) return toast('Please sign in the signature box', true);
    $('#go').disabled = true;
    try {
      await api(`public/students/${state.studentId}/declaration`, { method: 'POST', body: { accepted: true, signature: pad.toDataURL() } });
      toast('Declaration signed'); next();
    } catch (err) { toast(err.message, true); $('#go').disabled = false; }
  };
}

// ------------------------------------------------------------------ videos
function renderVideos() {
  const vids = config.videos || [];
  state.videos = state.videos || {};
  app.innerHTML = `${stepper('videos')}
    <div class="card"><h2>Orientation videos</h2><p class="muted">Please watch both videos, then tick the box under each one.</p></div>
    ${vids.map((v, i) => {
      const em = videoEmbed(v.url);
      const player = !em ? `<div class="placeholder">Video coming soon. Staff will add the link.</div>`
        : em.kind === 'iframe' ? `<div class="video-frame"><iframe src="${esc(em.src)}" allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen></iframe></div>`
        : em.kind === 'video' ? `<div class="video-frame"><video controls src="${esc(em.src)}" data-v="${i}"></video></div>`
        : `<p><a class="btn secondary" href="${esc(em.src)}" target="_blank" rel="noopener">Open the video</a></p>`;
      return `<div class="card"><h3>${i + 1}. ${esc(v.title)}</h3>${v.description ? `<p class="muted">${esc(v.description)}</p>` : ''}${player}
        <label class="choice ${state.videos[i] ? 'selected' : ''}"><input type="checkbox" data-watch="${i}" ${state.videos[i] ? 'checked' : ''} ${!v.url ? '' : ''}><span>I have watched this video</span></label></div>`;
    }).join('')}
    <div class="card"><div class="row-actions" style="margin:0"><button class="btn" id="go">Finish orientation</button></div></div>`;
  $$('video[data-v]').forEach((el) => el.addEventListener('ended', () => { const cb = $(`[data-watch="${el.dataset.v}"]`); cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); }));
  $('#go').onclick = async () => {
    const missing = vids.filter((v, i) => v.url && !state.videos[i]);
    if (missing.length) return toast('Please watch each video and tick the box under it', true);
    await api(`public/students/${state.studentId}/progress`, { method: 'POST', body: { key: 'completed' } }).catch(() => {});
    go('done');
  };
}

function renderDone() {
  app.innerHTML = `${stepper('done')}
    <div class="card" style="text-align:center;padding:40px">
      <div style="font-size:48px;color:var(--ok)">&#10003;</div>
      <h2>Orientation complete</h2>
      <p class="muted">Thank you, ${esc(state.details?.first_name || '')}. Your forms have been sent to our team. A staff member will contact you about your timetable and next steps.</p>
      <div class="row-actions" style="justify-content:center"><button class="btn secondary" id="new">Start a new orientation on this device</button></div>
    </div>`;
  $('#new').onclick = () => { reset(); route(); };
}

init();
