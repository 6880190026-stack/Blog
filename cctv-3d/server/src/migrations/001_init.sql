-- โครงสร้างฐานข้อมูล CCTV 3D (PostgreSQL 14+)

CREATE TABLE provinces (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  sort_order  int  NOT NULL DEFAULT 0
);

CREATE TABLE users (
  id             serial PRIMARY KEY,
  username       text NOT NULL UNIQUE,
  display_name   text NOT NULL DEFAULT '',
  password_hash  text NOT NULL,
  role           text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  -- จังหวัดที่เข้าถึงได้ NULL = ทุกจังหวัด
  province_ids   int[],
  disabled       boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_expires ON sessions (expires_at);

CREATE TABLE sites (
  id             serial PRIMARY KEY,
  province_id    int  NOT NULL REFERENCES provinces(id),
  code           text NOT NULL UNIQUE CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,39}$'),
  name           text NOT NULL,
  address        text NOT NULL DEFAULT '',
  gateway_url    text NOT NULL DEFAULT '',
  -- โทเค็นที่เซิร์ฟเวอร์ใช้เรียก Gateway ไม่ส่งออกไปที่เบราว์เซอร์
  gateway_token  text NOT NULL DEFAULT '',
  archived       boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sites_province ON sites (province_id) WHERE NOT archived;

-- ทะเบียนอุปกรณ์เก็บเป็นเวอร์ชัน ย้อนกลับได้ทุกครั้งที่บันทึก
CREATE TABLE site_registers (
  site_id     int NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  version     int NOT NULL,
  data        jsonb NOT NULL,
  source      text NOT NULL,           -- create | import | edit | restore | detection
  object_key  text,                    -- ไฟล์ Excel ต้นฉบับในถังเก็บข้อมูล (ถ้ามี)
  created_by  int REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, version)
);

-- ไฟล์ผังรายชั้น เก็บทุกครั้งที่อัปโหลด แถวล่าสุดคือผังที่ใช้
CREATE TABLE floor_plans (
  id            serial PRIMARY KEY,
  site_id       int  NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  floor         int  NOT NULL,
  object_key    text NOT NULL,
  content_type  text NOT NULL,
  size_bytes    int  NOT NULL,
  original_name text NOT NULL DEFAULT '',
  uploaded_by   int REFERENCES users(id),
  uploaded_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX floor_plans_latest ON floor_plans (site_id, floor, id DESC);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    int REFERENCES users(id),
  username   text NOT NULL DEFAULT '',
  site_id    int REFERENCES sites(id) ON DELETE SET NULL,
  action     text NOT NULL,
  target     text NOT NULL DEFAULT '',
  detail     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip         text NOT NULL DEFAULT ''
);
CREATE INDEX audit_site ON audit_log (site_id, id DESC);

-- 77 จังหวัด
INSERT INTO provinces (name, sort_order) VALUES
('กรุงเทพมหานคร',1),('กระบี่',2),('กาญจนบุรี',3),('กาฬสินธุ์',4),('กำแพงเพชร',5),('ขอนแก่น',6),('จันทบุรี',7),
('ฉะเชิงเทรา',8),('ชลบุรี',9),('ชัยนาท',10),('ชัยภูมิ',11),('ชุมพร',12),('เชียงราย',13),('เชียงใหม่',14),('ตรัง',15),
('ตราด',16),('ตาก',17),('นครนายก',18),('นครปฐม',19),('นครพนม',20),('นครราชสีมา',21),('นครศรีธรรมราช',22),
('นครสวรรค์',23),('นนทบุรี',24),('นราธิวาส',25),('น่าน',26),('บึงกาฬ',27),('บุรีรัมย์',28),('ปทุมธานี',29),
('ประจวบคีรีขันธ์',30),('ปราจีนบุรี',31),('ปัตตานี',32),('พระนครศรีอยุธยา',33),('พะเยา',34),('พังงา',35),
('พัทลุง',36),('พิจิตร',37),('พิษณุโลก',38),('เพชรบุรี',39),('เพชรบูรณ์',40),('แพร่',41),('ภูเก็ต',42),
('มหาสารคาม',43),('มุกดาหาร',44),('แม่ฮ่องสอน',45),('ยโสธร',46),('ยะลา',47),('ร้อยเอ็ด',48),('ระนอง',49),
('ระยอง',50),('ราชบุรี',51),('ลพบุรี',52),('ลำปาง',53),('ลำพูน',54),('เลย',55),('ศรีสะเกษ',56),('สกลนคร',57),
('สงขลา',58),('สตูล',59),('สมุทรปราการ',60),('สมุทรสงคราม',61),('สมุทรสาคร',62),('สระแก้ว',63),('สระบุรี',64),
('สิงห์บุรี',65),('สุโขทัย',66),('สุพรรณบุรี',67),('สุราษฎร์ธานี',68),('สุรินทร์',69),('หนองคาย',70),
('หนองบัวลำภู',71),('อ่างทอง',72),('อำนาจเจริญ',73),('อุดรธานี',74),('อุตรดิตถ์',75),('อุทัยธานี',76),
('อุบลราชธานี',77);
