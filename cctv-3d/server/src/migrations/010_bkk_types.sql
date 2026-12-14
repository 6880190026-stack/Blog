-- ประเภทครุภัณฑ์ที่พบในผังส่วนกลาง (อาคาร 72 ปี กรุงเทพมหานคร) ป้ายบนผังชั้น 8 ระบุ VIDEO WALL / VIDEO PROCESSOR / STAGE LIGHTING SET
INSERT INTO equipment_types (type_code, type_name, category) VALUES
('VW', 'Video Wall', 'OTHER'), ('VP', 'Video Processor', 'OTHER'), ('SL', 'ชุดไฟเวที (Stage Lighting)', 'OTHER'),
('VDO', 'อุปกรณ์วิดีโอ (VDO)', 'OTHER')
ON CONFLICT (type_code) DO NOTHING;
