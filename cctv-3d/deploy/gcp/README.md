# ติดตั้งบน Google Cloud

```
เบราว์เซอร์ ──HTTPS──► Cloud Run (เว็บ + API)
                          ├─► Cloud SQL PostgreSQL 16   ผู้ใช้, ไซต์, ทะเบียนทุกเวอร์ชัน, audit log (สำรองรายวัน + PITR 7 วัน)
                          ├─► Cloud Storage (ส่วนตัว)    gs://<bucket>/<จังหวัด>/<ไซต์>/plans/F<ชั้น>/…  และ …/registers/
                          ├─► Secret Manager            รหัสฐานข้อมูล, รหัสผู้ดูแลคนแรก
                          └─► VPC → Cloud VPN ──► Gateway ของแต่ละไซต์ (ถ้าตั้ง VPC_NETWORK)
```

## ก่อนเริ่ม

- โปรเจกต์ Google Cloud ที่เปิด Billing แล้ว และบัญชีที่มีสิทธิ์ Owner (หรือ Editor + Security Admin)
- เครื่องที่มี `gcloud` — ง่ายที่สุดคือเปิด **Cloud Shell** ในหน้า console.cloud.google.com ซึ่งมีทุกอย่างพร้อม

## ติดตั้ง (ครั้งแรกประมาณ 15 นาที)

```bash
# ใน Cloud Shell: อัปโหลด zip ของโปรเจกต์ แล้ว
unzip cctv-3d-production.zip && cd cctv-3d/deploy/gcp
cp config.env.example config.env
nano config.env          # แก้ PROJECT_ID, BUCKET (ชื่อต้องไม่ซ้ำใคร), REGION
./setup.sh
```

จบแล้วสคริปต์พิมพ์ URL ของระบบ และรหัสผ่านผู้ดูแลคนแรกที่สุ่มให้ (เก็บใน Secret Manager)

อัปเดตเวอร์ชัน: รัน `./setup.sh` ซ้ำ ส่วนที่มีแล้วจะข้าม แล้ว build และ deploy อิมเมจใหม่ ตารางฐานข้อมูลอัปเดตเองตอนเริ่มระบบ

## สคริปต์สร้างอะไรบ้าง

| ส่วน | ค่าที่ตั้ง |
| --- | --- |
| Cloud Run `cctv3d` | 1 vCPU / 1 GB, 0–4 instance (ไม่มีคนใช้ = ไม่เสียค่า CPU), HTTPS อัตโนมัติ |
| Cloud SQL `cctv3d-db` | PostgreSQL 16, SSD 10 GB ขยายเอง, สำรองทุกคืน 02:00 น. เก็บ 14 ชุด, กู้คืนย้อนเวลาได้ 7 วัน |
| Cloud Storage | ห้ามเปิดสาธารณะ, เปิด versioning (ไฟล์ที่ถูกเขียนทับหรือลบยังกู้ได้) |
| Service account `cctv3d-run` | เข้า Cloud SQL ได้, อ่าน/เขียนไฟล์ใน bucket นี้เท่านั้น, อ่าน secret 2 ตัว |
| Secret Manager | `cctv3d-database-url`, `cctv3d-admin-password` เก็บใน region เดียวกับระบบ |

ไม่มีคีย์ของ Cloud Storage หรือคีย์ service account ให้หลุด แอปใช้สิทธิ์ของ Cloud Run โดยตรง

## ข้อมูลอะไรอยู่บน Google Cloud

| อยู่บน Google Cloud | ไม่ขึ้นไป |
| --- | --- |
| ไฟล์ผัง, ทะเบียนอุปกรณ์ (ชื่อกล้อง, IP, STK, พอร์ต), ผู้ใช้, บันทึกการใช้งาน | **ภาพจากกล้อง** — Live View เปิดจาก go2rtc ในไซต์ตรงไปที่เบราว์เซอร์ ไม่ผ่าน Cloud Run |
| | รหัสผ่านกล้อง (อยู่ที่ Gateway เท่านั้น) |

ผลคือผู้ใช้จะเห็นภาพสดได้เฉพาะเมื่อเครื่องอยู่ในเครือข่ายหน่วยงานหรือต่อ VPN ส่วนผัง 3 มิติ สถานะ และ Virtual Rack เปิดได้จากทุกที่
ถ้าหน่วยงานมีข้อกำหนดเรื่องที่ตั้งข้อมูล ให้ตั้ง `REGION` เป็น region ในประเทศไทยถ้าโปรเจกต์ใช้ได้

## ต่อ Gateway ของไซต์

Cloud Run ต้องคุยกับ Gateway ในเครือข่ายหน่วยงานได้:

1. สร้าง VPC และ subnet ใน region เดียวกัน แล้วต่อ **Cloud VPN** (หรือ Interconnect) เข้าเครือข่ายหน่วยงาน
2. ตั้ง `VPC_NETWORK` และ `VPC_SUBNET` ใน `config.env` แล้วรัน `./setup.sh` ซ้ำ
   แอปจะส่งเฉพาะคำขอที่ไป IP ภายใน (10.x, 172.16–31.x, 192.168.x) ผ่าน VPC
3. ในหน้าไซต์ กด ⚙ ใส่ URL ของ Gateway เป็น IP ภายใน เช่น `http://10.20.0.5:8080`

ยังไม่ต่อ VPN ก็ใช้งานได้ ไซต์ที่ไม่ได้ตั้ง Gateway จะอยู่ในโหมดจำลอง

## จำกัดคนเข้าถึงเพิ่ม (แนะนำสำหรับหน่วยงานรัฐ)

ระบบมีล็อกอินของตัวเองอยู่แล้ว ถ้าต้องการให้เฉพาะบัญชี Google Workspace ของหน่วยงานเปิดหน้าเว็บได้เลย
ให้เปิด **Identity-Aware Proxy (IAP)** ให้บริการ Cloud Run นี้ในหน้า Security → Identity-Aware Proxy
แล้วอนุญาตเฉพาะกลุ่มอีเมลของหน่วยงาน

## ค่าใช้จ่ายโดยประมาณ

ส่วนหลักคือ Cloud SQL (`db-custom-1-3840` ประมาณ 50–60 USD/เดือน) Cloud Run และ Cloud Storage สำหรับผังหลักร้อยไซต์มักไม่เกินไม่กี่ USD/เดือน
ตรวจราคาจริงใน Pricing Calculator ก่อนใช้งาน

## ข้อจำกัดที่ควรรู้

- การจำกัดล็อกอินผิด (10 ครั้ง / 15 นาที) นับแยกแต่ละ instance เมื่อ Cloud Run ขยายหลาย instance ตัวเลขจริงจะหลวมกว่านั้นเล็กน้อย
- โหมดจำลอง: กล้องที่สั่ง REBOOT จำไว้ใน instance ที่รับคำสั่ง ถ้า RE-PING ไปตก instance อื่นอาจยังเห็น OFF (กระทบเฉพาะโหมดจำลอง)
- ไฟล์ผังสูงสุด 25 MB ต่อไฟล์ (Cloud Run รับคำขอได้ 32 MB)
