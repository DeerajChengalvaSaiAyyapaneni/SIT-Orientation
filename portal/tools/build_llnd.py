"""Parse LLND Student Guide .docx files into (1) a JSON form schema and
(2) a tokenised template .docx where each student answer area holds a {{a:ID}} token."""
import sys, os, re, json, copy, docx
from docx.oxml.ns import qn
W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

def text(el):
    return ''.join(t.text or '' for t in el.iter(qn('w:t')))

def num_formats(d):
    fm = {}
    try:
        numbering = d.part.numbering_part.element
    except Exception:
        return fm
    absmap = {}
    for a in numbering.findall(qn('w:abstractNum')):
        aid = a.get(qn('w:abstractNumId'))
        lv = {}
        for l in a.findall(qn('w:lvl')):
            f = l.find(qn('w:numFmt'))
            lv[l.get(qn('w:ilvl'))] = f.get(qn('w:val')) if f is not None else None
        absmap[aid] = lv
    for n in numbering.findall(qn('w:num')):
        aid = n.find(qn('w:abstractNumId')).get(qn('w:val'))
        fm[n.get(qn('w:numId'))] = absmap.get(aid, {})
    return fm

def para_fmt(p, fm):
    ppr = p.find(qn('w:pPr'))
    if ppr is None: return None
    np_ = ppr.find(qn('w:numPr'))
    if np_ is None: return None
    nid = np_.find(qn('w:numId')); il = np_.find(qn('w:ilvl'))
    nid = nid.get(qn('w:val')) if nid is not None else None
    il = il.get(qn('w:val')) if il is not None else '0'
    return fm.get(nid, {}).get(il, 'bullet')

OPT_RE = re.compile(r'^\s*\(?([A-Da-d])[\.\)]\s+(.*)$')

SECTION_KEYS = [
    ('reading', re.compile(r'^Reading Section', re.I)),
    ('writing', re.compile(r'^Writing Section', re.I)),
    ('numeracy', re.compile(r'^Numeracy Section', re.I)),
    ('digital', re.compile(r'^Digital literacy task', re.I)),
    ('oralintro', re.compile(r'^Oral communication section', re.I)),
    ('listening', re.compile(r'^Part 1\s*[-–]\s*Listening section', re.I)),
    ('speaking', re.compile(r'^Part 2\s*[-–]\s*Speaking section', re.I)),
    ('marking', re.compile(r'^LLND Marking Sheet', re.I)),
]
SECTION_TITLES = {'reading': 'Reading', 'writing': 'Writing', 'numeracy': 'Numeracy',
    'digital': 'Digital Literacy', 'listening': 'Oral Communication – Part 1: Listening',
    'speaking': 'Oral Communication – Part 2: Speaking', 'oralintro': 'Oral Communication'}

def dedupe(t):
    # headings in these docs are often duplicated ("XYZXYZ") because of hidden TOC text
    t = t.strip()
    h = len(t) // 2
    if len(t) % 2 == 0 and t[:h] == t[h:]: return t[:h].strip()
    for k in range(1, 4):
        a = t[:(len(t)-k)//2]; 
    m = re.match(r'^(.+?)\s*\1\s*$', t)
    return m.group(1).strip() if m else t

def token_run(rpr_src, tok):
    r = docx.oxml.OxmlElement('w:r')
    if rpr_src is not None:
        r.append(copy.deepcopy(rpr_src))
    t = docx.oxml.OxmlElement('w:t')
    t.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    t.text = tok
    r.append(t)
    return r

def para_rpr(p):
    ppr = p.find(qn('w:pPr'))
    if ppr is not None and ppr.find(qn('w:rPr')) is not None:
        return ppr.find(qn('w:rPr'))
    r = p.find(qn('w:r'))
    if r is not None and r.find(qn('w:rPr')) is not None:
        return r.find(qn('w:rPr'))
    return None

def set_para_text(p, txt):
    rpr = None
    for r in p.findall(qn('w:r')):
        if rpr is None and r.find(qn('w:rPr')) is not None:
            rpr = r.find(qn('w:rPr'))
        p.remove(r)
    p.append(token_run(rpr, txt))

def process(path, outdir):
    d = docx.Document(path)
    fm = num_formats(d)
    body = d.element.body
    base = os.path.basename(path)
    code = base.split('_')[0]
    title_line = ''
    for p in body.iter(qn('w:p')):
        t = dedupe(text(p))
        if t.startswith(code + ' '):
            title_line = t; break
    level = re.search(r'level[_ ](\d)', base, re.I).group(1)
    schema = {'code': code, 'title': title_line or code, 'aqfLevel': int(level),
              'template': f'{code}.docx', 'fields': ['name', 'date', 'course'], 'sections': []}
    section = None
    decl = {'who': None}
    pending = None  # question awaiting its answer table
    tables_seen = 0
    children = list(body.iterchildren())
    for idx, el in enumerate(children):
        if el.tag == qn('w:p'):
            t = dedupe(text(el))
            if re.search(r'\s\d+$', t):
                t = ''  # table-of-contents entry
            for key, rx in SECTION_KEYS:
                if rx.match(t):
                    if key == 'marking':
                        section = {'key': 'marking'}
                    else:
                        section = {'key': key, 'title': SECTION_TITLES[key], 'intro': [], 'questions': []}
                        schema['sections'].append(section)
                    break
            else:
                if t and (section is None or section['key'] != 'marking') and not (section and section['questions']):
                    sty = el.find(qn('w:pPr'))
                    sname = ''
                    if sty is not None and sty.find(qn('w:pStyle')) is not None:
                        sname = sty.find(qn('w:pStyle')).get(qn('w:val')) or ''
                    f = para_fmt(el, fm)
                    k = 'h' if re.match(r'(?i)heading|title', sname) else ('bullet' if f == 'bullet' else ('num' if f else 'p'))
                    target = section['intro'] if section else schema.setdefault('intro', [])
                    if tables_seen >= 1 and section is None or section is not None:
                        if not (section and section['key'] == 'speaking'):
                            target.append({'t': t, 'k': k})
                if section and section['key'] == 'speaking' and re.match(r'^\d+\.\s', t):
                    section['questions'].append({'id': f'speaking_q{len(section["questions"])+1}', 'type': 'oral', 'label': f'Question {len(section["questions"])+1}', 'text': [{'t': re.sub(r'^\d+\.\s*', '', t), 'k': 'p'}]})
                if section and section['key'] == 'marking':
                    m = re.match(r'^(Learner Name|Course)\s*:\s*_+\s*$', t)
                    if m:
                        set_para_text(el, f"{m.group(1)}: {{{{f:{'name' if m.group(1)=='Learner Name' else 'course'}}}}}")
                    if re.match(r'^Student Declaration', t): decl['who'] = 'student'
                    elif re.match(r'^Assessor Declaration', t): decl['who'] = 'assessor'
                    elif re.match(r'^I declare that', t): pass
                    elif decl['who'] == 'student' and el.find('.//' + qn('w:numPr')) is not None and t:
                        schema.setdefault('declaration', []).append(t)
                    elif re.match(r'^Student Full Name\s*:', t):
                        set_para_text(el, 'Student Full Name: {{f:name}}')
                    elif re.match(r'^Signature\s*:', t) and decl['who'] == 'student':
                        set_para_text(el, 'Signature: {{s:student_sig}}')
                    elif re.match(r'^Signature\s*:', t):
                        set_para_text(el, 'Signature: {{m:signature}}')
                    elif re.match(r'^Date\s*:', t) and decl['who'] == 'student':
                        set_para_text(el, 'Date: {{f:date}}')
                    elif re.match(r'^Date\s*:', t):
                        set_para_text(el, 'Date: {{m:assessor_date}}')
                    elif re.match(r'^Assessor Name', t):
                        set_para_text(el, 'Assessor Name & Signature: {{m:assessor_name}}')
            continue
        if el.tag != qn('w:tbl'):
            continue
        tables_seen += 1
        rows = el.findall(qn('w:tr'))
        if tables_seen == 1 and section is None:
            # applicant details table
            keys = ['name', 'date', 'course']
            for r, k in zip(rows, keys):
                tcs = r.findall(qn('w:tc'))
                cell = tcs[-1]
                ps = cell.findall(qn('w:p'))
                p0 = ps[0]
                set_para_text(p0, f'{{{{f:{k}}}}}')
            continue
        if section is not None and section['key'] == 'marking':
            mt = text(el)
            def cell_tok(tc, tok):
                ps = tc.findall(qn('w:p'))
                if ps: set_para_text(ps[0], tok)
            if mt.startswith('Skill Area'):
                for r in rows[1:]:
                    tcs = r.findall(qn('w:tc'))
                    skill = re.sub(r'[^a-z]+', '_', text(tcs[0]).strip().lower()).strip('_')
                    if len(tcs) >= 3:
                        cell_tok(tcs[1], f'{{{{m:{skill}_level}}}}')
                        cell_tok(tcs[2], f'{{{{m:{skill}_support}}}}')
                        schema.setdefault('marking', []).append(skill)
            elif not mt.strip() and len(rows) == 1:
                cell_tok(rows[0].find(qn('w:tc')), '{{m:support_plan}}')
            continue
        if section is None:
            continue
        first_tc = rows[0].find(qn('w:tc'))
        ftxt = text(first_tc).strip()
        if len(rows) >= 2 and re.match(r'^(Question|Task)\s*\d+', ftxt):
            lines, opts, images = [], [], 0
            letter_i = 0
            def walk(container):
                nonlocal letter_i, images
                for ch in container.iterchildren():
                    if ch.tag == qn('w:sdt'):
                        c = ch.find(qn('w:sdtContent'))
                        if c is not None: walk(c)
                    elif ch.tag == qn('w:tbl'):
                        rows_ = []
                        for tr in ch.findall(qn('w:tr')):
                            rows_.append([text(tc).strip() for tc in tr.findall(qn('w:tc'))])
                        lines.append({'k': 'table', 'rows': rows_})
                    elif ch.tag == qn('w:p'):
                        p = ch
                        pt = text(p).strip()
                        for blip in p.iter('{http://schemas.openxmlformats.org/drawingml/2006/main}blip'):
                            rid = blip.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed')
                            if rid and rid in d.part.related_parts:
                                part = d.part.related_parts[rid]
                                ext = os.path.splitext(str(part.partname))[1]
                                fn = f'{code}_{rid}{ext}'
                                open(os.path.join(outdir, 'img', fn), 'wb').write(part.blob)
                                lines.append({'k': 'img', 'src': f'/llnd/img/{fn}'})
                                images += 1
                        if not pt: continue
                        f = para_fmt(p, fm)
                        m = OPT_RE.match(pt)
                        if f in ('upperLetter', 'lowerLetter'):
                            L = 'abcdefgh'[letter_i]; letter_i += 1
                            opts.append({'letter': L.upper() if f == 'upperLetter' else L, 'text': pt})
                        elif m and lines:
                            opts.append({'letter': m.group(1), 'text': m.group(2).strip()})
                        elif pt in ('True', 'False'):
                            opts.append({'letter': '', 'text': pt})
                        else:
                            lines.append({'t': pt, 'k': 'bullet' if f == 'bullet' else ('num' if f else 'p')})
            walk(first_tc)
            qid = f"{section['key']}_q{len(section['questions'])+1}"
            # Question Outcome checkboxes (assessor) -> {{c:QID_y}} / {{c:QID_n}}
            for tc in rows[1].findall(qn('w:tc')):
                ct = text(tc)
                if '\u2610' in ct:
                    yn = 'y' if ct.strip().lower().startswith('yes') else 'n'
                    for t in tc.iter(qn('w:t')):
                        if t.text and '\u2610' in t.text:
                            t.text = t.text.replace('\u2610', f'{{{{c:{qid}_{yn}}}}}')
            # matching questions: "Left → A. Right"
            mlines = [l for l in lines if l.get('k') in ('bullet', 'p', 'num') and '\u2192' in l.get('t', '')]
            match = None
            if len(mlines) >= 2:
                lefts, rights = [], []
                for l in mlines:
                    a, b = [x.strip() for x in l['t'].split('\u2192', 1)]
                    mm2 = re.match(r'^([A-Z])[\.\)]\s*(.+)$', b)
                    if not mm2: lefts = None; break
                    lefts.append(a); rights.append({'letter': mm2.group(1), 'text': mm2.group(2)})
                if lefts:
                    match = {'items': lefts, 'choices': rights}
                    lines = [l for l in lines if l not in mlines]
            head = lines[0]['t'] if lines else ftxt
            mm = re.match(r'^((?:Question|Task)\s*\d+)[\.:]?\s*(.*)$', head)
            label, rest = (mm.group(1), mm.group(2)) if mm else (head, '')
            body_lines = ([{'t': rest, 'k': 'p'}] if rest else []) + lines[1:]
            q = {'id': qid, 'label': label,
                 'type': 'match' if match else ('choice' if opts else 'text'), 'text': body_lines}
            if match: q.update(match)
            if section['key'] == 'digital': q['upload'] = True
            if opts: q['options'] = opts
            if images: q['images'] = images
            wc = re.search(r'(\d+)\s*[-–]\s*(\d+)\s*words', ftxt)
            if wc: q['words'] = [int(wc.group(1)), int(wc.group(2))]
            section['questions'].append(q)
            pending = q
            continue
        if pending is not None and len(rows) == 1 and len(rows[0].findall(qn('w:tc'))) == 1 and not text(el).strip():
            cell = rows[0].find(qn('w:tc'))
            ps = cell.findall(qn('w:p'))
            set_para_text(ps[0], f"{{{{a:{pending['id']}}}}}")
            pending['answerBox'] = True
            pending = None
            continue
    oral = [l for x in schema['sections'] if x['key'] == 'oralintro' for l in x['intro']]
    for x in schema['sections']:
        if x['key'] == 'listening': x['intro'] = oral + x['intro']
    schema['sections'] = [x for x in schema['sections'] if x['questions']]
    # drop empty sections; check every non-oral question got an answer box
    for s in schema['sections']:
        for q in s['questions']:
            if q['type'] != 'oral' and not q.get('answerBox'):
                print('  WARN no answer box:', code, q['id'], q['label'], file=sys.stderr)
    d.save(os.path.join(outdir, 'templates', f'{code}.docx'))
    return schema

if __name__ == '__main__':
    src, outdir = sys.argv[1], sys.argv[2]
    os.makedirs(os.path.join(outdir, 'templates'), exist_ok=True); os.makedirs(os.path.join(outdir, 'img'), exist_ok=True)
    allc = []
    for f in sorted(os.listdir(src)):
        if f.endswith('.docx'):
            s = process(os.path.join(src, f), outdir)
            n = {x['key']: len(x['questions']) for x in s['sections']}
            print(s['code'], s['title'], n, file=sys.stderr)
            allc.append(s)
    json.dump(allc, open(os.path.join(outdir, 'forms.json'), 'w'), indent=1, ensure_ascii=False)
