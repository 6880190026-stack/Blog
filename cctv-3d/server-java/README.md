# SATS — เซิร์ฟเวอร์ชุด Java

เซิร์ฟเวอร์ชุดนี้แปลงมาจาก `../server` (Node.js) ทั้งหมด ใช้ฐานข้อมูล PostgreSQL schema เดียวกัน (migrations ใน `../server/src/migrations`)
หน้าเว็บชุดเดียวกัน (`../server/public`) และให้ API ที่ตอบเหมือนกันทุกเส้นทาง ตรวจด้วยชุดทดสอบของ Node 101 รายการ

## สร้างและรัน

```bash
cd cctv-3d/server-java
mvn -q -B package -DskipTests            # ได้ target/sats-server.jar
LANG=C.UTF-8 DATABASE_URL=postgres://... STORAGE_DRIVER=fs java -jar target/sats-server.jar
```

ตัวแปรแวดล้อมเหมือนชุด Node ทุกตัว (`DATABASE_URL`, `STORAGE_DRIVER`, `GCS_BUCKET`, `ADMIN_USERNAME` …) เพิ่มเติม:
`PUBLIC_DIR` (ค่าเริ่ม `../server/public`), `MIGRATIONS_DIR` (`../server/src/migrations`), `FONTS_DIR` (`../server/assets/fonts`)

## คำสั่งดูแลระบบ

```bash
java -jar target/sats-server.jar cli create-admin <username> "<ชื่อ>"   # รหัสผ่านจาก NEW_ADMIN_PASSWORD
java -jar target/sats-server.jar cli import-batch <prefix> [--only KKN,CMI]
```
คำสั่งเหมือน `node src/cli.js` ทุกคำสั่ง

## ทดสอบด้วยชุดทดสอบของ Node

```bash
cd cctv-3d/server
JAVA_SERVER_JAR=../server-java/target/sats-server.jar TEST_DATABASE_URL=postgres://postgres@localhost:5433/cctv3d_test \
  node --test test/tickets.test.js        # รันทีละไฟล์ (ทุกไฟล์ใช้ฐานข้อมูลทดสอบร่วมกัน)
```
`test/_server.js` เปิด `java -jar` ให้แต่ละไฟล์ทดสอบเมื่อมี `JAVA_SERVER_JAR` (`JAVA_LOG=1` แสดง log ของเซิร์ฟเวอร์)

## Docker

```bash
cd cctv-3d && docker build -f server-java/Dockerfile -t sats-java .
```

คำอธิบายโครงสร้างและการทำงานของโค้ดทั้งหมด: เอกสารสำหรับนักพัฒนา (Google Doc) ในโฟลเดอร์ Drive ของโครงการ
