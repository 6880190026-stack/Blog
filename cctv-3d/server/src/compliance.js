// ควบคุมและตรวจสอบ (ผลประเมินช่องว่าง Audit Log) — ผู้ใช้ส่วนกลางที่มีสิทธิ์ audit.read (Central Admin, Auditor)
//   GET  /compliance/integrity              ตรวจ hash chain + สถานะสำเนา log + การทบทวนล่าสุด        (AA-01, AA-05)
//   POST /compliance/archive-now            ส่งสำเนา log ที่ค้างทันที (Central Admin)
//   GET  /compliance/audit-export           ส่งออก Audit Log เป็น Excel สำหรับทบทวน (บันทึก EXPORT)
//   GET  /compliance/reviews?kind=log|access  ประวัติการทบทวน (แก้ไข/ลบไม่ได้)                    (AA-06, AA-07)
//   GET  /compliance/review-summary?kind=&from=&to=  สรุปอัตโนมัติก่อนยืนยัน
//   POST /compliance/reviews                 ยืนยันการทบทวน
//   GET  /compliance/access                  รายชื่อผู้ใช้ สิทธิ์ MFA และล็อกอินล่าสุด
//   GET  /compliance/access/export           ส่งออกรายชื่อผู้ใช้และสิทธิ์ (บันทึก EXPORT)
//   GET/POST/PATCH /compliance/actions       ทะเบียนติดตาม Finding                                     (AA-09)
import express from 'express';
import ExcelJS from 'exceljs';
import { q, tx } from './db.js';
import { config } from './config.js';
import { hasPerm } from './auth.js';
import { isCentralAdmin } from './changes.js';
import { verifyChain, archiveAuditLog, archiveStatus } from './audit-archive.js';
import { clearHealthCache } from './health.js';

export const LOG_REVIEW_DAYS = 31;
export const ACCESS_REVIEW_DAYS = 92;
export const INACTIVE_DAYS = 90;
const STATUSES = ['OPEN', 'IN_PROGRESS', 'PENDING_VALIDATION', 'CLOSED', 'DEFERRED'];
const TYPES = ['CORRECTIVE', 'PREVENTIVE', 'DETECTIVE', 'COMPENSATING'];
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const ROLE_TH = { admin: 'ผู้ดูแลระบบ', asset_manager: 'ผู้จัดการสินทรัพย์', operator: 'เจ้าหน้าที่', auditor: 'ผู้ตรวจสอบ', viewer: 'ผู้ดู' };
const SECURITY_ACTIONS = ['login_failed', 'mfa_failed', 'login_locked', 'mfa_recovery_used', 'mfa_enrolled', 'user_created', 'user_updated', 'user_disabled', 'password_changed'];
const OFF_HOURS = `(extract(hour FROM at AT TIME ZONE 'Asia/Bangkok') NOT BETWEEN 6 AND 21 OR extract(isodow FROM at AT TIME ZONE 'Asia/Bangkok') >= 6)`;

const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d || null);
const dateOnly = (v, name) => {
  if (v === undefined || v === null || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v))) throw Object.assign(new Error(`${name} ต้องเป็นวันที่ YYYY-MM-DD`), { status: 400, code: 'VALIDATION_ERROR' });
  return String(v);
};
const xlsxOut = async (res, wb, name) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  await wb.xlsx.write(res);
  res.end();
};
const sheet = (wb, name, cols) => {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
  return ws;
};
const thTime = (d) => (d ? new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }) : '');

/** รายชื่อผู้ใช้พร้อมข้อมูลทบทวนสิทธิ์ */
export async function accessList() {
  const rows = (await q(`SELECT u.id, u.username, u.display_name, u.role, u.province_ids, u.disabled, u.created_at, u.last_login_at,
      u.mfa_enabled_at, (SELECT string_agg(p.name, ', ' ORDER BY p.name) FROM provinces p WHERE p.id = ANY(u.province_ids)) AS provinces
    FROM users u ORDER BY u.disabled, u.role, u.username`)).rows;
  const cutoff = Date.now() - INACTIVE_DAYS * 86400000;
  return rows.map((u) => ({
    id: u.id, username: u.username, displayName: u.display_name, role: u.role, roleName: ROLE_TH[u.role] || u.role,
    scope: u.province_ids ? u.provinces || u.province_ids.join(', ') : 'ทุกจังหวัด (ส่วนกลาง)', central: !u.province_ids,
    disabled: u.disabled, createdAt: u.created_at, lastLoginAt: u.last_login_at, mfa: !!u.mfa_enabled_at,
    mfaRequired: config.mfaRoles.includes(u.role),
    inactive: !u.disabled && (u.last_login_at ? +u.last_login_at < cutoff : +u.created_at < cutoff),
  }));
}

async function reviewSummary(kind, from, to) {
  if (kind === 'access') {
    const list = await accessList();
    const active = list.filter((u) => !u.disabled);
    const byRole = {};
    active.forEach((u) => { byRole[u.roleName] = (byRole[u.roleName] || 0) + 1; });
    return {
      users: list.length, active: active.length, disabled: list.length - active.length, byRole,
      central: active.filter((u) => u.central).length,
      noMfa: active.filter((u) => u.mfaRequired && !u.mfa).map((u) => u.username),
      inactive: active.filter((u) => u.inactive).map((u) => u.username),
    };
  }
  const P = [from, to];
  const range = `at >= ($1::date::timestamp AT TIME ZONE 'Asia/Bangkok') AND at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')`;
  const r = (await q(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE action = 'login')::int AS logins,
      count(*) FILTER (WHERE action IN ('login_failed', 'mfa_failed'))::int AS failed,
      count(*) FILTER (WHERE action = 'login_locked')::int AS locked,
      count(*) FILTER (WHERE action IN ('user_created', 'user_updated', 'user_disabled', 'mfa_enrolled', 'mfa_recovery_used'))::int AS account_changes,
      count(*) FILTER (WHERE action IN ('EXPORT', 'register_exported', 'report'))::int AS exports,
      count(*) FILTER (WHERE action IN ('DELETE', 'site_deleted'))::int AS deletes,
      count(*) FILTER (WHERE action = 'login' AND ${OFF_HOURS})::int AS off_hours_logins,
      count(DISTINCT username) FILTER (WHERE action = 'login')::int AS users
    FROM audit_log WHERE ${range}`, P)).rows[0];
  const top = (await q(`SELECT action, count(*)::int AS n FROM audit_log WHERE ${range} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, P)).rows;
  const chain = await verifyChain({ limit: 5 });
  return { from, to, ...r, topActions: top, chainOk: chain.ok, chainTotal: chain.total };
}

export function createComplianceRouter({ ok, ApiError, audit }) {
  const r = express.Router();
  const err = (status, code, msg) => new ApiError(status, code, msg);
  // ผู้ใช้ส่วนกลางที่อ่าน Audit ได้ (Central Admin, Auditor ส่วนกลาง)
  r.use((req, _res, next) => next(req.user && hasPerm(req.user, 'audit.read') && !req.user.province_ids
    ? undefined : err(403, 'FORBIDDEN', 'หน้าควบคุมและตรวจสอบใช้ได้เฉพาะ Central Admin และ Auditor ส่วนกลาง')));
  const central = (req) => { if (!isCentralAdmin(req.user)) throw err(403, 'FORBIDDEN', 'ทำได้เฉพาะ Central Admin'); };
  const wrap = (fn) => async (req, res, next) => {
    try { await fn(req, res); } catch (e) { next(e.status && !(e instanceof ApiError) ? err(e.status, e.code || 'VALIDATION_ERROR', e.message) : e); }
  };

  // ------------------------------------------------------------ ความถูกต้องของ log + สำเนา
  r.get('/integrity', wrap(async (req, res) => {
    const [chain, archive, last] = await Promise.all([verifyChain(), archiveStatus(),
      q(`SELECT DISTINCT ON (kind) kind, reviewed_at, reviewed_username, period_from, period_to FROM reviews ORDER BY kind, reviewed_at DESC`)]);
    const lastReview = Object.fromEntries(last.rows.map((x) => [x.kind, { at: x.reviewed_at, by: x.reviewed_username, from: iso(x.period_from), to: iso(x.period_to) }]));
    ok(req, res, { chain, archive, lastReview, mfaRoles: config.mfaRoles, policy: { logReviewDays: LOG_REVIEW_DAYS, accessReviewDays: ACCESS_REVIEW_DAYS, inactiveDays: INACTIVE_DAYS } });
  }));
  r.post('/archive-now', wrap(async (req, res) => {
    central(req);
    const sent = await archiveAuditLog();
    await audit({ query: q }, req, { action: 'UPDATE', entity: 'AuditArchive', target: `ส่งสำเนา ${sent} แถว` });
    ok(req, res, { sent, archive: await archiveStatus() });
  }));

  // ------------------------------------------------------------ ส่งออก Audit Log
  r.get('/audit-export', wrap(async (req, res) => {
    const from = dateOnly(req.query.from, 'from'), to = dateOnly(req.query.to, 'to');
    const params = [], where = ['true'];
    const p = (v) => { params.push(v); return `$${params.length}`; };
    if (from) where.push(`at >= (${p(from)}::date::timestamp AT TIME ZONE 'Asia/Bangkok')`);
    if (to) where.push(`at < ((${p(to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')`);
    if (req.query.action) where.push(`action = ${p(String(req.query.action))}`);
    if (req.query.actor) where.push(`username = ${p(String(req.query.actor))}`);
    if (req.query.security === '1') where.push(`action = ANY(${p(SECURITY_ACTIONS)})`);
    const rows = (await q(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY chain_seq DESC LIMIT 50000`, params)).rows;
    await audit({ query: q }, req, { action: 'EXPORT', entity: 'AuditLog', target: `${rows.length} รายการ`, detail: { query: req.query } });
    const wb = new ExcelJS.Workbook();
    const ws = sheet(wb, 'Audit Log', [['ลำดับ (chain)', 12], ['เวลา', 20], ['ผู้กระทำ', 18], ['IP', 15], ['การกระทำ', 18], ['Entity', 16],
      ['รายการ', 34], ['ก่อน', 40], ['หลัง', 40], ['รายละเอียด', 40], ['Request ID', 20], ['Hash', 66]]);
    const js = (o) => (o && Object.keys(o).length ? JSON.stringify(o).slice(0, 32000) : '');
    rows.forEach((a) => ws.addRow([Number(a.chain_seq), thTime(a.at), a.username, a.ip, a.action, a.entity_name || '', a.target,
      js(a.before_data), js(a.after_data), js(a.detail), a.request_id || '', a.hash]));
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 12 } };
    await xlsxOut(res, wb, `audit-log-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }));

  // ------------------------------------------------------------ ทบทวน log / ทบทวนสิทธิ์
  const kindOf = (v) => { if (!['log', 'access'].includes(v)) throw err(400, 'VALIDATION_ERROR', 'kind ต้องเป็น log หรือ access'); return v; };
  r.get('/reviews', wrap(async (req, res) => {
    const kind = kindOf(String(req.query.kind || 'log'));
    const rows = (await q('SELECT * FROM reviews WHERE kind=$1 ORDER BY reviewed_at DESC LIMIT 100', [kind])).rows;
    ok(req, res, rows.map((x) => ({ id: String(x.id), kind: x.kind, from: iso(x.period_from), to: iso(x.period_to), summary: x.summary,
      findings: x.findings, note: x.note, reviewedBy: x.reviewed_username, reviewedAt: x.reviewed_at })));
  }));
  const defaultFrom = async () => {
    const last = (await q(`SELECT period_to FROM reviews WHERE kind='log' ORDER BY reviewed_at DESC LIMIT 1`)).rows[0];
    const t = today();
    if (!last) return new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const next = new Date(Date.parse(`${iso(last.period_to)}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    return next > t ? t : next;
  };
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  r.get('/review-summary', wrap(async (req, res) => {
    const kind = kindOf(String(req.query.kind || 'log'));
    const from = kind === 'log' ? dateOnly(req.query.from, 'from') || await defaultFrom() : null;
    const to = kind === 'log' ? dateOnly(req.query.to, 'to') || today() : null;
    ok(req, res, await reviewSummary(kind, from, to));
  }));
  r.post('/reviews', wrap(async (req, res) => {
    const b = req.body || {};
    const kind = kindOf(String(b.kind || ''));
    if (kind === 'access') central(req);
    const from = kind === 'log' ? dateOnly(b.from, 'from') : null;
    const to = kind === 'log' ? dateOnly(b.to, 'to') : null;
    if (kind === 'log' && (!from || !to || from > to)) throw err(400, 'VALIDATION_ERROR', 'ระบุช่วงวันที่ที่ทบทวนให้ถูกต้อง');
    const findings = String(b.findings || '').trim().slice(0, 4000);
    const note = String(b.note || '').trim().slice(0, 2000);
    if (b.confirm !== true) throw err(400, 'VALIDATION_ERROR', 'ต้องยืนยันว่าได้ทบทวนแล้ว');
    const summary = await reviewSummary(kind, from, to);
    const row = await tx(async (c) => {
      const x = (await c.query(`INSERT INTO reviews (kind, period_from, period_to, summary, findings, note, reviewed_by, reviewed_username)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [kind, from, to, summary, findings, note, req.user.id, req.user.username])).rows[0];
      await audit(c, req, { action: kind === 'log' ? 'REVIEW_LOG' : 'REVIEW_ACCESS', entity: 'Review', recordId: x.id,
        target: kind === 'log' ? `ทบทวน log ${from} ถึง ${to}` : `ทบทวนสิทธิ์ผู้ใช้ ${summary.active} บัญชี`, after: { findings, note } });
      return x;
    });
    clearHealthCache();
    ok(req, res, { id: String(row.id), reviewedAt: row.reviewed_at, summary }, 201);
  }));

  r.get('/access', wrap(async (req, res) => ok(req, res, await accessList())));
  r.get('/access/export', wrap(async (req, res) => {
    const list = await accessList();
    await audit({ query: q }, req, { action: 'EXPORT', entity: 'Users', target: `${list.length} บัญชี` });
    const wb = new ExcelJS.Workbook();
    const ws = sheet(wb, 'ผู้ใช้และสิทธิ์', [['ชื่อผู้ใช้', 18], ['ชื่อที่แสดง', 24], ['บทบาท', 18], ['ขอบเขต', 30], ['สถานะ', 10], ['MFA', 12],
      ['ล็อกอินล่าสุด', 20], ['ไม่ใช้งานเกิน 90 วัน', 16], ['สร้างเมื่อ', 20], ['ผลทบทวน (คงไว้ / ปรับ / ปิด)', 26], ['หมายเหตุ', 30]]);
    list.forEach((u) => ws.addRow([u.username, u.displayName, u.roleName, u.scope, u.disabled ? 'ปิดแล้ว' : 'ใช้งาน',
      u.mfa ? 'เปิดแล้ว' : u.mfaRequired ? 'ยังไม่ตั้ง' : '-', thTime(u.lastLoginAt) || 'ยังไม่เคย', u.inactive ? 'ใช่' : '', thTime(u.createdAt), '', '']));
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 11 } };
    await xlsxOut(res, wb, `access-review-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }));

  // ------------------------------------------------------------ ทะเบียนติดตาม Finding
  const actApi = (a) => ({
    actionId: a.action_id, code: a.code, finding: a.finding, controlRef: a.control_ref, rootCause: a.root_cause, remediation: a.remediation,
    remediationType: a.remediation_type, severity: a.severity, ownerRole: a.owner_role, dueDate: iso(a.due_date), status: a.status,
    evidence: a.evidence, retestDate: iso(a.retest_date), retestResult: a.retest_result, updatedAt: a.updated_at,
    overdue: !!a.due_date && !['CLOSED', 'DEFERRED'].includes(a.status) && iso(a.due_date) < today(),
  });
  r.get('/actions', wrap(async (req, res) => {
    const rows = (await q(`SELECT * FROM audit_actions ORDER BY CASE status WHEN 'CLOSED' THEN 2 WHEN 'DEFERRED' THEN 1 ELSE 0 END, code`)).rows;
    ok(req, res, rows.map(actApi));
  }));
  const FIELDS = {
    finding: ['finding', 1000], controlRef: ['control_ref', 100], rootCause: ['root_cause', 1000], remediation: ['remediation', 2000],
    ownerRole: ['owner_role', 100], evidence: ['evidence', 2000],
  };
  const readBody = (b, cur = {}) => {
    const out = {};
    for (const [k, [col, max]] of Object.entries(FIELDS)) if (b[k] !== undefined) out[col] = String(b[k] ?? '').trim().slice(0, max);
    const pick = (k, col, list) => {
      if (b[k] === undefined) return;
      if (!list.includes(b[k])) throw err(400, 'VALIDATION_ERROR', `${k} ไม่ถูกต้อง`);
      out[col] = b[k];
    };
    pick('remediationType', 'remediation_type', TYPES);
    pick('severity', 'severity', SEVERITIES);
    pick('status', 'status', STATUSES);
    pick('retestResult', 'retest_result', ['', 'PASS', 'FAIL']);
    if (b.dueDate !== undefined) out.due_date = dateOnly(b.dueDate, 'dueDate');
    if (b.retestDate !== undefined) out.retest_date = dateOnly(b.retestDate, 'retestDate');
    const next = { ...cur, ...out };
    if (next.status === 'CLOSED') {
      if (!String(next.evidence || '').trim()) throw err(400, 'VALIDATION_ERROR', 'ปิด Finding ได้เมื่อมีหลักฐานการแก้ไข');
      if (next.retest_result !== 'PASS' || !next.retest_date) throw err(400, 'VALIDATION_ERROR', 'ปิด Finding ได้เมื่อทดสอบซ้ำผ่าน (ระบุวันที่และผล PASS)');
    }
    return out;
  };
  r.post('/actions', wrap(async (req, res) => {
    const b = req.body || {};
    const vals = readBody(b);
    if (!vals.finding) throw err(400, 'VALIDATION_ERROR', 'ต้องระบุ Finding');
    const row = await tx(async (c) => {
      const n = (await c.query(`SELECT coalesce(max(substring(code from '^AA-(\\d+)$')::int), 0) + 1 AS n FROM audit_actions`)).rows[0].n;
      const code = `AA-${String(n).padStart(2, '0')}`;
      const cols = ['code', ...Object.keys(vals), 'updated_by'];
      const x = (await c.query(`INSERT INTO audit_actions (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`,
        [code, ...Object.values(vals), req.user.id])).rows[0];
      await audit(c, req, { action: 'CREATE', entity: 'AuditAction', recordId: x.action_id, target: code, after: actApi(x) });
      return x;
    });
    clearHealthCache();
    ok(req, res, actApi(row), 201);
  }));
  r.patch('/actions/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw err(400, 'VALIDATION_ERROR', 'id ไม่ถูกต้อง');
    const row = await tx(async (c) => {
      const cur = (await c.query('SELECT * FROM audit_actions WHERE action_id=$1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw err(404, 'NOT_FOUND', 'ไม่พบ Finding');
      const vals = readBody(req.body || {}, cur);
      if (!Object.keys(vals).length) throw err(400, 'VALIDATION_ERROR', 'ไม่มีอะไรให้แก้');
      const cols = Object.keys(vals);
      const x = (await c.query(`UPDATE audit_actions SET ${cols.map((k, i) => `${k}=$${i + 1}`).join(',')}, updated_at=now(), updated_by=$${cols.length + 1}
        WHERE action_id=$${cols.length + 2} RETURNING *`, [...Object.values(vals), req.user.id, id])).rows[0];
      const before = {}, after = {};
      for (const k of cols) if (String(iso(cur[k]) ?? '') !== String(iso(x[k]) ?? '')) { before[k] = iso(cur[k]); after[k] = iso(x[k]); }
      await audit(c, req, { action: cur.status !== x.status ? 'STATUS_CHANGE' : 'UPDATE', entity: 'AuditAction', recordId: id, target: x.code, before, after });
      return x;
    });
    clearHealthCache();
    ok(req, res, actApi(row));
  }));
  return r;
}
