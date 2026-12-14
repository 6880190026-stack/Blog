-- Enterprise Asset & Infrastructure Management — Phase 1 (Equipment Registry core)
-- ตามเอกสาร BRD v1.0 Part C: Data Dictionary & ER Diagram
-- ผู้ใช้ยังใช้ตาราง users เดิม (id เป็นตัวเลข) จนกว่าจะเชื่อม Identity Provider

-- บทบาทใหม่: asset_manager (Asset Manager), auditor (Auditor) ; admin = Central Admin, viewer = Read Only
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'asset_manager', 'operator', 'auditor', 'viewer'));

CREATE TABLE equipment_types (
  equipment_type_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_code          varchar(30)  NOT NULL UNIQUE CHECK (type_code ~ '^[A-Z0-9_]{2,30}$'),
  type_name          varchar(100) NOT NULL,
  parent_type_id     uuid REFERENCES equipment_types(equipment_type_id),
  category           varchar(40)  NOT NULL DEFAULT 'OTHER',
  description        text NOT NULL DEFAULT '',
  is_active          boolean NOT NULL DEFAULT true
);

CREATE TABLE manufacturers (
  manufacturer_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manufacturer_name  varchar(150) NOT NULL,
  website            varchar(255) NOT NULL DEFAULT '',
  is_active          boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX manufacturers_name_uq ON manufacturers (lower(manufacturer_name));

CREATE TABLE org_units (
  org_unit_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_unit_code       varchar(50)  NOT NULL UNIQUE,
  org_unit_name       varchar(200) NOT NULL,
  parent_org_unit_id  uuid REFERENCES org_units(org_unit_id),
  is_active           boolean NOT NULL DEFAULT true
);

-- สถานที่แบบลำดับชั้น SITE > BUILDING > FLOOR > ROOM ; province_id ใช้จำกัดสิทธิ์ผู้ใช้รายจังหวัด
-- site_id เชื่อมกับไซต์ในโมดูลผัง CCTV 3 มิติ (ถ้ามี)
CREATE TABLE locations (
  location_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  location_code       varchar(50)  NOT NULL UNIQUE,
  location_name       varchar(200) NOT NULL,
  location_type       varchar(20)  NOT NULL DEFAULT 'OTHER' CHECK (location_type IN ('SITE', 'BUILDING', 'FLOOR', 'ROOM', 'OTHER')),
  parent_location_id  uuid REFERENCES locations(location_id),
  province_id         int REFERENCES provinces(id),
  site_id             int REFERENCES sites(id) ON DELETE SET NULL,
  address             text NOT NULL DEFAULT '',
  latitude            numeric(10,7) CHECK (latitude BETWEEN -90 AND 90),
  longitude           numeric(10,7) CHECK (longitude BETWEEN -180 AND 180),
  is_active           boolean NOT NULL DEFAULT true
);
CREATE INDEX locations_parent ON locations (parent_location_id);

CREATE TABLE equipment (
  equipment_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_tag            varchar(50)  NOT NULL,
  serial_number        varchar(100),
  equipment_name       varchar(255) NOT NULL,
  equipment_type_id    uuid NOT NULL REFERENCES equipment_types(equipment_type_id),
  manufacturer_id      uuid REFERENCES manufacturers(manufacturer_id),
  model                varchar(150),
  description          text NOT NULL DEFAULT '',
  criticality          varchar(10) NOT NULL DEFAULT 'MEDIUM' CHECK (criticality IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  lifecycle_status     varchar(20) NOT NULL DEFAULT 'PLANNED' CHECK (lifecycle_status IN
                         ('PLANNED', 'ORDERED', 'RECEIVED', 'IN_STOCK', 'DEPLOYED', 'IN_MAINTENANCE', 'TRANSFERRED', 'RETIRED', 'DISPOSED')),
  operational_status   varchar(20) NOT NULL DEFAULT 'UNKNOWN' CHECK (operational_status IN
                         ('UNKNOWN', 'ONLINE', 'OFFLINE', 'WARNING', 'ERROR', 'MAINTENANCE')),
  operational_source   varchar(10) NOT NULL DEFAULT 'MANUAL' CHECK (operational_source IN ('MANUAL', 'AUTOMATED')),
  operational_at       timestamptz,
  purchase_date        date,
  warranty_end_date    date,
  purchase_cost        numeric(18,2) CHECK (purchase_cost >= 0),
  currency_code        char(3) NOT NULL DEFAULT 'THB',
  location_id          uuid REFERENCES locations(location_id),
  owner_org_unit_id    uuid REFERENCES org_units(org_unit_id),
  row_version          int NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           int NOT NULL REFERENCES users(id),
  updated_by           int NOT NULL REFERENCES users(id)
);
-- Asset Tag ไม่ซ้ำทั้งระบบ (ไม่สนตัวพิมพ์เล็กใหญ่) — Open Question ข้อ 1 ยังรอยืนยันขอบเขต
CREATE UNIQUE INDEX equipment_asset_tag_uq ON equipment (lower(asset_tag));
CREATE INDEX equipment_serial ON equipment (lower(serial_number));
CREATE INDEX equipment_type ON equipment (equipment_type_id);
CREATE INDEX equipment_location ON equipment (location_id);
CREATE INDEX equipment_lifecycle ON equipment (lifecycle_status);
CREATE INDEX equipment_operational ON equipment (operational_status);
CREATE INDEX equipment_warranty ON equipment (warranty_end_date);

CREATE TABLE equipment_status_history (
  status_history_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id       uuid NOT NULL REFERENCES equipment(equipment_id) ON DELETE CASCADE,
  status_domain      varchar(12) NOT NULL CHECK (status_domain IN ('LIFECYCLE', 'OPERATIONAL')),
  old_status         varchar(40),
  new_status         varchar(40) NOT NULL,
  source             varchar(10) NOT NULL DEFAULT 'MANUAL',
  effective_at       timestamptz NOT NULL DEFAULT now(),
  changed_at         timestamptz NOT NULL DEFAULT now(),
  changed_by         int REFERENCES users(id),
  change_reason      text NOT NULL DEFAULT ''
);
CREATE INDEX status_history_eq ON equipment_status_history (equipment_id, changed_at DESC);

CREATE TABLE equipment_assignments (
  assignment_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id             uuid NOT NULL REFERENCES equipment(equipment_id) ON DELETE CASCADE,
  assigned_to_org_unit_id  uuid NOT NULL REFERENCES org_units(org_unit_id),
  assigned_to_user_id      int REFERENCES users(id),
  location_id              uuid REFERENCES locations(location_id),
  valid_from               timestamptz NOT NULL DEFAULT now(),
  valid_to                 timestamptz,
  reason                   text NOT NULL DEFAULT '',
  created_by               int REFERENCES users(id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
-- ผู้รับผิดชอบที่มีผลอยู่ได้ครั้งละหนึ่งรายการต่ออุปกรณ์
CREATE UNIQUE INDEX assignment_active_uq ON equipment_assignments (equipment_id) WHERE valid_to IS NULL;

CREATE TABLE equipment_identifiers (
  identifier_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  equipment_id      uuid NOT NULL REFERENCES equipment(equipment_id) ON DELETE CASCADE,
  identifier_type   varchar(40)  NOT NULL CHECK (identifier_type IN ('IP', 'MAC', 'HOSTNAME', 'OTHER')),
  identifier_value  varchar(255) NOT NULL,
  is_primary        boolean NOT NULL DEFAULT false
);
-- IP/MAC/Hostname หนึ่งค่าอยู่ได้กับอุปกรณ์เดียว (OTHER ซ้ำได้)
CREATE UNIQUE INDEX identifier_value_uq ON equipment_identifiers (identifier_type, lower(identifier_value)) WHERE identifier_type <> 'OTHER';
CREATE UNIQUE INDEX identifier_primary_uq ON equipment_identifiers (equipment_id, identifier_type) WHERE is_primary;
CREATE INDEX identifier_eq ON equipment_identifiers (equipment_id);

-- Audit Log เดิมขยายให้เก็บ entity / record / ข้อมูลก่อน-หลัง
ALTER TABLE audit_log ADD COLUMN entity_name varchar(100);
ALTER TABLE audit_log ADD COLUMN record_id text;
ALTER TABLE audit_log ADD COLUMN before_data jsonb;
ALTER TABLE audit_log ADD COLUMN after_data jsonb;
ALTER TABLE audit_log ADD COLUMN request_id text;
CREATE INDEX audit_record ON audit_log (entity_name, record_id, id DESC);

-- ข้อมูลอ้างอิงเริ่มต้นตามขอบเขต 4.1
INSERT INTO equipment_types (type_code, type_name, category) VALUES
('SERVER', 'Server', 'IT_NETWORK'), ('SWITCH', 'Switch', 'IT_NETWORK'), ('ROUTER', 'Router', 'IT_NETWORK'),
('FIREWALL', 'Firewall', 'IT_NETWORK'), ('STORAGE', 'Storage', 'IT_NETWORK'), ('ENDPOINT', 'Endpoint / PC', 'IT_NETWORK'),
('CCTV', 'กล้อง CCTV', 'SECURITY'), ('NVR', 'NVR / DVR', 'SECURITY'), ('ACCESS_CONTROL', 'Access Control', 'SECURITY'),
('ALARM', 'Alarm', 'SECURITY'),
('UPS', 'UPS', 'POWER'), ('GENERATOR', 'Generator', 'POWER'), ('PDU', 'PDU', 'POWER'), ('ELEC_PANEL', 'ตู้ไฟฟ้า', 'POWER'),
('HVAC', 'HVAC / แอร์', 'FACILITY'), ('LIFT', 'ลิฟต์', 'FACILITY'), ('FIRE_ALARM', 'Fire Alarm', 'FACILITY'),
('BMS', 'Building Control', 'FACILITY'),
('SENSOR', 'IoT Sensor', 'IOT'), ('GATEWAY', 'IoT Gateway', 'IOT');
