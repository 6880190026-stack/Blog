-- ประเภทครุภัณฑ์ที่พบในผังส่วนกลาง (อาคารกรมธนารักษ์) ไม่มีคำอธิบายในผัง ตั้งชื่อตามที่คาด แก้ได้ที่ ข้อมูลอ้างอิง › ประเภทอุปกรณ์
INSERT INTO equipment_types (type_code, type_name, category) VALUES
('MAC', 'คอมพิวเตอร์ Mac', 'IT_NETWORK'), ('CON', 'อุปกรณ์ CON (ยังไม่ทราบชนิด)', 'OTHER')
ON CONFLICT (type_code) DO NOTHING;
