-- วันที่สิ้นสุดของ License (เช่น ใบอนุญาตรายปี) จากคอลัมน์ "วันที่สิ้นสุด" ในไฟล์นำเข้า
ALTER TABLE software_licenses ADD COLUMN IF NOT EXISTS expires_on date;
CREATE INDEX IF NOT EXISTS software_expires ON software_licenses (expires_on) WHERE expires_on IS NOT NULL;
