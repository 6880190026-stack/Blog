#!/usr/bin/env python3
"""แยก PDF ผังครุภัณฑ์ "ส่วนภูมิภาค" (หลายจังหวัด หลายอาคารในไฟล์เดียว) เป็นชุดนำเข้ารายอาคาร แยกโฟลเดอร์ตามจังหวัด

  python3 treasury_region_split.py แผนผัง_Diagram_ส่วนภูมิภาค.pdf --out ./region [--skip KBI,...]

ผลลัพธ์
  <out>/<จังหวัด>/<รหัสอาคาร>/register.xlsx, F1.png, F2.png …   (ผลจาก treasury_plan_import.py)
  <out>/<จังหวัด>/<รหัสอาคาร>/source.pdf                          (เฉพาะหน้าของอาคารนั้น)
  <out>/manifest.json   รายการอาคาร: รหัส จังหวัด ชื่อ จำนวนชั้น ขนาดผัง หน้าในไฟล์ต้นฉบับ
  <out>/report.txt      สรุปและคำเตือน (รหัสครุภัณฑ์ซ้ำข้ามอาคาร รายการที่อ่านไม่ได้ ฯลฯ)

การแบ่งอาคาร: ใช้บรรทัด "สถานที่ : <อาคาร> / ชั้น N" ท้ายผัง หน้าติดกันที่เป็นอาคารเดียวกันรวมเป็นอาคารเดียว
การหาจังหวัด: ชื่อจังหวัดในชื่ออาคาร → ในบรรทัดหน่วยงาน → รหัสหน่วยงาน 18XX0000 ของอาคารอื่นที่รู้จังหวัดแล้ว
รหัสอาคาร: ตัวย่อจังหวัด 3 ตัว (เช่น KKN) อาคารสำนักงานธนารักษ์พื้นที่เป็นรหัสหลัก อาคารอื่นในจังหวัดเดียวกันต่อท้าย -2, -3 …
รหัสครุภัณฑ์ที่ซ้ำกับอาคารก่อนหน้า (ข้ามอาคาร) จะไม่นำเข้าซ้ำ เพื่อไม่ให้ไปทับตำแหน่งของอาคารแรก — ดูรายการใน report.txt
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections import OrderedDict, defaultdict

from openpyxl import load_workbook

HERE = os.path.dirname(os.path.abspath(__file__))
PROVINCES = OrderedDict([
    ('กรุงเทพมหานคร', 'BKK'), ('กระบี่', 'KBI'), ('กาญจนบุรี', 'KRI'), ('กาฬสินธุ์', 'KSN'), ('กำแพงเพชร', 'KPT'), ('ขอนแก่น', 'KKN'),
    ('จันทบุรี', 'CTI'), ('ฉะเชิงเทรา', 'CCO'), ('ชลบุรี', 'CBI'), ('ชัยนาท', 'CNT'), ('ชัยภูมิ', 'CPM'), ('ชุมพร', 'CPN'),
    ('เชียงราย', 'CRI'), ('เชียงใหม่', 'CMI'), ('ตรัง', 'TRG'), ('ตราด', 'TRT'), ('ตาก', 'TAK'), ('นครนายก', 'NYK'), ('นครปฐม', 'NPT'),
    ('นครพนม', 'NPM'), ('นครราชสีมา', 'NMA'), ('นครศรีธรรมราช', 'NRT'), ('นครสวรรค์', 'NSN'), ('นนทบุรี', 'NBI'), ('นราธิวาส', 'NWT'),
    ('น่าน', 'NAN'), ('บึงกาฬ', 'BKN'), ('บุรีรัมย์', 'BRM'), ('ปทุมธานี', 'PTE'), ('ประจวบคีรีขันธ์', 'PKN'), ('ปราจีนบุรี', 'PRI'),
    ('ปัตตานี', 'PTN'), ('พระนครศรีอยุธยา', 'AYA'), ('พะเยา', 'PYO'), ('พังงา', 'PNA'), ('พัทลุง', 'PLG'), ('พิจิตร', 'PCT'),
    ('พิษณุโลก', 'PLK'), ('เพชรบุรี', 'PBI'), ('เพชรบูรณ์', 'PNB'), ('แพร่', 'PRE'), ('ภูเก็ต', 'PKT'), ('มหาสารคาม', 'MKM'),
    ('มุกดาหาร', 'MDH'), ('แม่ฮ่องสอน', 'MSN'), ('ยโสธร', 'YST'), ('ยะลา', 'YLA'), ('ร้อยเอ็ด', 'RET'), ('ระนอง', 'RNG'), ('ระยอง', 'RYG'),
    ('ราชบุรี', 'RBR'), ('ลพบุรี', 'LRI'), ('ลำปาง', 'LPG'), ('ลำพูน', 'LPN'), ('เลย', 'LEI'), ('ศรีสะเกษ', 'SSK'), ('สกลนคร', 'SNK'),
    ('สงขลา', 'SKA'), ('สตูล', 'STN'), ('สมุทรปราการ', 'SPK'), ('สมุทรสงคราม', 'SKM'), ('สมุทรสาคร', 'SKN'), ('สระแก้ว', 'SKW'),
    ('สระบุรี', 'SRI'), ('สิงห์บุรี', 'SBR'), ('สุโขทัย', 'STI'), ('สุพรรณบุรี', 'SPB'), ('สุราษฎร์ธานี', 'SNI'), ('สุรินทร์', 'SRN'),
    ('หนองคาย', 'NKI'), ('หนองบัวลำภู', 'NBP'), ('อ่างทอง', 'ATG'), ('อำนาจเจริญ', 'ACR'), ('อุดรธานี', 'UDN'), ('อุตรดิตถ์', 'UTD'),
    ('อุทัยธานี', 'UTI'), ('อุบลราชธานี', 'UBN'),
])
BY_LEN = sorted(PROVINCES, key=len, reverse=True)


def run(*cmd):
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def find_province(text):
    t = re.sub(r'\s+', '', text or '')
    for p in BY_LEN:
        if p in t:
            return p
    return None


def building_of(place):
    """'อาคาร X / ชั้น 2' หรือ 'อาคาร X ชั้น 2' หรือ 'อาคาร X / ชั้นลอย' → 'อาคาร X'"""
    s = re.sub(r'\s*/?\s*ชั้น\s*(\d+|ลอย).*$', '', place).strip()
    return re.sub(r'\s+', ' ', s)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('pdf')
    ap.add_argument('--out', default='./region')
    ap.add_argument('--skip', default='', help='รหัสอาคารที่ไม่ต้องสร้าง (นำเข้าไว้แล้ว) คั่นด้วย , เช่น KBI')
    ap.add_argument('--width-m', type=float, default=40.0)
    ap.add_argument('--province', default='', help='จังหวัดของอาคารที่หาจังหวัดจากผังไม่ได้ เช่น กรุงเทพมหานคร (ส่วนกลาง)')
    a = ap.parse_args()
    skip = {x.strip().upper() for x in a.skip.split(',') if x.strip()}
    os.makedirs(a.out, exist_ok=True)

    n_pages = int(re.search(r'Pages:\s+(\d+)', run('pdfinfo', a.pdf)).group(1))
    pages = []
    for n in range(1, n_pages + 1):
        t = run('pdftotext', '-f', str(n), '-l', str(n), '-raw', a.pdf, '-')
        place = (re.search(r'สถานที่\s*:\s*([^\n]+)', t) or [None, ''])[1]
        unit = (re.search(r'(?<!รหัส)หน่วยงาน\s*:\s*([^\n]+)', t) or [None, ''])[1]
        code = re.findall(r'\d{8,9}', (re.search(r'รหัสหน่วยงาน\s*:\s*([\d\s/]+)', t) or [None, ''])[1])
        pages.append({'n': n, 'building': building_of(place), 'unit': unit, 'codes': code})

    # รวมหน้าติดกันที่เป็นอาคารเดียวกัน
    groups = []
    for p in pages:
        if not p['building']:
            if groups:
                groups[-1]['pages'].append(p['n'])
            continue
        if groups and groups[-1]['building'] == p['building']:
            g = groups[-1]
        else:
            g = {'building': p['building'], 'pages': [], 'units': [], 'codes': []}
            groups.append(g)
        g['pages'].append(p['n'])
        g['units'].append(p['unit'])
        g['codes'] += p['codes']

    # จังหวัด
    office_prov = {}
    for g in groups:
        g['province'] = find_province(g['building']) or find_province(' '.join(g['units']))
        main_code = next((c for c in g['codes'] if c.startswith('18')), None)
        g['office'] = main_code[:4] if main_code else None
        if g['province'] and g['office']:
            office_prov.setdefault(g['office'], g['province'])
    for g in groups:
        if not g['province'] and g['office'] in office_prov:
            g['province'] = office_prov[g['office']]
        if not g['province'] and a.province:
            g['province'] = a.province

    # รหัสอาคาร: อาคารของสำนักงานธนารักษ์พื้นที่ (รหัส 18…) ได้รหัสหลัก
    by_prov = defaultdict(list)
    for g in groups:
        by_prov[g['province']].append(g)
    for prov, gs in by_prov.items():
        abbr = PROVINCES.get(prov, 'UNK')
        gs.sort(key=lambda g: (0 if g['office'] and 'สำนักงานธนารักษ์พื้นที่' in g['building'] else 1 if g['office'] else 2, g['pages'][0]))
        for i, g in enumerate(gs):
            g['code'] = abbr if i == 0 else f'{abbr}-{i + 1}'

    report, manifest, seen_tags, seen_ips = [], [], {}, {}
    # ใช้กติกาเดียวกับตัวแปลงรายอาคาร (รวมการแก้รูปแบบที่พิมพ์ผิดชัดเจน)
    import importlib.util
    spec = importlib.util.spec_from_file_location('tpi', os.path.join(HERE, 'treasury_plan_import.py'))
    tpi = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tpi)
    strict_re = tpi.ENTRY
    # อาคารที่ข้าม (นำเข้าไว้แล้ว) ยังต้องกันรหัสและ IP ซ้ำ
    for g in groups:
        if g.get('code', '').upper() in skip:
            for n in g['pages']:
                for m in strict_re.finditer(tpi.normalize_text(run('pdftotext', '-f', str(n), '-l', str(n), '-raw', a.pdf, '-'))[0]):
                    seen_tags.setdefault(f'{m.group(1)}.{m.group(2)}', g['code'])
                    if m.group(3) not in ('-', '0.0.0.0'):
                        seen_ips.setdefault(m.group(3), f'{m.group(1)}.{m.group(2)} ({g["code"]})')
    tmp = tempfile.mkdtemp()
    try:
        for g in sorted(groups, key=lambda g: g['pages'][0]):
            label = f"{g['code']} · {g['building']} ({g['province'] or 'ไม่ทราบจังหวัด'}) หน้า {g['pages'][0]}–{g['pages'][-1]}"
            if not g['province']:
                report.append(f'ข้าม: {label} — หาจังหวัดไม่ได้')
                continue
            if g['code'].upper() in skip:
                report.append(f'ข้าม (ระบุ --skip): {label}')
                continue
            d = os.path.join(a.out, g['province'], g['code'])
            os.makedirs(d, exist_ok=True)
            parts = []
            for n in g['pages']:
                f = os.path.join(tmp, f'p{n}.pdf')
                run('pdfseparate', '-f', str(n), '-l', str(n), a.pdf, f)
                parts.append(f)
            src = os.path.join(d, 'source.pdf')
            run('pdfunite', *parts, src) if len(parts) > 1 else shutil.copy(parts[0], src)
            # รายการที่รูปแบบผิด (อ่านไม่ได้)
            txt = run('pdftotext', '-raw', src, '-')
            ntxt = tpi.normalize_text(txt)[0]
            odd = sorted(ln.strip() for ln in ntxt.split('\n') for t in tpi.TOKEN.finditer(ln)
                          if not strict_re.match(ln[t.start():]))
            try:
                out = run(sys.executable, os.path.join(HERE, 'treasury_plan_import.py'), src, '--office', g['code'], '--province', g['province'],
                          '--site-code', g['code'], '--width-m', str(a.width_m), '--out', d)
            except subprocess.CalledProcessError as e:
                report.append(f'อ่านไม่ได้: {label} — {(e.stderr or e.stdout).strip()[-200:]}')
                shutil.rmtree(d, ignore_errors=True)
                continue
            # ชื่อไฟล์ตามที่คำสั่ง import-plan ใช้
            os.replace(os.path.join(d, f"{g['code']}-register.xlsx"), os.path.join(d, 'register.xlsx'))
            dims = {}
            for f, w, h in re.findall(r'ชั้น (-?\d+): ผัง \S+ ขนาดที่ใช้คำนวณ ([\d.]+) × ([\d.]+) m', out):
                os.replace(os.path.join(d, f"{g['code']}-F{f}.png"), os.path.join(d, f'F{f}.png'))
                dims[int(f)] = (float(w), float(h))
                # ผนังห้องและช่องโซนจากเส้นเวกเตอร์ (มีเมื่อติดตั้ง PyMuPDF)
                for ext, pre in (('walls', 'W'), ('zones', 'Z')):
                    src_j = os.path.join(d, f"{g['code']}-F{f}.{ext}.json")
                    if os.path.exists(src_j):
                        os.replace(src_j, os.path.join(d, f'{pre}{f}.json'))
            # รหัสซ้ำข้ามอาคาร: เก็บไว้ที่อาคารแรก
            wb = load_workbook(os.path.join(d, 'register.xlsx'))
            ws = wb['Equipment']
            cols = {ws.cell(1, i).value: i for i in range(1, ws.max_column + 1)}
            drop = []
            for r in range(2, ws.max_row + 1):
                tag = ws.cell(r, 1).value
                ip = ws.cell(r, cols['ip']).value
                if ip and tag not in seen_tags:
                    if ip in seen_ips:
                        # IP ต้องไม่ซ้ำในระบบ: เก็บไว้ที่รายการแรก รายการนี้บันทึกไว้ในคำอธิบายให้ตรวจสอบ
                        ws.cell(r, cols['ip']).value = ''
                        d0 = ws.cell(r, cols['description']).value or ''
                        ws.cell(r, cols['description']).value = (d0 + ' · ' if d0 else '') + f'IP ในผัง {ip} ซ้ำกับ {seen_ips[ip]} (ไม่ได้บันทึก IP)'
                        report.append(f'IP ซ้ำ: {ip} ของ {tag} ({g["code"]}) ซ้ำกับ {seen_ips[ip]} — ไม่ได้บันทึก IP ให้ {tag}')
                    else:
                        seen_ips[ip] = f'{tag} ({g["code"]})'
                if tag in seen_tags:
                    drop.append(r)
                    report.append(f'รหัสซ้ำข้ามอาคาร: {tag} มีใน {seen_tags[tag]} และ {g["code"]} — นำเข้าเฉพาะ {seen_tags[tag]} ตรวจสอบในผังต้นฉบับ')
                else:
                    seen_tags[tag] = g['code']
            for r in reversed(drop):
                ws.delete_rows(r)
            wb.save(os.path.join(d, 'register.xlsx'))
            count = ws.max_row - 1
            floors = max(dims) if dims else 1
            depth = max((h for _, h in dims.values()), default=24.0)
            item = {'code': g['code'], 'province': g['province'], 'name': g['building'], 'floors': max(1, floors), 'width': a.width_m,
                    'depth': depth, 'plans': sorted(dims), 'items': count, 'pages': [g['pages'][0], g['pages'][-1]],
                    'walls': sorted(f for f in dims if os.path.exists(os.path.join(d, f'W{f}.json'))),
                    'dir': os.path.relpath(d, a.out)}
            manifest.append(item)
            for w in re.findall(r'^คำเตือน: (.+)$', out, re.M):
                report.append(f'{g["code"]}: {w}')
            for x in odd:
                report.append(f'{g["code"]}: รูปแบบรายการไม่ตรง อ่านไม่ได้ "{x}"')
            print(f"{g['code']:7} {g['province']:16} ชั้น {item['floors']} ผัง {len(dims)} ครุภัณฑ์ {count:4} · {g['building']}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    with open(os.path.join(a.out, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    provs = sorted({m['province'] for m in manifest})
    head = [f'อาคาร {len(manifest)} · จังหวัด {len(provs)} · ครุภัณฑ์ {sum(m["items"] for m in manifest)} รายการ · ผัง {sum(len(m["plans"]) for m in manifest)} ชั้น', '']
    with open(os.path.join(a.out, 'report.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(head + report) + '\n')
    print(head[0])
    print(f'คำเตือน {len(report)} รายการ ดู {os.path.join(a.out, "report.txt")}')


if __name__ == '__main__':
    main()
