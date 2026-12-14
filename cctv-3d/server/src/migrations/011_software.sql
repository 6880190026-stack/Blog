-- ทะเบียนซอฟต์แวร์ / ใบอนุญาตใช้งาน ผูกกับเครื่องในทะเบียนครุภัณฑ์ด้วยเลข Sticker (เลขครุภัณฑ์ที่ติดเครื่อง)
-- ไม่มีคอลัมน์รหัสผ่าน: ไฟล์ต้นทางที่มีรหัสผ่านจะไม่ถูกนำเข้าช่องนั้น
CREATE TABLE software_licenses (
  license_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uniq_key         text NOT NULL UNIQUE,              -- ผู้ผลิต|ชื่อ|บัญชี|sticker (ตัวเล็ก) ใช้นำเข้าซ้ำแบบ upsert
  vendor           varchar(100) NOT NULL,
  product_name     varchar(200) NOT NULL,
  category         varchar(200) NOT NULL DEFAULT '',
  license_account  varchar(255) NOT NULL DEFAULT '',  -- บัญชีผูกใบอนุญาต (เช่น อีเมล)
  sticker_no       varchar(60)  NOT NULL DEFAULT '',
  equipment_id     uuid REFERENCES equipment(equipment_id) ON DELETE SET NULL,
  site_id          int  REFERENCES sites(id) ON DELETE SET NULL,
  province_id      int  REFERENCES provinces(id),
  org_unit_name    varchar(255) NOT NULL DEFAULT '',
  ip_address       varchar(64)  NOT NULL DEFAULT '',
  user_name        varchar(200) NOT NULL DEFAULT '',
  user_position    varchar(200) NOT NULL DEFAULT '',
  phone            varchar(50)  NOT NULL DEFAULT '',
  installed_on     date,
  status           varchar(12)  NOT NULL DEFAULT 'ALLOCATED' CHECK (status IN ('INSTALLED', 'ALLOCATED', 'REMOVED')),
  match_note       text NOT NULL DEFAULT '',          -- ผลการจับคู่กับเครื่อง (ไม่พบ / หลายเครื่อง / IP ต่างกัน)
  note             text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       int REFERENCES users(id),
  updated_by       int REFERENCES users(id)
);
CREATE INDEX software_eq ON software_licenses (equipment_id);
CREATE INDEX software_prov ON software_licenses (province_id);
CREATE INDEX software_site ON software_licenses (site_id);
