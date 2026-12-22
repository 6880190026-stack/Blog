-- แจ้งปัญหาเครื่อง (Service Desk): ผู้ใช้สแกนสติกเกอร์ QR ที่เครื่อง → e-form แจ้งปัญหา → ผู้รับ call รับเรื่องและติดตามจนปิดงาน
--   equipment.qr_token        รหัสสุ่มในสติกเกอร์ QR (ไม่ใช่เลขครุภัณฑ์ เดาไม่ได้ ออกใหม่เพื่อยกเลิกสติกเกอร์เก่าได้)
--   service_tickets           ใบแจ้งปัญหา 1 ใบต่อ 1 เรื่อง
--   service_ticket_notes      บันทึกการดำเนินงานและการเปลี่ยนสถานะ
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS qr_token text UNIQUE;

CREATE TABLE IF NOT EXISTS service_tickets (
  ticket_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_no       varchar(30) NOT NULL UNIQUE,
  public_token    text NOT NULL UNIQUE,              -- ให้ผู้แจ้งเปิดดูสถานะได้โดยไม่ต้องเข้าระบบ
  equipment_id    uuid REFERENCES equipment(equipment_id) ON DELETE SET NULL,
  asset_tag_text  varchar(60) NOT NULL DEFAULT '',   -- กรณีผู้แจ้งทางโทรศัพท์ไม่ทราบเครื่องที่ตรงกับทะเบียน
  province_id     int REFERENCES provinces(id),
  channel         varchar(10) NOT NULL CHECK (channel IN ('QR', 'PHONE', 'WALKIN', 'WEB')),
  reporter_name   varchar(150) NOT NULL,
  reporter_phone  varchar(40) NOT NULL DEFAULT '',
  reporter_unit   varchar(200) NOT NULL DEFAULT '',
  category        varchar(12) NOT NULL DEFAULT 'OTHER'
                  CHECK (category IN ('HARDWARE', 'SOFTWARE', 'NETWORK', 'PRINTER', 'ACCOUNT', 'POWER', 'CCTV', 'OTHER')),
  priority        varchar(10) NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  symptom         text NOT NULL CHECK (length(symptom) BETWEEN 3 AND 2000),
  status          varchar(12) NOT NULL DEFAULT 'NEW'
                  CHECK (status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED', 'CANCELLED')),
  assigned_to     int REFERENCES users(id),
  resolution      text NOT NULL DEFAULT '',
  ai_suggestion   jsonb,
  row_version     int NOT NULL DEFAULT 1,
  created_by      int REFERENCES users(id),          -- NULL = ผู้ใช้แจ้งเองผ่าน QR
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  assigned_at     timestamptz,
  resolved_at     timestamptz,
  closed_at       timestamptz
);
CREATE INDEX IF NOT EXISTS service_tickets_status_idx ON service_tickets (status, created_at DESC);
CREATE INDEX IF NOT EXISTS service_tickets_equipment_idx ON service_tickets (equipment_id, created_at DESC);

CREATE TABLE IF NOT EXISTS service_ticket_notes (
  note_id     bigserial PRIMARY KEY,
  ticket_id   uuid NOT NULL REFERENCES service_tickets(ticket_id) ON DELETE CASCADE,
  kind        varchar(10) NOT NULL DEFAULT 'NOTE' CHECK (kind IN ('NOTE', 'STATUS', 'ASSIGN')),
  note        text NOT NULL CHECK (length(note) BETWEEN 1 AND 2000),
  created_by  int REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_ticket_notes_ticket_idx ON service_ticket_notes (ticket_id, created_at);

-- AI-05 วิเคราะห์อาการจากใบแจ้ง (เสนอหมวด ความเร่งด่วน และขั้นตอนตรวจเบื้องต้น) ปิดเป็นค่าเริ่มต้น
ALTER TABLE ai_settings DROP CONSTRAINT IF EXISTS ai_settings_feature_check;
ALTER TABLE ai_settings ADD CONSTRAINT ai_settings_feature_check
  CHECK (feature IN ('excel_map', 'qa', 'summary', 'plan_vision', 'ticket_triage'));
INSERT INTO ai_settings (feature) VALUES ('ticket_triage') ON CONFLICT DO NOTHING;
