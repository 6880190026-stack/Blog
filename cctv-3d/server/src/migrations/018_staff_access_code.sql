-- รหัสเข้าใช้พอร์ทัลที่ Central Admin ออกให้ (ใช้แทน OTP ทาง SMS เมื่อยังไม่มีบริการ SMS หรือเจ้าหน้าที่ไม่ได้รับ SMS)
-- ใช้ได้ครั้งเดียว มีอายุ เก็บเฉพาะ hash · ผู้ออกรหัสบันทึกใน Audit
ALTER TABLE staff_otps ADD COLUMN IF NOT EXISTS kind varchar(10) NOT NULL DEFAULT 'SMS' CHECK (kind IN ('SMS', 'ADMIN'));
ALTER TABLE staff_otps ADD COLUMN IF NOT EXISTS issued_by varchar(100);
CREATE INDEX IF NOT EXISTS staff_otps_kind ON staff_otps (staff_id, kind, created_at DESC);
