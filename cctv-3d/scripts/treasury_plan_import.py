#!/usr/bin/env python3
"""แปลง PDF ผังครุภัณฑ์คอมพิวเตอร์รูปแบบกรมธนารักษ์ (ผังรายชั้น + ตารางจุดติดตั้ง จาก AutoCAD)
เป็นไฟล์ที่นำเข้าระบบได้ทันที:

  <out>/<office>-register.xlsx   ชีต OrgUnits, Locations, Equipment  → เมนูทะเบียนครุภัณฑ์ › IMPORT EXCEL
  <out>/<office>-F<n>.png        ภาพผังแต่ละชั้น (ตัดกรอบชื่อเรื่องออก) → ผังอาคาร 3 มิติ › ผังรายชั้น

รูปแบบที่อ่านได้
  - หน้าผัง: มีป้ายโซน 1A1..1B4 และเลขจุด 1, 2, 3 … (ขนาดตัวอักษรเท่ากันทั้งหน้า)
  - หน้าตาราง: รายการ "<ลำดับ>) <ประเภท>.<ปีเดือน>-<เลข>/<IP หรือ ->/<โซน>-<จุด>" เช่น C.6302-0310/10.169.11.41/1A2-1
  - ท้ายผัง: "สถานที่ : <อาคาร> / ชั้น N", "หน่วยงาน : ...", "รหัสหน่วยงาน : ..."

ต้องมี poppler-utils (pdftotext, pdftoppm) และ openpyxl
  python3 treasury_plan_import.py ผัง.pdf --office KBI --province กระบี่ --site-code KBI --width-m 40 --out ./out
"""
import argparse
import json
import html
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

try:  # ผนังห้องจากเส้นเวกเตอร์ (ไม่บังคับ: ต้องมี PyMuPDF)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import pymupdf  # noqa: F401
    from treasury_walls import extract_walls, extract_zone_rects
except ImportError:
    extract_walls = None

TYPE_NAMES = {
    'C': 'คอมพิวเตอร์', 'M': 'จอภาพ', 'ML': 'จอภาพ LED', 'AIO': 'คอมพิวเตอร์ All in One', 'NB': 'โน้ตบุ๊ก', 'TB': 'แท็บเล็ต',
    'PP': 'Pocket PC', 'SE': 'เครื่องแม่ข่าย', 'TS': 'Terminal Server', 'ST': 'Storage', 'NAS': 'NAS', 'ED': 'External Disk',
    'SSD': 'SSD', 'RAM': 'หน่วยความจำ RAM', 'TAPE': 'Tape Device', 'H': 'Hub', 'SW': 'Switch', 'R': 'Router', 'MO': 'Modem',
    'ME': 'Media Converter', 'IP': 'IP Sharing', 'WM': 'Wireless Mesh', 'RA': 'Rack', 'SSL': 'SSL VPN', 'IDS': 'IDS', 'IPS': 'IPS',
    'SR': 'เครื่องอ่านบัตรสมาร์ทการ์ด', 'HC': 'เครื่องสแกนบาร์โค้ด', 'PL': 'เครื่องพิมพ์เลเซอร์', 'PC': 'เครื่องพิมพ์สี',
    'DP': 'เครื่องพิมพ์ดอทเมตริกซ์', 'PB': 'เครื่องพิมพ์สมุดคู่ฝาก', 'PT': 'เครื่องพิมพ์บาร์โค้ด', 'PO': 'พล็อตเตอร์', 'SC': 'สแกนเนอร์',
    'COPY': 'เครื่องถ่ายเอกสาร', 'PJ': 'โปรเจคเตอร์', 'SB': 'Smart Board', 'U': 'UPS',
    'AC': 'Access Control', 'FH': 'Firewall', 'FO': 'Firewall', 'RO': 'Router', 'EX': 'External Disk', 'RAD': 'หน่วยความจำ RAM',
    'B': 'หน่วยความจำ RAM', 'PD': 'เครื่องพิมพ์', 'W': 'UPS', 'TE': 'อุปกรณ์ TE (ยังไม่ทราบชนิด)', 'MAC': 'คอมพิวเตอร์ Mac', 'CON': 'อุปกรณ์ CON (ยังไม่ทราบชนิด)',
    'SL': 'ชุดไฟเวที (Stage Lighting)', 'VW': 'Video Wall', 'VP': 'Video Processor', 'VDO': 'อุปกรณ์วิดีโอ (VDO)',
    'AP': 'Access Point', 'FW': 'Firewall', 'CAM': 'กล้อง', 'CCTV': 'กล้อง CCTV', 'NVR': 'NVR / DVR', 'TV': 'โทรทัศน์',
}
# อุปกรณ์ที่ติดตั้งกับคอมพิวเตอร์ในจุดเดียวกัน
ATTACHED = {'M', 'ML', 'SSD', 'RAM', 'U'}
ENTRY = re.compile(r'\b([A-Z]{1,5})\s?\.?\s?(\d{4}-\d{3,6}(?:-\d{3,4})?)\s*/\s*([0-9.]+|-)\s*/\s*(\d+[A-Z]\d+)-(\d+)\b')
TOKEN = re.compile(r'\b[A-Z]{1,5}\s?\.?\s?\d{4}-\d{3,6}(?:-\d{3,4})?')
NOTE_WORDS = re.compile(r'(เครื่อง)?ไม่ได้ใช้งาน')


def normalize_text(text):
    """แก้รูปแบบรายการที่พิมพ์ผิดชัดเจนในผัง คืน (ข้อความที่แก้แล้ว, [(เดิม, ใหม่)], {รหัส: หมายเหตุ})
    เช่น  C.6306-019410.163.11.49/3B4-28 → C.6306-0194/10.163.11.49/3B4-28   (ขาด /)
          U.6601-2189//3A2-5 → U.6601-2189/-/3A2-5 · M.6805-1046/1B1-35 → M.6805-1046/-/1B1-35 (ไม่มีช่อง IP)
          2D3--2 → 2D3-2 · 4B4\\-14 → 4B4-14 · /-0.0.0.0/ → /0.0.0.0/ · /0/0/0// → /0.0.0.0/ · /ไม่ได้ใช้งาน/ → /-/ (เก็บเป็นหมายเหตุ)"""
    fixes, notes, out = [], {}, []
    for line in text.split('\n'):
        toks = list(TOKEN.finditer(line))
        if not toks:
            out.append(line)
            continue
        parts, last = [], 0
        for i, t in enumerate(toks):
            end = toks[i + 1].start() if i + 1 < len(toks) else len(line)
            seg = line[t.start():end]
            # รหัสอาจมีช่องว่างหลังจุด (เช่น "WALL. 6409-8003") ให้รวมทั้งรหัสและส่วนที่ติดกันต่อท้าย
            raw = t.group(0) + re.match(r'\S*', seg[len(t.group(0)):]).group(0)
            fixed = raw
            if not ENTRY.match(raw):
                f = fixed.replace('\\', '')
                tag = re.match(r'[A-Z]{1,5}\s?\.?\s?\d{4}-\d{3,6}(?:-\d{3,4})?', f).group(0)
                rest = f[len(tag):]
                # ขาด / ระหว่างเลขครุภัณฑ์กับ IP: 6306-019410.163.11.49 (เลขชุดหลัง 4 หลัก)
                m2 = re.match(r'^([A-Z]{1,5}\s?\.?\s?\d{4}-\d{4})(\d{1,3}(?:\.\d{1,3}){3})$', tag + re.match(r'^[\d.]*', rest).group(0))
                if m2 and not rest.startswith('/'):
                    tag, rest = m2.group(1), '/' + m2.group(2) + rest[len(m2.group(0)) - len(tag):]
                rest = re.sub(r'^-(?=/)', '', rest)                              # 1122-/ → 1122/
                nm = NOTE_WORDS.search(rest)
                if nm:
                    notes[re.sub(r'^([A-Z]+)\.?', r'\1.', re.sub(r'\s', '', tag))] = f'ในผังระบุ "{nm.group(0)}"'
                    rest = NOTE_WORDS.sub('-', rest)
                rest = re.sub(r'^/0/0/0/+(?=\d+[A-Z]\d+-)', '/0.0.0.0/', rest)       # /0/0/0// → /0.0.0.0/
                rest = re.sub(r'/-?(\d{1,3}(?:\.\d{1,3}){3})/', r'/\1/', rest)   # /-0.0.0.0/
                rest = re.sub(r'//+', '/-/', rest)                               # // → /-/
                rest = re.sub(r'/-/-/', '/-/', rest)
                rest = re.sub(r'/-?(\d+[A-Z]\d+)-+(\d+)', r'/\1-\2', rest)       # /-1C5-9, 2D3--2
                if re.match(r'^/(\d+[A-Z]\d+-\d+)', rest):                      # ไม่มีช่อง IP
                    rest = '/-' + rest
                cand = tag + rest
                if ENTRY.match(cand):
                    fixed = cand
                    fixes.append((raw, cand))
            parts.append(line[last:t.start()] + fixed + seg[len(raw):])
            last = end
        out.append(''.join(parts) + line[last:])
    return '\n'.join(out), fixes, notes
IPV4 = re.compile(r'^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$')
ZONE = re.compile(r'^(\d+)([A-Z])(\d+)$')


def run(*cmd):
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def transparent_plan(path):
    """พื้นขาวเป็นโปร่งใส เส้นเป็นสีขาวโปร่งตามความเข้ม ระบบลงสี blueprint ตามโหมดสว่าง/มืดเอง"""
    from PIL import Image
    im = Image.open(path).convert('RGBA')
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, _ = px[x, y]
            lum = (r * 299 + g * 587 + b * 114) // 1000
            px[x, y] = (255, 255, 255, 0 if lum > 235 else max(110, 255 - lum))
    im.save(path, optimize=True)


def page_words(pdf):
    """[(page_no, width, height, [(text, x0, y0, x1, y1)])] จาก pdftotext -bbox"""
    out = run('pdftotext', '-bbox', pdf, '-')
    pages = []
    for n, chunk in enumerate(re.split(r'<page ', out)[1:], 1):
        w, h = map(float, re.search(r'width="([\d.]+)" height="([\d.]+)"', chunk).groups())
        words = [(html.unescape(t), float(a), float(b), float(c), float(d))
                 for a, b, c, d, t in re.findall(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</word>', chunk)]
        pages.append((n, w, h, words))
    return pages


def page_text(pdf, n):
    return run('pdftotext', '-f', str(n), '-l', str(n), '-raw', pdf, '-')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('pdf')
    ap.add_argument('--office', required=True, help='รหัสย่อสำนักงาน ใช้นำหน้ารหัสสถานที่ เช่น KBI')
    ap.add_argument('--province', required=True, help='ชื่อจังหวัด เช่น กระบี่')
    ap.add_argument('--site-code', default='', help='รหัสอาคารในผังอาคาร 3 มิติ (สร้างไว้ก่อนนำเข้า) เว้นว่าง = ไม่เชื่อม')
    ap.add_argument('--width-m', type=float, default=40.0, help='ความกว้างจริงของผังที่ตัดแล้ว (เมตร) ใช้แปลงตำแหน่งจุด')
    ap.add_argument('--dpi', type=int, default=150)
    ap.add_argument('--wall-layer', default='0', help='เลเยอร์ใน PDF ที่เป็นโครงสร้างอาคาร (ผนัง) ใช้ยกเป็นผนังห้องในผัง 3 มิติ')
    ap.add_argument('--out', default='.')
    ap.add_argument('--sections', action='store_true',
                    help='อาคารที่ชั้นเดียวมีหลายแผ่นผัง (แยกส่วนงาน / ผังขยาย / ผังรวม): รายการในหน้าตารางผูกกับหน้าผังก่อนหน้า '
                         'แต่ละแผ่นผังเป็นหนึ่งระดับในผัง 3 มิติ เรียงชั้น 1..N ต่อเนื่อง ตั้งชื่อตามหัวผัง และเขียน <office>-levels.json')
    ap.add_argument('--page-sections', default='', help='JSON {"<หน้าแรก>": "<ชื่อส่วน>"} ชื่อส่วนงานของหน้าตั้งแต่หน้านั้นไป (ใช้กับ --sections)')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    office = a.office.upper()

    pages = page_words(a.pdf)
    texts = {n: page_text(a.pdf, n) for n, *_ in pages}
    all_text = '\n'.join(texts.values())

    # หน่วยงานและรหัส (จับคู่ตามลำดับที่เขียนไว้ท้ายผัง)
    m_names = re.search(r'(?<!รหัส)หน่วยงาน\s*:\s*(.+?)\s{2,}|(?<!รหัส)หน่วยงาน\s*:\s*([^\n]+?)(?:\s+[A-Z]{2,4}\s*=|$)', all_text, re.M)
    names_line = (m_names.group(1) or m_names.group(2)) if m_names else ''
    names = [x.strip() for x in names_line.split('/') if x.strip()]
    m_codes = re.search(r'รหัสหน่วยงาน\s*:\s*([\d\s/]+)', all_text)
    codes = re.findall(r'\d{6,10}', m_codes.group(1)) if m_codes else []
    building = (re.search(r'สถานที่\s*:\s*([^/\n]+?)\s*/\s*ชั้น', all_text) or [None, f'อาคาร {office}'])[1].strip()
    office_name = names[0] if names else building
    orgs = list(zip(codes, names)) if codes and len(codes) == len(names) else ([(f'{office}-ORG', office_name)])

    import json
    sec_start = sorted((int(k), v) for k, v in (json.loads(a.page_sections) if a.page_sections else {}).items())
    section_of = lambda n: next((v for k, v in reversed(sec_start) if k <= n), '')
    plan_pages = []      # [{'page', 'floor', 'crop', 'zones', 'points'}]
    entries, fixes, page_notes = [], [], {}
    for n, w, h, words in pages:
        fm = re.search(r'สถานที่\s*:[^\n]*?ชั้น\s*(\d+|ใต้ดิน)', texts[n])
        floor = (0 if fm.group(1) == 'ใต้ดิน' else int(fm.group(1))) if fm else None
        lm = re.search(r'สถานที่[ \t]*:[^\n]*?ชั้น[ \t]*(?:\d+|ใต้ดิน)[ \t]*([^\n]*)', texts[n])
        page_label = re.sub(r'^[\s/]+|[()]', '', lm.group(1)).strip() if lm else ''
        texts[n], fx, nt = normalize_text(texts[n])
        fixes.extend((n, a, b) for a, b in fx)
        page_notes.update(nt)
        found = [(m.groups(), n) for m in ENTRY.finditer(texts[n])]
        zones = [(t, x0, y0, x1, y1) for t, x0, y0, x1, y1 in words if ZONE.match(t)]
        # กรอบชื่อเรื่องเริ่มที่คำว่า "สถานที่" ตัดส่วนนั้นออก
        title_y = min([y0 for t, x0, y0, x1, y1 in words if t.startswith('สถานที่')] or [h * 0.78])
        crop = (12.0, 12.0, w - 12.0, title_y - 8.0)
        plan_nums = [t for t, x0, y0, x1, y1 in words if re.fullmatch(r'\d{1,3}', t) and (y1 - y0) >= 6 and crop[1] <= y0 <= crop[3]]
        if floor is None and zones and not found:
            # หน้าผังที่ไม่มีบรรทัด "สถานที่ ... ชั้น N" ใช้เลขชั้นจากป้ายโซนส่วนใหญ่ (4A1 → ชั้น 4)
            floor = Counter(int(ZONE.match(z[0]).group(1)) for z in zones).most_common(1)[0][0]
        if found:
            entries.extend(found)
        elif (zones or plan_nums) and floor is not None:
            # เลขจุดเป็นตัวเลขขนาดเดียวกันทั้งหน้า ขนาดต่างกันในแต่ละแบบ (8–47 pt) → ใช้ขนาดที่พบบ่อยที่สุดของหน้านั้น
            # และตัดตัวเลขที่ใหญ่กว่ามาก (เลขกริดคอลัมน์ 1–6 ขอบผัง) ออก
            nums = [(t, x0, y0, x1, y1) for t, x0, y0, x1, y1 in words
                    if re.fullmatch(r'\d{1,3}', t) and (y1 - y0) >= 6 and crop[1] <= y0 <= crop[3]]
            mode = Counter(round(y1 - y0) for _, _, y0, _, y1 in nums).most_common(1)
            size = mode[0][0] if mode else 15
            big = [(int(t), (x0 + x1) / 2, (y0 + y1) / 2) for t, x0, y0, x1, y1 in nums if size * 0.85 <= (y1 - y0) <= size * 1.12]
            sec = section_of(n)
            label = ' · '.join(x for x in (sec, page_label) if x)
            plan_pages.append({'page': n, 'floor': floor, 'crop': crop, 'zones': zones, 'points': big, 'label': label})

    if not entries:
        sys.exit('ไม่พบรายการครุภัณฑ์ในรูปแบบ <ประเภท>.<เลข>/<IP>/<โซน>-<จุด>')

    # ผังหนึ่งหน้า = หนึ่งชั้นในผัง 3 มิติ ถ้าชั้นเดียวกันมีหลายหน้า (คนละส่วนของอาคาร) หน้าถัดไปแสดงเป็นชั้นใหม่ต่อจากชั้นสูงสุด
    floors, notes = {}, []
    top = max([p['floor'] for p in plan_pages] or [0])
    for p in plan_pages:
        f = p['floor']
        if f in floors:
            top += 1
            notes.append(f'ผังชั้น {f} หน้า {p["page"]} (โซน {", ".join(sorted({z[0] for z in p["zones"]})[:6])}) เป็นอีกส่วนของชั้นเดียวกัน แสดงเป็นชั้น {top}')
            f = top
        floors[f] = p
    # โซน → ชั้นที่แสดง (ใช้ป้ายโซนบนหน้าผัง เพราะบางแบบใช้ 1A1 บนผังที่หัวกระดาษเป็นชั้น 4)
    zone_floor = {}
    for f, p in floors.items():
        for z in {z[0] for z in p['zones']}:
            zone_floor.setdefault(z, f)
    prefix_floor = {}
    for z, f in zone_floor.items():
        prefix_floor.setdefault(int(ZONE.match(z).group(1)), set()).add(f)

    def display_floor(zone):
        if zone in zone_floor:
            return zone_floor[zone]
        cand = prefix_floor.get(int(ZONE.match(zone).group(1)))
        if cand and len(cand) == 1:
            return next(iter(cand))
        n = int(ZONE.match(zone).group(1))
        return n if n in floors else (next(iter(floors)) if len(floors) == 1 else n)

    entry_level = {}       # index ของ entries → ระดับที่แสดง (โหมด --sections)
    level_names = {}
    zone_code = lambda z, lv=None: f'{office}-{z}'
    if a.sections and floors:
        # ระดับ = แผ่นผัง เรียงตามชั้นจริงแล้วตามหน้า → 1..N
        order = sorted(floors.items(), key=lambda kv: (kv[1]['floor'], kv[1]['page']))
        # หน้าผังชุดล่าสุดก่อนหน้าตาราง (ผังหลัก + ผังขยาย ที่อยู่ติดกันก่อนหน้ารายการ)
        plan_set = {p['page'] for p in plan_pages}
        list_pages = sorted({pg for _, pg in entries})
        plan_by_page = {p['page']: p for p in plan_pages}
        block_of = {}
        for pg in list_pages:
            # ผังหน้าล่าสุดก่อนหน้านี้ แล้วย้อนรวมหน้าผังที่ติดกัน (ผังหลัก ผังขยาย 1, 2 …) ตารางหลายหน้าต่อกันใช้ชุดผังเดียวกัน
            last = max([q for q in plan_set if q < pg] or [0])
            blk, q = [], last
            while q in plan_set:
                blk.insert(0, plan_by_page[q])
                q -= 1
            block_of[pg] = blk
        new_floors, lv_of_page = {}, {}
        for i, (_, info) in enumerate(order, 1):
            new_floors[i] = info
            lv_of_page[info['page']] = i
        floors = new_floors
        first_of_floor = {}
        for lv, info in floors.items():
            first_of_floor.setdefault(info['floor'], lv)
        def level_for(e_i, zone):
            pg, pt = entries[e_i][1], int(entries[e_i][0][4])
            zf = int(ZONE.match(zone).group(1))
            block = block_of.get(pg, [])
            has_zone = [p for p in block if zone in {z[0] for z in p['zones']}]
            # ผังที่มีทั้งป้ายโซนและเลขจุดนี้ (ไม่ซ้ำ) ก่อน แล้วจึงผังที่มีป้ายโซน (เรียงผังหลักก่อนผังขยาย)
            for p in has_zone:
                if sum(1 for q in p['points'] if q[0] == pt) == 1:
                    return lv_of_page[p['page']]
            if has_zone:
                return lv_of_page[has_zone[0]['page']]
            same_floor = [p for p in block if p['floor'] == zf]
            if same_floor:
                return lv_of_page[same_floor[0]['page']]
            cand = [lv for lv, info in floors.items() if zone in {z[0] for z in info['zones']}]
            if cand:
                return cand[0]
            return first_of_floor.get(zf, next(iter(floors)))
        firsts, seen_t = set(), set()
        for e_i, ((typ, num, ip, zone, pt), _) in enumerate(entries):
            entry_level[e_i] = level_for(e_i, zone)
            if f'{typ}.{num}' not in seen_t:
                seen_t.add(f'{typ}.{num}')
                firsts.add(e_i)
        # ระดับเสริม (ผังขยาย / แผ่นซ้ำของส่วนงาน) ที่ไม่มีครุภัณฑ์อยู่เลย ตัดออก แล้วเรียงเลขใหม่ (นับเฉพาะรายการแรกของแต่ละรหัส)
        used = {entry_level[i] for i in firsts} | set(first_of_floor.values())
        keep = [lv for lv in sorted(floors) if lv in used]
        remap = {lv: i for i, lv in enumerate(keep, 1)}
        dropped = [floors[lv] for lv in floors if lv not in remap]
        for d in dropped:
            notes.append(f'ผังหน้า {d["page"]} ({d["label"] or "ชั้น " + str(d["floor"])}) ไม่มีครุภัณฑ์ที่อ้างถึง ไม่ได้สร้างเป็นระดับแยก')
        floors = {remap[lv]: info for lv, info in floors.items() if lv in remap}
        entry_level = {k: remap.get(v, 1) for k, v in entry_level.items()}
        # หนึ่งชั้นจริงหนึ่งแผ่นผัง และไม่มีชั้นใต้ดิน → ใช้เลขชั้นจริง (ชั้น 1 ไม่มีผังก็เว้นไว้) ผังเดิมของอาคารจะไม่เลื่อนชั้น
        real = [info['floor'] for info in floors.values()]
        if min(real) >= 1 and len(set(real)) == len(real):
            to_real = {lv: info['floor'] for lv, info in floors.items()}
            floors = {to_real[lv]: info for lv, info in floors.items()}
            entry_level = {k: to_real[v] for k, v in entry_level.items()}
        for lv, info in floors.items():
            base = 'ชั้นใต้ดิน' if info['floor'] == 0 else f'ชั้น {info["floor"]}'
            level_names[lv] = f'{base} · {info["label"]}' if info['label'] else base
        # โซนชื่อเดียวกันในคนละแผ่นผัง (คนละส่วนของอาคาร) แยกรหัสสถานที่
        zone_levels = defaultdict(set)
        for e_i in firsts:
            zone_levels[entries[e_i][0][3]].add(entry_level[e_i])
        zone_code = lambda z, lv=None: f'{office}-{z}' if len(zone_levels.get(z, ())) <= 1 or lv is None else f'{office}-L{lv}-{z}'

    # ภาพผังรายชั้น
    scale = a.dpi / 72.0
    floor_dims = {}
    for f, info in sorted(floors.items()):
        x0, y0, x1, y1 = info['crop']
        base = os.path.join(a.out, f'{office}-F{f}')
        run('pdftoppm', '-f', str(info['page']), '-l', str(info['page']), '-r', str(a.dpi), '-png', '-singlefile',
            '-x', str(int(x0 * scale)), '-y', str(int(y0 * scale)), '-W', str(int((x1 - x0) * scale)), '-H', str(int((y1 - y0) * scale)),
            a.pdf, base)
        floor_dims[f] = (a.width_m, round(a.width_m * (y1 - y0) / (x1 - x0), 1))
        transparent_plan(base + '.png')
        # ผนังห้องจากเส้นเวกเตอร์ในผัง (ถ้ามี PyMuPDF และผังมีเลเยอร์โครงสร้าง) → <office>-F<n>.walls.json
        if extract_walls:
            try:
                segs = extract_walls(a.pdf, info['page'], info['crop'], a.width_m, a.wall_layer)
                if segs:
                    with open(base + '.walls.json', 'w') as fh:
                        json.dump(segs, fh)
                # ช่องโซนสี่เหลี่ยมตามป้ายโซนและเส้นแบ่งโซนในผัง → <office>-F<n>.zones.json
                rects = extract_zone_rects(a.pdf, info['page'], info['crop'], a.width_m, info['zones'], a.wall_layer)
                if rects:
                    with open(base + '.zones.json', 'w') as fh:
                        json.dump(rects, fh)
            except Exception as e:  # ผนังเป็นส่วนเสริม อ่านไม่ได้ก็นำเข้าผังต่อได้
                print(f'คำเตือน: อ่านเส้นผนังชั้น {f} ไม่ได้ ({e})')

    def pos(floor, num, zone):
        """(x, y, ประมาณ?) ตำแหน่งจากเลขจุด ถ้าไม่พบเลขจุดใช้ตำแหน่งป้ายโซนแทน (ประมาณ)"""
        info = floors.get(floor)
        if not info:
            return None
        x0, y0, x1, y1 = info['crop']
        wm, dm = floor_dims[floor]
        hits = [p for p in info['points'] if p[0] == num]
        if len(hits) == 1:
            _, cx, cy = hits[0]
            approx = False
        else:
            zl = [z for z in info['zones'] if z[0] == zone]
            if not zl or (len(zl) > 1 and not a.sections):
                return None
            _, a, b, c, d = zl[0]
            cx, cy, approx = (a + c) / 2, (b + d) / 2, True
        return round((cx - x0) / (x1 - x0) * wm, 2), round((cy - y0) / (y1 - y0) * dm, 2), approx

    # สถานที่: สำนักงาน › อาคาร › ชั้น › โซน
    site_code = f'{office}'
    bld_code = f'{office}-B1'
    locations = [(site_code, office_name, 'SITE', '', a.province, '', ''), (bld_code, building, 'BUILDING', site_code, '', a.site_code, '')]
    used_zones = sorted({g[3] for g, _ in entries} | {z[0] for info in floors.values() for z in info['zones']},
                        key=lambda z: (int(ZONE.match(z).group(1)), z))
    if a.sections and floors:
        for lv in sorted(floors):
            locations.append((f'{office}-F{lv}', f'{building} {level_names[lv]}', 'FLOOR', bld_code, '', '', ''))
        made = set()
        for e_i in sorted(firsts):
            zone, lv = entries[e_i][0][3], entry_level[e_i]
            code = zone_code(zone, lv)
            if code not in made:
                made.add(code)
                sec = f' · {floors[lv]["label"]}' if code != f'{office}-{zone}' and floors[lv]['label'] else ''
                locations.append((code, f'โซน {zone}{sec}', 'ROOM', f'{office}-F{lv}', '', '', ''))
    else:
        for f in sorted({int(ZONE.match(z).group(1)) for z in used_zones} | set(floors)):
            locations.append((f'{office}-F{f}', f'{building} ชั้น {f}', 'FLOOR', bld_code, '', '', ''))
        for z in used_zones:
            locations.append((f'{office}-{z}', f'โซน {z}', 'ROOM', f'{office}-F{int(ZONE.match(z).group(1))}', '', '', ''))

    # ครุภัณฑ์
    by_point = defaultdict(list)
    for (typ, num, ip, zone, pt), _ in entries:
        by_point[(zone, int(pt))].append(f'{typ}.{num}')
    rows, warnings, seen = [], [], set()
    approx_n = [0]
    for e_i, ((typ, num, ip, zone, pt), page) in enumerate(entries):
        tag = f'{typ}.{num}'
        if tag in seen:
            warnings.append(f'รหัสซ้ำ {tag} (หน้า {page}) ข้าม')
            continue
        seen.add(tag)
        floor = entry_level[e_i] if a.sections and floors else display_floor(zone)
        p = pos(floor, int(pt), zone)
        if p is None:
            warnings.append(f'{tag}: ไม่พบเลขจุด {pt} บนผังชั้น {floor} — ไม่ใส่ตำแหน่ง')
        elif p[2]:
            approx_n[0] += 1
        host = next((t for t in by_point[(zone, int(pt))] if t.startswith('C.') or t.startswith('NB.') or t.startswith('AIO.')), None)
        desc = f'ติดตั้งร่วมกับ {host}' if typ in ATTACHED and host and host != tag else ''
        if p and p[2]:
            desc = (desc + ' · ' if desc else '') + 'ตำแหน่งบนผังโดยประมาณ (ไม่พบเลขจุด วางที่ป้ายโซน)'
        if tag in page_notes:
            desc = (desc + ' · ' if desc else '') + page_notes[tag]
        fx = next((a for _, a, b in fixes if b.startswith(tag + '/') or b.replace(' ', '').startswith(tag + '/')), None)
        if fx:
            desc = (desc + ' · ' if desc else '') + f'แก้รูปแบบจากผัง "{fx}"'
        if ip.rstrip('.') not in ('-', '0.0.0.0') and not IPV4.match(ip):
            desc = (desc + ' · ' if desc else '') + f'IP ในผัง "{ip}" ไม่ถูกต้อง (ไม่ได้บันทึก IP)'
            warnings.append(f'{tag}: IP ในผัง "{ip}" ไม่ถูกต้อง ไม่ได้บันทึก')
        rows.append({
            'asset_tag': tag, 'equipment_name': f'{TYPE_NAMES.get(typ, typ)} จุด {zone}-{pt}', 'type_code': typ, 'criticality': 'MEDIUM',
            'lifecycle_status': 'DEPLOYED', 'location_code': zone_code(zone, floor if a.sections else None), 'owner_org_unit_code': orgs[0][0],
            'ip': ip if IPV4.match(ip) and ip != '0.0.0.0' else '', 'description': desc, 'point_code': f'{zone}-{pt}',
            'pos_floor': floor if p else '', 'pos_x_m': p[0] if p else '', 'pos_y_m': p[1] if p else '',
        })
    unknown = sorted({r['type_code'] for r in rows} - set(TYPE_NAMES))
    if unknown:
        warnings.append(f'ประเภทที่ไม่รู้จัก: {", ".join(unknown)} — เพิ่มในข้อมูลอ้างอิงก่อนนำเข้า')

    wb = Workbook()
    head_font, head_fill = Font(bold=True, color='FFFFFF'), PatternFill('solid', fgColor='1F0685')

    def sheet(name, cols, data, first=False):
        ws = wb.active if first else wb.create_sheet(name)
        ws.title = name
        ws.append(cols)
        for c in ws[1]:
            c.font, c.fill = head_font, head_fill
        for r in data:
            ws.append([r.get(k, '') if isinstance(r, dict) else r[i] for i, k in enumerate(cols)])
        for i, k in enumerate(cols, 1):
            ws.column_dimensions[ws.cell(1, i).column_letter].width = max(12, len(k) + 4)
        ws.freeze_panes = 'A2'

    sheet('OrgUnits', ['org_unit_code', 'org_unit_name', 'parent_code'],
          [(c, nme, '' if i == 0 else orgs[0][0]) for i, (c, nme) in enumerate(orgs)], first=True)
    sheet('Locations', ['location_code', 'location_name', 'location_type', 'parent_code', 'province', 'site_code', 'address'], locations)
    sheet('Equipment', ['asset_tag', 'equipment_name', 'type_code', 'serial_number', 'manufacturer', 'model', 'criticality', 'lifecycle_status',
                        'operational_status', 'location_code', 'owner_org_unit_code', 'purchase_date', 'warranty_end_date', 'purchase_cost',
                        'currency_code', 'ip', 'mac', 'hostname', 'description', 'point_code', 'pos_floor', 'pos_x_m', 'pos_y_m'], rows)
    out = os.path.join(a.out, f'{office}-register.xlsx')
    wb.save(out)
    if a.sections:
        with open(os.path.join(a.out, f'{office}-levels.json'), 'w') as fh:
            json.dump([{'level': lv, 'name': level_names.get(lv, f'ชั้น {lv}'), 'floor': floors[lv]['floor'], 'page': floors[lv]['page'],
                        'width': floor_dims[lv][0], 'depth': floor_dims[lv][1]} for lv in sorted(floors)], fh, ensure_ascii=False, indent=1)

    print(f'สำนักงาน: {office_name} · อาคาร: {building}')
    print(f'หน่วยงาน {len(orgs)} · สถานที่ {len(locations)} · ครุภัณฑ์ {len(rows)} รายการ · จุดติดตั้ง {len(by_point)} จุด')
    print('ประเภท:', ', '.join(f'{k} {v}' for k, v in Counter(r['type_code'] for r in rows).most_common()))
    for f, (wm, dm) in sorted(floor_dims.items()):
        print(f'ชั้น {f}: ผัง {office}-F{f}.png ขนาดที่ใช้คำนวณ {wm} × {dm} m · เลขจุดบนผัง {len(floors[f]["points"])}')
    print(f'ไฟล์นำเข้า: {out}')
    for n, a, b in fixes:
        warnings.append(f'แก้รูปแบบรายการ (หน้า {n}): "{a}" → "{b}"')
    if approx_n[0]:
        warnings.insert(0, f'{approx_n[0]} รายการไม่พบเลขจุดบนผัง วางไว้ที่ป้ายโซนแทน (ตำแหน่งโดยประมาณ ปรับได้ด้วยคำขอย้ายตำแหน่ง)')
    for w in notes + warnings:
        print('คำเตือน:', w)


if __name__ == '__main__':
    main()
