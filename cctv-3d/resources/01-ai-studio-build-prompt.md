# E1 · Prompt สร้างแอปใน Google AI Studio (Build mode)

คัดลอกข้อความในกรอบด้านล่างไปวางในช่อง prompt ของ Build mode ได้ทันที
ถ้าอยากเริ่มจากโค้ดที่มีอยู่แล้ว ให้อัปโหลดโฟลเดอร์ `app/` แทน แล้วใช้ prompt ช่วงท้าย ("ต่อยอดจากโค้ดที่แนบ") แทน

```text
สร้างเว็บแอป "CCTV 3D Floor Monitor" สำหรับเฝ้าระวังกล้อง CCTV, Switch และตู้ Rack ผ่านผังอาคาร 3 มิติ
ใช้ React + three.js ฝั่ง frontend และ Node.js ฝั่ง server ข้อความบนหน้าจอเป็นภาษาไทย

หน้าจอ (ธีมมืด พื้น #0b1220 เส้นผังสีฟ้า)
1. แถบบน: ชื่อไซต์, ตัวนับ กล้องทั้งหมด / ON / OFF / Racks, ปุ่ม RE-PING, IMPORT EXCEL, EXPORT EXCEL, ปุ่มสลับโหมดแก้ไข
2. แผงซ้าย: รายการกล้องจัดกลุ่มตามชั้น มีช่องค้นหา จุดสถานะเขียว/แดง คลิกแล้วกล้องบินไปที่จุดนั้น
3. กลางจอ: ฉาก three.js
   - ผังแต่ละชั้นเป็นภาพ (SVG/PNG พื้นโปร่ง) บนแผ่นระนาบ ซ้อนกันตามชั้น หมุน/ซูม/เลื่อนด้วย OrbitControls
   - ปุ่มเลือกชั้น: ทั้งหมด, F1…Fn (เลือกชั้นเดียวแล้วซ่อนชั้นอื่น)
   - กล้อง = ทรงกลมเขียว (ONLINE) หรือแดง (OFFLINE) พร้อมกรวยมุมมองสีฟ้าโปร่งแสงตาม direction_deg, fov_deg, range_m
   - ตู้ Rack = กล่องสีส้ม
   - เส้นสายสีเหลืองจากกล้องไปตู้ Rack ของมัน และเส้นประจากตู้ไปตู้ uplink_to
4. คลิกกล้อง → แผงขวา: ชื่อ, STK Code, IP, ชั้น/จุด, Switch/พอร์ต, Rack, NVR/ช่อง, Live View (เปิด stream_url ใน iframe),
   คอนโซล: SYNC TIME, PTZ (ขึ้น/ลง/ซ้าย/ขวา/ซูม เฉพาะ type = PTZ), REBOOT CAMERA, ลิงก์ WEB CONSOLE (http://<ip>)
5. คลิกตู้ Rack → Virtual Rack: ภาพหน้า Switch แสดงพอร์ตทีละช่อง สีตามสถานะกล้องที่ต่อ + พอร์ต SFP uplink
6. โหมดแก้ไข: ลากจุดกล้อง/ตู้บนระนาบของชั้นนั้น, ปรับทิศกล้องด้วยแถบเลื่อน, EXPORT EXCEL ได้ไฟล์ที่อัปเดตแล้ว

ข้อมูล
- IMPORT EXCEL อ่านไฟล์ที่มีชีต Floors, Racks, Switches, NVRs, Cameras โดยอ่านตามชื่อคอลัมน์ในแถวแรก
  (คอลัมน์ตามไฟล์ device-register-template.xlsx ที่แนบ)
- พิกัด x_m, y_m เป็นเมตรจากมุมซ้ายบนของผัง แกน y ชี้ลง ใช้ width_m, depth_m ของชีต Floors ตั้งสเกล
- direction_deg: 0 = ขวาของผัง, 90 = บนของผัง หมุนทวนเข็มนาฬิกา
- ตรวจข้อมูลตอนนำเข้า: IP ซ้ำ, rack_id/switch_stk/nvr_code ที่อ้างแต่ไม่มี, พอร์ต Switch ซ้ำ แสดงเป็นรายการเตือน
- เก็บทะเบียนและตำแหน่งที่ยืนยันแล้วใน Firestore คอลเลกชัน sites/{siteCode}/…

การเชื่อมข้อมูลสด
- frontend ห้ามเรียกกล้องตรง ให้เรียก Gateway ในไซต์ผ่าน URL ที่ตั้งไว้ใน env GATEWAY_URL ตามสัญญา API นี้:
  POST /api/ping            body {"ips": [...]}  → {"results": {"<ip>": true|false}}
  POST /api/cameras/{ip}/sync-time               → {"ok": true}
  POST /api/cameras/{ip}/reboot                  → {"ok": true}
  POST /api/cameras/{ip}/ptz  body {"pan": -1..1, "tilt": -1..1, "zoom": -1..1, "durationMs": 500}
- ถ้าไม่ได้ตั้ง GATEWAY_URL ให้ทำงานในโหมดจำลอง: RE-PING สุ่มสถานะจากรายการ simulate.offline_cameras และ
  REBOOT ทำให้กล้องนั้นกลับมา ONLINE ในรอบ RE-PING ถัดไป
- ห้ามเก็บรหัสผ่านกล้องในแอปหรือใน Excel รหัสผ่านอยู่ที่ Gateway เท่านั้น

อ่านผังด้วย Gemini (ฝั่ง server, ใช้ GEMINI_API_KEY)
- หน้าอัปโหลดผังรายชั้น: ส่งภาพให้ Gemini พร้อม responseSchema (ไฟล์ floorplan-detection.schema.json ที่แนบ)
- แปลง box_2d [ymin,xmin,ymax,xmax] สเกล 0–1000 เป็น x_m, y_m จากจุดกึ่งกลางกรอบ
- จับคู่กับทะเบียนด้วย point_no ของชั้นนั้น จุดที่ไม่มีในทะเบียนให้แสดงเป็นกล้อง "ยังไม่ลงทะเบียน" สีเทา
- ผลทุกครั้งต้องให้คนกดยืนยันก่อนบันทึก
```

## ต่อยอดจากโค้ดที่แนบ (กรณีอัปโหลดโฟลเดอร์ `app/`)

```text
โค้ดที่แนบเป็นต้นแบบ HTML + three.js ที่ทำงานได้แล้วในโหมดจำลอง
ให้ย้ายเป็นโครง React + Node.js ของ AI Studio โดยคงพฤติกรรมเดิมทุกอย่าง แล้วเพิ่ม:
1. route ฝั่ง server /api/read-plan ที่รับภาพผัง ส่งให้ Gemini ตาม 02-gemini-floorplan-prompt.md แล้วคืน JSON
2. บันทึกทะเบียนและตำแหน่งลง Firestore แทนการเก็บในหน่วยความจำ
3. อ่าน GATEWAY_URL จาก env ฝั่ง server แล้ว proxy คำขอ /api/ping และ /api/cameras/* ไปที่ Gateway
```

## ไฟล์ที่ต้องแนบเข้า AI Studio พร้อม prompt

| ไฟล์ | ใช้ทำอะไร |
| --- | --- |
| `device-register-template.xlsx` | ให้แอปรู้ชื่อชีตและคอลัมน์ |
| `device-register-sample.xlsx` | ข้อมูลทดลอง 4 ชั้น 37 กล้อง 7 ตู้ |
| `floorplan-detection.schema.json` | responseSchema ของ E2 |
| `../app/plans/F1.svg` … `F4.svg` | ผังทดลอง |
