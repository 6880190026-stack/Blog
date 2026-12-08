-- รูปแบบทะเบียนครุภัณฑ์ตามผังของกรมธนารักษ์ (ผังรายชั้น + ตารางจุดติดตั้ง)
-- รหัสครุภัณฑ์ในผังเป็น <ประเภท>.<ปีเดือน>-<ลำดับ> เช่น C.6302-0310 ประเภทจึงมีรหัส 1 ตัวอักษรได้

ALTER TABLE equipment_types DROP CONSTRAINT IF EXISTS equipment_types_type_code_check;
ALTER TABLE equipment_types ADD CONSTRAINT equipment_types_type_code_check CHECK (type_code ~ '^[A-Z0-9_]{1,30}$');

-- ตำแหน่งจุดติดตั้งบนผัง: point_code เช่น 1A2-1 = ชั้น 1 โซน A2 จุดที่ 1, พิกัดเป็นเมตรจากมุมซ้ายบนของผังชั้น
ALTER TABLE equipment ADD COLUMN point_code varchar(40);
ALTER TABLE equipment ADD COLUMN pos_floor int;
ALTER TABLE equipment ADD COLUMN pos_x_m numeric(8,2);
ALTER TABLE equipment ADD COLUMN pos_y_m numeric(8,2);
ALTER TABLE equipment ADD CONSTRAINT equipment_pos_check CHECK ((pos_floor IS NULL) = (pos_x_m IS NULL) AND (pos_x_m IS NULL) = (pos_y_m IS NULL));
CREATE INDEX equipment_point ON equipment (location_id, point_code);

-- คำย่อประเภทครุภัณฑ์ตามคำอธิบายท้ายผัง
INSERT INTO equipment_types (type_code, type_name, category) VALUES
('C', 'Computer', 'IT_NETWORK'), ('M', 'Monitor', 'IT_NETWORK'), ('ML', 'Monitor LED', 'IT_NETWORK'), ('AIO', 'All in One', 'IT_NETWORK'),
('NB', 'Notebook', 'IT_NETWORK'), ('TB', 'Tablet', 'IT_NETWORK'), ('PP', 'Pocket PC', 'IT_NETWORK'), ('SE', 'Server', 'IT_NETWORK'),
('TS', 'Terminal Server', 'IT_NETWORK'), ('ST', 'Storage', 'IT_NETWORK'), ('NAS', 'Network Attached Storage', 'IT_NETWORK'),
('ED', 'External Disk', 'IT_NETWORK'), ('SSD', 'Solid State Drive', 'IT_NETWORK'), ('RAM', 'Random Access Memory', 'IT_NETWORK'),
('TAPE', 'Tape Device', 'IT_NETWORK'), ('H', 'Hub', 'IT_NETWORK'), ('SW', 'Switch', 'IT_NETWORK'), ('R', 'Router', 'IT_NETWORK'),
('MO', 'Modem', 'IT_NETWORK'), ('ME', 'Media Converter', 'IT_NETWORK'), ('IP', 'IP Sharing', 'IT_NETWORK'), ('WM', 'Wireless Mesh', 'IT_NETWORK'),
('RA', 'Rack', 'IT_NETWORK'), ('SSL', 'SSL VPN', 'SECURITY'), ('IDS', 'Intrusion Detection System', 'SECURITY'),
('IPS', 'Intrusion Prevention System', 'SECURITY'), ('SR', 'Smart Card Reader', 'IT_NETWORK'), ('HC', 'Hand Scan Barcode', 'IT_NETWORK'),
('PL', 'Laser Printer', 'IT_NETWORK'), ('PC', 'Color Printer', 'IT_NETWORK'), ('DP', 'Dot Printer', 'IT_NETWORK'),
('PB', 'Passbook Printer', 'IT_NETWORK'), ('PT', 'Printer Barcode', 'IT_NETWORK'), ('PO', 'Plotter', 'IT_NETWORK'),
('SC', 'Scanner', 'IT_NETWORK'), ('COPY', 'Copier', 'OTHER'), ('PJ', 'Projector', 'OTHER'), ('SB', 'Smart Board', 'OTHER'),
('U', 'UPS', 'POWER')
ON CONFLICT (type_code) DO NOTHING;
