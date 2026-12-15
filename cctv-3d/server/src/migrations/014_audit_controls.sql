-- ควบคุม Audit Log ตามผลประเมินช่องว่าง (AA-01 ถึง AA-09)
--   AA-01 audit_log แก้ไข/ลบไม่ได้ + hash chain ตรวจการแก้ย้อนหลัง
--   AA-02 MFA (TOTP) ของผู้ใช้        AA-03 ตัวนับล็อกอินผิดเก็บในฐานข้อมูล
--   AA-05 บันทึกการส่งสำเนา log ไปถังเก็บแบบล็อกระยะเวลา
--   AA-06/07 บันทึกผลทบทวนสิทธิ์และทบทวน log   AA-09 ทะเบียนติดตาม Finding

-- ---------------------------------------------------------------- AA-01
-- FK เดิมทำให้ลบไซต์แล้ว audit_log ถูก UPDATE (site_id → NULL) ซึ่งจะขัดกับการห้ามแก้ไข
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_site_id_fkey;
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_user_id_fkey;
ALTER TABLE audit_log ADD COLUMN chain_seq bigint, ADD COLUMN prev_hash text, ADD COLUMN hash text;
CREATE INDEX audit_action_at ON audit_log (action, at DESC);

-- ค่าแฮชของ 1 แถว: ทุกคอลัมน์ต่อกับแฮชของแถวก่อนหน้า (เวลาใช้ UTC เสมอ ไม่ขึ้นกับ TimeZone ของ session)
CREATE FUNCTION audit_row_digest(prev text, a audit_log) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws(E'\x1f',
    coalesce(prev, ''), a.chain_seq::text, a.id::text,
    to_char(a.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    coalesce(a.user_id::text, ''), coalesce(a.username, ''), coalesce(a.site_id::text, ''), coalesce(a.action, ''),
    coalesce(a.target, ''), coalesce(a.detail::text, ''), coalesce(a.ip, ''), coalesce(a.entity_name, ''),
    coalesce(a.record_id, ''), coalesce(a.before_data::text, ''), coalesce(a.after_data::text, ''), coalesce(a.request_id, '')), 'UTF8')), 'hex')
$$;

-- เติม chain ให้แถวเดิมตามลำดับ id
DO $$
DECLARE r audit_log; prev text := ''; n bigint := 0;
BEGIN
  FOR r IN SELECT * FROM audit_log ORDER BY id LOOP
    n := n + 1;
    r.chain_seq := n;
    r.prev_hash := prev;
    r.hash := audit_row_digest(prev, r);
    UPDATE audit_log SET chain_seq = n, prev_hash = prev, hash = r.hash WHERE id = r.id;
    prev := r.hash;
  END LOOP;
END $$;
CREATE UNIQUE INDEX audit_chain ON audit_log (chain_seq);

-- แถวใหม่: ต่อ chain ภายใต้ล็อก (ล็อกถือจนจบ transaction ลำดับ chain_seq จึงตรงกับลำดับที่ commit)
CREATE FUNCTION audit_chain_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last audit_log;
BEGIN
  PERFORM pg_advisory_xact_lock(424243);
  SELECT * INTO last FROM audit_log ORDER BY chain_seq DESC NULLS LAST LIMIT 1;
  NEW.chain_seq := coalesce(last.chain_seq, 0) + 1;
  NEW.prev_hash := coalesce(last.hash, '');
  NEW.hash := audit_row_digest(NEW.prev_hash, NEW);
  RETURN NEW;
END $$;
CREATE TRIGGER audit_chain_insert BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_chain_insert();

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% เป็นบันทึกถาวร แก้ไขหรือลบไม่ได้', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------- AA-02 / AA-06
ALTER TABLE users
  ADD COLUMN mfa_secret text,
  ADD COLUMN mfa_enabled_at timestamptz,
  ADD COLUMN mfa_last_step bigint,
  ADD COLUMN mfa_recovery text[],
  ADD COLUMN last_login_at timestamptz;
-- เติมวันล็อกอินล่าสุดจากประวัติเดิม
UPDATE users u SET last_login_at = x.at FROM (SELECT user_id, max(at) AS at FROM audit_log WHERE action = 'login' GROUP BY user_id) x
  WHERE x.user_id = u.id;

-- ขั้นที่ 2 ของการล็อกอิน (ใส่รหัส 6 หลัก) อายุ 5 นาที
CREATE TABLE mfa_tickets (
  token_hash text PRIMARY KEY,
  user_id    int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  secret     text,                 -- มีค่าเมื่อเป็นการตั้ง MFA ครั้งแรก
  attempts   int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);

-- ---------------------------------------------------------------- AA-03
CREATE TABLE login_attempts (
  key       text PRIMARY KEY,      -- IP|ชื่อผู้ใช้
  count     int NOT NULL,
  first_at  timestamptz NOT NULL
);

-- ---------------------------------------------------------------- AA-05
CREATE TABLE audit_archives (
  id          bigserial PRIMARY KEY,
  first_seq   bigint NOT NULL,
  last_seq    bigint NOT NULL,
  rows        int NOT NULL,
  last_hash   text NOT NULL,
  object_key  text NOT NULL,
  sha256      text NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- AA-06 / AA-07
CREATE TABLE reviews (
  id                bigserial PRIMARY KEY,
  kind              text NOT NULL CHECK (kind IN ('log', 'access')),
  period_from       date,
  period_to         date,
  summary           jsonb NOT NULL DEFAULT '{}'::jsonb,
  findings          text NOT NULL DEFAULT '',
  note              text NOT NULL DEFAULT '',
  reviewed_by       int,
  reviewed_username text NOT NULL,
  reviewed_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER reviews_immutable BEFORE UPDATE OR DELETE ON reviews FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------- AA-09
CREATE TABLE audit_actions (
  action_id        serial PRIMARY KEY,
  code             text NOT NULL UNIQUE,
  finding          text NOT NULL,
  control_ref      text NOT NULL DEFAULT '',
  root_cause       text NOT NULL DEFAULT '',
  remediation      text NOT NULL DEFAULT '',
  remediation_type text NOT NULL DEFAULT 'CORRECTIVE' CHECK (remediation_type IN ('CORRECTIVE', 'PREVENTIVE', 'DETECTIVE', 'COMPENSATING')),
  severity         text NOT NULL DEFAULT 'MEDIUM' CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW')),
  owner_role       text NOT NULL DEFAULT '',
  due_date         date,
  status           text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'PENDING_VALIDATION', 'CLOSED', 'DEFERRED')),
  evidence         text NOT NULL DEFAULT '',
  retest_date      date,
  retest_result    text NOT NULL DEFAULT '' CHECK (retest_result IN ('', 'PASS', 'FAIL')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       int
);

-- ผลประเมินช่องว่างครั้งแรก (ธ.ค. 2569) งานที่แก้ในระบบแล้วรอผู้ตรวจทดสอบซ้ำ (Pending Validation)
INSERT INTO audit_actions (code, finding, control_ref, root_cause, remediation, remediation_type, severity, owner_role, due_date, status, evidence) VALUES
('AA-01', 'ตาราง audit_log แก้ไขหรือลบได้ด้วยบัญชีฐานข้อมูลของแอป', 'CC7.2 / A.12.4.2', 'ไม่มีกลไกห้ามแก้ไขระดับฐานข้อมูล',
  'Trigger ห้าม UPDATE/DELETE/TRUNCATE + hash chain ทุกแถว + ปุ่มตรวจความถูกต้องของ log', 'PREVENTIVE', 'HIGH', 'ผู้พัฒนาระบบ', DATE '2026-12-31', 'PENDING_VALIDATION',
  'migration 014_audit_controls · หน้า ควบคุมและตรวจสอบ › ความถูกต้องของ Log'),
('AA-02', 'ไม่มี MFA สำหรับผู้ดูแลระบบ', 'CC6.1 / A.9.2.1', 'ล็อกอินด้วยรหัสผ่านอย่างเดียว',
  'บังคับ MFA แบบ TOTP สำหรับบทบาทผู้ดูแลระบบ พร้อมรหัสสำรอง 8 ชุด และรีเซ็ตโดย Central Admin', 'PREVENTIVE', 'HIGH', 'ผู้พัฒนาระบบ', DATE '2026-12-31', 'PENDING_VALIDATION',
  'ล็อกอินบัญชีผู้ดูแลต้องตั้ง/ใส่รหัส 6 หลัก · หน้าผู้ใช้แสดงสถานะ MFA'),
('AA-03', 'ตัวนับรหัสผิดอยู่ในหน่วยความจำ และไม่มีการแจ้งเตือนด้านความปลอดภัย', 'CC7.1 / CC7.3', 'ออกแบบตัวนับแบบเครื่องเดียว ไม่มีหมวดความปลอดภัยในการตรวจปัญหา',
  'ย้ายตัวนับไปฐานข้อมูล + หมวดความปลอดภัยในหน้าตรวจปัญหาล่วงหน้า', 'DETECTIVE', 'HIGH', 'ผู้พัฒนาระบบ', DATE '2026-12-31', 'PENDING_VALIDATION',
  'หน้าตรวจปัญหาล่วงหน้า หมวด ความปลอดภัย'),
('AA-04', 'logout การล็อกบัญชี และ export 3 จุดไม่ถูกบันทึก', 'CC7.2 / CC6.7', 'เพิ่มฟังก์ชัน export โดยไม่ได้ใส่ audit',
  'บันทึก logout, login_locked และ EXPORT ของทะเบียนไซต์ ซอฟต์แวร์ ผลตรวจปัญหา รายชื่อผู้ใช้ และ Audit Log', 'CORRECTIVE', 'HIGH', 'ผู้พัฒนาระบบ', DATE '2026-12-31', 'PENDING_VALIDATION',
  'Audit Log กรองการกระทำ ส่งออก / ออกจากระบบ'),
('AA-05', 'ไม่มีสำเนา log ในที่เก็บแบบแก้ไขไม่ได้', 'CC7.2 / A.12.4.2', 'log อยู่ในฐานข้อมูลที่เดียว',
  'ส่งสำเนา log รายวันพร้อมค่าแฮชไปถังเก็บที่ตั้ง Retention 365 วัน', 'PREVENTIVE', 'MEDIUM', 'ผู้ดูแล GCP', DATE '2026-12-31', 'PENDING_VALIDATION',
  'หน้า ควบคุมและตรวจสอบ › ความถูกต้องของ Log แสดงสำเนาล่าสุด'),
('AA-06', 'ไม่มีการทบทวนสิทธิ์ผู้ใช้รายไตรมาส', 'CC6.1 / CC6.3 / A.9.2.5', 'ไม่มีข้อมูลล็อกอินล่าสุดและแบบบันทึกผล',
  'เก็บวันล็อกอินล่าสุด ส่งออกรายชื่อและสิทธิ์ บันทึกผลทบทวน แจ้งเตือนเมื่อเกิน 92 วัน', 'DETECTIVE', 'MEDIUM', 'Central Admin', DATE '2026-12-31', 'PENDING_VALIDATION',
  'หน้า ควบคุมและตรวจสอบ › ทบทวนสิทธิ์'),
('AA-07', 'ไม่มีบันทึกการทบทวน log', 'CC7.1 / A.12.4.1', 'ไม่มีแบบฟอร์มยืนยันการทบทวน',
  'แบบบันทึกผลทบทวน log ระบุช่วงวันที่ สรุปอัตโนมัติ แก้ไขไม่ได้ แจ้งเตือนเมื่อเกิน 31 วัน', 'DETECTIVE', 'MEDIUM', 'Auditor / Central Admin', DATE '2026-12-31', 'PENDING_VALIDATION',
  'หน้า ควบคุมและตรวจสอบ › ทบทวน Log'),
('AA-08', 'deploy โค้ดไม่มีขั้นอนุมัติ และไม่ได้บันทึก commit ของแต่ละ revision', 'CC8.1 / A.12.1.2', 'deploy ตรงจากสคริปต์',
  'บันทึก commit ใน label ของ revision และ Audit Log ตอนระบบเริ่ม (ทำแล้ว) · กำหนดให้ merge ผ่าน Pull Request ที่มีผู้อนุมัติก่อน deploy (รอกำหนดเป็นขั้นตอน)', 'PREVENTIVE', 'MEDIUM', 'หัวหน้าทีมพัฒนา', DATE '2027-01-31', 'IN_PROGRESS',
  'Audit Log การกระทำ system_started'),
('AA-09', 'ไม่มีที่บันทึก Finding และการติดตามแก้ไข', 'CC7.3 / CC7.4 / A.16.1', 'ไม่มีเครื่องมือ',
  'ทะเบียนติดตาม Finding ในระบบ (Owner, Due date, สถานะ, หลักฐาน, ทดสอบซ้ำ)', 'CORRECTIVE', 'LOW', 'ผู้พัฒนาระบบ', DATE '2026-12-31', 'PENDING_VALIDATION',
  'หน้า ควบคุมและตรวจสอบ › ติดตาม Finding'),
('AA-10', 'ไม่มีนโยบายการเก็บรักษา log และห้ามใช้บัญชีร่วมเป็นลายลักษณ์อักษร', 'CC7.2 / CC6.1', 'ยังไม่ได้จัดทำเอกสาร',
  'จัดทำนโยบาย (ร่างอยู่ในเอกสาร Gap Assessment) และเสนอผู้มีอำนาจอนุมัติ', 'COMPENSATING', 'LOW', 'ฝ่ายความมั่นคงปลอดภัยสารสนเทศ', DATE '2027-01-31', 'OPEN', '');
