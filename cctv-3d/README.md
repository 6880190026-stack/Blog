# Enterprise Asset Platform + CCTV 3D Floor Monitor — ชุดไฟล์ตั้งต้น แอปต้นแบบ และระบบใช้งานจริง

ชุดนี้ทำตามเอกสาร **กระบวนการกลาง: การเฝ้าระวังและบริหารจัดการกล้อง CCTV และอุปกรณ์เครือข่ายผ่านผังอาคาร 3 มิติ**
ข้อมูลทั้งหมดในชุดนี้เป็นข้อมูลสมมติ (`DEMO-HQ`, IP `10.0.x.x`) ไม่ใช่ของไซต์จริง

## Enterprise Asset & Infrastructure Management (Phase 1)

ตามเอกสาร *Enterprise Asset & Infrastructure Management — Consolidated BRD & Technical Design v1.0* ระบบขยายจากการสาธิต CCTV
เป็นทะเบียนอุปกรณ์กลางทุกประเภท หน้าแรกหลังล็อกอินคือแดชบอร์ดสินทรัพย์ ส่วนผัง CCTV 3 มิติเป็นโมดูลหนึ่งในเมนู

| ส่วน | สิ่งที่ทำได้ | อ้างอิงเอกสาร |
| --- | --- | --- |
| ทะเบียนอุปกรณ์ | ลงทะเบียน ค้นหา (Asset Tag / Serial / ชื่อ / IP / MAC) กรอง เรียง แบ่งหน้า ดูรายละเอียดแบบแท็บ แก้ไขพร้อมกันบันทึกทับ | BR-001, ER-01..04, Screen 1–4 |
| Life cycle | PLANNED → … → DISPOSED ตาม Transition Rule ต้องระบุเหตุผล เก็บประวัติทุกครั้ง | BR-002, BR-008, ER-09..10, Screen 5 |
| สถานะการทำงาน | แยกจาก Lifecycle บันทึกเองได้ (Manual) และรับจาก RE-PING ผ่าน Gateway ตาม IP (Automated) | BR-006..008 |
| สถานที่ / เจ้าของ | สถานที่แบบลำดับชั้น ไซต์ › อาคาร › ชั้น › ห้อง เชื่อมกับผัง 3 มิติ โอนย้ายพร้อมประวัติการมอบหมาย | BR-004..005, ER-06, ER-11 |
| ข้อมูลอ้างอิง | ประเภทอุปกรณ์ (20 ประเภทตั้งต้นตามขอบเขต 4.1) ผู้ผลิต หน่วยงาน กันโครงสร้างวนซ้ำ | BR-003, ER-05, ER-07 |
| ตัวระบุ | IP / MAC / Hostname หลายค่าต่ออุปกรณ์ ค่าหนึ่งใช้กับอุปกรณ์เดียว | ER-08 |
| Import / Export | Excel ตรวจทุกแถวก่อน แจ้งข้อผิดพลาดรายแถว ผิดแถวเดียวไม่บันทึกเลย มีโหมดตรวจอย่างเดียว | ER-14 |
| Dashboard | KPI ตาม Wireframe + Monitoring Coverage + Data Completeness | ER-15, ข้อ 9 |
| สิทธิ์ | Central Admin / Asset Manager / Operator / Auditor / Read Only + จำกัดจังหวัดรายคน | BR-014, ER-13 |
| Audit Log | ผู้กระทำ เวลา การกระทำ ข้อมูลก่อน/หลัง requestId อ่านอย่างเดียว | BR-013, ER-12 |

API อยู่ที่ `/api/v1` (REST/JSON, UUID, ISO 8601, รูปแบบตอบกลับ `{data, meta}` / `{error:{code,message,details}, meta}`)
ตาม Endpoint Catalogue ข้อ 17 และเพิ่ม `operational-status`, `transfer`, `assignments`, `audit`, `dashboard`, `equipment/import|export`
ชุดทดสอบ `server/test/assets.test.js` ครอบคลุม UAT-01 ถึง UAT-08

### ใช้กับผังครุภัณฑ์คอมพิวเตอร์ของกรมธนารักษ์

ผังจาก AutoCAD (หน้าผังรายชั้น + ตารางจุด `C.6302-0310/10.169.11.41/1A2-1`) แปลงเป็นไฟล์นำเข้าด้วย

```bash
python3 scripts/treasury_plan_import.py ผัง.pdf --office KBI --province กระบี่ --site-code KBI --width-m 40 --out ./out
```

ได้ `KBI-register.xlsx` (ชีต OrgUnits, Locations, Equipment) และภาพผัง `KBI-F<n>.png` แบบพื้นโปร่งใส แล้วในระบบ:

1. ผังอาคาร 3 มิติ › + เพิ่มไซต์ รหัส `KBI` จังหวัดตามสำนักงาน จำนวนชั้นและขนาดตามที่สคริปต์พิมพ์ออกมา
2. ผังรายชั้น › อัปโหลด `KBI-F1.png` … ทีละชั้น
3. ทะเบียนครุภัณฑ์ › IMPORT EXCEL › `KBI-register.xlsx` (ระบบสร้างหน่วยงานและสถานที่ที่ยังไม่มีให้ก่อน)

ครุภัณฑ์ที่มีตำแหน่งจะแสดงเป็นกล่องสีม่วงตามจุดบนผัง 3 มิติ คลิกเพื่อดูรายการในจุดนั้น
ประเภทครุภัณฑ์ใช้คำย่อตามท้ายผัง (C, M, U, PL, PB, SC, SW, SSD, RAM, NB …) · รหัสหน่วยงานจับคู่กับชื่อตามลำดับที่เขียนไว้ท้ายผัง

### เพิ่มจากคลิปสาธิตระบบแหลมฉบัง

| ส่วน | สิ่งที่ทำได้ |
| --- | --- |
| มุมมอง 3D | EXPLODE กางชั้น, ISO 3D / TOP 2D, สาย LAN แสดงทั้งหมด / เฉพาะที่เลือก / ซ่อน, ลากเส้นทางสายเองแบบหลายจุด (โหมดแก้ไข → Shift + คลิกบนผัง เก็บในคอลัมน์ `cable_path`), สลับโซน/อาคารในจังหวัดเดียวกัน |
| ประวัติดับ / SLA | RE-PING เปิดเหตุเมื่ออุปกรณ์ OFF ปิดเมื่อกลับมา ON เก็บเวลาเริ่ม-จบ นาทีที่ดับ สาเหตุและการแก้ไข (`incidents`) · บันทึกการซ่อมรายกล้อง |
| ศูนย์แจ้งเตือน | 🔔 จุดเชื่อมรวม (กล้องใต้ Switch เดียวดับพร้อมกัน ≥ 2 ตัว), Switch/NVR ดับ, กล้องดับเกิน 4 ชม. แสดงในหน้าผังและแดชบอร์ด |
| รายงาน | Excel และ PDF (ฟอนต์ Sarabun ภาษาไทย): อุปกรณ์ดับประจำวัน, ประวัติข้อขัดข้อง SLA + Availability, ทะเบียนทรัพย์สินกล้อง/พอร์ต, วิเคราะห์จุดเสี่ยงสวิตช์ |
| เบิก-ยืม-คืน | คลังอุปกรณ์ตามหมวด รับเข้า/ปรับยอดพร้อมประวัติ, ตะกร้าเลือกของ, เอกสารเลขที่ `<ไซต์>-REQ/BRW/RTN-<ปีพ.ศ.เดือน>-<ลำดับ>`, ร่าง → รออนุมัติ → อนุมัติ → จ่าย (ตัดสต็อก) → รับคืน, ออกแบบฟอร์ม Word (TH Sarabun New) |

ยังไม่ทำ (ระยะถัดไปตาม Roadmap ข้อ 27): Maintenance plan, Work Order, Notification (อีเมล/LINE), SSO/OIDC, Custom Attributes, Topology
และข้อที่ต้องรอคำตอบจาก Open Questions ข้อ 26 เช่น ขอบเขต Asset Tag และ workflow อนุมัติ — ค่าเริ่มต้นที่ใช้อยู่เขียนไว้ใน `server/src/assets.js`

## ใช้งานจริง (หลายจังหวัด หลายไซต์)

`server/` + `deploy/` คือระบบใช้งานจริง ติดตั้งได้ 2 แบบ:

- **Google Cloud** (Cloud Run + Cloud SQL + Cloud Storage) สคริปต์เดียว: [`deploy/gcp/README.md`](deploy/gcp/README.md)
- **เซิร์ฟเวอร์ของหน่วยงาน** ด้วย Docker Compose: [`deploy/README.md`](deploy/README.md)

- ล็อกอิน แยกสิทธิ์ 5 บทบาท และจำกัดจังหวัดที่เห็นได้รายคน
- เลือกจังหวัด → ไซต์ แต่ละไซต์มีผังรายชั้นของตัวเอง เก็บในถังเก็บข้อมูลแบบ S3 แยกโฟลเดอร์ `<จังหวัด>/<ไซต์>/plans/F<ชั้น>/`
- ทะเบียนอุปกรณ์เก็บใน PostgreSQL ทุกเวอร์ชัน กู้คืนได้ ไฟล์ Excel ต้นฉบับที่ IMPORT เก็บไว้ในถังด้วย
- RE-PING และคำสั่งกล้องส่งผ่านเซิร์ฟเวอร์ไปที่ Gateway ของไซต์ Token ไม่ออกไปที่เบราว์เซอร์ ทุกคำสั่งมีบันทึกการใช้งาน
- แอปต้นแบบใน `app/` ยังใช้ทดลองแบบไม่มีเซิร์ฟเวอร์ได้เหมือนเดิม

| โฟลเดอร์ | ใช้ทำอะไร |
| --- | --- |
| `server/src/` | API (Express): ล็อกอิน, ไซต์, ทะเบียน, ผัง, Gateway, ผู้ใช้, audit log · `assets.js` = API v1 ทะเบียนสินทรัพย์ |
| `server/src/migrations/` | โครงสร้างฐานข้อมูล + รายชื่อ 77 จังหวัด |
| `server/public/` | หน้าเว็บ (three.js อยู่ในเครื่อง ไม่โหลดจากอินเทอร์เน็ต) |
| `server/test/` | ชุดทดสอบ API |
| `deploy/` | `docker-compose.yml` (app + PostgreSQL + ถัง S3), `.env.example`, คู่มือติดตั้ง |
| `deploy/gcp/` | `setup.sh` ติดตั้งบน Google Cloud, `config.env.example`, คู่มือ |

## มีอะไรบ้าง (ชุดตั้งต้นและแอปต้นแบบ)

| ไฟล์ | ใช้ในขั้น | ใช้ทำอะไร |
| --- | --- | --- |
| `resources/01-ai-studio-build-prompt.md` | E1 | prompt สร้างแอปใน Google AI Studio (Build mode) |
| `resources/02-gemini-floorplan-prompt.md` | E2 | prompt ให้ Gemini อ่านผัง + โค้ดเรียก API + สูตรแปลงพิกัด |
| `resources/floorplan-detection.schema.json` | E2 | responseSchema ของผลอ่านผัง |
| `resources/sample-detection-F1.json` | E2 → E3 | ตัวอย่างผลอ่านผังชั้น 1 (มีจุดเพี้ยน 1 จุด และจุดใหม่ 1 จุด) |
| `resources/03-gateway-api.md` | 7, E5 | สัญญา API ของ Gateway ในไซต์ + ISAPI ของ Hikvision + go2rtc |
| `resources/device-register-template.xlsx` | 4 | แบบฟอร์มเปล่าสำหรับกรอกทะเบียน (มีชีต README อธิบายทุกคอลัมน์) |
| `resources/device-register-sample.xlsx` | 4–5 | แบบฟอร์มที่กรอกแล้ว 4 ชั้น 37 กล้อง 7 ตู้ ใช้ทดลอง IMPORT EXCEL |
| `app/` | 2–8, B, C, D | แอปต้นแบบ HTML + three.js ทำงานได้ทันทีในโหมดจำลอง |
| `scripts/make_resources.py` | – | สร้างผัง SVG, ข้อมูลตัวอย่าง และไฟล์ Excel ใหม่ทั้งหมด |

## เปิดแอปต้นแบบ

```bash
cd cctv-3d/app
python3 -m http.server 8080
# เปิด http://localhost:8080
```

ต้องเปิดผ่าน web server เพราะเบราว์เซอร์ไม่ยอมโหลดไฟล์ข้อมูลจาก `file://`

## แอปทำอะไรได้ (เทียบกับเอกสาร)

| ในเอกสาร | ในแอป |
| --- | --- |
| 2 อัปโหลดผังขึ้นฉาก 3 มิติ | ปุ่ม **อัปโหลดผัง** เลือกไฟล์หลายชั้นพร้อมกัน ชื่อไฟล์ต้องตรงคอลัมน์ `plan_file` |
| 3 ตั้งสเกลและพิกัด | ใช้ `width_m`, `depth_m` ของชีต Floors พิกัดกล้องเป็นเมตรจากมุมซ้ายบนของผัง |
| 5 IMPORT EXCEL | ตรวจ IP ซ้ำ, พอร์ต Switch ซ้ำ, rack/switch/NVR ที่อ้างแต่ไม่มี ก่อนนำเข้า |
| 6 ปรับตำแหน่ง | **โหมดแก้ไข**: ลากจุดกล้อง/ตู้, แถบเลื่อนทิศ มุมกว้าง ระยะ แล้ว **EXPORT EXCEL** |
| 7 เชื่อมข้อมูลสด | ปุ่ม ⚙ ใส่ URL Gateway ไม่ใส่ = โหมดจำลอง |
| E2–E3 Gemini อ่านผัง | ปุ่ม **นำเข้าผลอ่านผัง** แปลง `box_2d` เป็นพิกัด จับคู่ด้วย `point_no` วงแหวนเหลือง = รอยืนยัน จุดม่วง = ยังไม่ลงทะเบียน |
| B เฝ้าระวังประจำวัน | แถบสถานะ กล้อง / ON / OFF / Racks และปุ่ม **RE-PING** บันทึกผลใน log ด้านล่าง |
| C1–C2 ตรวจสอบ | คลิกตู้ → Virtual Rack แสดงพอร์ตและบอกว่าปัญหาอยู่ที่ Switch หรือกล้องตัวเดียว |
| C3–C4 แก้จากระยะไกล | แผงกล้อง: Live View, SYNC TIME, PTZ (กล้อง PTZ), REBOOT CAMERA, WEB CONSOLE |
| D ปรับปรุงข้อมูล | แก้ในโหมดแก้ไขแล้ว EXPORT หรือ IMPORT EXCEL ชุดใหม่ |

### ลองซ้อมระยะ C ในโหมดจำลอง

1. กด **RE-PING** จะมีกล้อง OFF 2 ตัว (F2 จุด 4 และ F3 จุด 6)
2. คลิกกล้องที่เป็นสีแดงในรายการซ้าย → คลิกลิงก์ Rack → Virtual Rack บอกว่า "พอร์ตเดียวดับ"
3. กลับไปที่กล้อง กด **REBOOT CAMERA** แล้วกด **RE-PING** อีกครั้ง กล้องตัวนั้นจะกลับมา ONLINE

รายการกล้องที่จำลองว่า OFF อยู่ที่ `simulate.offline_cameras` ใน `app/data/sample-site.json`
ไฟล์ Excel ที่ IMPORT เข้ามาไม่มีส่วนนี้ ในโหมดจำลองทุกกล้องจึงขึ้น ON

## ใช้งานออฟไลน์ในไซต์

- three.js อยู่ใน `app/vendor/three/` แล้ว
- IMPORT/EXPORT EXCEL ใช้ SheetJS ซึ่งแอปโหลดจาก `cdn.sheetjs.com` (รุ่น 0.20.3) ตอนกดปุ่มครั้งแรก
  ถ้าเครื่องในไซต์ออกอินเทอร์เน็ตไม่ได้ ให้ดาวน์โหลด
  `https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js` มาวางที่ `app/vendor/xlsx.full.min.js`
  แอปจะใช้ไฟล์ในเครื่องก่อนเสมอ
- ไม่ใช้ `xlsx` จาก npm เพราะรุ่นบน npm (0.18.5) มีช่องโหว่ที่ยังไม่แก้

## สร้างไฟล์ตัวอย่างใหม่

```bash
pip install openpyxl
python3 cctv-3d/scripts/make_resources.py
```

แก้ข้อมูลตัวอย่างหรือคอลัมน์ได้ใน `scripts/make_resources.py`
ถ้าเพิ่มหรือเปลี่ยนชื่อคอลัมน์ ต้องแก้ `COLUMNS` ใน `app/app.js` ให้ตรงกันด้วย

## สิ่งที่ยังไม่มีในชุดนี้

- ตัว Gateway (บริการ Ping, ตัวแปลงสตรีม, ตัวกลาง ISAPI) มีแค่สัญญา API ใน `resources/03-gateway-api.md`
- การเก็บข้อมูลลง Firestore และการเรียก Gemini จริง (ทำใน AI Studio ตาม prompt E1)
- ระบบล็อกอินและการแยกสิทธิ์ Admin / Operator
