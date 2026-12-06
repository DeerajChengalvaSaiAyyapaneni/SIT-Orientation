// Writes a student's answers onto the pre-rendered PDF of the original document.
// The PDF template (public/llnd/pdf/<code>.pdf) is the original Word document rendered page for page,
// and <code>.json holds where every answer box, field, tick box and signature sits (tools/build_pdf_templates.py).
// Works in the browser (window.PDFLib + window.fontkit) and in Node for testing (pass libs explicitly).

/**
 * @param {object} o
 * @param {ArrayBuffer|Uint8Array} o.template  PDF bytes
 * @param {object} o.map                       positions JSON
 * @param {Uint8Array} o.fontBytes             TTF for the filled-in text (Carlito, metric-compatible with Calibri)
 * @param {object} o.values                    { fields:{}, answers:{}, marking:{}, outcomes:{}, signaturePng:Uint8Array|null }
 * @param {object} [o.libs]                    { PDFLib, fontkit }
 * @returns {Promise<Uint8Array>}
 */
export async function fillPdf({ template, map, fontBytes, values, libs }) {
  const { PDFDocument, rgb } = libs?.PDFLib || globalThis.PDFLib;
  const fontkit = libs?.fontkit || globalThis.fontkit;
  const pdf = await PDFDocument.load(template);
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(fontBytes, { subset: false, features: { liga: false, rlig: false, calt: false } });
  const pages = pdf.getPages();
  const H = (p) => pages[p].getHeight();
  const ink = rgb(0.05, 0.08, 0.2);
  const overflow = [];
  const sig = values.signaturePng && values.signaturePng.length > 100 ? await pdf.embedPng(values.signaturePng) : null;

  const clean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[^\n\t\x20-￿]/g, '')
    .split('').map((ch) => (ch === '\n' || font.getCharacterSet?.().includes?.(ch.codePointAt(0)) !== false ? ch : '?')).join('');

  function wrap(text, size, width) {
    const out = [];
    for (const para of clean(text).split('\n')) {
      const words = para.replace(/\t/g, '    ').split(/(\s+)/);
      let line = '';
      for (const w of words) {
        const test = line + w;
        if (font.widthOfTextAtSize(test, size) <= width || !line.trim()) {
          // break very long words
          if (font.widthOfTextAtSize(test, size) > width && !line.trim()) {
            let chunk = '';
            for (const ch of test) {
              if (font.widthOfTextAtSize(chunk + ch, size) > width) { out.push(chunk); chunk = ''; }
              chunk += ch;
            }
            line = chunk;
          } else line = test;
        } else { out.push(line.trimEnd()); line = w.trimStart(); }
      }
      out.push(line.trimEnd());
    }
    return out;
  }

  // Text inside a box: shrink to fit; anything that still doesn't fit goes to a continuation page.
  function boxText(e, text, label, { maxSize = 11, minSize = 7.5 } = {}) {
    const b = e.box;
    const x = e.x;
    const width = (b ? b.x1 : 560) - x - 4;
    const bottom = b ? b.bottom - 2 : e.y + 4;
    for (let size = maxSize; size >= minSize; size -= 0.5) {
      const lh = size * 1.22;
      const first = b ? Math.max(e.y + size * 0.35, b.top + size + 1.5) : e.y;
      const lines = wrap(text, size, width);
      const cap = Math.max(1, Math.floor((bottom - size * 0.25 - first) / lh) + 1);
      if (lines.length <= cap || size - 0.5 < minSize) {
        const shown = lines.length <= cap ? lines : lines.slice(0, cap - 1).concat('(continued on the last page)');
        shown.forEach((ln, i) => pages[e.page].drawText(ln, { x, y: H(e.page) - (first + i * lh), size, font, color: ink }));
        if (lines.length > cap) overflow.push({ label, text });
        return;
      }
    }
  }

  function inline(e, text) {
    if (!text) return;
    const size = Math.min(11, e.size || 11);
    if (e.box) return boxText(e, text, '', { maxSize: size, minSize: 6.5 });
    const width = 560 - e.x;
    let s = size;
    while (s > 6.5 && font.widthOfTextAtSize(clean(text), s) > width) s -= 0.5;
    pages[e.page].drawText(clean(text).replace(/\n/g, ' '), { x: e.x, y: H(e.page) - e.y, size: s, font, color: ink });
  }

  const labelFor = values.labels || {};
  for (const [key, list] of Object.entries(map.fields)) {
    const [kind, name] = [key[0], key.slice(2)];
    for (const e of list) {
      if (kind === 'f') inline(e, values.fields?.[name]);
      else if (kind === 'm') inline(e, values.marking?.[name]);
      else if (kind === 'a') { const t = values.answers?.[name]; if (t) boxText(e, t, labelFor[name] || name); }
      else if (kind === 'c') {
        const i = name.lastIndexOf('_');
        if (values.outcomes?.[name.slice(0, i)] === name.slice(i + 1)) {
          const p = pages[e.page], h = H(e.page);
          const x0 = e.x + 1.6, x1 = e.x + (e.w || 9) - 1.6, y0 = h - e.y + 2.2, y1 = h - (e.top ?? e.y - 9) - 2.2;
          p.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: 1.1, color: ink });
          p.drawLine({ start: { x: x0, y: y1 }, end: { x: x1, y: y0 }, thickness: 1.1, color: ink });
        }
      } else if (kind === 't') {
        const i = name.lastIndexOf('_');
        if (String(values.choices?.[name.slice(0, i)] ?? '') === name.slice(i + 1)) {
          const p = pages[e.page], h = H(e.page), b = e.box;
          // a tick mark centred in its table cell (or at the marker when there is no cell)
          const sz = b ? Math.max(6, Math.min(10, b.bottom - b.top - 4, b.x1 - b.x0 - 4)) : 9;
          const cx = b ? (b.x0 + b.x1) / 2 : e.x + sz / 2, cy = b ? (b.top + b.bottom) / 2 : e.y - sz / 2;
          const x = cx - sz / 2, y = h - (cy + sz / 2); // bottom-left of the tick's square
          p.drawLine({ start: { x, y: y + sz * 0.45 }, end: { x: x + sz * 0.35, y: y + sz * 0.05 }, thickness: 1.5, color: ink });
          p.drawLine({ start: { x: x + sz * 0.35, y: y + sz * 0.05 }, end: { x: x + sz, y: y + sz }, thickness: 1.5, color: ink });
        }
      } else if (kind === 's') {
        if (sig) {
          const b = e.box;
          let hgt = b ? Math.min(34, b.bottom - b.top - 4) : 34;
          let wid = (sig.width / sig.height) * hgt;
          if (b && wid > b.x1 - b.x0 - 6) { wid = b.x1 - b.x0 - 6; hgt = wid * (sig.height / sig.width); }
          const top = b ? b.top + Math.max(2, (b.bottom - b.top - hgt) / 2) : e.y - 6;
          pages[e.page].drawImage(sig, { x: b ? b.x0 + 3 : e.x + 2, y: H(e.page) - top - hgt, width: wid, height: hgt });
        } else if (values.fields?.signature_text) inline(e, values.fields.signature_text);
      }
    }
  }

  // Continuation pages for long answers
  if (overflow.length) {
    const [w, h] = map.pageSize || [612, 792];
    let page = pdf.addPage([w, h]);
    let y = h - 60;
    const write = (txt, size, gap = 1.25) => {
      for (const ln of wrap(txt, size, w - 120)) {
        if (y < 60) { page = pdf.addPage([w, h]); y = h - 60; }
        page.drawText(ln, { x: 60, y, size, font, color: ink }); y -= size * gap;
      }
    };
    write('Continued answers', 15); y -= 8;
    for (const o of overflow) { write(o.label, 11.5); write(o.text, 10.5); y -= 12; }
  }
  return pdf.save();
}
