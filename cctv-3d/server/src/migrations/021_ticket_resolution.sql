-- แบบฟอร์มแก้ปัญหาและ Flow การแก้ไขของใบแจ้งปัญหาเครื่อง
-- รูปแบบการแก้: แก้ได้ทันที · Call นัด (นัดช่างเข้าดำเนินการ) · Call วางเครื่อง Spare · Call นัดวางเครื่อง Spare
-- เวลาแต่ละขั้นใช้คำนวณระยะเวลา (รับแจ้ง→แจ้งผู้รับผิดชอบ→เริ่มแก้→แก้เสร็จ, ช่วงนัดหมาย, ช่วงวาง Spare)
ALTER TABLE service_tickets
  ADD COLUMN IF NOT EXISTS resolve_mode varchar(20) NOT NULL DEFAULT 'DIRECT'
    CHECK (resolve_mode IN ('DIRECT', 'APPOINTMENT', 'SPARE', 'APPOINTMENT_SPARE')),
  ADD COLUMN IF NOT EXISTS resolver_org varchar(200) NOT NULL DEFAULT '',     -- หน่วยงาน/บริษัทผู้แก้ปัญหา
  ADD COLUMN IF NOT EXISTS resolver_name varchar(150) NOT NULL DEFAULT '',    -- ช่าง/ผู้แก้ปัญหา
  ADD COLUMN IF NOT EXISTS resolver_phone varchar(40) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS vendor_notified_at timestamptz,                    -- แจ้งผู้รับผิดชอบ
  ADD COLUMN IF NOT EXISTS work_started_at timestamptz,                       -- เริ่มแก้ปัญหา
  ADD COLUMN IF NOT EXISTS appt_start_at timestamptz,                         -- นัดเข้าดำเนินการ (เริ่ม)
  ADD COLUMN IF NOT EXISTS appt_done_at timestamptz,                          -- นัดเข้าดำเนินการ (เสร็จ)
  ADD COLUMN IF NOT EXISTS spare_equipment_id uuid REFERENCES equipment(equipment_id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS spare_tag_text varchar(60) NOT NULL DEFAULT '',    -- เลขเครื่อง Spare ที่วางให้ใช้ชั่วคราว
  ADD COLUMN IF NOT EXISTS spare_placed_at timestamptz,                       -- วางเครื่อง Spare
  ADD COLUMN IF NOT EXISTS device_returned_at timestamptz,                    -- นำเครื่องที่ส่งซ่อมคืน / เก็บ Spare กลับ
  ADD COLUMN IF NOT EXISTS permanent_approved_at timestamptz,                 -- อนุมัติเปลี่ยนทดแทนถาวร
  ADD COLUMN IF NOT EXISTS permanent_doc_no varchar(60) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS fixed_at timestamptz,                              -- แก้ปัญหาเสร็จ
  ADD COLUMN IF NOT EXISTS cause text NOT NULL DEFAULT '',                    -- สาเหตุ
  ADD COLUMN IF NOT EXISTS remark text NOT NULL DEFAULT '',                   -- หมายเหตุ (ภายใน)
  ADD COLUMN IF NOT EXISTS remote_tool varchar(40) NOT NULL DEFAULT '',       -- โปรแกรมรีโมทที่ใช้
  ADD COLUMN IF NOT EXISTS has_service_sheet boolean NOT NULL DEFAULT false,  -- มีใบ Service
  ADD COLUMN IF NOT EXISTS callback_hours int CHECK (callback_hours BETWEEN 1 AND 720),  -- นัดแจ้งกลับผู้แจ้งภายใน N ชั่วโมง
  ADD COLUMN IF NOT EXISTS same_as_ticket_id uuid REFERENCES service_tickets(ticket_id) ON DELETE SET NULL,  -- ปัญหาเดียวกับใบ
  ADD COLUMN IF NOT EXISTS user_confirmed_at timestamptz,                     -- ติดต่อผู้แจ้งยืนยันผลแล้ว
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,                           -- อนุมัติปิดงาน
  ADD COLUMN IF NOT EXISTS approved_by int REFERENCES users(id);
