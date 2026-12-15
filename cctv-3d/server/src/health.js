// ตรวจปัญหาล่วงหน้า (เฉพาะ Central Admin) — สแกนข้อมูลทั้งระบบหาปัญหา IP ซ้ำ/ผิดปกติ อุปกรณ์ที่มีแนวโน้มเสีย และข้อมูลไม่ครบ
//   GET /api/v1/health/issues           ทุกหมวด: { generatedAt, critical, warning, info, checks: [{code, title, severity, hint, count, items}] }
//   GET /api/v1/health/summary          เฉพาะจำนวน (ใช้กับป้ายแจ้งเตือนที่เมนูและแดชบอร์ด)
//   GET /api/v1/health/ip-check?ip=     IP นี้ใช้อยู่ที่ไหนบ้าง (ตรวจก่อนบันทึก)
import express from 'express';
import ExcelJS from 'exceljs';
import { q } from './db.js';
import { isCentralAdmin } from './changes.js';
import { verifyChain, archiveStatus } from './audit-archive.js';
import { accessList, LOG_REVIEW_DAYS, ACCESS_REVIEW_DAYS } from './compliance.js';

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const MAX_ITEMS = 200;

// สถานที่ → อาคาร (site) ตามลำดับชั้น; อุปกรณ์ที่ยังใช้งาน พร้อม IP หลัก
const EQ = `WITH RECURSIVE ls AS (
    SELECT location_id, site_id FROM locations WHERE site_id IS NOT NULL
    UNION ALL SELECT l.location_id, ls.site_id FROM locations l JOIN ls ON l.parent_location_id = ls.location_id WHERE l.site_id IS NULL),
  eq AS (
    SELECT e.equipment_id, e.asset_tag, e.description, e.pos_floor, e.warranty_end_date, e.lifecycle_status, t.type_code,
      ls.site_id, st.code AS site_code, coalesce(l.province_id, st.province_id) AS province_id, ipx.ip
    FROM equipment e JOIN equipment_types t USING (equipment_type_id)
    LEFT JOIN (SELECT DISTINCT ON (equipment_id) equipment_id, identifier_value AS ip FROM equipment_identifiers WHERE identifier_type = 'IP'
      ORDER BY equipment_id, is_primary DESC) ipx ON ipx.equipment_id = e.equipment_id
    LEFT JOIN locations l ON l.location_id = e.location_id LEFT JOIN ls ON ls.location_id = e.location_id
    LEFT JOIN sites st ON st.id = ls.site_id
    WHERE e.lifecycle_status NOT IN ('DISPOSED', 'RETIRED'))`;

/** ตรวจทุกหมวด คืนรายการปัญหา (ผู้ใช้ส่วนกลางเท่านั้น เห็นทุกจังหวัด กรองจังหวัดได้ด้วย provinceId) */
export async function runChecks({ provinceId = null, itemsLimit = MAX_ITEMS } = {}) {
  const P = provinceId ? [provinceId] : [];
  const pf = (col) => (provinceId ? `AND ${col} = $1` : '');
  const checks = [];
  const add = (code, title, severity, hint, rows, map) => checks.push({ code, title, severity, hint, count: rows.length, items: rows.slice(0, itemsLimit).map(map) });

  // 1) IP ซ้ำที่พบตอนนำเข้าผัง (ระบบเก็บ IP ไว้ที่เครื่องแรก เครื่องหลังไม่มี IP)
  const dupPlan = (await q(`${EQ} SELECT asset_tag, equipment_id, site_code, substring(description from 'IP ในผัง ([0-9.]+) ซ้ำกับ') AS ip,
      substring(description from 'ซ้ำกับ ([^ (]+)') AS other FROM eq WHERE description ~ 'IP ในผัง [0-9.]+ ซ้ำกับ' ${pf('province_id')} ORDER BY site_code, asset_tag`, P)).rows;
  add('ip_dup_plan', 'IP ซ้ำในผัง (สองเครื่องใช้ IP เดียวกัน)', 'critical',
    'ผังระบุ IP เดียวกันให้สองเครื่อง ระบบบันทึก IP ไว้ที่เครื่องแรกเท่านั้น ตรวจหน้างานว่าเครื่องไหนใช้ IP นี้จริง แล้วแก้ IP ของอีกเครื่อง',
    dupPlan, (r) => ({ equipmentId: r.equipment_id, assetTag: r.asset_tag, siteCode: r.site_code, ip: r.ip, detail: `ซ้ำกับ ${r.other}` }));

  // 2) IP ในทะเบียนซอฟต์แวร์เป็นของเครื่องอื่น (ผูกผิดเครื่อง หรือ IP ชนกัน)
  const swOther = (await q(`${EQ} SELECT s.license_id, s.sticker_no, s.ip_address AS ip, s.org_unit_name, own.asset_tag AS own_tag, own.equipment_id AS own_id,
      other.asset_tag AS other_tag, other.equipment_id AS other_id, other.site_code
    FROM software_licenses s JOIN eq other ON other.ip = s.ip_address LEFT JOIN eq own ON own.equipment_id = s.equipment_id
    WHERE s.ip_address <> '' AND s.status <> 'REMOVED' AND (s.equipment_id IS NULL OR s.equipment_id <> other.equipment_id) ${pf('coalesce(s.province_id, other.province_id)')}
    ORDER BY other.site_code, s.sticker_no`, P)).rows;
  add('ip_sw_other_device', 'IP ในทะเบียนซอฟต์แวร์เป็นของเครื่องอื่น', 'critical',
    'License ระบุ IP ที่ทะเบียนครุภัณฑ์บันทึกไว้กับอีกเครื่อง อาจผูก License ผิดเครื่อง หรือมีสองเครื่องใช้ IP เดียวกันในเครือข่าย',
    swOther, (r) => ({ equipmentId: r.other_id, assetTag: r.other_tag, siteCode: r.site_code, ip: r.ip,
      detail: `License Sticker ${r.sticker_no || '–'}${r.own_tag ? ` ผูกกับ ${r.own_tag}` : ' (ยังไม่ผูกเครื่อง)'} · ${r.org_unit_name}` }));

  // 3) IP เดียวกันอยู่ใน License หลายเครื่อง
  const swDup = (await q(`SELECT s.ip_address AS ip, count(DISTINCT s.sticker_no)::int AS n, string_agg(DISTINCT s.sticker_no, ', ') AS stickers,
      min(s.org_unit_name) AS org FROM software_licenses s
    WHERE s.ip_address <> '' AND s.sticker_no <> '' AND s.status <> 'REMOVED' ${pf('s.province_id')}
    GROUP BY s.ip_address HAVING count(DISTINCT s.sticker_no) > 1 ORDER BY 2 DESC, 1`, P)).rows;
  add('ip_sw_dup', 'IP เดียวกันอยู่ในหลาย License (คนละเครื่อง)', 'critical',
    'ไฟล์ติดตั้งซอฟต์แวร์ระบุ IP เดียวกันให้หลายเครื่อง ในเครือข่ายเดียวกันจะใช้งานพร้อมกันไม่ได้',
    swDup, (r) => ({ ip: r.ip, detail: `${r.n} เครื่อง: Sticker ${r.stickers} · ${r.org}` }));

  // 4) IP นอกวง (subnet /24) ของอาคาร — อาคารที่มี IP ตั้งแต่ 10 เครื่อง และวงหลักครอบคลุม ≥ 60%
  const outl = (await q(`${EQ}, net AS (SELECT site_id, regexp_replace(ip, '\\.[0-9]+$', '') AS pre, count(*) AS n FROM eq WHERE ip IS NOT NULL AND site_id IS NOT NULL GROUP BY 1, 2),
      tot AS (SELECT site_id, sum(n) AS total, max(n) AS top FROM net GROUP BY 1),
      main AS (SELECT DISTINCT ON (net.site_id) net.site_id, net.pre FROM net JOIN tot USING (site_id) WHERE tot.total >= 10 AND tot.top >= 0.6 * tot.total ORDER BY net.site_id, net.n DESC)
    SELECT eq.equipment_id, eq.asset_tag, eq.site_code, eq.ip, main.pre FROM eq JOIN main USING (site_id)
    WHERE eq.ip IS NOT NULL AND regexp_replace(eq.ip, '\\.[0-9]+$', '') <> main.pre
      AND regexp_replace(eq.ip, '\\.[0-9]+$', '') NOT IN (SELECT pre FROM net WHERE net.site_id = eq.site_id AND n >= 5) ${pf('eq.province_id')}
    ORDER BY eq.site_code, eq.asset_tag`, P)).rows;
  add('ip_subnet', 'IP นอกวงเครือข่ายของอาคาร', 'warning',
    'IP ไม่อยู่ในวงเดียวกับเครื่องส่วนใหญ่ของอาคาร อาจพิมพ์ผิดหรือย้ายเครื่องมาจากที่อื่น',
    outl, (r) => ({ equipmentId: r.equipment_id, assetTag: r.asset_tag, siteCode: r.site_code, ip: r.ip, detail: `อาคารนี้ส่วนใหญ่ใช้ ${r.pre}.x` }));

  // 5) IP ในผังผิดรูปแบบ (ไม่ได้บันทึก)
  const bad = (await q(`${EQ} SELECT equipment_id, asset_tag, site_code, substring(description from 'IP ในผัง "([^"]+)"') AS raw FROM eq
    WHERE description ~ 'IP ในผัง "[^"]+" ไม่ถูกต้อง' ${pf('province_id')} ORDER BY site_code, asset_tag`, P)).rows;
  add('ip_invalid', 'IP ในผังผิดรูปแบบ (ยังไม่มี IP ในระบบ)', 'warning', 'แก้ IP ที่ถูกต้องในหน้าครุภัณฑ์ › ตัวระบุ',
    bad, (r) => ({ equipmentId: r.equipment_id, assetTag: r.asset_tag, siteCode: r.site_code, detail: `ในผังเขียน "${r.raw}"` }));

  // 6) IP ในไฟล์ซอฟต์แวร์ไม่ตรงกับ IP ของเครื่องที่ผูก
  const mis = (await q(`${EQ} SELECT s.sticker_no, s.ip_address AS sip, eq.ip, eq.asset_tag, eq.equipment_id, eq.site_code FROM software_licenses s JOIN eq ON eq.equipment_id = s.equipment_id
    WHERE s.ip_address <> '' AND eq.ip IS NOT NULL AND s.ip_address <> eq.ip AND s.status <> 'REMOVED'
      AND NOT EXISTS (SELECT 1 FROM eq o WHERE o.ip = s.ip_address AND o.equipment_id <> eq.equipment_id) ${pf('eq.province_id')}
    ORDER BY eq.site_code, eq.asset_tag`, P)).rows;
  add('ip_mismatch', 'IP ในทะเบียนซอฟต์แวร์ไม่ตรงกับเครื่อง', 'info', 'เครื่องอาจเปลี่ยน IP แล้ว ตรวจว่า IP ไหนถูกต้องและปรับให้ตรงกัน',
    mis, (r) => ({ equipmentId: r.equipment_id, assetTag: r.asset_tag, siteCode: r.site_code, ip: r.ip, detail: `ไฟล์ซอฟต์แวร์ระบุ ${r.sip}` }));

  // 7) ดับนานเกิน 24 ชั่วโมง / ดับบ่อย (มีแนวโน้มเสีย)
  const downLong = (await q(`SELECT x.device_id, x.ip, x.started_at, s.code AS site_code, s.id AS site_id FROM incidents x JOIN sites s ON s.id = x.site_id
    WHERE x.resolved_at IS NULL AND x.started_at < now() - interval '24 hours' ${pf('s.province_id')} ORDER BY x.started_at`, P)).rows;
  add('down_24h', 'อุปกรณ์ดับนานเกิน 24 ชั่วโมง', 'critical', 'ส่งช่างตรวจ หรือบันทึกสาเหตุในรายงานอุปกรณ์ดับ',
    downLong, (r) => ({ siteId: r.site_id, siteCode: r.site_code, assetTag: r.device_id, ip: r.ip, since: r.started_at }));
  const flap = (await q(`SELECT x.device_id, max(x.ip) AS ip, count(*)::int AS n, max(x.started_at) AS last, s.code AS site_code, s.id AS site_id
    FROM incidents x JOIN sites s ON s.id = x.site_id WHERE x.started_at > now() - interval '30 days' ${pf('s.province_id')}
    GROUP BY x.device_id, s.code, s.id HAVING count(*) >= 3 ORDER BY 3 DESC`, P)).rows;
  add('flapping', 'อุปกรณ์ดับบ่อย (มีแนวโน้มเสีย)', 'warning', 'ดับตั้งแต่ 3 ครั้งใน 30 วัน ตรวจสาย ไฟ UPS หรือวางแผนเปลี่ยนเครื่องก่อนเสีย',
    flap, (r) => ({ siteId: r.site_id, siteCode: r.site_code, assetTag: r.device_id, ip: r.ip, detail: `ดับ ${r.n} ครั้งใน 30 วัน`, since: r.last }));

  // 8) License หมดอายุ / ใกล้หมด, ประกันใกล้หมด
  const lic = (await q(`SELECT s.sticker_no, s.expires_on, s.org_unit_name, s.product_name, e.asset_tag, e.equipment_id, st.code AS site_code
    FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id = s.equipment_id LEFT JOIN sites st ON st.id = s.site_id
    WHERE s.status <> 'REMOVED' AND s.expires_on <= current_date + 30 ${pf('s.province_id')} ORDER BY s.expires_on`, P)).rows;
  add('license_expiry', 'License หมดอายุแล้ว / หมดใน 30 วัน', 'warning', 'ต่ออายุ License หรือแก้วันที่สิ้นสุดถ้าข้อมูลผิด',
    lic, (r) => ({ equipmentId: r.equipment_id, assetTag: r.asset_tag || r.sticker_no, siteCode: r.site_code,
      detail: `${r.product_name} · ${r.org_unit_name}`, date: r.expires_on instanceof Date ? r.expires_on.toISOString().slice(0, 10) : r.expires_on }));
  const war = (await q(`${EQ} SELECT equipment_id, asset_tag, site_code, warranty_end_date FROM eq
    WHERE lifecycle_status = 'DEPLOYED' AND warranty_end_date BETWEEN current_date AND current_date + 90 ${pf('province_id')} ORDER BY warranty_end_date`, P)).rows;
  add('warranty_90', 'ประกันจะหมดใน 90 วัน', 'info', 'วางแผนต่อประกันหรือจัดซื้อทดแทน',
    war, (r) => ({ equipmentId: r.equipment_id, assetTag: r.asset_tag, siteCode: r.site_code, date: r.warranty_end_date.toISOString().slice(0, 10) }));

  // 9) ข้อมูลไม่ครบ
  const unlinked = (await q(`SELECT s.sticker_no, s.org_unit_name, s.match_note, st.code AS site_code FROM software_licenses s LEFT JOIN sites st ON st.id = s.site_id
    WHERE s.equipment_id IS NULL AND s.sticker_no <> '' AND s.status <> 'REMOVED' ${pf('s.province_id')} ORDER BY st.code, s.sticker_no`, P)).rows;
  add('sw_unlinked', 'License ที่ไม่พบเครื่องในทะเบียน', 'info', 'ตรวจเลข Sticker ที่ตัวเครื่อง แล้วผูกเครื่องในหน้าซอฟต์แวร์',
    unlinked, (r) => ({ assetTag: r.sticker_no, siteCode: r.site_code, detail: `${r.org_unit_name}${r.match_note ? ` · ${r.match_note}` : ''}` }));
  const nopos = (await q(`${EQ} SELECT equipment_id, asset_tag, site_code, type_code FROM eq WHERE lifecycle_status = 'DEPLOYED' AND pos_floor IS NULL
      AND site_id IS NOT NULL ${pf('province_id')} ORDER BY site_code, asset_tag`, P)).rows;
  add('no_position', 'ครุภัณฑ์ที่ยังไม่มีตำแหน่งบนผัง', 'info', 'วางตำแหน่งด้วยคำขอย้ายตำแหน่งจากผัง 3 มิติ',
    nopos, (r) => ({ equipmentId: r.equipment_id, assetTag: r.asset_tag, siteCode: r.site_code, detail: r.type_code }));

  // 10) ความปลอดภัยและการควบคุม Audit Log (ภาพรวมทั้งระบบ ไม่แยกจังหวัด)
  if (!provinceId) await securityChecks(add);

  await addNames(checks);
  const sum = (sev) => checks.filter((c) => c.severity === sev).reduce((a, c) => a + c.count, 0);
  return { generatedAt: new Date().toISOString(), critical: sum('critical'), warning: sum('warning'), info: sum('info'), checks };
}

const OFF_HOURS = `(extract(hour FROM a.at AT TIME ZONE 'Asia/Bangkok') NOT BETWEEN 6 AND 21 OR extract(isodow FROM a.at AT TIME ZONE 'Asia/Bangkok') >= 6)`;
async function securityChecks(add) {
  const chain = await verifyChain({ limit: 20 });
  add('sec_chain', 'Audit Log ถูกแก้ไขหรือลบ (hash chain ไม่ต่อเนื่อง)', 'critical',
    'มีการแก้ข้อมูล log ที่ระดับฐานข้อมูล ตรวจสอบผู้มีสิทธิ์เข้าฐานข้อมูล เทียบกับสำเนาในถังเก็บ และบันทึกเป็นเหตุการณ์ความปลอดภัย',
    chain.broken, (x) => ({ assetTag: `ลำดับ ${x.seq}`, detail: x.reason }));

  const fails = (await q(`SELECT a.username, count(*)::int AS n, count(*) FILTER (WHERE a.action = 'login_locked')::int AS locked,
      count(DISTINCT a.ip)::int AS ips, max(a.ip) AS ip, max(a.at) AS last
    FROM audit_log a WHERE a.action IN ('login_failed', 'mfa_failed', 'login_locked') AND a.at > now() - interval '24 hours'
    GROUP BY a.username HAVING count(*) FILTER (WHERE a.action <> 'login_locked') >= 5 OR count(*) FILTER (WHERE a.action = 'login_locked') > 0
    ORDER BY 2 DESC`)).rows;
  add('sec_login_fail', 'ล็อกอินผิดซ้ำ / บัญชีถูกล็อก (24 ชั่วโมง)', 'warning',
    'อาจมีผู้พยายามเดารหัสผ่าน ติดต่อเจ้าของบัญชีว่าเป็นตัวเขาเองหรือไม่ ถ้าไม่ใช่ให้เปลี่ยนรหัสผ่านและตรวจ IP ต้นทาง',
    fails, (r) => ({ assetTag: r.username || '(ไม่ระบุชื่อ)', ip: r.ips === 1 ? r.ip : undefined,
      detail: `ผิด ${r.n - r.locked} ครั้ง${r.locked ? ` · ถูกล็อก ${r.locked} ครั้ง` : ''}${r.ips > 1 ? ` · จาก ${r.ips} IP` : ''}`, since: r.last }));

  const priv = (await q(`SELECT a.at, a.username, a.action, a.target, a.detail FROM audit_log a
    WHERE a.at > now() - interval '7 days' AND (a.action IN ('user_created', 'user_disabled', 'mfa_recovery_used')
      OR (a.action = 'user_updated' AND (a.detail ? 'role' OR a.detail ? 'province_ids' OR a.detail ? 'disabled' OR a.detail ? 'mfa_reset')))
    ORDER BY a.at DESC`)).rows;
  const what = (r) => {
    if (r.action === 'user_created') return `สร้างบัญชี สิทธิ์ ${r.detail?.role || ''}`;
    if (r.action === 'user_disabled') return 'ปิดบัญชี';
    if (r.action === 'mfa_recovery_used') return 'ใช้รหัสสำรอง MFA เข้าระบบ';
    const d = r.detail || {};
    return [d.role && `เปลี่ยนสิทธิ์เป็น ${d.role}`, d.province_ids !== undefined && 'เปลี่ยนจังหวัดที่ดูแล', d.disabled !== undefined && (d.disabled ? 'ปิดบัญชี' : 'เปิดบัญชี'),
      d.mfa_reset && 'รีเซ็ต MFA'].filter(Boolean).join(' · ');
  };
  add('sec_priv_change', 'เปลี่ยนแปลงสิทธิ์ผู้ใช้ (7 วัน)', 'info', 'ตรวจว่าการเปลี่ยนแปลงมีคำขอและผู้อนุมัติถูกต้อง',
    priv, (r) => ({ assetTag: r.target || r.username, detail: `${what(r)} โดย ${r.username}`, since: r.at }));

  const off = (await q(`SELECT a.username, count(*)::int AS n, max(a.at) AS last FROM audit_log a
    WHERE a.action = 'login' AND a.at > now() - interval '7 days' AND ${OFF_HOURS} GROUP BY a.username ORDER BY 2 DESC`)).rows;
  add('sec_off_hours', 'เข้าระบบนอกเวลาทำการ (22:00–06:00 หรือวันหยุด, 7 วัน)', 'info', 'ตรวจว่าเป็นการทำงานที่ได้รับมอบหมาย',
    off, (r) => ({ assetTag: r.username, detail: `${r.n} ครั้ง`, since: r.last }));

  const rv = (await q(`SELECT kind, max(reviewed_at) AS at FROM reviews GROUP BY kind`)).rows;
  const lastOf = (k) => rv.find((x) => x.kind === k)?.at || null;
  const overdue = [];
  const lr = lastOf('log'), ar = lastOf('access');
  if (!lr || Date.now() - lr > LOG_REVIEW_DAYS * 86400000) overdue.push({ assetTag: 'ทบทวน Log', detail: lr ? `ครั้งล่าสุดเกิน ${LOG_REVIEW_DAYS} วัน` : 'ยังไม่เคยบันทึก', since: lr });
  if (!ar || Date.now() - ar > ACCESS_REVIEW_DAYS * 86400000) overdue.push({ assetTag: 'ทบทวนสิทธิ์ผู้ใช้', detail: ar ? `ครั้งล่าสุดเกิน ${ACCESS_REVIEW_DAYS} วัน` : 'ยังไม่เคยบันทึก', since: ar });
  const arch = await archiveStatus();
  if (arch.oldestPending && Date.now() - new Date(arch.oldestPending) > 2 * 86400000) {
    overdue.push({ assetTag: 'สำเนา Audit Log', detail: `ค้างส่ง ${arch.pending.toLocaleString('th-TH')} แถว`, since: arch.oldestPending });
  }
  add('sec_review_due', 'ถึงกำหนดทบทวน / สำเนา Log ค้าง', 'warning', 'ไปที่เมนู ควบคุมและตรวจสอบ เพื่อทบทวนและกดยืนยัน',
    overdue, (x) => x);

  const list = await accessList();
  const stale = list.filter((u) => !u.disabled && (u.inactive || (u.mfaRequired && !u.mfa)));
  add('sec_access', 'บัญชีที่ควรทบทวน (ไม่ใช้งานเกิน 90 วัน / ยังไม่ตั้ง MFA)', 'info', 'ปิดบัญชีที่ไม่ใช้แล้ว ผู้ดูแลที่ยังไม่ตั้ง MFA จะต้องตั้งตอนล็อกอินครั้งถัดไป',
    stale, (u) => ({ assetTag: u.username, detail: [u.roleName, u.inactive && 'ไม่ใช้งานเกิน 90 วัน', u.mfaRequired && !u.mfa && 'ยังไม่ตั้ง MFA'].filter(Boolean).join(' · '),
      since: u.lastLoginAt || undefined }));

  const acts = (await q(`SELECT code, finding, owner_role, due_date FROM audit_actions WHERE status NOT IN ('CLOSED', 'DEFERRED') AND due_date < current_date ORDER BY due_date`)).rows;
  add('sec_actions_overdue', 'Finding ที่เลยกำหนดแก้ไข', 'warning', 'อัปเดตสถานะหรือเลื่อนกำหนดพร้อมเหตุผลในหน้า ควบคุมและตรวจสอบ › ติดตาม Finding',
    acts, (r) => ({ assetTag: r.code, detail: `${r.finding} · ${r.owner_role}`, date: r.due_date.toISOString().slice(0, 10) }));
}

/** เติมชื่อภาษาไทย: จังหวัด อาคาร และสถานที่ของเครื่อง ให้ทุกรายการ */
async function addNames(checks) {
  const items = checks.flatMap((c) => c.items);
  const eqIds = [...new Set(items.map((x) => x.equipmentId).filter(Boolean))];
  const eqMap = new Map();
  if (eqIds.length) {
    const rows = (await q(`${EQ} SELECT eq.equipment_id, eq.site_code, l.location_name, p.name AS province_name FROM eq
      LEFT JOIN equipment e ON e.equipment_id = eq.equipment_id LEFT JOIN locations l ON l.location_id = e.location_id
      LEFT JOIN provinces p ON p.id = eq.province_id WHERE eq.equipment_id = ANY($1::uuid[])`, [eqIds])).rows;
    rows.forEach((r) => eqMap.set(String(r.equipment_id), r));
  }
  const siteMap = new Map((await q(`SELECT s.code, s.name, p.name AS province_name FROM sites s LEFT JOIN provinces p ON p.id = s.province_id`)).rows
    .map((r) => [r.code, r]));
  for (const x of items) {
    const e = x.equipmentId ? eqMap.get(String(x.equipmentId)) : null;
    if (!x.siteCode && e?.site_code) x.siteCode = e.site_code;
    const st = x.siteCode ? siteMap.get(x.siteCode) : null;
    x.siteName = st?.name || null;
    x.locationName = e?.location_name || null;
    x.provinceName = e?.province_name || st?.province_name || null;
  }
}

const SEV_TH = { critical: 'วิกฤต', warning: 'เตือน', info: 'ข้อมูลไม่ครบ' };

/** ผลตรวจทั้งหมดเป็นไฟล์ Excel: ชีตสรุป + ชีตรายการปัญหา (ไม่จำกัดจำนวน) */
async function writeIssuesXlsx(res, data) {
  const wb = new ExcelJS.Workbook();
  const s1 = wb.addWorksheet('สรุป');
  s1.columns = [{ header: 'ระดับ', width: 14 }, { header: 'หมวดปัญหา', width: 46 }, { header: 'จำนวน', width: 10 }, { header: 'วิธีแก้', width: 90 }];
  s1.getRow(1).font = { bold: true };
  data.checks.forEach((c) => s1.addRow([SEV_TH[c.severity], c.title, c.count, c.hint]));
  s1.addRow([]);
  s1.addRow(['ตรวจเมื่อ', new Date(data.generatedAt).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })]);
  const ws = wb.addWorksheet('รายการปัญหา', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [['ลำดับ', 7], ['ระดับ', 12], ['หมวดปัญหา', 40], ['จังหวัด', 16], ['อาคาร', 40], ['รหัสอาคาร', 12], ['สถานที่', 34],
    ['เครื่อง / รหัส', 18], ['IP', 15], ['รายละเอียด', 60], ['วันที่', 18]].map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  let n = 0;
  for (const c of data.checks) for (const x of c.items) {
    const d = x.since ? new Date(x.since).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }) : x.date || '';
    ws.addRow([++n, SEV_TH[c.severity], c.title, x.provinceName || '', x.siteName || '', x.siteCode || '', x.locationName || '',
      x.assetTag || '', x.ip || '', x.detail || '', d]);
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="issues-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
}

/** ล้างผลตรวจที่จำไว้ (หลังบันทึกผลทบทวน / แก้ Finding ป้ายแจ้งเตือนจะอัปเดตทันที) */
const cache = new Map();
export const clearHealthCache = () => cache.clear();

export function createHealthRouter({ ok, ApiError, audit }) {
  const r = express.Router();
  // เฉพาะ Central Admin (ข้อมูลทุกจังหวัด รวม IP และความเชื่อมโยงของ License)
  r.use((req, _res, next) => next(isCentralAdmin(req.user) ? undefined : new ApiError(403, 'FORBIDDEN', 'การตรวจปัญหาล่วงหน้าใช้ได้เฉพาะ Central Admin')));
  const prov = (req) => (Number.isInteger(Number(req.query.provinceId)) && req.query.provinceId ? Number(req.query.provinceId) : null);

  // ผลตรวจเก็บไว้ 5 นาที (ป้ายแจ้งเตือนที่เมนูเรียกทุกหน้า) ปุ่ม "ตรวจอีกครั้ง" ส่ง refresh=1
  const cached = async (req) => {
    const key = String(prov(req) ?? 'all');
    const hit = cache.get(key);
    if (hit && req.query.refresh !== '1' && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;
    const data = await runChecks({ provinceId: prov(req) });
    cache.set(key, { at: Date.now(), data });
    return data;
  };
  r.get('/issues', async (req, res) => ok(req, res, await cached(req)));
  r.get('/export', async (req, res) => {
    const data = await runChecks({ provinceId: prov(req), itemsLimit: Infinity });
    await audit({ query: q }, req, { action: 'EXPORT', entity: 'HealthIssues', target: `${data.critical + data.warning + data.info} รายการ`, detail: { provinceId: prov(req) } });
    await writeIssuesXlsx(res, data);
  });
  r.get('/summary', async (req, res) => {
    const x = await cached(req);
    ok(req, res, { critical: x.critical, warning: x.warning, info: x.info,
      checks: x.checks.map(({ code, title, severity, count }) => ({ code, title, severity, count })) });
  });
  r.get('/ip-check', async (req, res) => {
    const ip = String(req.query.ip || '').trim();
    if (!IPV4.test(ip)) return ok(req, res, { ip, valid: false, equipment: [], software: [] });
    const exclude = String(req.query.equipmentId || '');
    const eq = (await q(`SELECT e.equipment_id, e.asset_tag, e.equipment_name, l.location_name FROM equipment_identifiers i JOIN equipment e USING (equipment_id)
      LEFT JOIN locations l ON l.location_id = e.location_id WHERE i.identifier_type = 'IP' AND i.identifier_value = $1 AND e.equipment_id::text <> $2`, [ip, exclude])).rows;
    const sw = (await q(`SELECT s.sticker_no, s.org_unit_name, e.asset_tag FROM software_licenses s LEFT JOIN equipment e ON e.equipment_id = s.equipment_id
      WHERE s.ip_address = $1 AND s.status <> 'REMOVED' AND ($2 = '' OR coalesce(s.equipment_id::text, '') <> $2)`, [ip, exclude])).rows;
    ok(req, res, { ip, valid: true, equipment: eq.map((x) => ({ equipmentId: x.equipment_id, assetTag: x.asset_tag, name: x.equipment_name, locationName: x.location_name })),
      software: sw.map((x) => ({ stickerNo: x.sticker_no, orgUnitName: x.org_unit_name, assetTag: x.asset_tag })) });
  });
  return r;
}
