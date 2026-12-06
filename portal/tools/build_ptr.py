"""Build the blank, tokenised PTR (Pre-Training Review) Word template from a completed PTR form.

Every filled-in value in the source document is removed and replaced by a portal token, so the
student's details never come from the sample. The header (logo) and footer (document control table)
are kept exactly as in the original.

Usage: python3 tools/build_ptr.py <completed PTR.docx> public/ptr/template.docx
Then:  python3 tools/build_pdf_templates.py public/ptr public/ptr
"""
import copy, sys
import docx
from docx.oxml.ns import qn


def cells(table, r):
    return table._tbl.findall(qn('w:tr'))[r].findall(qn('w:tc'))


def set_para(p, text):
    """Replace a paragraph's content with one run holding text (keeps paragraph + first run formatting)."""
    runs = p.findall('.//' + qn('w:r'))
    rpr = None
    for r in runs:
        if r.find(qn('w:rPr')) is not None and r.find(qn('w:t')) is not None:
            rpr = copy.deepcopy(r.find(qn('w:rPr')))
            break
    for child in list(p):
        if child.tag != qn('w:pPr'):
            p.remove(child)
    r = docx.oxml.OxmlElement('w:r')
    if rpr is not None:
        # The sample's ticks and signatures use emoji / script fonts: write portal values in the body font.
        for tag in ('w:rFonts', 'w:spacing', 'w:w', 'w:sz', 'w:szCs'):
            for old in rpr.findall(qn(tag)):
                rpr.remove(old)
        r.append(rpr)
    t = docx.oxml.OxmlElement('w:t')
    t.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    t.text = text
    r.append(t)
    p.append(r)


def set_cell(tc, text, keep_first=0):
    """Put text in a cell. keep_first: number of leading paragraphs to keep (labels)."""
    ps = tc.findall(qn('w:p'))
    if len(ps) <= keep_first:
        np_ = copy.deepcopy(ps[-1]); tc.append(np_); ps.append(np_)
    set_para(ps[keep_first], text)
    for extra in ps[keep_first + 1:]:
        tc.remove(extra)


def set_prefixed(tc, prefix, token):
    ps = tc.findall(qn('w:p'))
    set_para(ps[0], prefix + token)
    for extra in ps[1:]:
        tc.remove(extra)


YN = ('yes', 'no')
RATING = ('beginner', 'limited', 'capable', 'advanced')
LIKERT = ('sa', 'a', 'n', 'd', 'sd')


def main(src, out):
    d = docx.Document(src)
    T = d.tables
    # Section 1
    set_cell(cells(T[0], 0)[1], '{{f:full_name}}')
    set_cell(cells(T[0], 1)[1], '{{f:dob}}')
    set_cell(cells(T[0], 1)[3], '{{f:gender}}')
    set_cell(cells(T[0], 2)[1], '{{f:email}}')
    set_cell(cells(T[0], 3)[1], '{{f:phone}}')
    # Section 2
    set_cell(cells(T[1], 1)[1], '{{f:course_code}}')
    set_cell(cells(T[1], 2)[1], '{{f:course_title}}')
    for row, q in ((3, 'credit_transfer'), (5, 'rpl')):
        c = cells(T[1], row)
        set_cell(c[2], f'{{{{t:{q}_yes}}}}')
        set_cell(c[4], f'{{{{t:{q}_no}}}}')
    # Section 3
    for row, q in ((1, 'q3_1'), (2, 'q3_2')):
        c = cells(T[2], row)
        for i, v in enumerate(RATING):
            set_cell(c[i + 1], f'{{{{t:{q}_{v}}}}}')
    for row, q in ((4, 'q3_3'), (5, 'q3_4'), (6, 'q3_5'), (7, 'q3_6'), (8, 'q3_7'), (9, 'q3_8')):
        c = cells(T[2], row)
        for i, v in enumerate(LIKERT):
            set_cell(c[i + 1], f'{{{{t:{q}_{v}}}}}')
    c = cells(T[2], 10)
    for i in range(5):
        set_cell(c[i + 1], '')
    c = cells(T[3], 0)
    for i, v in enumerate(LIKERT):
        set_cell(c[i + 1], f'{{{{t:q3_9_{v}}}}}')
    set_cell(cells(T[3], 1)[1], '{{a:q3_10}}')
    # Section 4
    def yn_rows(table, rows, prefix):
        for n, row in enumerate(rows, 1):
            c = cells(table, row)
            set_cell(c[1], f'{{{{t:{prefix}{n}_yes}}}}')
            set_cell(c[2], f'{{{{t:{prefix}{n}_no}}}}')
    yn_rows(T[4], range(1, 11), 'info')          # info1..info10
    c = cells(T[4], 11); set_cell(c[1], ''); set_cell(c[2], '')
    c = cells(T[5], 0); set_cell(c[1], '{{t:info11_yes}}'); set_cell(c[2], '{{t:info11_no}}')
    yn_rows(T[6], range(1, 5), 'svc')            # svc1..svc4
    yn_rows(T[7], range(1, 4), 'fee')            # fee1..fee3
    # Student declaration
    set_cell(cells(T[8], 0)[1], '{{f:full_name}}')
    set_cell(cells(T[8], 0)[3], '{{s:student_sig}}')
    set_cell(cells(T[8], 1)[1], '{{f:student_date}}')
    # Section 5 (office)
    for n, row in enumerate((1, 2, 3, 5, 6), 1):
        c = cells(T[9], row)
        set_cell(c[1], f'{{{{t:office{n}_yes}}}}')
        set_cell(c[2], f'{{{{t:office{n}_no}}}}')
    set_cell(cells(T[9], 7)[1], '{{m:office_name}}')
    set_cell(cells(T[9], 7)[3], '{{m:office_sig}}')
    set_cell(cells(T[9], 8)[1], '{{m:office_date}}')
    set_cell(cells(T[9], 10)[1], '{{m:interview_type}}')
    set_cell(cells(T[9], 10)[3], '{{m:interview_time}}')
    # Section 7
    c = cells(T[10], 1)
    set_cell(c[1], '{{t:acsf_yes}}'); set_cell(c[2], '{{t:acsf_no}}')
    # Section 8
    set_prefixed(cells(T[11], 0)[1], 'Document reasons: ', '{{m:reason_yes}}')
    set_cell(cells(T[11], 1)[1], '{{m:reason_support}}', keep_first=1)
    set_prefixed(cells(T[11], 2)[1], 'Document reasons: ', '{{m:reason_no}}')
    set_prefixed(cells(T[11], 4)[1], 'Document reasons: ', '{{m:reason_alt}}')
    set_cell(cells(T[11], 4)[0], 'Yes/No {{m:alt_offered}}')
    # Evaluator
    set_cell(cells(T[12], 0)[1], '{{m:evaluator_name}}')
    set_cell(cells(T[12], 0)[3], '{{m:evaluator_sig}}')
    set_cell(cells(T[12], 1)[1], '{{m:evaluator_date}}')
    set_cell(cells(T[12], 2)[1], '{{m:evaluator_comments}}')
    # Student acknowledgement
    set_cell(cells(T[13], 0)[1], '{{f:full_name}}')
    set_cell(cells(T[13], 0)[3], '{{s:student_sig}}')
    set_cell(cells(T[13], 1)[1], '{{f:ack_date}}')
    # Remove author metadata from the sample
    cp = d.core_properties
    cp.author = 'Stanford Institute of Technology'; cp.last_modified_by = ''; cp.title = 'Pre-Training Review Form'
    d.save(out)
    # Sanity check: no leftover sample values
    text = '\n'.join(x.text or '' for x in docx.Document(out).element.body.iter(qn('w:t')))
    import re
    for pattern in (r'\d{2}/\d{2}/\d{4}', r'\S+@\S+', r'\b04\d{8}\b', '\u2713'):
        if re.search(pattern, text):
            print('WARN leftover value matching', pattern, file=sys.stderr)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
