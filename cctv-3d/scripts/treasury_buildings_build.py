#!/usr/bin/env python3
"""สร้างชุดนำเข้าหลายอาคารจากไฟล์ PDF แยกรายชั้น / รายส่วนงาน (เช่น ผังส่วนกลาง)

  python3 treasury_buildings_build.py buildings.json --root <โฟลเดอร์ PDF> --out ./central [--exclude-tags tags.txt]

buildings.json:
  [{"code": "BKK-TRD", "name": "อาคารกรมธนารักษ์", "province": "กรุงเทพมหานคร",
    "files": ["อาคารกรมธนารักษ์/อาคารกรมธนารักษ์ ชั้นใต้ดิน.pdf", ["ชั้น 2/ส่วนผลิต ชั้น 2.pdf", "ส่วนผลิต"], ...]}, ...]
  ไฟล์ระบุเป็นชื่อ หรือ [ชื่อ, ชื่อส่วนงาน] เรียงตามลำดับชั้น ไฟล์ของอาคารเดียวกันรวมเป็น PDF เดียว แล้วแปลงด้วย
  treasury_plan_import.py --sections (แต่ละแผ่นผังเป็นหนึ่งระดับในผัง 3 มิติ ตั้งชื่อ "ชั้น 1 · ส่วนงาน · ผังขยาย")

ผลลัพธ์ (ใช้กับ node src/cli.js import-batch <prefix>)
  <out>/manifest.json                     รายการอาคาร พร้อม levels (ชื่อ/ขนาดแต่ละระดับ)
  <out>/<จังหวัด>/<รหัส>/register.xlsx, F<n>.png
  <out>/report.txt                        สรุปและคำเตือน
รหัสครุภัณฑ์ / IP ที่ซ้ำกับอาคารก่อนหน้า หรืออยู่ใน --exclude-tags (เช่น รหัสที่มีในระบบแล้วที่อาคารอื่น) จะไม่นำเข้าซ้ำ
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

from openpyxl import load_workbook

HERE = os.path.dirname(os.path.abspath(__file__))


def run(*cmd):
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('config')
    ap.add_argument('--root', required=True)
    ap.add_argument('--out', default='./buildings')
    ap.add_argument('--width-m', type=float, default=40.0)
    ap.add_argument('--exclude-tags', default='', help='ไฟล์รายการ "รหัส<TAB>ที่อยู่" ที่ไม่ต้องนำเข้า (มีในระบบแล้วที่อาคารอื่น)')
    ap.add_argument('--existing-ips', default='', help='ไฟล์รายการ "IP<TAB>ที่อยู่" ที่ใช้อยู่แล้วในระบบ (IP ต้องไม่ซ้ำทั้งระบบ)')
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    os.makedirs(a.out, exist_ok=True)
    exclude = {}
    if a.exclude_tags:
        for ln in open(a.exclude_tags):
            if ln.strip():
                t, _, where = ln.rstrip('\n').partition('\t')
                exclude[t.strip()] = where.strip() or 'ระบบ'
    report, manifest, seen_tags, seen_ips = [], [], {}, {}
    if a.existing_ips:
        for ln in open(a.existing_ips):
            if ln.strip():
                ip, _, where = ln.rstrip('\n').partition('\t')
                seen_ips[ip.strip()] = where.strip() or 'ระบบ'
    tmp = tempfile.mkdtemp()
    try:
        for b in cfg:
            code, prov = b['code'], b['province']
            d = os.path.join(a.out, prov, code)
            shutil.rmtree(d, ignore_errors=True)
            os.makedirs(d)
            files, sections, page = [], {}, 1
            for f in b['files']:
                path, sec = (f, '') if isinstance(f, str) else (f[0], f[1])
                full = os.path.join(a.root, path)
                n = int(re.search(r'Pages:\s+(\d+)', run('pdfinfo', full)).group(1))
                if sec:
                    sections[str(page)] = sec
                elif sections:
                    sections[str(page)] = ''
                files.append(full)
                page += n
            src = os.path.join(tmp, f'{code}.pdf')
            run('pdfunite', *files, src) if len(files) > 1 else shutil.copy(files[0], src)
            try:
                out = run(sys.executable, os.path.join(HERE, 'treasury_plan_import.py'), src, '--office', code, '--province', prov,
                          '--site-code', code, '--width-m', str(a.width_m), '--out', d, '--sections', '--page-sections', json.dumps(sections))
            except subprocess.CalledProcessError as e:
                report.append(f'อ่านไม่ได้: {code} {b["name"]} — {(e.stderr or e.stdout).strip()[-300:]}')
                shutil.rmtree(d, ignore_errors=True)
                continue
            levels = json.load(open(os.path.join(d, f'{code}-levels.json')))
            os.remove(os.path.join(d, f'{code}-levels.json'))
            os.replace(os.path.join(d, f'{code}-register.xlsx'), os.path.join(d, 'register.xlsx'))
            walls = []
            for lv in levels:
                os.replace(os.path.join(d, f'{code}-F{lv["level"]}.png'), os.path.join(d, f'F{lv["level"]}.png'))
                wj = os.path.join(d, f'{code}-F{lv["level"]}.walls.json')
                if os.path.exists(wj):
                    os.replace(wj, os.path.join(d, f'W{lv["level"]}.json'))
                    walls.append(lv['level'])
                zj = os.path.join(d, f'{code}-F{lv["level"]}.zones.json')
                if os.path.exists(zj):
                    os.replace(zj, os.path.join(d, f'Z{lv["level"]}.json'))
            for ln in out.splitlines():
                if ln.startswith('คำเตือน:'):
                    report.append(f'{code}: {ln[9:].strip()}')
            # รหัส / IP ซ้ำข้ามอาคาร หรือมีในระบบแล้ว
            wb = load_workbook(os.path.join(d, 'register.xlsx'))
            ws = wb['Equipment']
            cols = {ws.cell(1, i).value: i for i in range(1, ws.max_column + 1)}
            drop = []
            for r in range(2, ws.max_row + 1):
                tag = ws.cell(r, 1).value
                if tag in exclude:
                    drop.append(r)
                    report.append(f'มีในระบบแล้ว: {tag} อยู่ที่ {exclude[tag]} — ไม่นำเข้าที่ {code} ตรวจสอบในผังต้นฉบับ')
                    continue
                if tag in seen_tags:
                    drop.append(r)
                    report.append(f'รหัสซ้ำข้ามอาคาร: {tag} มีใน {seen_tags[tag]} และ {code} — นำเข้าเฉพาะ {seen_tags[tag]}')
                    continue
                seen_tags[tag] = code
                ip = ws.cell(r, cols['ip']).value
                if ip:
                    if ip in seen_ips:
                        ws.cell(r, cols['ip']).value = ''
                        d0 = ws.cell(r, cols['description']).value or ''
                        ws.cell(r, cols['description']).value = (d0 + ' · ' if d0 else '') + f'IP ในผัง {ip} ซ้ำกับ {seen_ips[ip]} (ไม่ได้บันทึก IP)'
                        report.append(f'IP ซ้ำ: {ip} ของ {tag} ({code}) ซ้ำกับ {seen_ips[ip]}')
                    else:
                        seen_ips[ip] = f'{tag} ({code})'
            for r in reversed(drop):
                ws.delete_rows(r)
            wb.save(os.path.join(d, 'register.xlsx'))
            count = ws.max_row - 1
            manifest.append({'code': code, 'province': prov, 'name': b['name'], 'floors': max([lv['level'] for lv in levels] or [1]),
                             'width': a.width_m, 'depth': max(lv['depth'] for lv in levels) if levels else 23.7,
                             'levels': [{'floor': lv['level'], 'name': lv['name'], 'width_m': lv['width'], 'depth_m': lv['depth']} for lv in levels],
                             'plans': [lv['level'] for lv in levels], 'walls': walls, 'items': count, 'dir': f'{prov}/{code}'})
            print(f'{code:12} {prov:14} ระดับ {len(levels):2} ครุภัณฑ์ {count:5} · {b["name"]}')
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    json.dump(manifest, open(os.path.join(a.out, 'manifest.json'), 'w'), ensure_ascii=False, indent=1)
    head = f'อาคาร {len(manifest)} · ครุภัณฑ์ {sum(m["items"] for m in manifest)} รายการ · ผัง {sum(len(m["plans"]) for m in manifest)} แผ่น'
    with open(os.path.join(a.out, 'report.txt'), 'w') as fh:
        fh.write(head + '\n\n' + '\n'.join(report) + '\n')
    print(head)
    print(f'คำเตือน {len(report)} รายการ ดู {os.path.join(a.out, "report.txt")}')


if __name__ == '__main__':
    main()
