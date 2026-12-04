"""Build public/declaration/template.docx from public/declaration/declaration.json.
Edit the JSON (wording) and re-run: python3 tools/build_declaration.py"""
import json, os, sys
from docx import Document
from docx.shared import Pt, RGBColor, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cfg = json.load(open(os.path.join(root, 'public/declaration/declaration.json'), encoding='utf8'))
d = Document()
for s in d.sections:
    s.left_margin = s.right_margin = Cm(2.2); s.top_margin = s.bottom_margin = Cm(2)
st = d.styles['Normal']; st.font.name = 'Calibri'; st.font.size = Pt(11)
h = d.add_paragraph(); r = h.add_run(cfg['title']); r.bold = True; r.font.size = Pt(18); r.font.color.rgb = RGBColor(0xB0, 0x4E, 0x7E)
t = d.add_table(rows=4, cols=2); t.style = 'Table Grid'
for i, (k, v) in enumerate([('Student Name', '{{f:name}}'), ('Student ID', '{{f:student_number}}'), ('Course code and Name', '{{f:course}}'), ('Date', '{{f:date}}')]):
    t.cell(i, 0).text = k; t.cell(i, 1).text = v
    t.cell(i, 0).paragraphs[0].runs[0].bold = True
    t.cell(i, 0).width = Cm(5); t.cell(i, 1).width = Cm(11.5)
d.add_paragraph()
d.add_paragraph(cfg['intro'])
for it in cfg['items']:
    d.add_paragraph(it, style='List Bullet')
p = d.add_paragraph(); r = p.add_run('Acknowledgement'); r.bold = True; r.font.size = Pt(13)
d.add_paragraph('☒ ' + cfg['acknowledgement'])
d.add_paragraph()
d.add_paragraph('Student Full Name: {{f:name}}')
d.add_paragraph('Signature: {{s:student_sig}}')
d.add_paragraph('Date: {{f:date}}')
d.save(os.path.join(root, 'public/declaration/template.docx'))
print('built template.docx')
