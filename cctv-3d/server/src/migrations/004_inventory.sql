-- Inventory: คลังอะไหล่/อุปกรณ์ และเอกสาร เบิก / ยืม / คืน (BRD Phase 3 — Inventory, BR-010)

CREATE TABLE inventory_items (
  item_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_code     varchar(50)  NOT NULL,
  item_name     varchar(200) NOT NULL,
  category      varchar(20)  NOT NULL DEFAULT 'OTHER' CHECK (category IN ('CCTV', 'COMPUTER', 'NETWORK', 'POWER', 'ACCESSORY', 'OTHER')),
  brand         varchar(100) NOT NULL DEFAULT '',
  model         varchar(150) NOT NULL DEFAULT '',
  unit          varchar(30)  NOT NULL DEFAULT 'ชิ้น',
  stock_qty     int NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  min_qty       int NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  location_id   uuid REFERENCES locations(location_id),
  note          text NOT NULL DEFAULT '',
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX inventory_items_code_uq ON inventory_items (lower(item_code));

CREATE TABLE requisitions (
  req_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  req_no              varchar(40) NOT NULL UNIQUE,
  doc_type            varchar(10) NOT NULL CHECK (doc_type IN ('ISSUE', 'BORROW', 'RETURN')),
  status              varchar(12) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'COMPLETED', 'RETURNED', 'CANCELLED')),
  location_id         uuid REFERENCES locations(location_id),
  org_unit_id         uuid REFERENCES org_units(org_unit_id),
  requester_name      varchar(150) NOT NULL,
  requester_position  varchar(150) NOT NULL DEFAULT '',
  requester_phone     varchar(40)  NOT NULL DEFAULT '',
  purpose             text NOT NULL DEFAULT '',
  needed_date         date,
  due_date            date,
  row_version         int NOT NULL DEFAULT 1,
  created_by          int NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  approved_by         int REFERENCES users(id),
  approved_at         timestamptz,
  completed_by        int REFERENCES users(id),
  completed_at        timestamptz,
  returned_at         timestamptz
);
CREATE INDEX requisitions_status ON requisitions (status, created_at DESC);

CREATE TABLE requisition_lines (
  line_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  req_id      uuid NOT NULL REFERENCES requisitions(req_id) ON DELETE CASCADE,
  line_no     int  NOT NULL,
  item_id     uuid NOT NULL REFERENCES inventory_items(item_id),
  qty         int  NOT NULL CHECK (qty > 0 AND qty <= 100000),
  serial_no   varchar(200) NOT NULL DEFAULT '',
  stk_code    varchar(100) NOT NULL DEFAULT '',
  note        varchar(500) NOT NULL DEFAULT '',
  UNIQUE (req_id, line_no)
);

CREATE TABLE stock_movements (
  movement_id  bigserial PRIMARY KEY,
  item_id      uuid NOT NULL REFERENCES inventory_items(item_id),
  qty_change   int  NOT NULL CHECK (qty_change <> 0),
  balance      int  NOT NULL,
  reason       varchar(10) NOT NULL CHECK (reason IN ('RECEIVE', 'ISSUE', 'BORROW', 'RETURN', 'ADJUST')),
  req_id       uuid REFERENCES requisitions(req_id),
  note         text NOT NULL DEFAULT '',
  created_by   int REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_item ON stock_movements (item_id, movement_id DESC);
