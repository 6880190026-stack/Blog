-- ผนังห้องรายชั้นสำหรับผัง 3 มิติ (ดึงจากเส้นเวกเตอร์ในผัง PDF) หน่วยเมตรจากมุมซ้ายบนของผัง
CREATE TABLE IF NOT EXISTS floor_walls (
  site_id     int  NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  floor       int  NOT NULL,
  segments    jsonb NOT NULL,            -- [[x1, y1, x2, y2], ...]
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  int REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (site_id, floor)
);
