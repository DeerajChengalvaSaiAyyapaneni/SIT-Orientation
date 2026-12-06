// Fill a tokenised LLND .docx template with a student's answers.
// The template already holds {{f:name}} / {{a:reading_q1}} tokens (made by tools/build_llnd.py),
// so we only rewrite word/document.xml and copy every other zip entry byte-for-byte.
// No dependencies: uses the runtime's CompressionStream / DecompressionStream.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
const inflate = (b) => pipe(b, new DecompressionStream('deflate-raw'));
const deflate = (b) => pipe(b, new CompressionStream('deflate-raw'));

function readEntries(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Bad central directory');
    const method = dv.getUint16(p + 10, true);
    const time = dv.getUint16(p + 12, true), date = dv.getUint16(p + 14, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const nameBytes = buf.subarray(p + 46, p + 46 + nlen);
    const lnlen = dv.getUint16(lho + 26, true), lxlen = dv.getUint16(lho + 28, true);
    const dataStart = lho + 30 + lnlen + lxlen;
    entries.push({ name: dec.decode(nameBytes), nameBytes, method, time, date, crc, csize, usize,
      data: buf.subarray(dataStart, dataStart + csize) });
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

function writeZip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const lh = new Uint8Array(30 + e.nameBytes.length);
    const dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0, true);
    dv.setUint16(8, e.method, true); dv.setUint16(10, e.time, true); dv.setUint16(12, e.date, true);
    dv.setUint32(14, e.crc, true); dv.setUint32(18, e.csize, true); dv.setUint32(22, e.usize, true);
    dv.setUint16(26, e.nameBytes.length, true); dv.setUint16(28, 0, true);
    lh.set(e.nameBytes, 30);
    const ch = new Uint8Array(46 + e.nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true); cv.setUint16(10, e.method, true); cv.setUint16(12, e.time, true);
    cv.setUint16(14, e.date, true); cv.setUint32(16, e.crc, true); cv.setUint32(20, e.csize, true);
    cv.setUint32(24, e.usize, true); cv.setUint16(28, e.nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(e.nameBytes, 46);
    parts.push(lh, e.data);
    central.push(ch);
    offset += lh.length + e.data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end]);
}

export function escapeXml(s) {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Text inside a run: newlines become line breaks, tabs become tabs.
function runText(value) {
  return escapeXml(value).replace(/\r\n?/g, '\n')
    .split('\n').map((l) => l.replace(/\t/g, '</w:t><w:tab/><w:t xml:space="preserve">'))
    .join('</w:t><w:br/><w:t xml:space="preserve">');
}

function signatureXml(w, h, id = 9001) {
  const cx = Math.round(w), cy = Math.round(h);
  return '</w:t><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
    '<wp:docPr id="' + id + '" name="Student signature"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:nvPicPr><pic:cNvPr id="' + id + '" name="signature.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdPortalSig1"/>' +
    '<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing><w:t xml:space="preserve">';
}

async function readText(e) {
  return new TextDecoder().decode(e.method === 8 ? await inflate(e.data) : e.data);
}
async function writeText(e, str) {
  const out = new TextEncoder().encode(str);
  e.usize = out.length; e.crc = crc32(out);
  e.data = await deflate(out); e.csize = e.data.length; e.method = 8;
}

/**
 * Fill a tokenised template.
 * Tokens: {{f:x}} student fields, {{a:x}} answers, {{m:x}} assessor marking text,
 *         {{c:QID_y|n}} outcome checkboxes, {{t:QID_value}} a tick when choices[QID] === value, {{s:student_sig}} signature image.
 * @param {Uint8Array} template
 * @param {{fields?:object, answers?:object, marking?:object, outcomes?:object, signaturePng?:Uint8Array}} data
 *   outcomes: { reading_q1: 'y' | 'n' }
 * @returns {Promise<Blob>}
 */
export async function fillDocx(template, { fields = {}, answers = {}, marking = {}, outcomes = {}, choices = {}, signaturePng = null }) {
  const entries = readEntries(template);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) throw new Error('word/document.xml missing');
  let xml = await readText(doc);
  const sig = signaturePng && signaturePng.length > 100 ? signaturePng : null;
  let sigN = 0;
  xml = xml.replace(/\{\{([afmcst]):([a-zA-Z0-9_]+)\}\}/g, (_, kind, key) => {
    if (kind === 'f') return runText(fields[key]);
    if (kind === 'a') return runText(answers[key]);
    if (kind === 'm') return runText(marking[key]);
    if (kind === 'c') {
      const i = key.lastIndexOf('_');
      return outcomes[key.slice(0, i)] === key.slice(i + 1) ? '\u2612' : '\u2610';
    }
    if (kind === 't') {
      const i = key.lastIndexOf('_');
      return String(choices[key.slice(0, i)] ?? '') === key.slice(i + 1) ? '\u2713' : '';
    }
    if (kind === 's') return sig ? signatureXml(1645920, 548640, 9001 + sigN++) : runText(fields.signature_text || '');
    return '';
  });
  await writeText(doc, xml);
  if (sig) {
    const rels = entries.find((e) => e.name === 'word/_rels/document.xml.rels');
    let r = await readText(rels);
    r = r.replace('</Relationships>', '<Relationship Id="rIdPortalSig1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/portal_signature.png"/></Relationships>');
    await writeText(rels, r);
    const ct = entries.find((e) => e.name === '[Content_Types].xml');
    let c = await readText(ct);
    if (!/Extension="png"/i.test(c)) {
      c = c.replace('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/>');
      await writeText(ct, c);
    }
    const name = new TextEncoder().encode('word/media/portal_signature.png');
    entries.push({ name: 'word/media/portal_signature.png', nameBytes: name, method: 0, time: doc.time, date: doc.date,
      crc: crc32(sig), csize: sig.length, usize: sig.length, data: sig });
  }
  return writeZip(entries);
}

// Turn the stored answers into the strings written in each answer box.
export function answerStrings(form, answers) {
  const out = {};
  for (const s of form.sections) {
    for (const q of s.questions) {
      const v = answers[q.id];
      if (v == null || v === '') continue;
      if (q.type === 'choice') {
        const o = q.options[Number(v)];
        out[q.id] = o ? (o.letter ? `${o.letter}. ${o.text}` : o.text) : String(v);
      } else if (q.type === 'match') {
        out[q.id] = q.items.map((it, i) => {
          const c = q.choices[Number(v?.[i])];
          return `${it} \u2192 ${c ? `${c.letter}. ${c.text}` : ''}`;
        }).join('\n');
      } else if (typeof v === 'object') {
        out[q.id] = [v.text || '', ...(v.files || []).map((f) => `[Attached file: ${f}]`)].filter(Boolean).join('\n');
      } else out[q.id] = String(v);
    }
  }
  return out;
}
