// Shared helpers for the student and staff pages (no build step, plain ES modules).
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) { const e = new Error((data && data.error) || `Request failed (${res.status})`); e.status = res.status; e.code = data?.code; throw e; }
  return data;
}

let toastTimer;
export function toast(msg, isErr = false) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = `show${isErr ? ' err' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, isErr ? 6000 : 3000);
}

export const today = () => new Date().toISOString().slice(0, 10);
export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  if (isNaN(d)) return iso;
  return d.toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
}
export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  if (isNaN(d)) return iso;
  return d.toLocaleString('en-AU', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export const money = (n) => (Number(n) || 0).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });

/** Signature pad on a <canvas>. Returns { isEmpty(), toDataURL(), clear() }. */
export function signaturePad(canvas) {
  const ctx = canvas.getContext('2d');
  let drawing = false, empty = true, last = null;
  function resize() {
    const r = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const img = empty ? null : canvas.toDataURL();
    canvas.width = r.width * ratio; canvas.height = r.height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#1b2a5c';
    if (img) { const i = new Image(); i.onload = () => ctx.drawImage(i, 0, 0, r.width, r.height); i.src = img; }
  }
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; empty = false;
    canvas.parentElement.querySelector('.sig-hint')?.classList.add('hidden');
  });
  const stop = () => { drawing = false; };
  canvas.addEventListener('pointerup', stop); canvas.addEventListener('pointercancel', stop);
  window.addEventListener('resize', resize);
  setTimeout(resize, 0);
  return {
    isEmpty: () => empty,
    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); empty = true; canvas.parentElement.querySelector('.sig-hint')?.classList.remove('hidden'); },
    toDataURL() {
      // export at a fixed 600x200 size with a transparent background
      const out = document.createElement('canvas'); out.width = 600; out.height = 200;
      out.getContext('2d').drawImage(canvas, 0, 0, 600, 200);
      return out.toDataURL('image/png');
    },
  };
}

export function sigHtml(id) {
  return `<div class="sig-wrap"><canvas id="${id}"></canvas><span class="sig-hint">Sign here with your mouse, finger or stylus</span></div>
    <button type="button" class="btn ghost small" data-clear-sig="${id}">Clear signature</button>`;
}

/** Read a File as a data URL, shrinking large images so they fit in the database. */
export async function fileToDataUrl(file, maxBytes = 1_800_000) {
  const read = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
  if (file.type.startsWith('image/') && file.size > 600_000) {
    const url = await read(file);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = img.width * scale; c.height = img.height * scale;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const out = c.toDataURL('image/jpeg', 0.85);
    return { dataUrl: out, type: 'image/jpeg', name: file.name.replace(/\.\w+$/, '.jpg') };
  }
  if (file.size > maxBytes) throw new Error(`"${file.name}" is larger than ${(maxBytes / 1e6).toFixed(1)} MB. Please choose a smaller file.`);
  return { dataUrl: await read(file), type: file.type || 'application/octet-stream', name: file.name };
}

/** Turn a video link into an embeddable URL where possible. */
export function videoEmbed(url) {
  if (!url) return null;
  let m = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/);
  if (m) return { kind: 'iframe', src: `https://www.youtube-nocookie.com/embed/${m[1]}?rel=0` };
  m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (m) return { kind: 'iframe', src: `https://player.vimeo.com/video/${m[1]}` };
  if (/\.(mp4|webm|ogg)(\?|$)/i.test(url)) return { kind: 'video', src: url };
  m = url.match(/drive\.google\.com\/file\/d\/([\w-]+)/);
  if (m) return { kind: 'iframe', src: `https://drive.google.com/file/d/${m[1]}/preview` };
  if (/sharepoint\.com|stream\.microsoft\.com/i.test(url)) return { kind: 'link', src: url };
  return { kind: 'link', src: url };
}

/** Build the Teams deep link that opens the LMS handover chat with the message typed but not sent. */
export function teamsHandoverLink(h) {
  const users = String(h.users || '').split(/[;,\s]+/).filter(Boolean);
  if (users.length) {
    const p = new URLSearchParams();
    p.set('users', users.join(','));
    if (h.topic && users.length > 1) p.set('topicName', h.topic);
    p.set('message', h.message || '');
    return `https://teams.microsoft.com/l/chat/0/0?${p.toString().replace(/\+/g, '%20')}`;
  }
  if (h.chatLink) return h.chatLink;
  return null;
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  }
}

/** Opens the LMS handover chat in Teams with the message pre-typed, and also copies it so it can be pasted. */
export async function openHandover(h) {
  await copyText(h.message || '');
  const link = teamsHandoverLink(h);
  if (link) window.open(link, '_blank', 'noopener');
  toast(link ? 'Message copied and Teams opened. Check it, then press Send in Teams when ready.' : 'Message copied. Set up the LMS handover chat in Settings to open Teams automatically.');
  return !!link;
}

/** Render the question text lines produced by tools/build_llnd.py. */
export function renderLines(lines) {
  let html = '', list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const l of lines || []) {
    if (l.k === 'bullet' || l.k === 'num') {
      const tag = l.k === 'bullet' ? 'ul' : 'ol';
      if (list !== tag) { close(); html += `<${tag}>`; list = tag; }
      html += `<li>${esc(l.t)}</li>`;
      continue;
    }
    close();
    if (l.k === 'table') html += `<table class="data">${l.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
    else if (l.k === 'img') html += `<p><img src="${esc(l.src)}" alt="" style="max-width:100%"></p>`;
    else html += `<p>${esc(l.t)}</p>`;
  }
  close();
  return html;
}

export function wordCount(s) { return (String(s || '').trim().match(/\S+/g) || []).length; }
