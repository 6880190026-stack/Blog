-- พอร์ทัลผู้ใช้เครื่อง: เจ้าหน้าที่ (ผู้ถือครองในทะเบียน License) เข้าด้วยรหัสพนักงาน + OTP ทาง SMS
-- ดูเครื่องและ License ของตัวเอง แจ้งปัญหาโดยไม่ต้องสแกน QR และติดตามเรื่องที่แจ้ง
CREATE TABLE IF NOT EXISTS staff_directory (
  staff_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code varchar(30) NOT NULL,
  full_name     varchar(200) NOT NULL,
  phone         varchar(10) NOT NULL CHECK (phone ~ '^0[0-9]{9}$'),   -- มือถือสำหรับรับ OTP
  unit          varchar(200) NOT NULL DEFAULT '',
  province_id   int REFERENCES provinces(id),
  active        boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_code_uq ON staff_directory (lower(employee_code));

-- เทียบชื่อแบบตัดคำนำหน้าและช่องว่าง เพื่อจับคู่กับชื่อผู้ถือครองในทะเบียน License
CREATE OR REPLACE FUNCTION sats_norm_name(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(
           regexp_replace(lower(coalesce(t, '')),
             '^\s*(นางสาว|นาง|นาย|น\.ส\.|ว่าที่\s*ร\.?\s*[ตทอ]\.?\s*(หญิง)?|ดร\.|mrs\.?|mr\.?|ms\.?|miss)\s*', ''),
           '[\s.]', '', 'g')
$$;
CREATE INDEX IF NOT EXISTS software_holder_norm ON software_licenses (sats_norm_name(user_name)) WHERE user_name <> '';
CREATE INDEX IF NOT EXISTS staff_name_norm ON staff_directory (sats_norm_name(full_name));

CREATE TABLE IF NOT EXISTS staff_otps (
  otp_id      bigserial PRIMARY KEY,
  staff_id    uuid NOT NULL REFERENCES staff_directory(staff_id) ON DELETE CASCADE,
  code_hash   text NOT NULL,
  attempts    int NOT NULL DEFAULT 0,
  used        boolean NOT NULL DEFAULT false,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_otps_staff ON staff_otps (staff_id, created_at DESC);

CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash  text PRIMARY KEY,
  staff_id    uuid NOT NULL REFERENCES staff_directory(staff_id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE service_tickets ADD COLUMN IF NOT EXISTS staff_id uuid REFERENCES staff_directory(staff_id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS service_tickets_staff ON service_tickets (staff_id, created_at DESC);
