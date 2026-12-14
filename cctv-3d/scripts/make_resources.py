#!/usr/bin/env python3
"""สร้างไฟล์ตัวอย่างทั้งหมดของชุด CCTV 3D จากข้อมูลชุดเดียว

ผลลัพธ์:
  app/plans/F1.svg … F4.svg            ผังจำลองรายชั้น (ขั้นที่ 1 ของเอกสาร)
  app/data/sample-site.json            ข้อมูลไซต์ตัวอย่างที่แอปโหลดตอนเปิด
  resources/device-register-template.xlsx   แบบฟอร์มเปล่าสำหรับกรอก (ขั้นที่ 4)
  resources/device-register-sample.xlsx     แบบฟอร์มที่กรอกตัวอย่างแล้ว (ทดลอง IMPORT EXCEL)

รัน:  python3 scripts/make_resources.py   (ต้องมี openpyxl)
ข้อมูลทั้งหมดเป็นข้อมูลสมมติ ไม่ใช่ของไซต์จริง
"""
from __future__ import annotations

import json
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "app"
RES = ROOT / "resources"

SITE = "DEMO-HQ"
W, D = 60.0, 30.0  # ขนาดผังจริง (เมตร) — ทุกชั้นต้องเท่ากัน
PX = 20  # พิกเซลต่อเมตรในไฟล์ SVG

# ---------------------------------------------------------------- คอลัมน์ Excel
# (ชื่อคอลัมน์, คำอธิบาย, ตัวอย่าง) — แอปอ่านตามชื่อคอลัมน์ในแถวแรก
SHEETS: dict[str, list[tuple[str, str, str]]] = {
    "Floors": [
        ("floor", "เลขชั้น (1, 2, 3 …)", "1"),
        ("name", "ชื่อชั้นที่แสดงบนจอ", "ชั้น 1"),
        ("plan_file", "ชื่อไฟล์ผังของชั้นนี้ (SVG/PNG พื้นโปร่ง)", "F1.svg"),
        ("width_m", "ความกว้างจริงของผัง (เมตร) ใช้ตั้งสเกล", "60"),
        ("depth_m", "ความลึกจริงของผัง (เมตร)", "30"),
        ("elevation_m", "ระดับพื้นจากชั้น 1 (เมตร)", "0"),
    ],
    "Racks": [
        ("rack_id", "รหัสตู้ (ไม่ซ้ำ)", "R-F1-A"),
        ("name", "ชื่อที่แสดง", "Main Rack ชั้น 1"),
        ("floor", "ชั้นที่ตั้ง", "1"),
        ("x_m", "ระยะจากขอบซ้ายของผัง (เมตร)", "4"),
        ("y_m", "ระยะจากขอบบนของผัง (เมตร)", "15"),
        ("uplink_to", "rack_id ที่ SFP Uplink วิ่งไป (เว้นว่างถ้าเป็นตู้หลัก)", "R-F1-A"),
    ],
    "Switches": [
        ("switch_stk", "STK Code ของ Switch", "9869-13-17-001"),
        ("ip", "IP ของ Switch", "10.0.1.2"),
        ("rack_id", "อยู่ในตู้ไหน", "R-F1-A"),
        ("ports", "จำนวนพอร์ต LAN", "8"),
        ("sfp_ports", "จำนวนพอร์ต SFP", "2"),
        ("surge_stk", "STK Code ของ Surge", "9869-13-18-001"),
        ("psu_sn", "S/N ของ Power Supply", "PSU-000001"),
    ],
    "NVRs": [
        ("nvr_code", "รหัส NVR", "9869-13-11-001"),
        ("ip", "IP ของ NVR", "10.0.1.5"),
        ("rack_id", "อยู่ในตู้ไหน", "R-F1-A"),
        ("channels", "จำนวนช่องทั้งหมด", "64"),
    ],
    "Cameras": [
        ("camera_name", "ชื่อกล้อง <ไซต์>-F.<ชั้น>-<FIX/PTZ>.<in/out>-<จุดที่>", "DEMO-HQ-F.1-FIX.in-1"),
        ("type", "FIX หรือ PTZ", "FIX"),
        ("stk_code", "STK Code ของกล้อง", "9869-13-12-001"),
        ("ip", "IP ของกล้อง", "10.0.11.1"),
        ("floor", "ชั้น", "1"),
        ("point_no", "เลขจุดบนผัง", "1"),
        ("x_m", "ระยะจากขอบซ้ายของผัง (เมตร)", "8.5"),
        ("y_m", "ระยะจากขอบบนของผัง (เมตร)", "15"),
        ("direction_deg", "ทิศกล้อง: 0 = ขวาของผัง, 90 = บนของผัง (ทวนเข็ม)", "0"),
        ("fov_deg", "มุมมองกว้าง (องศา)", "90"),
        ("range_m", "ระยะมองที่วาดบนจอ (เมตร)", "8"),
        ("stream_url", "URL สตรีมที่เปิดในเบราว์เซอร์ได้ (จาก Gateway เช่น MSE/WebRTC)", "http://gateway:1984/stream.html?src=cam1&mode=mse"),
        ("switch_stk", "ต่อกับ Switch ตัวไหน", "9869-13-17-001"),
        ("switch_port", "พอร์ตที่ต่อ", "1"),
        ("rack_id", "ตู้ที่สายวิ่งไป", "R-F1-A"),
        ("nvr_code", "NVR ที่บันทึก", "9869-13-11-001"),
        ("nvr_channel", "ช่อง NVR", "1"),
        ("in_out", "in = ในอาคาร, out = นอกอาคาร", "in"),
    ],
}

# ---------------------------------------------------------------- ผังรายชั้น
ROOMS = {
    # (x, y, w, h, ชื่อ) เมตร — แถวบน y 0–13, ทางเดิน 13–17, แถวล่าง 17–30
    1: ["โถงต้อนรับ", "ห้องประชุมใหญ่", "สำนักงาน 1", "ห้องเอกสาร", "ห้อง Server"],
    2: ["สำนักงาน 2", "ห้องประชุม 2", "สำนักงาน 3", "ห้องผู้บริหาร", "ห้องเก็บของ"],
    3: ["สำนักงาน 4", "ห้องอบรม", "สำนักงาน 5", "ห้องประชุม 3", "ห้องพักพนักงาน"],
    4: ["ห้องผู้บริหาร", "ห้องประชุมผู้บริหาร", "สำนักงาน 6", "ห้องสมุด", "ห้องเก็บของ"],
}
TOP = [(0, 14), (14, 30), (30, 46), (46, 60)]
BOTTOM = [(0, 6), (6, 24), (24, 42), (42, 54), (54, 60)]
BOTTOM_NAMES = ["บันได", None, None, None, "ลิฟต์"]


def svg_plan(floor: int) -> str:
    s = PX
    stroke = "#6cc4ff"
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{int(W*s)}" height="{int(D*s)}" '
        f'viewBox="0 0 {int(W*s)} {int(D*s)}" font-family="sans-serif">',
        f'<rect x="2" y="2" width="{W*s-4}" height="{D*s-4}" fill="none" stroke="{stroke}" stroke-width="5"/>',
    ]
    names = ROOMS[floor]
    # แถวบน
    for i, (x0, x1) in enumerate(TOP):
        out.append(f'<rect x="{x0*s}" y="0" width="{(x1-x0)*s}" height="{13*s}" fill="none" stroke="{stroke}" stroke-width="3"/>')
        # ประตูเปิดสู่ทางเดิน
        dx = (x0 + 2) * s
        out.append(f'<line x1="{dx}" y1="{13*s}" x2="{dx+1.6*s}" y2="{13*s}" stroke="#0b1220" stroke-width="5"/>')
        out.append(_label((x0 + x1) / 2 * s, 6.5 * s, names[i if i < 4 else 0], stroke))
    # แถวล่าง
    bottom_names = [BOTTOM_NAMES[0], names[1] if floor == 1 else names[4], names[2], names[3], BOTTOM_NAMES[4]]
    if floor != 1:
        bottom_names = [BOTTOM_NAMES[0], names[4], "สำนักงานเปิด", names[3], BOTTOM_NAMES[4]]
    else:
        bottom_names = [BOTTOM_NAMES[0], "สำนักงานเปิด", names[2], names[4], BOTTOM_NAMES[4]]
    for i, (x0, x1) in enumerate(BOTTOM):
        out.append(f'<rect x="{x0*s}" y="{17*s}" width="{(x1-x0)*s}" height="{13*s}" fill="none" stroke="{stroke}" stroke-width="3"/>')
        dx = (x0 + 1.5) * s
        out.append(f'<line x1="{dx}" y1="{17*s}" x2="{dx+1.6*s}" y2="{17*s}" stroke="#0b1220" stroke-width="5"/>')
        if i in (0, 4):  # ขั้นบันได/ลิฟต์
            for k in range(1, 10):
                yy = (17 + k * 1.3) * s
                out.append(f'<line x1="{x0*s}" y1="{yy}" x2="{x1*s}" y2="{yy}" stroke="{stroke}" stroke-width="1" opacity="0.5"/>')
        out.append(_label((x0 + x1) / 2 * s, 23.5 * s, bottom_names[i], stroke))
    out.append(_label(W / 2 * s, 15.3 * s, "ทางเดิน", stroke, size=18, opacity=0.6))
    out.append("</svg>")
    return "\n".join(out)


def _label(x, y, text, color, size=22, opacity=0.9):
    return (f'<text x="{x}" y="{y}" fill="{color}" font-size="{size}" text-anchor="middle" '
            f'dominant-baseline="middle" opacity="{opacity}">{text}</text>')


# ---------------------------------------------------------------- ข้อมูลอุปกรณ์สมมติ
def build_site() -> dict:
    floors = [
        {"floor": f, "name": f"ชั้น {f}", "plan_file": f"F{f}.svg", "width_m": W, "depth_m": D,
         "elevation_m": (f - 1) * 4.0}
        for f in range(1, 5)
    ]
    racks = [
        {"rack_id": "R-F1-A", "name": "Main Rack ชั้น 1", "floor": 1, "x_m": 50.0, "y_m": 25.0, "uplink_to": ""},
        {"rack_id": "R-F1-B", "name": "Subnode ชั้น 1", "floor": 1, "x_m": 3.0, "y_m": 25.0, "uplink_to": "R-F1-A"},
        {"rack_id": "R-F2-A", "name": "Subnode ชั้น 2 ตะวันออก", "floor": 2, "x_m": 50.0, "y_m": 25.0, "uplink_to": "R-F1-A"},
        {"rack_id": "R-F2-B", "name": "Subnode ชั้น 2 ตะวันตก", "floor": 2, "x_m": 3.0, "y_m": 25.0, "uplink_to": "R-F1-A"},
        {"rack_id": "R-F3-A", "name": "Subnode ชั้น 3 ตะวันออก", "floor": 3, "x_m": 50.0, "y_m": 25.0, "uplink_to": "R-F1-A"},
        {"rack_id": "R-F3-B", "name": "Subnode ชั้น 3 ตะวันตก", "floor": 3, "x_m": 3.0, "y_m": 25.0, "uplink_to": "R-F1-A"},
        {"rack_id": "R-F4-A", "name": "Subnode ชั้น 4", "floor": 4, "x_m": 50.0, "y_m": 25.0, "uplink_to": "R-F1-A"},
    ]
    switches, nvrs, cameras = [], [], []
    for i, r in enumerate(racks, start=1):
        switches.append({
            "switch_stk": f"9869-13-17-{i:03d}", "ip": f"10.0.{r['floor']}.{10 + i}", "rack_id": r["rack_id"],
            "ports": 16 if r["rack_id"] == "R-F4-A" else 8, "sfp_ports": 2,
            "surge_stk": f"9869-13-18-{i:03d}", "psu_sn": f"PSU-{i:06d}",
        })
    nvrs.append({"nvr_code": "9869-13-11-001", "ip": "10.0.1.5", "rack_id": "R-F1-A", "channels": 64})

    # จุดกล้องต่อชั้น (x, y, ทิศ, ชนิด, in/out)
    layout = {
        1: [(2, 15, 0, "FIX", "in"), (12, 15, 180, "FIX", "in"), (22, 15, 0, "PTZ", "in"), (32, 15, 180, "FIX", "in"),
            (44, 15, 0, "FIX", "in"), (58, 15, 180, "FIX", "in"), (7, 2, 270, "FIX", "in"), (22, 2, 270, "FIX", "in"),
            (15, 28, 90, "FIX", "in"), (33, 28, 90, "FIX", "in")],
        2: [(2, 15, 0, "FIX", "in"), (16, 15, 0, "FIX", "in"), (30, 15, 180, "PTZ", "in"), (44, 15, 0, "FIX", "in"),
            (58, 15, 180, "FIX", "in"), (7, 2, 270, "FIX", "in"), (38, 2, 270, "FIX", "in"), (15, 28, 90, "FIX", "in"),
            (48, 28, 90, "FIX", "in")],
        3: [(2, 15, 0, "FIX", "in"), (16, 15, 0, "FIX", "in"), (30, 15, 180, "FIX", "in"), (44, 15, 0, "FIX", "in"),
            (58, 15, 180, "FIX", "in"), (22, 2, 270, "FIX", "in"), (53, 2, 270, "FIX", "in"), (33, 28, 90, "FIX", "in"),
            (48, 28, 90, "PTZ", "in")],
        4: [(2, 15, 0, "FIX", "in"), (16, 15, 0, "FIX", "in"), (30, 15, 180, "FIX", "in"), (44, 15, 0, "FIX", "in"),
            (58, 15, 180, "FIX", "in"), (7, 2, 270, "FIX", "in"), (38, 2, 270, "PTZ", "in"), (15, 28, 90, "FIX", "in"),
            (59.5, 2, 225, "FIX", "out")],
    }
    floor_racks = {f: [r for r in racks if r["floor"] == f] for f in range(1, 5)}
    sw_by_rack = {s["rack_id"]: s for s in switches}
    port_used: dict[str, int] = {}
    n = 0
    for f, pts in layout.items():
        for p_no, (x, y, deg, typ, io) in enumerate(pts, start=1):
            n += 1
            # ตู้ที่ใกล้ที่สุดบนชั้นเดียวกัน
            rack = min(floor_racks[f], key=lambda r: (r["x_m"] - x) ** 2 + (r["y_m"] - y) ** 2)
            sw = sw_by_rack[rack["rack_id"]]
            port = port_used.get(sw["switch_stk"], 0) + 1
            port_used[sw["switch_stk"]] = port
            cameras.append({
                "camera_name": f"{SITE}-F.{f}-{typ}.{io}-{p_no}", "type": typ,
                "stk_code": f"9869-13-12-{n:03d}", "ip": f"10.0.1{f}.{p_no}", "floor": f, "point_no": p_no,
                "x_m": float(x), "y_m": float(y), "direction_deg": deg, "fov_deg": 60 if typ == "PTZ" else 90,
                "range_m": 9 if typ == "PTZ" else 7, "stream_url": "",
                "switch_stk": sw["switch_stk"], "switch_port": port, "rack_id": rack["rack_id"],
                "nvr_code": "9869-13-11-001", "nvr_channel": n, "in_out": io,
            })
    return {
        "site": {"code": SITE, "name": "อาคารตัวอย่าง (ข้อมูลสมมติ)"},
        "floors": floors, "racks": racks, "switches": switches, "nvrs": nvrs, "cameras": cameras,
        # ใช้เฉพาะโหมดจำลอง: กล้องที่ RE-PING แล้วจะขึ้น OFF เพื่อซ้อมระยะ C
        "simulate": {"offline_cameras": [f"{SITE}-F.2-FIX.in-4", f"{SITE}-F.3-FIX.in-6"],
                     "offline_switches": []},
    }


# ---------------------------------------------------------------- Excel
HEAD_FILL = PatternFill("solid", fgColor="1F3A5F")
DESC_FILL = PatternFill("solid", fgColor="EAF2FB")


def write_workbook(path: Path, site: dict | None) -> None:
    wb = Workbook()
    readme = wb.active
    readme.title = "README"
    rows = [
        ["แบบฟอร์มทะเบียนอุปกรณ์สำหรับ IMPORT EXCEL (ระบบผังอาคาร 3 มิติ)"],
        [],
        ["วิธีใช้"],
        ["1. กรอกทีละชีต: Floors → Racks → Switches → NVRs → Cameras"],
        ["2. ห้ามเปลี่ยนชื่อชีตหรือชื่อคอลัมน์แถวแรก ระบบอ่านตามชื่อคอลัมน์"],
        ["3. พิกัด x_m, y_m วัดเป็นเมตรจากมุมซ้ายบนของผัง (แกน y ชี้ลง) ทุกชั้นใช้จุดอ้างอิงเดียวกัน"],
        ["4. direction_deg: 0 = หันไปทางขวาของผัง, 90 = หันขึ้นด้านบนของผัง, 180 = ซ้าย, 270 = ลง"],
        ["5. ความสัมพันธ์: กล้อง → switch_stk + switch_port → rack_id → nvr_code + nvr_channel ต้องอ้างรหัสที่มีอยู่จริงในชีตอื่น"],
        ["6. stream_url ใส่ URL ที่ Gateway ในไซต์แปลงให้เปิดในเบราว์เซอร์ได้แล้ว (ไม่ใช่ rtsp:// ตรง)"],
        ["7. ห้ามใส่รหัสผ่านกล้องในไฟล์นี้ รหัสผ่านเก็บที่ Gateway เท่านั้น"],
        [],
        ["ชีต", "คอลัมน์", "ความหมาย", "ตัวอย่าง"],
    ]
    for r in rows:
        readme.append(r)
    for name, cols in SHEETS.items():
        for c, desc, ex in cols:
            readme.append([name, c, desc, ex])
    readme["A1"].font = Font(bold=True, size=14)
    readme["A3"].font = Font(bold=True)
    for cell in readme[12]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = HEAD_FILL
    for col, w in zip("ABCD", (12, 16, 60, 48)):
        readme.column_dimensions[col].width = w

    for name, cols in SHEETS.items():
        ws = wb.create_sheet(name)
        ws.append([c for c, _, _ in cols])
        for i, (c, desc, _) in enumerate(cols, start=1):
            cell = ws.cell(row=1, column=i)
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = HEAD_FILL
            cell.comment = None
            ws.column_dimensions[cell.column_letter].width = max(12, min(40, len(c) + 6))
        ws.freeze_panes = "A2"
        key = name.lower()
        if site:
            for rec in site[key]:
                ws.append([rec.get(c, "") for c, _, _ in cols])
        if name == "Cameras":
            dv = DataValidation(type="list", formula1='"FIX,PTZ"', allow_blank=False)
            ws.add_data_validation(dv)
            dv.add("B2:B2000")
            dv2 = DataValidation(type="list", formula1='"in,out"', allow_blank=True)
            ws.add_data_validation(dv2)
            dv2.add("R2:R2000")
            ws.column_dimensions["A"].width = 28
            ws.column_dimensions["L"].width = 48
    for ws in wb.worksheets:
        for row in ws.iter_rows():
            for cell in row:
                cell.alignment = Alignment(vertical="top", wrap_text=ws.title == "README")
    wb.save(path)


def main() -> None:
    (APP / "plans").mkdir(parents=True, exist_ok=True)
    (APP / "data").mkdir(parents=True, exist_ok=True)
    RES.mkdir(parents=True, exist_ok=True)
    for f in range(1, 5):
        (APP / "plans" / f"F{f}.svg").write_text(svg_plan(f), encoding="utf-8")
    site = build_site()
    (APP / "data" / "sample-site.json").write_text(json.dumps(site, ensure_ascii=False, indent=1), encoding="utf-8")
    write_workbook(RES / "device-register-template.xlsx", None)
    write_workbook(RES / "device-register-sample.xlsx", site)
    print(f"cameras={len(site['cameras'])} racks={len(site['racks'])} switches={len(site['switches'])}")


if __name__ == "__main__":
    main()
