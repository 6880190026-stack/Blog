-- ตั้งชื่อประเภทครุภัณฑ์ที่พบในผังส่วนภูมิภาค (แก้เฉพาะรายการที่ยังเป็นชื่อชั่วคราว ไม่ทับชื่อที่ผู้ดูแลแก้ไว้แล้ว)
-- อ้างอิงจากสัญลักษณ์ในผังและเลขชุดครุภัณฑ์ (เช่น RAD.6503-92xxx เป็นเลขชุดเดียวกับ RAM)
UPDATE equipment_types t SET type_name = v.name, category = v.cat, description = v.note
FROM (VALUES
  ('AC', 'Access Control (เครื่องสแกนลายนิ้วมือ/บัตร)', 'SECURITY', 'สัญลักษณ์ในผังเป็นเครื่องสแกนลายนิ้วมือพร้อมแป้นกด'),
  ('FH', 'Firewall', 'SECURITY', 'รหัส FH ในผัง เลขชุดเดียวกับ FW ติดตั้งที่จุด Server — น่าจะพิมพ์ผิดจาก FW'),
  ('FO', 'Firewall', 'SECURITY', 'รหัส FO ในผัง เลขชุดเดียวกับ FW — น่าจะพิมพ์ผิดจาก FW'),
  ('RO', 'Router', 'IT_NETWORK', 'รหัส RO ในผัง ติดตั้งร่วมกับ Switch — Router'),
  ('EX', 'External Disk', 'IT_NETWORK', 'รหัส EX ในผัง เลขชุดเดียวกับ ED ติดตั้งที่จุด Server — น่าจะพิมพ์ผิดจาก ED'),
  ('RAD', 'Random Access Memory', 'IT_NETWORK', 'รหัส RAD ในผัง เลขชุดเดียวกับ RAM — น่าจะพิมพ์ผิดจาก RAM'),
  ('B', 'Random Access Memory', 'IT_NETWORK', 'รหัส B ในผัง เลขชุดเดียวกับ RAM — น่าจะพิมพ์ผิดจาก RAM'),
  ('PD', 'Printer', 'IT_NETWORK', 'รหัส PD ในผัง เลขชุดเครื่องพิมพ์ ติดตั้งร่วมกับคอมพิวเตอร์ — ตรวจสอบชนิดเครื่องพิมพ์'),
  ('W', 'UPS', 'POWER', 'รหัส W ในผัง เลขชุดเดียวกับ UPS ติดตั้งร่วมกับ Switch/AP — น่าจะพิมพ์ผิดจาก U'),
  ('TE', 'อุปกรณ์ TE (ยังไม่ทราบชนิด)', 'OTHER', 'พบ 1 รายการ (หนองคาย) สัญลักษณ์ในผังระบุชนิดไม่ได้ — ตรวจสอบหน้างาน')
) AS v(code, name, cat, note)
WHERE t.type_code = v.code AND t.type_name LIKE '%(รอระบุชื่อ)%';
