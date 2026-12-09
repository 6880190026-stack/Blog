-- ประเภทครุภัณฑ์เพิ่มเติมที่พบในผังส่วนภูมิภาค (รหัสที่ยังไม่ทราบความหมายตั้งชื่อชั่วคราว แก้ได้ที่ ข้อมูลอ้างอิง › ประเภทอุปกรณ์)
INSERT INTO equipment_types (type_code, type_name, category) VALUES
('AP', 'Access Point', 'IT_NETWORK'), ('FW', 'Firewall', 'SECURITY'), ('CAM', 'กล้อง', 'SECURITY'), ('TV', 'โทรทัศน์', 'OTHER'),
('RO', 'ประเภท RO (รอระบุชื่อ)', 'OTHER'), ('AC', 'ประเภท AC (รอระบุชื่อ)', 'OTHER'), ('FH', 'ประเภท FH (รอระบุชื่อ)', 'OTHER'),
('PD', 'ประเภท PD (รอระบุชื่อ)', 'OTHER'), ('EX', 'ประเภท EX (รอระบุชื่อ)', 'OTHER'), ('FO', 'ประเภท FO (รอระบุชื่อ)', 'OTHER'),
('RAD', 'ประเภท RAD (รอระบุชื่อ)', 'OTHER'), ('B', 'ประเภท B (รอระบุชื่อ)', 'OTHER'), ('TE', 'ประเภท TE (รอระบุชื่อ)', 'OTHER'),
('W', 'ประเภท W (รอระบุชื่อ)', 'OTHER')
ON CONFLICT (type_code) DO NOTHING;
