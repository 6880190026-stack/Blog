-- ช่องโซนรายชั้นตามผัง (ป้ายโซน + เส้นแบ่งโซน) สำหรับระบายสีโซนในผัง 3 มิติ หน่วยเมตร
CREATE TABLE IF NOT EXISTS floor_zones (
  site_id     int  NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  floor       int  NOT NULL,
  rects       jsonb NOT NULL,            -- {"1A2": [x0, y0, x1, y1], ...}
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  int REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (site_id, floor)
);
