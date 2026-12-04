# ติดตั้ง CCTV 3D Floor Monitor บนเซิร์ฟเวอร์ของหน่วยงาน

ถ้าจะติดตั้งบน Google Cloud ดู [`gcp/README.md`](gcp/README.md) แทน

ระบบนี้รันบนเครื่องของหน่วยงานทั้งหมด ภาพกล้อง ทะเบียนอุปกรณ์ และไฟล์ผังไม่ออกนอกเครือข่าย
ไม่เรียกบริการภายนอก (three.js และไลบรารีทั้งหมดอยู่ในอิมเมจแล้ว)

```
เบราว์เซอร์ ──HTTPS──► reverse proxy ──► app (เว็บ + API, Node.js)
                                         ├─► db (PostgreSQL 16)      ผู้ใช้, ไซต์, ทะเบียนทุกเวอร์ชัน, audit log
                                         ├─► objectstore (S3)        ไฟล์ผังรายชั้น, ไฟล์ Excel ต้นฉบับ
                                         └─► Gateway ของแต่ละไซต์    RE-PING, SYNC TIME, PTZ, REBOOT
```

## ความต้องการ

- Linux ที่มี Docker Engine และ Docker Compose v2
- CPU 2 core, RAM 4 GB, ดิสก์ 50 GB ขึ้นไป (ผังหนึ่งชั้นประมาณ 0.1–5 MB)
- reverse proxy ที่ทำ HTTPS (nginx, Caddy, Traefik หรือของหน่วยงาน)
- เซิร์ฟเวอร์ต้องเข้าถึง Gateway ของแต่ละไซต์ได้ (VPN / MPLS) ส่วนเครื่องผู้ใช้ไม่ต้องเข้าถึงเครือข่ายกล้อง
  ยกเว้น Live View ที่เปิดสตรีมจาก go2rtc ของไซต์โดยตรง

## ติดตั้ง

```bash
cd cctv-3d/deploy
cp .env.example .env
nano .env                       # เปลี่ยนทุกค่าที่มี CHANGE_ME
docker compose up -d --build
docker compose logs -f app      # รอข้อความ "พร้อมใช้งานที่พอร์ต 8080"
```

- `POSTGRES_PASSWORD` ใช้ตัวอักษรและตัวเลขเท่านั้น (ค่านี้อยู่ใน URL ของฐานข้อมูล)
- `S3_SECRET_KEY` สุ่มยาว ๆ เช่น `openssl rand -hex 24`
- `ADMIN_PASSWORD` อย่างน้อย 10 ตัว ใช้สร้างผู้ดูแลคนแรกครั้งเดียวตอนฐานข้อมูลยังว่าง
  เข้าระบบแล้วลบออกจาก `.env` ได้

ตัวอย่าง nginx หน้าแอป:

```nginx
server {
  listen 443 ssl;
  server_name cctv3d.example.go.th;
  client_max_body_size 30m;            # ต้องมากกว่า MAX_PLAN_MB
  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

ถ้าไม่มี reverse proxy ในช่วงทดลอง ให้ตั้ง `COOKIE_SECURE=false` และ `TRUST_PROXY=` (ว่าง) ไม่อย่างนั้นจะล็อกอินไม่ได้
ห้ามใช้แบบนี้ในการใช้งานจริง

## สิทธิ์ผู้ใช้

| สิทธิ์ | ดู 3 มิติ / EXPORT | RE-PING, SYNC TIME, PTZ, REBOOT, ดูบันทึกการใช้งาน | สร้างไซต์, อัปโหลดผัง, IMPORT, แก้ตำแหน่ง, กู้คืนเวอร์ชัน, ตั้ง Gateway |
| --- | --- | --- | --- |
| ผู้ดู (viewer) | ✓ | | |
| ผู้ปฏิบัติงาน (operator) | ✓ | ✓ | |
| ผู้ดูแล (admin) | ✓ | ✓ | ✓ |

ผู้ใช้แต่ละคนกำหนดจังหวัดที่เห็นได้ (ไม่กำหนด = ทุกจังหวัด) ไซต์ของจังหวัดอื่นจะไม่ปรากฏเลย
เมนู **ผู้ใช้** มีเฉพาะผู้ดูแลที่เห็นทุกจังหวัด ปิดบัญชีหรือตั้งรหัสใหม่แล้ว ผู้ใช้นั้นหลุดจากระบบทุกเครื่องทันที

## การจัดเก็บข้อมูล

ฐานข้อมูล (PostgreSQL)

- `sites` ไซต์ แยกตามจังหวัด (77 จังหวัดใส่ไว้ให้แล้ว)
- `site_registers` ทะเบียนอุปกรณ์ทุกเวอร์ชัน ทุกครั้งที่ IMPORT, บันทึกการแก้บนผัง หรือกู้คืน จะได้เวอร์ชันใหม่ ไม่เขียนทับของเดิม
  ถ้าสองคนแก้ไซต์เดียวกันพร้อมกัน คนที่บันทึกทีหลังจะถูกแจ้งให้โหลดใหม่ ไม่มีใครทับงานใคร
- `floor_plans` ประวัติไฟล์ผัง แถวล่าสุดของแต่ละชั้นคือผังที่ใช้อยู่
- `audit_log` ใครทำอะไรเมื่อไร (ล็อกอิน, IMPORT, อัปโหลดผัง, RE-PING พร้อมรายชื่อกล้องที่ OFF, REBOOT ฯลฯ)

ถังเก็บข้อมูล (S3) แยกโฟลเดอร์ตามจังหวัดและไซต์

```
cctv3d/
└── เชียงใหม่/
    └── CMI-HQ/
        ├── plans/
        │   ├── F1/20261204T045612Z-F1.svg
        │   └── F2/20261204T045612Z-F2.svg
        └── registers/
            └── v2-20261204T045610Z.xlsx     ← ไฟล์ Excel ต้นฉบับที่ IMPORT
```

ตั้ง `STORAGE_DRIVER=gcs` และ `GCS_BUCKET` เพื่อใช้ Google Cloud Storage ได้ด้วย

ถ้าหน่วยงานมีระบบ S3 อยู่แล้ว (MinIO, Ceph, NetApp StorageGRID, Dell ECS ฯลฯ) ให้แก้ `S3_ENDPOINT`,
`S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET` ใน `.env` แล้วลบ service `objectstore` และ `depends_on` ของมันออกจาก
`docker-compose.yml` แอปจะสร้าง bucket ให้เองถ้ายังไม่มี

## สำรองข้อมูล

ฐานข้อมูล (ทุกคืน):

```bash
docker compose exec -T db pg_dump -U cctv3d -Fc cctv3d > backup/cctv3d-$(date +%F).dump
# กู้คืน
docker compose exec -T db pg_restore -U cctv3d -d cctv3d --clean < backup/cctv3d-2026-12-04.dump
```

ถังเก็บข้อมูล: สำรองทั้ง volume ของ objectstore

```bash
docker compose stop objectstore
docker run --rm -v cctv3d_object-data:/data -v "$PWD/backup:/backup" alpine:3.22 \
  tar czf /backup/objects-$(date +%F).tgz -C /data .
docker compose start objectstore
```

หรือใช้เครื่องมือ S3 ใด ๆ (`aws s3 sync`, `rclone sync`) ดึงทั้ง bucket ออกมา

ต้องสำรองทั้งสองส่วนพร้อมกัน เพราะฐานข้อมูลเก็บตำแหน่งไฟล์ที่อยู่ในถัง

## ต่อ Gateway ของไซต์

1. ติดตั้ง Gateway ในเครือข่ายกล้องของไซต์ตาม `resources/03-gateway-api.md`
   รหัสผ่านกล้องอยู่ที่ Gateway เท่านั้น ไม่อยู่ในระบบนี้และไม่อยู่ใน Excel
2. ในหน้าไซต์ กด ⚙ ใส่ URL ของ Gateway และ Token
   เซิร์ฟเวอร์เป็นผู้เรียก Gateway เอง Token ไม่ถูกส่งไปที่เบราว์เซอร์
3. Live View: ใส่ `stream_url` ของกล้องใน Excel (เช่นหน้า go2rtc ของไซต์) และเพิ่มต้นทางนั้นใน `STREAM_ORIGINS`
   แล้ว `docker compose up -d` ใหม่

ไซต์ที่ยังไม่ตั้ง Gateway จะทำงานในโหมดจำลอง ใช้ฝึกขั้นตอนได้ก่อนต่อกล้องจริง

## อัปเดตเวอร์ชัน

```bash
git pull
docker compose up -d --build     # ตารางในฐานข้อมูลอัปเดตเองตอนเริ่มระบบ
```

## ทดสอบ

```bash
cd cctv-3d/server
npm ci
createdb cctv3d_test
TEST_DATABASE_URL=postgres://localhost/cctv3d_test npm test       # ฐานทดสอบจะถูกล้างทั้งหมด
```

ชุดทดสอบครอบคลุม: ล็อกอินและ CSRF, สร้างไซต์แยกจังหวัด, IMPORT/EXPORT Excel, อัปโหลดผังเข้าโฟลเดอร์ จังหวัด/ไซต์,
การกันบันทึกทับกันและกู้คืนเวอร์ชัน, RE-PING และ PTZ ผ่าน Gateway จำลอง (ตรวจว่าไม่ส่ง Token ให้เบราว์เซอร์),
สิทธิ์ตามบทบาทและจังหวัด, security header
