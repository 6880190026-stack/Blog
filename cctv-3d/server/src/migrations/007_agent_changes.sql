-- Gateway แบบเชื่อมออก (agent) และคำขอเปลี่ยนแปลงครุภัณฑ์จากหน้างาน

-- Gateway ในเครือข่ายสำนักงานเชื่อมออกมาหาระบบเอง (Cloud Run เข้าเครือข่ายภายในไม่ได้)
ALTER TABLE sites ADD COLUMN agent_token_hash text;
ALTER TABLE sites ADD COLUMN agent_seen_at timestamptz;
ALTER TABLE sites ADD COLUMN agent_info jsonb;
ALTER TABLE sites ADD COLUMN ping_requested_at timestamptz;
ALTER TABLE sites ADD COLUMN last_report jsonb;
ALTER TABLE sites ADD COLUMN last_report_at timestamptz;

-- คำสั่งกล้องที่รอ Gateway มารับไปทำ
CREATE TABLE agent_commands (
  id          bigserial PRIMARY KEY,
  site_id     int  NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  action      text NOT NULL CHECK (action IN ('sync-time', 'reboot', 'ptz', 'preset')),
  ip          text NOT NULL,
  params      jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'done', 'failed', 'expired')),
  result      jsonb,
  created_by  int REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  done_at     timestamptz
);
CREATE INDEX agent_commands_queue ON agent_commands (site_id, status, id);

-- คำขอเปลี่ยนแปลงครุภัณฑ์จากหน้างาน รอ Central Admin อนุมัติ
CREATE TABLE change_requests (
  request_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no    varchar(30) NOT NULL UNIQUE,
  site_id       int REFERENCES sites(id) ON DELETE SET NULL,
  change_type   varchar(10) NOT NULL CHECK (change_type IN ('MOVE', 'REPLACE', 'ADD', 'REMOVE')),
  equipment_id  uuid REFERENCES equipment(equipment_id),
  payload       jsonb NOT NULL,
  before_data   jsonb,
  note          text NOT NULL DEFAULT '',
  status        varchar(10) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by  int NOT NULL REFERENCES users(id),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  reviewed_by   int REFERENCES users(id),
  reviewed_at   timestamptz,
  review_note   text NOT NULL DEFAULT '',
  result        jsonb
);
CREATE INDEX change_requests_status ON change_requests (status, requested_at DESC);
CREATE INDEX change_requests_equipment ON change_requests (equipment_id) WHERE status = 'PENDING';
