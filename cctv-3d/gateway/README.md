# Gateway กรมธนารักษ์ — ตรวจสถานะอุปกรณ์และสั่งงานกล้องในสำนักงาน

ระบบบน Cloud เข้าถึงเครือข่ายภายในสำนักงาน (เช่น 10.169.11.x) ไม่ได้ จึงต้องมี Gateway หนึ่งเครื่องต่อหนึ่งอาคาร
Gateway **เชื่อมออก** ไปหาระบบทาง HTTPS ทุก 10 วินาที ไม่ต้องเปิดพอร์ต ไม่ต้องทำ VPN

| งาน | รายละเอียด |
|---|---|
| ตรวจสถานะ | ping ทุก IP ในทะเบียนกล้องและทะเบียนครุภัณฑ์ของอาคาร ทุก 5 นาที หรือทันทีเมื่อกด RE-PING (ถ้า ICMP ถูกปิด จะลองเชื่อม TCP พอร์ต 80/443/554/8000/9100/3389) |
| ส่งผล | ระบบปรับสถานะอุปกรณ์ เปิด/ปิดเหตุขัดข้อง และแสดงบนผัง 3 มิติ |
| สั่งงานกล้อง | ตั้งเวลา, รีบูต, PTZ, preset ผ่าน ISAPI (Hikvision) ด้วยบัญชีกล้องที่เก็บไว้ที่ Gateway เท่านั้น |

ความปลอดภัย
- Token ผูกกับอาคารเดียว ระบบเก็บเฉพาะค่า hash ยกเลิกได้ทันทีจากหน้าตั้งค่า
- Gateway ยิงได้เฉพาะ IP ภายใน (10/8, 172.16/12, 192.168/16)
- รหัสผ่านกล้องและภาพวิดีโอไม่ออกนอกสำนักงาน

## ติดตั้ง

1. ในระบบ เปิดอาคาร › ⚙ ตั้งค่า › **สร้าง Token Gateway** (เฉพาะผู้ดูแล) คัดลอก 2 บรรทัดที่แสดง (แสดงครั้งเดียว)
2. บนเครื่องในสำนักงาน (Windows/Linux ที่เปิดตลอด ต่อ LAN เดียวกับกล้อง) ติดตั้ง Node.js 18 ขึ้นไป
3. วาง `gateway.mjs` ในโฟลเดอร์ เช่น `C:\cctv-gateway\` คัดลอก `gateway.env.example` เป็น `gateway.env` แล้ววางค่าจากข้อ 1 และบัญชีกล้อง
4. ทดสอบ ping: `node gateway.mjs test 10.169.11.41`
5. เริ่มทำงาน: `node gateway.mjs` — หน้าตั้งค่าในระบบจะขึ้น "● ออนไลน์"

### ให้ทำงานตลอด

**Windows** (Task Scheduler): สร้างงาน "เมื่อเปิดเครื่อง" รัน `node.exe` อาร์กิวเมนต์ `C:\cctv-gateway\gateway.mjs` เลือก "Run whether user is logged on or not"

**Linux (systemd)** `/etc/systemd/system/cctv-gateway.service`
```ini
[Unit]
Description=CCTV Gateway
After=network-online.target
[Service]
WorkingDirectory=/opt/cctv-gateway
ExecStart=/usr/bin/node /opt/cctv-gateway/gateway.mjs
Restart=always
User=nobody
[Install]
WantedBy=multi-user.target
```
`sudo systemctl enable --now cctv-gateway`

**Docker**: `docker build -t cctv-gateway . && docker run -d --restart=always --network host --env-file gateway.env cctv-gateway`

## โหมด direct
ถ้าระบบติดตั้งในเครือข่ายเดียวกับกล้อง ตั้ง `LISTEN_PORT` และ `GATEWAY_TOKEN` แทน แล้วใส่ URL และ Token ของ Gateway ในหน้าตั้งค่าอาคาร
(API ตาม `resources/03-gateway-api.md`)

## แก้ปัญหา
- `401` — Token ถูกยกเลิกหรือคัดลอกไม่ครบ สร้างใหม่แล้วแก้ gateway.env
- ทุกเครื่องออฟไลน์ — ตรวจว่าเครื่อง Gateway อยู่ VLAN เดียวกับกล้อง หรือ firewall อนุญาต ICMP
- คำสั่งกล้อง "กล้องตอบ HTTP 401" — CAMERA_USER/CAMERA_PASS ไม่ถูกต้อง
