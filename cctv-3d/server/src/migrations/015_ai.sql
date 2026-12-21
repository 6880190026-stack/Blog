-- ฟีเจอร์ AI (FR-48): สวิตช์เปิด/ปิดแยกทีละฟีเจอร์ ปิดทั้งหมดเป็นค่าเริ่มต้น
--   excel_map   AI-01 จับคู่คอลัมน์ Excel ที่ไม่รู้จัก
--   qa          AI-02 ถาม-ตอบทะเบียนภาษาไทย
--   summary     AI-03 สรุปรายงานผู้บริหาร
--   plan_vision AI-04 อ่านผังที่เป็นภาพ
CREATE TABLE IF NOT EXISTS ai_settings (
  feature     text PRIMARY KEY CHECK (feature IN ('excel_map', 'qa', 'summary', 'plan_vision')),
  enabled     boolean NOT NULL DEFAULT false,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ai_settings (feature) VALUES ('excel_map'), ('qa'), ('summary'), ('plan_vision') ON CONFLICT DO NOTHING;
