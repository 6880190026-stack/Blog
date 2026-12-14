// Inventory: คลังอุปกรณ์/อะไหล่ และเอกสาร เบิก / ยืม / คืน พร้อมออกแบบฟอร์ม Word
// เส้นทางอยู่ใต้ /api/v1/inventory (ใช้รูปแบบตอบกลับ {data, meta} และ error handler ของ API v1)
import express from 'express';
import { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, BorderStyle, VerticalAlign, PageOrientation } from 'docx';
import { q, tx } from './db.js';
import { hasPerm, requirePerm } from './auth.js';

export const CATEGORIES = ['CCTV', 'COMPUTER', 'NETWORK', 'POWER', 'ACCESSORY', 'OTHER'];
export const DOC_TYPES = { ISSUE: 'เบิก', BORROW: 'ยืม', RETURN: 'คืน' };
const TYPE_CODE = { ISSUE: 'REQ', BORROW: 'BRW', RETURN: 'RTN' };
export const STATUS_TH = { DRAFT: 'ร่าง', SUBMITTED: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว', COMPLETED: 'จ่าย/รับแล้ว', RETURNED: 'คืนครบแล้ว', CANCELLED: 'ยกเลิก' };
/** การกระทำที่ทำได้ในแต่ละสถานะ และสิทธิ์ที่ต้องมี */
const ACTIONS = {
  submit: { from: ['DRAFT'], to: 'SUBMITTED', perm: 'inventory.request' },
  approve: { from: ['SUBMITTED'], to: 'APPROVED', perm: 'inventory.manage' },
  complete: { from: ['APPROVED'], to: 'COMPLETED', perm: 'inventory.manage' },
  return: { from: ['COMPLETED'], to: 'RETURNED', perm: 'inventory.manage', only: 'BORROW' },
  cancel: { from: ['DRAFT', 'SUBMITTED', 'APPROVED'], to: 'CANCELLED', perm: 'inventory.request' },
};

const itemApi = (i) => ({
  itemId: i.item_id, itemCode: i.item_code, itemName: i.item_name, category: i.category, brand: i.brand, model: i.model, unit: i.unit,
  stockQty: i.stock_qty, minQty: i.min_qty, lowStock: i.stock_qty <= i.min_qty, locationId: i.location_id, locationName: i.location_name ?? undefined,
  note: i.note, isActive: i.is_active, onLoan: i.on_loan ?? undefined, updatedAt: i.updated_at,
});
const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ?? null);
const reqApi = (r, lines) => ({
  reqId: r.req_id, reqNo: r.req_no, docType: r.doc_type, status: r.status, locationId: r.location_id, locationName: r.location_name ?? null,
  orgUnitId: r.org_unit_id, orgUnitName: r.org_unit_name ?? null, requesterName: r.requester_name, requesterPosition: r.requester_position,
  requesterPhone: r.requester_phone, purpose: r.purpose, neededDate: day(r.needed_date), dueDate: day(r.due_date), version: r.row_version,
  createdBy: r.created_by_name ?? null, createdById: r.created_by, createdAt: r.created_at, approvedBy: r.approved_by_name ?? null,
  approvedAt: r.approved_at, completedBy: r.completed_by_name ?? null, completedAt: r.completed_at, returnedAt: r.returned_at,
  itemCount: r.item_count ?? undefined, totalQty: r.total_qty ?? undefined,
  lines: lines?.map((l) => ({ lineId: l.line_id, lineNo: l.line_no, itemId: l.item_id, itemCode: l.item_code, itemName: l.item_name, brand: l.brand,
    model: l.model, unit: l.unit, qty: l.qty, serialNo: l.serial_no, stkCode: l.stk_code, note: l.note, stockQty: l.stock_qty })),
});

const REQ_SELECT = `SELECT r.*, l.location_name, o.org_unit_name, cu.username AS created_by_name, au.username AS approved_by_name,
    pu.username AS completed_by_name FROM requisitions r LEFT JOIN locations l ON l.location_id=r.location_id
    LEFT JOIN org_units o ON o.org_unit_id=r.org_unit_id LEFT JOIN users cu ON cu.id=r.created_by LEFT JOIN users au ON au.id=r.approved_by
    LEFT JOIN users pu ON pu.id=r.completed_by`;

/** เลขที่เอกสาร <รหัสไซต์>-REQ|BRW|RTN-<ปี พ.ศ. 2 หลัก><เดือน>-<ลำดับ 3 หลัก> เช่น LCH-REQ-6912-001 */
async function nextReqNo(c, prefix, type, at = new Date()) {
  const bkk = new Date(at.getTime() + 7 * 3600000);
  const yymm = `${String(bkk.getUTCFullYear() + 543).slice(-2)}${String(bkk.getUTCMonth() + 1).padStart(2, '0')}`;
  const head = `${prefix}-${TYPE_CODE[type]}-${yymm}-`;
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [head]);
  const last = (await c.query('SELECT req_no FROM requisitions WHERE req_no LIKE $1 ORDER BY req_no DESC LIMIT 1', [`${head}%`])).rows[0];
  const n = last ? Number(last.req_no.slice(head.length)) + 1 : 1;
  return `${head}${String(n).padStart(3, '0')}`;
}
/** รหัสนำหน้าเอกสาร = รหัสสถานที่ระดับบนสุดของสถานที่ที่เลือก (ส่วนแรกก่อนขีด) */
async function prefixFor(c, locationId) {
  if (!locationId) return 'HQ';
  const r = (await c.query(`WITH RECURSIVE up AS (SELECT location_id, location_code, parent_location_id, 0 AS d FROM locations WHERE location_id=$1
      UNION ALL SELECT l.location_id, l.location_code, l.parent_location_id, up.d+1 FROM locations l JOIN up ON l.location_id=up.parent_location_id WHERE up.d < 20)
    SELECT location_code FROM up ORDER BY d DESC LIMIT 1`, [locationId])).rows[0];
  const code = String(r?.location_code || 'HQ').split(/[-_.\s/]/)[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.slice(0, 10) || 'HQ';
}

export function createInventoryRouter(h) {
  const { ok, ApiError, bad, notFound, conflict, str, oneOf, dateField, uuidField, uuidParam, throwIf, audit, inScope, s } = h;
  const r = express.Router();
  const read = requirePerm('equipment.read');

  // ---------------------------------------------------------------- คลังอุปกรณ์
  r.get('/items', read, async (req, res) => {
    const params = [];
    const where = ['true'];
    if (req.query.activeOnly === 'true') where.push('i.is_active');
    if (s(req.query.category)) { params.push(s(req.query.category).toUpperCase()); where.push(`i.category=$${params.length}`); }
    if (s(req.query.q)) {
      params.push(`%${s(req.query.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      where.push(`(i.item_code ILIKE $${params.length} OR i.item_name ILIKE $${params.length} OR i.brand ILIKE $${params.length} OR i.model ILIKE $${params.length})`);
    }
    if (req.query.lowStock === 'true') where.push('i.stock_qty <= i.min_qty');
    const rows = (await q(`SELECT i.*, l.location_name,
        coalesce((SELECT sum(-m.qty_change) FROM stock_movements m WHERE m.item_id=i.item_id AND m.reason IN ('BORROW')), 0)
        - coalesce((SELECT sum(rl.qty) FROM requisition_lines rl JOIN requisitions rq USING (req_id)
            WHERE rl.item_id=i.item_id AND rq.doc_type='BORROW' AND rq.status='RETURNED'), 0) AS on_loan
      FROM inventory_items i LEFT JOIN locations l ON l.location_id=i.location_id WHERE ${where.join(' AND ')}
      ORDER BY i.category, i.item_name LIMIT 2000`, params)).rows;
    ok(req, res, rows.map((x) => itemApi({ ...x, on_loan: Number(x.on_loan) })));
  });

  function readItem(b, errors, partial) {
    const o = {};
    const has = (k) => !partial || k in b;
    if (has('itemCode')) o.item_code = str(errors, 'itemCode', b.itemCode, { required: true, max: 50, pattern: /^[\p{L}\p{N}][\p{L}\p{N}._/-]*$/u, label: 'รหัสอุปกรณ์' });
    if (has('itemName')) o.item_name = str(errors, 'itemName', b.itemName, { required: true, max: 200, label: 'ชื่ออุปกรณ์' });
    if (has('category')) o.category = oneOf(errors, 'category', b.category, CATEGORIES, { def: 'OTHER' });
    if (has('brand')) o.brand = str(errors, 'brand', b.brand, { max: 100 }) || '';
    if (has('model')) o.model = str(errors, 'model', b.model, { max: 150 }) || '';
    if (has('unit')) o.unit = str(errors, 'unit', b.unit, { max: 30 }) || 'ชิ้น';
    if (has('minQty')) {
      o.min_qty = b.minQty === '' || b.minQty === undefined || b.minQty === null ? 0 : Number(b.minQty);
      if (!Number.isInteger(o.min_qty) || o.min_qty < 0) errors.push({ field: 'minQty', message: 'จำนวนขั้นต่ำต้องเป็นจำนวนเต็มไม่ติดลบ' });
    }
    if (has('locationId')) o.location_id = uuidField(errors, 'locationId', b.locationId);
    if (has('note')) o.note = s(b.note).slice(0, 1000);
    if (has('isActive')) o.is_active = b.isActive !== false;
    return o;
  }

  r.post('/items', requirePerm('inventory.manage'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const o = readItem(b, errors, false);
    const initial = b.stockQty === undefined || b.stockQty === '' ? 0 : Number(b.stockQty);
    if (!Number.isInteger(initial) || initial < 0) errors.push({ field: 'stockQty', message: 'จำนวนเริ่มต้นต้องเป็นจำนวนเต็มไม่ติดลบ' });
    throwIf(errors);
    const row = await tx(async (c) => {
      if ((await c.query('SELECT 1 FROM inventory_items WHERE lower(item_code)=lower($1)', [o.item_code])).rowCount) {
        throw conflict('ITEM_CODE_DUPLICATE', `รหัสอุปกรณ์ ${o.item_code} มีอยู่แล้ว`);
      }
      const x = (await c.query(`INSERT INTO inventory_items (item_code, item_name, category, brand, model, unit, stock_qty, min_qty, location_id, note, is_active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [o.item_code, o.item_name, o.category, o.brand, o.model, o.unit, initial, o.min_qty, o.location_id, o.note || '', o.is_active])).rows[0];
      if (initial) {
        await c.query(`INSERT INTO stock_movements (item_id, qty_change, balance, reason, note, created_by) VALUES ($1,$2,$2,'RECEIVE','ยอดยกมา',$3)`,
          [x.item_id, initial, req.user.id]);
      }
      await audit(c, req, { action: 'CREATE', entity: 'InventoryItem', recordId: x.item_id, target: x.item_code, after: itemApi(x) });
      return x;
    });
    ok(req, res, itemApi(row), 201);
  });

  r.patch('/items/:id', requirePerm('inventory.manage'), async (req, res) => {
    const id = uuidParam(req.params.id, 'อุปกรณ์');
    const errors = [];
    const o = readItem(req.body || {}, errors, true);
    if ('stockQty' in (req.body || {})) errors.push({ field: 'stockQty', message: 'ปรับยอดคงคลังผ่านการรับเข้า / ปรับยอด เพื่อเก็บประวัติ' });
    throwIf(errors);
    const row = await tx(async (c) => {
      const cur = (await c.query('SELECT * FROM inventory_items WHERE item_id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw notFound('อุปกรณ์');
      if (o.item_code && (await c.query('SELECT 1 FROM inventory_items WHERE lower(item_code)=lower($1) AND item_id<>$2', [o.item_code, id])).rowCount) {
        throw conflict('ITEM_CODE_DUPLICATE', `รหัสอุปกรณ์ ${o.item_code} มีอยู่แล้ว`);
      }
      const keys = Object.keys(o).filter((k) => String(cur[k] ?? '') !== String(o[k] ?? ''));
      if (!keys.length) return cur;
      const x = (await c.query(`UPDATE inventory_items SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(',')}, updated_at=now() WHERE item_id=$1 RETURNING *`,
        [id, ...keys.map((k) => o[k])])).rows[0];
      await audit(c, req, { action: 'UPDATE', entity: 'InventoryItem', recordId: id, target: x.item_code,
        before: Object.fromEntries(keys.map((k) => [k, cur[k]])), after: Object.fromEntries(keys.map((k) => [k, x[k]])) });
      return x;
    });
    ok(req, res, itemApi(row));
  });

  // รับเข้า (+) หรือปรับยอดให้ตรงของจริง (ตั้งยอดใหม่)
  async function moveStock(req, res, mode) {
    const id = uuidParam(req.params.id, 'อุปกรณ์');
    const b = req.body || {};
    const n = Number(b.qty);
    if (!Number.isInteger(n) || (mode === 'receive' ? n <= 0 : n < 0) || n > 1000000) {
      throw bad('VALIDATION_ERROR', mode === 'receive' ? 'จำนวนรับเข้าต้องเป็นจำนวนเต็มมากกว่า 0' : 'ยอดที่นับได้ต้องเป็นจำนวนเต็มไม่ติดลบ');
    }
    const note = s(b.note).slice(0, 500);
    if (mode === 'adjust' && !note) throw bad('VALIDATION_ERROR', 'ปรับยอดต้องระบุเหตุผล');
    const row = await tx(async (c) => {
      const cur = (await c.query('SELECT * FROM inventory_items WHERE item_id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw notFound('อุปกรณ์');
      const change = mode === 'receive' ? n : n - cur.stock_qty;
      if (!change) throw bad('NO_CHANGE', 'ยอดเท่าเดิม');
      const x = (await c.query('UPDATE inventory_items SET stock_qty=stock_qty+$2, updated_at=now() WHERE item_id=$1 RETURNING *', [id, change])).rows[0];
      await c.query('INSERT INTO stock_movements (item_id, qty_change, balance, reason, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, change, x.stock_qty, mode === 'receive' ? 'RECEIVE' : 'ADJUST', note, req.user.id]);
      await audit(c, req, { action: mode === 'receive' ? 'RECEIVE' : 'ADJUST', entity: 'InventoryItem', recordId: id, target: x.item_code,
        before: { stock_qty: cur.stock_qty }, after: { stock_qty: x.stock_qty }, detail: { note } });
      return x;
    });
    ok(req, res, itemApi(row));
  }
  r.post('/items/:id/receive', requirePerm('inventory.manage'), (req, res) => moveStock(req, res, 'receive'));
  r.post('/items/:id/adjust', requirePerm('inventory.manage'), (req, res) => moveStock(req, res, 'adjust'));

  r.get('/items/:id/movements', read, async (req, res) => {
    const id = uuidParam(req.params.id, 'อุปกรณ์');
    const rows = (await q(`SELECT m.*, u.username, rq.req_no FROM stock_movements m LEFT JOIN users u ON u.id=m.created_by
      LEFT JOIN requisitions rq ON rq.req_id=m.req_id WHERE m.item_id=$1 ORDER BY m.movement_id DESC LIMIT 300`, [id])).rows;
    ok(req, res, rows.map((m) => ({ movementId: String(m.movement_id), qtyChange: m.qty_change, balance: m.balance, reason: m.reason,
      reqId: m.req_id, reqNo: m.req_no, note: m.note, by: m.username, at: m.created_at })));
  });

  // ---------------------------------------------------------------- เอกสาร เบิก / ยืม / คืน
  async function loadReq(c, req, id, { lock = false } = {}) {
    const rid = uuidParam(id, 'เอกสาร');
    if (lock) await c.query('SELECT 1 FROM requisitions WHERE req_id=$1 FOR UPDATE', [rid]);
    const row = (await c.query(`${REQ_SELECT} WHERE r.req_id=$1`, [rid])).rows[0];
    if (!row) throw notFound('เอกสาร');
    // ผู้ใช้จำกัดจังหวัดเห็นเฉพาะเอกสารของสถานที่ในจังหวัดตน หรือที่ตนสร้าง
    if (req.user.province_ids && row.created_by !== req.user.id) {
      const p = row.location_id ? (await c.query('SELECT province_id FROM locations WHERE location_id=$1', [row.location_id])).rows[0]?.province_id : null;
      if (!inScope(req.user, p)) throw notFound('เอกสาร');
    }
    const lines = (await c.query(`SELECT rl.*, i.item_code, i.item_name, i.brand, i.model, i.unit, i.stock_qty FROM requisition_lines rl
      JOIN inventory_items i USING (item_id) WHERE rl.req_id=$1 ORDER BY rl.line_no`, [rid])).rows;
    return { row, lines };
  }

  function readReq(b, errors) {
    const o = {
      doc_type: oneOf(errors, 'docType', b.docType, Object.keys(DOC_TYPES), { def: 'ISSUE' }),
      location_id: uuidField(errors, 'locationId', b.locationId),
      org_unit_id: uuidField(errors, 'orgUnitId', b.orgUnitId),
      requester_name: str(errors, 'requesterName', b.requesterName, { required: true, max: 150, label: 'ชื่อผู้เบิก' }),
      requester_position: str(errors, 'requesterPosition', b.requesterPosition, { max: 150 }) || '',
      requester_phone: str(errors, 'requesterPhone', b.requesterPhone, { max: 40, pattern: /^[0-9+\-\s()]*$/, label: 'เบอร์โทร' }) || '',
      purpose: s(b.purpose).slice(0, 2000),
      needed_date: dateField(errors, 'neededDate', b.neededDate),
      due_date: dateField(errors, 'dueDate', b.dueDate),
    };
    if (o.doc_type === 'BORROW' && !o.due_date) errors.push({ field: 'dueDate', message: 'การยืมต้องระบุวันกำหนดคืน' });
    const lines = Array.isArray(b.lines) ? b.lines : [];
    if (!lines.length) errors.push({ field: 'lines', message: 'ต้องมีรายการอุปกรณ์อย่างน้อย 1 รายการ' });
    if (lines.length > 200) errors.push({ field: 'lines', message: 'รายการต้องไม่เกิน 200 บรรทัด' });
    o.lines = lines.slice(0, 200).map((l, i) => {
      const qty = Number(l?.qty);
      if (!Number.isInteger(qty) || qty <= 0 || qty > 100000) errors.push({ field: `lines[${i}].qty`, message: `บรรทัด ${i + 1}: จำนวนต้องเป็นจำนวนเต็มมากกว่า 0` });
      return { item_id: uuidField(errors, `lines[${i}].itemId`, l?.itemId, { required: true }), qty,
        serial_no: s(l?.serialNo).slice(0, 200), stk_code: s(l?.stkCode).slice(0, 100), note: s(l?.note).slice(0, 500) };
    });
    return o;
  }
  async function checkReqRefs(c, req, o, errors) {
    if (o.location_id) {
      const l = (await c.query('SELECT province_id FROM locations WHERE location_id=$1', [o.location_id])).rows[0];
      if (!l || !inScope(req.user, l.province_id)) errors.push({ field: 'locationId', message: 'ไม่พบสถานที่ หรือไม่มีสิทธิ์' });
    }
    if (o.org_unit_id && !(await c.query('SELECT 1 FROM org_units WHERE org_unit_id=$1', [o.org_unit_id])).rowCount) errors.push({ field: 'orgUnitId', message: 'ไม่พบหน่วยงาน' });
    const ids = [...new Set(o.lines.map((l) => l.item_id).filter(Boolean))];
    const found = new Set((await c.query('SELECT item_id FROM inventory_items WHERE item_id = ANY($1::uuid[]) AND is_active', [ids])).rows.map((x) => x.item_id));
    o.lines.forEach((l, i) => { if (l.item_id && !found.has(l.item_id)) errors.push({ field: `lines[${i}].itemId`, message: `บรรทัด ${i + 1}: ไม่พบอุปกรณ์หรือถูกปิดใช้งาน` }); });
  }
  async function writeLines(c, reqId, lines) {
    await c.query('DELETE FROM requisition_lines WHERE req_id=$1', [reqId]);
    let n = 0;
    for (const l of lines) {
      await c.query('INSERT INTO requisition_lines (req_id, line_no, item_id, qty, serial_no, stk_code, note) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [reqId, ++n, l.item_id, l.qty, l.serial_no, l.stk_code, l.note]);
    }
  }

  r.get('/requisitions', read, async (req, res) => {
    const params = [];
    const where = ['true'];
    const p = (v) => { params.push(v); return `$${params.length}`; };
    if (req.user.province_ids) {
      where.push(`(r.created_by=${p(req.user.id)} OR l.province_id = ANY(${p(req.user.province_ids)}::int[]))`);
    }
    if (s(req.query.status)) where.push(`r.status = ANY(${p(s(req.query.status).toUpperCase().split(','))}::varchar[])`);
    if (s(req.query.docType)) where.push(`r.doc_type=${p(s(req.query.docType).toUpperCase())}`);
    if (req.query.mine === 'true') where.push(`r.created_by=${p(req.user.id)}`);
    if (s(req.query.q)) {
      const like = p(`%${s(req.query.q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
      where.push(`(r.req_no ILIKE ${like} OR r.requester_name ILIKE ${like} OR r.purpose ILIKE ${like})`);
    }
    if (req.query.overdue === 'true') where.push("r.doc_type='BORROW' AND r.status='COMPLETED' AND r.due_date < current_date");
    const rows = (await q(`${REQ_SELECT.replace('SELECT r.*,', `SELECT r.*, (SELECT count(*)::int FROM requisition_lines x WHERE x.req_id=r.req_id) AS item_count,
        (SELECT coalesce(sum(qty),0)::int FROM requisition_lines x WHERE x.req_id=r.req_id) AS total_qty,`)}
      WHERE ${where.join(' AND ')} ORDER BY r.created_at DESC LIMIT 500`, params)).rows;
    ok(req, res, rows.map((x) => reqApi(x)));
  });

  r.post('/requisitions', requirePerm('inventory.request'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const o = readReq(b, errors);
    throwIf(errors);
    const out = await tx(async (c) => {
      await checkReqRefs(c, req, o, errors);
      throwIf(errors);
      const reqNo = await nextReqNo(c, await prefixFor(c, o.location_id), o.doc_type);
      const status = b.submit ? 'SUBMITTED' : 'DRAFT';
      const x = (await c.query(`INSERT INTO requisitions (req_no, doc_type, status, location_id, org_unit_id, requester_name, requester_position,
          requester_phone, purpose, needed_date, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING req_id`,
      [reqNo, o.doc_type, status, o.location_id, o.org_unit_id, o.requester_name, o.requester_position, o.requester_phone, o.purpose,
        o.needed_date, o.due_date, req.user.id])).rows[0];
      await writeLines(c, x.req_id, o.lines);
      await audit(c, req, { action: 'CREATE', entity: 'Requisition', recordId: x.req_id, target: reqNo,
        after: { doc_type: o.doc_type, status, lines: o.lines.length } });
      return loadReq(c, req, x.req_id);
    });
    ok(req, res, reqApi(out.row, out.lines), 201);
  });

  r.get('/requisitions/:id', read, async (req, res) => {
    const { row, lines } = await loadReq({ query: q }, req, req.params.id);
    ok(req, res, { ...reqApi(row, lines), allowedActions: allowed(req, row) });
  });

  function allowed(req, row) {
    return Object.entries(ACTIONS).filter(([, a]) => a.from.includes(row.status) && (!a.only || a.only === row.doc_type)
      && hasPerm(req.user, a.perm) && (a.perm !== 'inventory.request' || row.created_by === req.user.id || hasPerm(req.user, 'inventory.manage')))
      .map(([k]) => k);
  }

  r.patch('/requisitions/:id', requirePerm('inventory.request'), async (req, res) => {
    const b = req.body || {};
    const errors = [];
    const o = readReq(b, errors);
    if (!Number.isInteger(b.version)) errors.push({ field: 'version', message: 'ต้องส่ง version ล่าสุด' });
    throwIf(errors);
    const out = await tx(async (c) => {
      const { row } = await loadReq(c, req, req.params.id, { lock: true });
      if (!['DRAFT', 'SUBMITTED'].includes(row.status)) throw conflict('NOT_EDITABLE', `เอกสารสถานะ ${STATUS_TH[row.status]} แก้ไขไม่ได้`);
      if (row.created_by !== req.user.id && !hasPerm(req.user, 'inventory.manage')) throw new ApiError(403, 'FORBIDDEN', 'แก้ได้เฉพาะผู้สร้างเอกสาร');
      if (row.row_version !== b.version) throw conflict('VERSION_CONFLICT', 'เอกสารถูกแก้ไขไปแล้ว กรุณาโหลดใหม่');
      if (o.doc_type !== row.doc_type) throw bad('VALIDATION_ERROR', 'เปลี่ยนประเภทเอกสารไม่ได้ ให้ยกเลิกแล้วสร้างใหม่');
      await checkReqRefs(c, req, o, errors);
      throwIf(errors);
      await c.query(`UPDATE requisitions SET location_id=$2, org_unit_id=$3, requester_name=$4, requester_position=$5, requester_phone=$6,
          purpose=$7, needed_date=$8, due_date=$9, row_version=row_version+1, updated_at=now() WHERE req_id=$1`,
      [row.req_id, o.location_id, o.org_unit_id, o.requester_name, o.requester_position, o.requester_phone, o.purpose, o.needed_date, o.due_date]);
      await writeLines(c, row.req_id, o.lines);
      await audit(c, req, { action: 'UPDATE', entity: 'Requisition', recordId: row.req_id, target: row.req_no, after: { lines: o.lines.length } });
      return loadReq(c, req, row.req_id);
    });
    ok(req, res, reqApi(out.row, out.lines));
  });

  r.post('/requisitions/:id/actions/:action', requirePerm('equipment.read'), async (req, res) => {
    const a = ACTIONS[req.params.action];
    if (!a) throw notFound('คำสั่ง');
    const note = s(req.body?.note).slice(0, 500);
    const out = await tx(async (c) => {
      const { row, lines } = await loadReq(c, req, req.params.id, { lock: true });
      if (!allowed(req, row).includes(req.params.action)) {
        if (!hasPerm(req.user, a.perm)) throw new ApiError(403, 'FORBIDDEN', 'สิทธิ์ไม่พอสำหรับคำสั่งนี้');
        throw conflict('INVALID_TRANSITION', `เอกสารสถานะ ${STATUS_TH[row.status]} ทำคำสั่งนี้ไม่ได้`);
      }
      if (Number.isInteger(req.body?.version) && req.body.version !== row.row_version) throw conflict('VERSION_CONFLICT', 'เอกสารถูกแก้ไขไปแล้ว กรุณาโหลดใหม่');
      // ตัด/คืนสต็อก: เบิก/ยืม ตัดเมื่อจ่ายของ, คืน (เอกสารคืน) เพิ่มเมื่อรับของ, ยืมที่คืนครบ เพิ่มกลับ
      let sign = 0, reason = null;
      if (req.params.action === 'complete') { sign = row.doc_type === 'RETURN' ? 1 : -1; reason = row.doc_type; }
      if (req.params.action === 'return') { sign = 1; reason = 'RETURN'; }
      if (sign) {
        const short = [];
        for (const l of lines) {
          const it = (await c.query('SELECT stock_qty, item_code FROM inventory_items WHERE item_id=$1 FOR UPDATE', [l.item_id])).rows[0];
          if (sign < 0 && it.stock_qty < l.qty) short.push({ itemId: l.item_id, itemCode: it.item_code, stock: it.stock_qty, need: l.qty, message: `${it.item_code} คงเหลือ ${it.stock_qty} ไม่พอจ่าย ${l.qty}` });
        }
        if (short.length) throw conflict('INSUFFICIENT_STOCK', 'สต็อกไม่พอจ่าย', short);
        for (const l of lines) {
          const x = (await c.query('UPDATE inventory_items SET stock_qty=stock_qty+$2, updated_at=now() WHERE item_id=$1 RETURNING stock_qty', [l.item_id, sign * l.qty])).rows[0];
          await c.query('INSERT INTO stock_movements (item_id, qty_change, balance, reason, req_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [l.item_id, sign * l.qty, x.stock_qty, reason, row.req_id, `${row.req_no}${note ? ` · ${note}` : ''}`, req.user.id]);
        }
      }
      const extra = { approve: ', approved_by=$3, approved_at=now()', complete: ', completed_by=$3, completed_at=now()', return: ', returned_at=now()' }[req.params.action] || '';
      await c.query(`UPDATE requisitions SET status=$2, row_version=row_version+1, updated_at=now()${extra} WHERE req_id=$1`,
        extra.includes('$3') ? [row.req_id, a.to, req.user.id] : [row.req_id, a.to]);
      await audit(c, req, { action: 'STATUS_CHANGE', entity: 'Requisition', recordId: row.req_id, target: row.req_no,
        before: { status: row.status }, after: { status: a.to }, detail: { reason: note } });
      return loadReq(c, req, row.req_id);
    });
    ok(req, res, { ...reqApi(out.row, out.lines), allowedActions: allowed(req, out.row) });
  });

  // แบบฟอร์ม Word "รายการเบิก / ยืม / คืน อุปกรณ์คอมพิวเตอร์" (A4 แนวนอน ฟอนต์ TH Sarabun New)
  r.get('/requisitions/:id/docx', read, async (req, res) => {
    const { row, lines } = await loadReq({ query: q }, req, req.params.id);
    const buf = await requisitionDocx(row, lines);
    await audit({ query: q }, req, { action: 'EXPORT', entity: 'Requisition', recordId: row.req_id, target: `${row.req_no}.docx` });
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${row.req_no}.docx"`,
    }).send(buf);
  });

  r.get('/summary', read, async (req, res) => {
    const k = (await q(`SELECT
        (SELECT count(*)::int FROM inventory_items WHERE is_active) AS items,
        (SELECT count(*)::int FROM inventory_items WHERE is_active AND stock_qty <= min_qty) AS low_stock,
        (SELECT count(*)::int FROM requisitions WHERE status='SUBMITTED') AS pending,
        (SELECT count(*)::int FROM requisitions WHERE status='APPROVED') AS to_issue,
        (SELECT count(*)::int FROM requisitions WHERE doc_type='BORROW' AND status='COMPLETED') AS on_loan,
        (SELECT count(*)::int FROM requisitions WHERE doc_type='BORROW' AND status='COMPLETED' AND due_date < current_date) AS overdue`)).rows[0];
    ok(req, res, { items: k.items, lowStock: k.low_stock, pendingApproval: k.pending, toIssue: k.to_issue, onLoan: k.on_loan, overdue: k.overdue });
  });

  return r;
}

// ------------------------------------------------------------------ Word
const FONT = 'TH Sarabun New';
const thDate = (d) => (d ? new Date(d).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'long', year: 'numeric' }) : '........................');
const run = (text, o = {}) => new TextRun({ text: String(text ?? ''), font: FONT, size: o.size || 28, bold: o.bold });
const para = (text, o = {}) => new Paragraph({ alignment: o.align || AlignmentType.LEFT, spacing: { after: o.after ?? 40 },
  children: Array.isArray(text) ? text : [run(text, o)] });
const border = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
const cell = (text, w, o = {}) => new TableCell({
  width: { size: w, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
  borders: { top: border, bottom: border, left: border, right: border },
  children: [para(text, { align: o.align || AlignmentType.CENTER, bold: o.bold, size: o.size || 26, after: 0 })],
});

export async function requisitionDocx(row, lines) {
  const cols = [700, 2900, 1500, 1800, 2000, 1500, 900, 900, 2300];
  const head = ['ลำดับ', 'รายการอุปกรณ์', 'ยี่ห้อ', 'รุ่น / Model', 'SERIAL NO.', 'STK NO.', 'จำนวน', 'หน่วย', 'หมายเหตุ'];
  const minRows = Math.max(lines.length, 8);
  const body = [];
  for (let i = 0; i < minRows; i++) {
    const l = lines[i];
    body.push(new TableRow({ children: l
      ? [String(i + 1), l.item_name, l.brand, l.model, l.serial_no, l.stk_code, String(l.qty), l.unit, l.note].map((t, k) => cell(t, cols[k], { align: k === 1 || k === 8 ? AlignmentType.LEFT : AlignmentType.CENTER }))
      : cols.map((w) => cell('', w)) }));
  }
  const title = `รายการ${DOC_TYPES[row.doc_type]} อุปกรณ์คอมพิวเตอร์และอุปกรณ์เครือข่าย`;
  const sign = (label) => [para(`ลงชื่อ .............................. ${label}`, { align: AlignmentType.CENTER, after: 0 }),
    para('(........................................)', { align: AlignmentType.CENTER, after: 0 }),
    para('วันที่ ......../......../........', { align: AlignmentType.CENTER, after: 200 })];
  const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const signCell = (label) => new TableCell({ width: { size: 4833, type: WidthType.DXA },
    borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder }, children: sign(label) });
  const doc = new Document({
    creator: 'Enterprise Asset Platform', title: row.req_no,
    styles: { default: { document: { run: { font: FONT, size: 28 } } } },
    sections: [{
      properties: { page: { size: { orientation: PageOrientation.LANDSCAPE, width: 11906, height: 16838 }, margin: { top: 720, bottom: 720, left: 720, right: 720 } } },
      children: [
        para(title, { align: AlignmentType.CENTER, bold: true, size: 36, after: 60 }),
        para([run('เลขที่เอกสาร: ', { bold: true }), run(row.req_no), run('     วันที่: ', { bold: true }), run(thDate(row.created_at))], { align: AlignmentType.RIGHT }),
        para([run('ผู้ขอ: ', { bold: true }), run(row.requester_name), run('  ตำแหน่ง: ', { bold: true }), run(row.requester_position || '-'),
          run('  โทร: ', { bold: true }), run(row.requester_phone || '-')]),
        para([run('หน่วยงาน: ', { bold: true }), run(row.org_unit_name || '-'), run('  สถานที่ใช้งาน: ', { bold: true }), run(row.location_name || '-'),
          run('  ต้องการใช้วันที่: ', { bold: true }), run(row.needed_date ? thDate(row.needed_date) : '-'),
          ...(row.doc_type === 'BORROW' ? [run('  กำหนดคืน: ', { bold: true }), run(thDate(row.due_date))] : [])]),
        para([run('วัตถุประสงค์: ', { bold: true }), run(row.purpose || '-')], { after: 120 }),
        new Table({ width: { size: cols.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: cols,
          rows: [new TableRow({ tableHeader: true, children: head.map((t, k) => cell(t, cols[k], { bold: true })) }), ...body] }),
        para(`สถานะเอกสาร: ${STATUS_TH[row.status]}${row.approved_at ? ` · อนุมัติ ${thDate(row.approved_at)}` : ''}${row.completed_at ? ` · จ่าย/รับ ${thDate(row.completed_at)}` : ''}`, { size: 24, after: 300 }),
        new Table({ width: { size: 14500, type: WidthType.DXA }, columnWidths: [4833, 4833, 4834],
          rows: [new TableRow({ children: [signCell(`ผู้${DOC_TYPES[row.doc_type]}`), signCell('ผู้อนุมัติ'), signCell(row.doc_type === 'RETURN' ? 'ผู้รับคืน' : 'ผู้จ่าย')] })] }),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}
