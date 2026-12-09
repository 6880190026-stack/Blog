-- เหตุขัดข้องของครุภัณฑ์บนผัง (ตรวจด้วย RE-PING ตาม IP ในทะเบียนครุภัณฑ์)
ALTER TABLE incidents DROP CONSTRAINT IF EXISTS incidents_device_kind_check;
ALTER TABLE incidents ADD CONSTRAINT incidents_device_kind_check CHECK (device_kind IN ('camera', 'switch', 'nvr', 'asset'));
