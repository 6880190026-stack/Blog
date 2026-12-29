-- ลงทะเบียนเจ้าหน้าที่แจ้งซ่อมด้วยตนเอง: ส่งคำขอที่พอร์ทัล (me.html) → Central Admin ตรวจและอนุมัติ → เข้าใช้ได้
-- รายชื่อที่นำเข้าจาก Excel = อนุมัติแล้ว · คำขอใหม่ = PENDING (active=false จึงเข้าระบบไม่ได้จนกว่าจะอนุมัติ)
ALTER TABLE staff_directory
  ADD COLUMN IF NOT EXISTS reg_status varchar(10) NOT NULL DEFAULT 'APPROVED' CHECK (reg_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  ADD COLUMN IF NOT EXISTS reg_source varchar(10) NOT NULL DEFAULT 'IMPORT' CHECK (reg_source IN ('IMPORT', 'SELF')),
  ADD COLUMN IF NOT EXISTS reg_position varchar(150) NOT NULL DEFAULT '',   -- ตำแหน่ง (ช่วยผู้อนุมัติตรวจตัวตน)
  ADD COLUMN IF NOT EXISTS reg_note text NOT NULL DEFAULT '',               -- เหตุผลที่ไม่อนุมัติ
  ADD COLUMN IF NOT EXISTS registered_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by varchar(100),
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
CREATE INDEX IF NOT EXISTS staff_reg_pending ON staff_directory (registered_at DESC) WHERE reg_status = 'PENDING';
