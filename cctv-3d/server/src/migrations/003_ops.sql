-- งานปฏิบัติการของผัง CCTV: ประวัติอุปกรณ์ดับ (SLA) และบันทึกการซ่อมรายกล้อง

-- เหตุอุปกรณ์ออฟไลน์ 1 แถว = ดับ 1 ครั้ง เปิดเมื่อ RE-PING พบ OFF ปิดเมื่อ RE-PING พบกลับมา ON
CREATE TABLE incidents (
  id           bigserial PRIMARY KEY,
  site_id      int  NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_kind  text NOT NULL CHECK (device_kind IN ('camera', 'switch', 'nvr')),
  device_id    text NOT NULL,
  ip           text NOT NULL DEFAULT '',
  floor        int,
  switch_stk   text NOT NULL DEFAULT '',
  rack_id      text NOT NULL DEFAULT '',
  source       text NOT NULL DEFAULT 'gateway' CHECK (source IN ('gateway', 'simulated')),
  started_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  cause        text NOT NULL DEFAULT '',
  action       text NOT NULL DEFAULT '',
  updated_by   int REFERENCES users(id),
  updated_at   timestamptz,
  CHECK (resolved_at IS NULL OR resolved_at >= started_at)
);
-- อุปกรณ์หนึ่งตัวมีเหตุที่ยังไม่ปิดได้ครั้งละหนึ่งรายการ
CREATE UNIQUE INDEX incidents_open_uq ON incidents (site_id, device_kind, device_id) WHERE resolved_at IS NULL;
CREATE INDEX incidents_site_time ON incidents (site_id, started_at DESC);

CREATE TABLE maintenance_notes (
  id           bigserial PRIMARY KEY,
  site_id      int  NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id    text NOT NULL,
  note         text NOT NULL CHECK (length(note) BETWEEN 1 AND 2000),
  created_by   int REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX maintenance_notes_dev ON maintenance_notes (site_id, device_id, id DESC);
