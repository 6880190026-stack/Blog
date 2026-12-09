# E5 · สัญญา API ของ Gateway ในไซต์

กล้องอยู่ใน LAN ภายใน แอปบนเบราว์เซอร์หรือบน Cloud จึงเรียกกล้องตรงไม่ได้
Gateway คือเครื่อง Linux/Docker ใน LAN เดียวกับกล้อง ทำ 3 งาน: Ping, แปลงสตรีม, ส่งคำสั่งกล้อง
แอปต้นแบบใน `app/` เรียก API ชุดนี้เมื่อใส่ Gateway URL ในหน้าตั้งค่า ถ้าไม่ใส่จะทำงานในโหมดจำลอง

> เอกสารนี้เป็นข้อเสนอ ต้องยืนยันกับทีมพัฒนาก่อนใช้

## Endpoint

| Method | Path | Body | ตอบกลับ | ใช้ในขั้น |
| --- | --- | --- | --- | --- |
| POST | `/api/ping` | `{"ips": ["10.0.11.1", …]}` | `{"results": {"10.0.11.1": true, …}}` | RE-PING (B2, C5) |
| POST | `/api/cameras/{ip}/sync-time` | – | `{"ok": true}` | C4 SYNC TIME |
| POST | `/api/cameras/{ip}/reboot` | – | `{"ok": true}` | C4 REBOOT CAMERA |
| POST | `/api/cameras/{ip}/ptz` | `{"pan": -1..1, "tilt": -1..1, "zoom": -1..1, "durationMs": 500}` | `{"ok": true}` | C4 PTZ |
| POST | `/api/cameras/{ip}/preset/{n}` | – | `{"ok": true}` | C4 เรียก Preset |
| GET | `/api/cameras/{ip}/info` | – | `{"model", "serial", "firmware", "mac"}` | Master Data (ข้อมูลจากตัวกล้อง) |

ทุก endpoint ตอบ `{"ok": false, "error": "…"}` พร้อม HTTP 4xx/5xx เมื่อทำไม่สำเร็จ

## กล้อง Hikvision (ISAPI) ที่ Gateway ต้องเรียกต่อ

ตรวจกับเอกสาร ISAPI ของรุ่นกล้องจริงก่อนใช้ เพราะบางรุ่นต่างกัน

| งาน | ISAPI ที่ใช้โดยทั่วไป |
| --- | --- |
| Sync Time | `PUT /ISAPI/System/time` (หรือตั้ง NTP ที่ `/ISAPI/System/time/ntpServers`) |
| Reboot | `PUT /ISAPI/System/reboot` |
| PTZ | `PUT /ISAPI/PTZCtrl/channels/1/continuous` แล้วส่งค่า 0 เพื่อหยุด |
| Preset | `PUT /ISAPI/PTZCtrl/channels/1/presets/{n}/goto` |
| ข้อมูลกล้อง | `GET /ISAPI/System/deviceInfo` |

ISAPI ใช้ HTTP Digest Authentication บัญชีกล้องเก็บที่ Gateway เท่านั้น (ไฟล์ env หรือ secret store) ไม่ส่งมาที่แอป

## สตรีมภาพ

กล้องส่ง RTSP ซึ่งเบราว์เซอร์เปิดตรงไม่ได้ Gateway ต้องแปลงเป็น MSE หรือ WebRTC
ตัวเลือกที่นิยมคือ go2rtc (โอเพนซอร์ส) หน้าจอในคลิปขึ้นคำว่า MSE ซึ่งตรงกับโหมดหนึ่งของ go2rtc

ตัวอย่างค่า `stream_url` ในชีต Cameras เมื่อใช้ go2rtc:

```text
http://<gateway>:1984/stream.html?src=<ชื่อสตรีม>&mode=mse
```

## ความปลอดภัยขั้นต่ำ

- Gateway เปิดเฉพาะพอร์ต API และสตรีมให้เครื่องเฝ้าระวัง ไม่เปิดสู่อินเทอร์เน็ต
- ถ้าแอปอยู่บน Cloud ต้องผ่าน VPN หรือ Tunnel และผ่านนโยบายหน่วยงานเรื่องส่งภาพ CCTV ออกนอก
- จำกัดสิทธิ์: Operator สั่ง Sync/PTZ/Reboot ได้ แต่แก้ทะเบียนไม่ได้ (ตรงกับบทบาทในเอกสารกระบวนการกลาง)
- เก็บ log ทุกคำสั่ง (ใคร สั่งอะไร กล้องไหน เวลาใด)
