#!/usr/bin/env python3
"""ดึงเส้นผนังจากผัง PDF ที่ส่งออกจาก CAD (เส้นเวกเตอร์) เพื่อยกเป็นผนังห้องในผัง 3 มิติ

  python3 treasury_walls.py ผัง.pdf --page 1 --crop x0,y0,x1,y1 --width-m 40 > walls.json

ผังของกรมธนารักษ์แยกเลเยอร์แบบ CAD: เลเยอร์ "0" คือโครงสร้างอาคาร (ผนัง ประตู ห้องน้ำ บันได)
ส่วนอุปกรณ์อยู่เลเยอร์ "รหัสโครงการ ..." จึงอ่านเฉพาะเลเยอร์โครงสร้าง แล้วคัด
  - เฉพาะเส้นตรงแนวนอน/แนวตั้ง (บานประตูที่เป็นเส้นเฉียงและเส้นโค้งตัดทิ้ง ช่องประตูจึงเว้นไว้เอง)
  - ยาวอย่างน้อย 0.3 ม. (ตัดสุขภัณฑ์ สัญลักษณ์เล็ก ๆ)
  - ไม่ใช่ลูกขั้นบันได (เส้นสั้นขนานกันถี่ ๆ หลายเส้น)
  - เส้นที่ซ้อน/ต่อกันในแนวเดียวกันรวมเป็นเส้นเดียว
ผลลัพธ์เป็นเมตรในระบบเดียวกับตำแหน่งจุดติดตั้ง (มุมซ้ายบนของผังที่ตัดแล้ว) [[x1, y1, x2, y2], ...]
ต้องมี PyMuPDF (pip install pymupdf) ถ้าไม่มี สคริปต์นำเข้าผังจะข้ามขั้นนี้ไป
"""
import argparse
import json
import math
import sys
from collections import defaultdict

TOL = math.sin(math.radians(3))     # เอียงได้ไม่เกิน 3°
MIN_LEN = 0.3                       # เมตร
SNAP = 0.03                         # เมตร: เส้นที่ห่างกันน้อยกว่านี้ถือว่าอยู่แนวเดียวกัน


def extract_walls(pdf, page_no, crop, width_m, layer='0'):
    import pymupdf  # noqa: import ช้า ใช้เมื่อเรียกเท่านั้น
    doc = pymupdf.open(pdf)
    page = doc[page_no - 1]
    x0, y0, x1, y1 = crop
    s = width_m / (x1 - x0)
    raw = []

    def add(ax, ay, bx, by):
        if not (x0 <= min(ax, bx) and max(ax, bx) <= x1 and y0 <= min(ay, by) and max(ay, by) <= y1):
            return
        dx, dy = bx - ax, by - ay
        ln = math.hypot(dx, dy)
        if ln * s < MIN_LEN:
            return
        if abs(dy) <= TOL * ln:
            y = (ay + by) / 2
            raw.append(('h', (y - y0) * s, (min(ax, bx) - x0) * s, (max(ax, bx) - x0) * s))
        elif abs(dx) <= TOL * ln:
            x = (ax + bx) / 2
            raw.append(('v', (x - x0) * s, (min(ay, by) - y0) * s, (max(ay, by) - y0) * s))

    for d in page.get_drawings():
        if d.get('layer') != layer:
            continue
        for it in d['items']:
            if it[0] == 'l':
                add(it[1].x, it[1].y, it[2].x, it[2].y)
            elif it[0] == 're':
                r = it[1]
                for a, b in (((r.x0, r.y0), (r.x1, r.y0)), ((r.x1, r.y0), (r.x1, r.y1)), ((r.x1, r.y1), (r.x0, r.y1)), ((r.x0, r.y1), (r.x0, r.y0))):
                    add(*a, *b)
            elif it[0] == 'qu':
                q = it[1]
                pts = [q.ul, q.ur, q.lr, q.ll]
                for k in range(4):
                    add(pts[k].x, pts[k].y, pts[(k + 1) % 4].x, pts[(k + 1) % 4].y)

    # ลูกขั้นบันได: เส้นสั้น (< 2.5 ม.) ที่มีเส้นยาวเท่ากันขนานอยู่ใกล้ ๆ (ห่าง < 0.45 ม.) ตั้งแต่ 3 เส้นขึ้นไป
    def is_tread(seg, group):
        _, c, a, b = seg
        if b - a > 2.5:
            return False
        n = sum(1 for o in group if o is not seg and abs(o[1] - c) < 0.45 * 4 and abs(o[2] - a) < 0.12 and abs(o[3] - b) < 0.12)
        return n >= 3
    by_dir = defaultdict(list)
    for seg in raw:
        by_dir[seg[0]].append(seg)
    kept = []
    for d, group in by_dir.items():
        kept.extend(seg for seg in group if not is_tread(seg, group))

    # รวมเส้นที่ซ้อนกันในแนวเดียวกัน
    out = []
    for d in ('h', 'v'):
        rows = defaultdict(list)
        for _, c, a, b in (k for k in kept if k[0] == d):
            rows[round(c / SNAP)].append((a, b, c))
        for _, segs in sorted(rows.items()):
            segs.sort()
            cur = None
            for a, b, c in segs:
                if cur and a <= cur[1] + 0.05:
                    cur[1] = max(cur[1], b)
                else:
                    if cur:
                        out.append((d, cur))
                    cur = [a, b, c]
            if cur:
                out.append((d, cur))
    r2 = lambda v: round(v, 2)
    return [[r2(a), r2(c), r2(b), r2(c)] if d == 'h' else [r2(c), r2(a), r2(c), r2(b)] for d, (a, b, c) in out]


def extract_zone_rects(pdf, page_no, crop, width_m, zones, layer='0', line_layer='line'):
    """ช่องโซนสี่เหลี่ยมตามผัง: {"1A2": [x0, y0, x1, y1], ...} หน่วยเมตร
    zones = [(รหัสโซน, x0, y0, x1, y1), ...] ตำแหน่งป้ายโซนในหน้า PDF (หน่วยจุด)
    ป้ายโซนอยู่กลางช่องเรียงเป็นแถว (A, B, C …) และคอลัมน์ ขอบช่อง = กึ่งกลางระหว่างป้ายที่ติดกัน
    ปรับให้ตรงเส้นแบ่งโซน (เลเยอร์ line) ถ้ามีเส้นใกล้ ๆ ขอบนอก = ขอบอาคาร (กรอบเส้นในเลเยอร์โครงสร้าง)"""
    import re
    import pymupdf
    zre = re.compile(r'^(\d+)([A-Z])(\d+)$')
    labs = {}
    for code, a, b, c, d in zones:
        m = zre.match(code)
        if m and code not in labs:
            labs[code] = (m.group(2), int(m.group(3)), (a + c) / 2, (b + d) / 2)
    if not labs:
        return {}
    page = pymupdf.open(pdf)[page_no - 1]
    x0, y0, x1, y1 = crop
    s = width_m / (x1 - x0)
    vlines, hlines, bx, by = [], [], [], []
    for dr in page.get_drawings():
        lay = dr.get('layer')
        for it in dr['items']:
            if it[0] != 'l':
                continue
            ax, ay, cx, cy = it[1].x, it[1].y, it[2].x, it[2].y
            if not (x0 <= min(ax, cx) and max(ax, cx) <= x1 and y0 <= min(ay, cy) and max(ay, cy) <= y1):
                continue
            if lay == layer:
                bx += [ax, cx]; by += [ay, cy]
            elif lay == line_layer:
                if abs(ax - cx) < 1:
                    vlines.append((ax + cx) / 2)
                elif abs(ay - cy) < 1:
                    hlines.append((ay + cy) / 2)
    xs = [v[2] for v in labs.values()]; ys = [v[3] for v in labs.values()]
    # ขอบนอก = ขอบอาคาร แต่ต้องครอบป้ายโซนทุกป้ายด้วย (บางผังมีป้ายอยู่นอกกรอบเส้นโครงสร้าง)
    left = min(bx) if bx else min(xs) - 40
    right = max(bx) if bx else max(xs) + 40
    top = min(by) if by else min(ys) - 40
    bottom = max(by) if by else max(ys) + 40
    left, right = min(left, min(xs) - 20), max(right, max(xs) + 20)
    top, bottom = min(top, min(ys) - 20), max(bottom, max(ys) + 20)

    def snap(v, lines, lo, hi, tol=22):
        # ปรับให้ตรงเส้นแบ่งโซนที่ใกล้ที่สุด เฉพาะเมื่อยังอยู่ระหว่างป้ายสองป้ายที่ขอบนี้คั่น
        near = [l for l in lines if abs(l - v) <= tol and lo < l < hi]
        return min(near, key=lambda l: abs(l - v)) if near else v
    rows = sorted({v[0] for v in labs.values()})
    row_y = {r: sum(v[3] for v in labs.values() if v[0] == r) / sum(1 for v in labs.values() if v[0] == r) for r in rows}
    rows.sort(key=lambda r: row_y[r])
    row_edge = {}
    for i, r in enumerate(rows):
        t = top if i == 0 else snap((row_y[rows[i - 1]] + row_y[r]) / 2, hlines, row_y[rows[i - 1]], row_y[r])
        b = bottom if i == len(rows) - 1 else snap((row_y[r] + row_y[rows[i + 1]]) / 2, hlines, row_y[r], row_y[rows[i + 1]])
        row_edge[r] = (t, b)
    out = {}
    for r in rows:
        cells = sorted(((v[2], code) for code, v in labs.items() if v[0] == r))
        for i, (cx, code) in enumerate(cells):
            l = left if i == 0 else snap((cells[i - 1][0] + cx) / 2, vlines, cells[i - 1][0], cx)
            rr = right if i == len(cells) - 1 else snap((cx + cells[i + 1][0]) / 2, vlines, cx, cells[i + 1][0])
            t, b = row_edge[r]
            if (rr - l) * s < 0.3 or (b - t) * s < 0.3:
                continue  # ช่องแคบผิดปกติ (ป้ายซ้อนกัน) ข้ามไป
            out[code] = [round((l - x0) * s, 2), round((t - y0) * s, 2), round((rr - x0) * s, 2), round((b - y0) * s, 2)]
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('pdf')
    ap.add_argument('--page', type=int, default=1)
    ap.add_argument('--crop', required=True, help='x0,y0,x1,y1 หน่วยจุด PDF (เหมือนกรอบที่ใช้ตัดภาพผัง)')
    ap.add_argument('--width-m', type=float, default=40.0)
    ap.add_argument('--layer', default='0')
    a = ap.parse_args()
    segs = extract_walls(a.pdf, a.page, tuple(float(v) for v in a.crop.split(',')), a.width_m, a.layer)
    json.dump(segs, sys.stdout)
    print(f'\nผนัง {len(segs)} เส้น', file=sys.stderr)


if __name__ == '__main__':
    main()
