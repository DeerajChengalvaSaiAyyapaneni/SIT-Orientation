"""Build pixel-faithful PDF templates from the tokenised Word templates.

For every template .docx in a folder (e.g. public/llnd/templates):
  1. gives each answer box enough writing space (same change is saved back into the Word template,
     so the Word and PDF downloads look the same),
  2. renders the document to PDF with LibreOffice, with every {{token}} replaced by an invisible
     1pt white marker, so the PDF shows the original document exactly (banners, text boxes, headings),
  3. reads the marker positions back from the PDF and writes <name>.json next to <name>.pdf.

The portal then writes the student's answers onto that PDF at those positions (public/assets/pdf-fill.js).

Usage: python3 tools/build_pdf_templates.py public/llnd/templates public/llnd/pdf [forms.json]
Needs: LibreOffice (soffice), python-docx, pdfplumber, and the Carlito font (metric-compatible with Calibri).
"""
import copy, json, math, os, re, shutil, subprocess, sys, tempfile
import docx, pdfplumber
from docx.oxml.ns import qn

TOKEN = re.compile(r'\{\{([afmcst]):([A-Za-z0-9_]+)\}\}')


def lines_for(q):
    """How many writing lines an answer box gets."""
    if q is None:
        return 2
    if q['type'] == 'choice':
        return 2
    if q['type'] == 'match':
        return max(3, len(q.get('items', [])) + 1)
    txt = ' '.join(l.get('t', '') for l in q.get('text', []))
    if q.get('words'):
        return max(5, math.ceil(q['words'][1] / 11) + 1)
    if re.search(r'Extended|Case Study|Explain|Describe|email', txt, re.I):
        return 8
    if q['id'].startswith('digital'):
        return 6
    if q['id'].startswith('listening'):
        return 2
    return 4


def enlarge_boxes(d, questions):
    body = d.element.body
    for t in body.iter(qn('w:t')):
        m = TOKEN.search(t.text or '')
        if not m or m.group(1) != 'a':
            continue
        p = t
        while p is not None and p.tag != qn('w:p'):
            p = p.getparent()
        tc = p.getparent()
        if tc is None or tc.tag != qn('w:tc'):
            continue
        want = lines_for(questions.get(m.group(2)))
        ps = tc.findall(qn('w:p'))
        tmpl = ps[-1]
        for _ in range(want - len(ps)):
            np_ = copy.deepcopy(tmpl)
            for r in np_.findall(qn('w:r')):
                np_.remove(r)
            tc.append(np_)


def add_markers(d, ids, boxes):
    """Split runs so each token becomes its own tiny invisible run: §N§ (white, 1pt); ids[N] = 'kind:key'."""
    for t in list(d.element.body.iter(qn('w:t'))):
        text = t.text or ''
        if not TOKEN.search(text):
            continue
        r = t.getparent()
        if r.tag != qn('w:r'):
            continue
        rpr = r.find(qn('w:rPr'))
        parts = TOKEN.split(text)  # [before, kind, key, between, kind, key, after...]
        new_runs = []

        def mk(txt, marker=False):
            nr = docx.oxml.OxmlElement('w:r')
            pr = copy.deepcopy(rpr) if rpr is not None else docx.oxml.OxmlElement('w:rPr')
            if marker:
                for tag in ('w:color', 'w:sz', 'w:szCs', 'w:highlight', 'w:shd'):
                    for old in pr.findall(qn(tag)):
                        pr.remove(old)
                c = docx.oxml.OxmlElement('w:color'); c.set(qn('w:val'), 'FFFFFF'); pr.append(c)
                s = docx.oxml.OxmlElement('w:sz'); s.set(qn('w:val'), '2'); pr.append(s)
            nr.append(pr)
            nt = docx.oxml.OxmlElement('w:t')
            nt.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
            nt.text = txt
            nr.append(nt)
            return nr

        i = 0
        while i < len(parts):
            if i % 3 == 0:
                if parts[i]:
                    new_runs.append(mk(parts[i]))
                i += 1
            else:
                kind, key = parts[i], parts[i + 1]
                if kind == 'c':
                    boxes.append(f'{kind}:{key}')   # located later by the order of the empty-box glyphs
                    new_runs.append(mk('☐'))
                else:
                    ids.append(f'{kind}:{key}')
                    new_runs.append(mk(f'§{len(ids) - 1}§', marker=True))
                i += 2
        parent = r.getparent()
        idx = parent.index(r)
        parent.remove(r)
        for k, nr in enumerate(new_runs):
            parent.insert(idx + k, nr)


def strip_tokens_to_markers_text(path_in, path_out):
    pass


def render(docx_path, outdir):
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', outdir, docx_path],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300)
    return os.path.join(outdir, os.path.splitext(os.path.basename(docx_path))[0] + '.pdf')


def find_box(page, x, y):
    """Smallest bordered rectangle (table cell) around point (x, y)."""
    hs = [e for e in page.edges if e['orientation'] == 'h' and e['x0'] - 1 <= x <= e['x1'] + 1]
    vs = [e for e in page.edges if e['orientation'] == 'v' and e['top'] - 1 <= y <= e['bottom'] + 1]
    above = [e['top'] for e in hs if e['top'] <= y + 1]
    below = [e['top'] for e in hs if e['top'] > y + 1]
    left = [e['x0'] for e in vs if e['x0'] <= x + 1]
    right = [e['x0'] for e in vs if e['x0'] > x + 2]
    if not (above and below and left and right):
        return None
    return {'x0': max(left), 'top': max(above), 'x1': min(right), 'bottom': min(below)}


def locate(pdf_path, ids, boxes):
    found = {}
    bi = 0
    with pdfplumber.open(pdf_path) as pdf:
        size = None
        for pn, page in enumerate(pdf.pages):
            size = size or [float(page.width), float(page.height)]
            chars = page.chars
            text = ''.join(c['text'] for c in chars)
            for c in chars:
                if c['text'] == '\u2610' and bi < len(boxes):
                    found[boxes[bi]] = [{'page': pn, 'x': round(float(c['x0']), 2), 'y': round(float(c['bottom']), 2),
                                         'w': round(float(c['x1'] - c['x0']), 2), 'top': round(float(c['top']), 2), 'size': round(float(c['size']), 1)}]
                    bi += 1
            tiny = [c for c in chars if float(c['size']) < 3]
            ttext = ''.join(c['text'][:1] for c in tiny)
            for m in re.finditer(r'§(\d+)§', ttext):
                c0 = tiny[m.start()]
                key = ids[int(m.group(1))]
                x, top, base = float(c0['x0']), float(c0['top']), float(c0['bottom'])
                entry = {'page': pn, 'x': round(x, 2), 'y': round(base, 2)}
                box = find_box(page, x + 0.5, top)
                if box:
                    entry['box'] = {k: round(float(v), 2) for k, v in box.items()}
                # line metrics of the surrounding visible text, to size the overlay text
                near = [c for c in chars if abs(float(c['bottom']) - base) < 3 and float(c['size']) > 3]
                entry['size'] = round(float(near[0]['size']), 1) if near else 11
                found.setdefault(key, []).append(entry)
    if bi != len(boxes):
        print(f'  WARN found {bi} checkboxes, expected {len(boxes)}', file=sys.stderr)
    return {'pageSize': size, 'fields': found}


def main():
    src, out = sys.argv[1], sys.argv[2]
    forms = {}
    if len(sys.argv) > 3:
        for f in json.load(open(sys.argv[3], encoding='utf8')):
            forms[os.path.splitext(f['template'])[0]] = {q['id']: q for s in f['sections'] for q in s['questions']}
    os.makedirs(out, exist_ok=True)
    tmp = tempfile.mkdtemp()
    for name in sorted(os.listdir(src)):
        if not name.endswith('.docx'):
            continue
        base = os.path.splitext(name)[0]
        path = os.path.join(src, name)
        if base in forms:
            d = docx.Document(path)
            enlarge_boxes(d, forms[base])
            d.save(path)  # Word template gets the same writing space
        d = docx.Document(path)
        ids, boxes = [], []
        add_markers(d, ids, boxes)
        mpath = os.path.join(tmp, f'{base}.docx')
        d.save(mpath)
        pdf = render(mpath, tmp)
        info = locate(pdf, ids, boxes)
        lost = sorted(set(ids + boxes) - set(info['fields']))
        if lost: print(f'  WARN markers not found: {lost}', file=sys.stderr)
        shutil.copy(pdf, os.path.join(out, f'{base}.pdf'))
        json.dump(info, open(os.path.join(out, f'{base}.json'), 'w'), indent=0)
        n_tokens = len(set(TOKEN.findall(open(os.devnull).read() or '')))
        missing = []
        print(f'{base}: {len(info["fields"])} positions, {len(pdfplumber.open(pdf).pages)} pages', file=sys.stderr)


if __name__ == '__main__':
    main()
