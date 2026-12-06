"""Build the official declaration (public/declaration/template.docx) on the institute letterhead.

Same layout as the institute's other forms (e.g. the Pre-Training Review Form): logo header,
bold centred title, blue banner, and the document-control table in the footer.
Edit public/declaration/declaration.json (wording, version) and re-run:
    python3 tools/build_declaration.py
    python3 tools/build_pdf_templates.py public/declaration public/declaration
"""
import json, os
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_ROW_HEIGHT_RULE, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cfg = json.load(open(os.path.join(root, 'public/declaration/declaration.json'), encoding='utf8'))
BLUE = '4F81BD'
NAVY = RGBColor(0x27, 0x40, 0x82)


def shade(cell, fill):
    pr = cell._tc.get_or_add_tcPr()
    sh = OxmlElement('w:shd'); sh.set(qn('w:val'), 'clear'); sh.set(qn('w:color'), 'auto'); sh.set(qn('w:fill'), fill)
    pr.append(sh)


def borders(table, color='FFFFFF', sz='4'):
    tbl_pr = table._tbl.tblPr
    b = OxmlElement('w:tblBorders')
    for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        e = OxmlElement(f'w:{edge}'); e.set(qn('w:val'), 'single'); e.set(qn('w:sz'), sz); e.set(qn('w:color'), color)
        b.append(e)
    tbl_pr.append(b)


def cell_text(cell, text, bold=False, color=None, size=9):
    p = cell.paragraphs[0]
    p.paragraph_format.space_after = Pt(0)
    r = p.add_run(text); r.bold = bold; r.font.size = Pt(size)
    if color: r.font.color.rgb = color
    return p


def page_field(p, size=9):
    for kind, text in (('begin', None), (None, 'PAGE'), ('separate', None), (None, None), ('end', None)):
        r = p.add_run(); r.font.size = Pt(size)
        if kind:
            fc = OxmlElement('w:fldChar'); fc.set(qn('w:fldCharType'), kind); r._r.append(fc)
        elif text:
            it = OxmlElement('w:instrText'); it.set(qn('xml:space'), 'preserve'); it.text = text; r._r.append(it)
        else:
            r.text = '1'


d = Document()
sec = d.sections[0]
sec.left_margin = sec.right_margin = Cm(2.2); sec.top_margin = Cm(3.2); sec.bottom_margin = Cm(3)
sec.header_distance = Cm(0.8); sec.footer_distance = Cm(0.8)
st = d.styles['Normal']; st.font.name = 'Calibri'; st.font.size = Pt(11)
st.element.rPr.rFonts.set(qn('w:eastAsia'), 'Calibri')

# Header: institute logo (same artwork as the other forms)
hp = sec.header.paragraphs[0]; hp.alignment = WD_ALIGN_PARAGRAPH.CENTER
hp.add_run().add_picture(os.path.join(root, 'public/assets/img/letterhead.png'), width=Cm(6.2))

# Footer: document control table
ft = sec.footer.add_table(rows=3, cols=4, width=Cm(16.6))
ft.alignment = WD_TABLE_ALIGNMENT.CENTER
borders(ft)
rows = [('Version', cfg['version'], 'Document Name', cfg['documentName']),
        ('CRICOS Code.', cfg['cricos'], 'RTO Name', cfg['rtoName']),
        ('RTO Code.', cfg['rtoCode'], 'Page number', None)]
widths = (Cm(3.2), Cm(3.6), Cm(3.2), Cm(6.6))
for i, row in enumerate(rows):
    for j, val in enumerate(row):
        c = ft.cell(i, j); c.width = widths[j]
        if j % 2 == 0:
            shade(c, BLUE); cell_text(c, val, bold=True, color=RGBColor(255, 255, 255))
        else:
            shade(c, 'DCE6F2')
            if val is None: page_field(c.paragraphs[0])
            else: cell_text(c, val)
sec.footer.paragraphs[0].paragraph_format.space_after = Pt(0)

# Title + banner
t = d.add_paragraph(); t.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = t.add_run(cfg['title']); r.bold = True; r.font.size = Pt(17); r.font.name = 'Arial'
t.paragraph_format.space_after = Pt(10)
ban = d.add_table(rows=1, cols=1); c = ban.cell(0, 0); shade(c, BLUE)
p = c.paragraphs[0]; r = p.add_run(cfg['banner']); r.italic = True; r.font.color.rgb = RGBColor(255, 255, 255); r.font.size = Pt(10.5)
d.add_paragraph().paragraph_format.space_after = Pt(0)

# Student details
det = d.add_table(rows=4, cols=2); det.style = 'Table Grid'
for i, (k, v) in enumerate([('Student Name', '{{f:name}}'), ('Student ID', '{{f:student_number}}'), ('Course code and Name', '{{f:course}}'), ('Date', '{{f:date}}')]):
    a, b = det.cell(i, 0), det.cell(i, 1)
    a.width = Cm(5); b.width = Cm(11.6)
    shade(a, 'DCE6F2'); cell_text(a, k, bold=True, size=10.5); cell_text(b, v, size=10.5)
for row in det.rows:
    row.height = Cm(0.8); row.height_rule = WD_ROW_HEIGHT_RULE.AT_LEAST
    for c in row.cells: c.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
d.add_paragraph()

h = d.add_paragraph(); r = h.add_run('Conditions'); r.bold = True; r.font.size = Pt(13); r.font.color.rgb = NAVY
d.add_paragraph(cfg['intro'])
for it in cfg['items']:
    d.add_paragraph(it, style='List Bullet')

h = d.add_paragraph(); r = h.add_run('Student Signature and Declaration'); r.bold = True; r.font.size = Pt(13); r.font.color.rgb = NAVY
h.paragraph_format.space_before = Pt(10)
d.add_paragraph('☒ ' + cfg['acknowledgement'])

sig = d.add_table(rows=2, cols=4); sig.style = 'Table Grid'
for (i, j, txt, lab) in ((0, 0, 'Name', True), (0, 1, '{{f:name}}', False), (0, 2, 'Signature', True), (0, 3, '{{s:student_sig}}', False),
                         (1, 0, 'Date', True), (1, 1, '{{f:date}}', False)):
    c = sig.cell(i, j)
    if lab: shade(c, 'DCE6F2')
    cell_text(c, txt, bold=lab, size=10.5)
a = sig.cell(0, 3).merge(sig.cell(1, 3)); sig.cell(0, 2).merge(sig.cell(1, 2))
for row in sig.rows:
    row.height = Cm(1.0); row.height_rule = WD_ROW_HEIGHT_RULE.AT_LEAST
    for c in row.cells: c.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    for j, w in enumerate((Cm(2.4), Cm(5.6), Cm(2.6), Cm(6))):
        row.cells[j].width = w

off = d.add_paragraph(); off.paragraph_format.space_before = Pt(14)
r = off.add_run('Office use: this declaration is kept on the student file. Assessment extension fees are invoiced when an extension is approved.')
r.italic = True; r.font.size = Pt(9); r.font.color.rgb = RGBColor(0x59, 0x59, 0x59)

d.core_properties.author = cfg['rtoName']; d.core_properties.title = cfg['documentName']
d.save(os.path.join(root, 'public/declaration/template.docx'))
print('built template.docx')
