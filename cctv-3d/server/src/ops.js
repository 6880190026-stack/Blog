// งานปฏิบัติการของผัง CCTV: ประวัติอุปกรณ์ดับ (SLA), ศูนย์แจ้งเตือน, บันทึกการซ่อม และรายงาน Excel / PDF
import express from 'express';
import { q, tx } from './db.js';
import { requireRole, canSeeProvince } from './auth.js';
import { toXlsx, toPdf, fmtDT } from './reports.js';

const KIND_TH = { camera: 'กล้อง', switch: 'Switch', nvr: 'NVR', asset: 'ครุภัณฑ์' };
/** จุดเชื่อมรวมที่มีกล้องดับพร้อมกันตั้งแต่กี่ตัวขึ้นไปจึงแจ้งเตือน */
export const AGGREGATION_MIN = 2;
/** กล้องดับนานเกินกี่นาทีจึงแจ้งเตือนว่าดับนาน */
export const LONG_OUTAGE_MIN = 240;

const SITE_LOCS = `WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE site_id=$1
    UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)`;
/** ครุภัณฑ์ที่มี IP ในสถานที่ที่เชื่อมกับอาคารนี้ (ใช้ตรวจพร้อม RE-PING) */
export async function siteAssetDevices(siteId) {
  return (await q(`${SITE_LOCS}
    SELECT e.equipment_id, e.asset_tag, e.pos_floor, e.point_code,
      (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP'
         ORDER BY is_primary DESC LIMIT 1) AS ip
    FROM equipment e WHERE e.location_id IN (SELECT location_id FROM sub) AND e.lifecycle_status NOT IN ('RETIRED','DISPOSED')`, [siteId]))
    .rows.filter((r) => r.ip && r.ip !== '0.0.0.0');
}

/** บันทึกผล RE-PING: เปิดเหตุเมื่อพบ OFF ปิดเหตุเมื่อกลับมา ON (สถานะไม่ทราบไม่เปลี่ยนอะไร) */
export async function recordPing(site, reg, result, assetDevices = []) {
  const rackFloor = Object.fromEntries((reg.racks || []).map((r) => [r.rack_id, r.floor]));
  const swRack = Object.fromEntries((reg.switches || []).map((s) => [s.switch_stk, s.rack_id]));
  const devices = [
    ...(reg.cameras || []).map((c) => ({ kind: 'camera', id: c.camera_name, ip: c.ip, floor: c.floor, sw: c.switch_stk || '', rack: c.rack_id || '', st: result.cameras?.[c.camera_name] })),
    ...(reg.switches || []).map((s) => ({ kind: 'switch', id: s.switch_stk, ip: s.ip, floor: rackFloor[s.rack_id] ?? null, sw: s.switch_stk, rack: s.rack_id || '', st: result.switches?.[s.switch_stk] })),
    ...(reg.nvrs || []).map((n) => ({ kind: 'nvr', id: n.nvr_code, ip: n.ip, floor: rackFloor[n.rack_id] ?? null, sw: '', rack: n.rack_id || swRack[n.nvr_code] || '', st: result.nvrs?.[n.nvr_code] })),
    ...assetDevices.map((a) => ({ kind: 'asset', id: a.asset_tag, ip: a.ip, floor: a.pos_floor, sw: '', rack: a.point_code || '', st: result.assets?.[a.ip] })),
  ].filter((d) => d.id);
  const source = result.mode === 'gateway' ? 'gateway' : 'simulated';
  return tx(async (c) => {
    let opened = 0, resolved = 0;
    for (const d of devices.filter((x) => x.st === 'off')) {
      const r = await c.query(`INSERT INTO incidents (site_id, device_kind, device_id, ip, floor, switch_stk, rack_id, source)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (site_id, device_kind, device_id) WHERE resolved_at IS NULL DO NOTHING`,
      [site.id, d.kind, d.id, d.ip || '', Number.isInteger(d.floor) ? d.floor : null, d.sw, d.rack, source]);
      opened += r.rowCount;
    }
    for (const kind of ['camera', 'switch', 'nvr', 'asset']) {
      const on = devices.filter((x) => x.kind === kind && x.st === 'on').map((x) => x.id);
      if (!on.length) continue;
      const r = await c.query(`UPDATE incidents SET resolved_at=now() WHERE site_id=$1 AND device_kind=$2 AND device_id = ANY($3::text[])
        AND resolved_at IS NULL`, [site.id, kind, on]);
      resolved += r.rowCount;
    }
    return { opened, resolved };
  });
}

/** แจ้งเตือนจากเหตุที่ยังไม่ปิด: จุดรวมกล้องดับพร้อมกัน, Switch/NVR ดับ, กล้องดับนาน */
async function alertsFor(siteIds) {
  if (!siteIds.length) return [];
  const sites = Object.fromEntries((await q('SELECT id, code, name FROM sites WHERE id = ANY($1::int[])', [siteIds])).rows.map((s) => [s.id, s]));
  const agg = (await q(`SELECT site_id, switch_stk, max(rack_id) AS rack_id, count(*)::int AS n, min(started_at) AS since,
      array_agg(device_id ORDER BY device_id) AS devices
    FROM incidents WHERE resolved_at IS NULL AND device_kind='camera' AND switch_stk<>'' AND site_id = ANY($1::int[])
    GROUP BY 1,2 HAVING count(*) >= $2 ORDER BY n DESC`, [siteIds, AGGREGATION_MIN])).rows;
  const infra = (await q(`SELECT site_id, device_kind, device_id, ip, rack_id, started_at FROM incidents
    WHERE resolved_at IS NULL AND device_kind IN ('switch','nvr') AND site_id = ANY($1::int[]) ORDER BY started_at`, [siteIds])).rows;
  const long = (await q(`SELECT site_id, device_id, ip, started_at FROM incidents WHERE resolved_at IS NULL AND device_kind='camera'
    AND started_at < now() - make_interval(mins => $2) AND site_id = ANY($1::int[]) ORDER BY started_at LIMIT 200`, [siteIds, LONG_OUTAGE_MIN])).rows;
  const assets = (await q(`SELECT site_id, device_id, ip, rack_id, started_at FROM incidents WHERE resolved_at IS NULL AND device_kind='asset'
    AND site_id = ANY($1::int[]) ORDER BY started_at LIMIT 300`, [siteIds])).rows;
  const site = (id) => ({ siteId: id, siteCode: sites[id]?.code, siteName: sites[id]?.name });
  return [
    ...infra.map((x) => ({ level: 'critical', type: `${x.device_kind}_down`, ...site(x.site_id), since: x.started_at,
      title: `${KIND_TH[x.device_kind]} ${x.device_id} ดับ`, detail: `IP ${x.ip || '—'} · ตู้ ${x.rack_id || '—'}`, device: x.device_id })),
    ...agg.map((x) => ({ level: x.n >= 5 ? 'critical' : 'high', type: 'aggregation', ...site(x.site_id), since: x.since,
      title: `จุดเชื่อมรวม ${x.switch_stk}: กล้องออฟไลน์พร้อมกัน ${x.n} ตัว`, detail: `ตู้ ${x.rack_id || '—'} · ${x.devices.slice(0, 8).join(', ')}${x.n > 8 ? ' …' : ''}`,
      device: x.switch_stk, count: x.n })),
    ...assets.map((x) => ({ level: 'high', type: 'asset_down', ...site(x.site_id), since: x.started_at,
      title: `ครุภัณฑ์ ${x.device_id} ออฟไลน์`, detail: `IP ${x.ip || '—'}${x.rack_id ? ` · จุด ${x.rack_id}` : ''}`, device: x.device_id })),
    ...long.map((x) => ({ level: 'medium', type: 'long_outage', ...site(x.site_id), since: x.started_at,
      title: `${x.device_id} ดับนานกว่า ${Math.round(LONG_OUTAGE_MIN / 60)} ชั่วโมง`, detail: `IP ${x.ip || '—'}`, device: x.device_id })),
  ];
}

const incidentApi = (r) => ({
  id: String(r.id), deviceKind: r.device_kind, deviceId: r.device_id, ip: r.ip, floor: r.floor, switchStk: r.switch_stk, rackId: r.rack_id,
  source: r.source, startedAt: r.started_at, resolvedAt: r.resolved_at, minutes: Math.round(Number(r.minutes)), cause: r.cause, action: r.action,
  updatedBy: r.updated_by_name || null, updatedAt: r.updated_at,
});
const MINUTES = 'EXTRACT(EPOCH FROM (coalesce(i.resolved_at, now()) - i.started_at)) / 60';

function range(query) {
  const now = Date.now();
  const to = query.to ? Date.parse(query.to) : now;
  const from = query.from ? Date.parse(query.from) : to - 30 * 86400000;
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw Object.assign(new Error('ช่วงวันที่ไม่ถูกต้อง'), { status: 400 });
  if (to - from > 400 * 86400000) throw Object.assign(new Error('ช่วงวันที่ยาวได้ไม่เกิน 400 วัน'), { status: 400 });
  return { from: new Date(from), to: new Date(to) };
}

// ------------------------------------------------------------------ รายงาน 4 แบบตามคลิป
async function buildReport(type, site, reg, query) {
  const sub = (extra = '') => `${site.province_name} · ${site.code} ${site.name}${extra}`;
  const cams = reg?.cameras || [];
  const floorName = Object.fromEntries((reg?.floors || []).map((f) => [f.floor, f.name]));
  if (type === 'offline') {
    const rows = (await q(`SELECT i.*, ${MINUTES} AS minutes FROM incidents i WHERE site_id=$1 AND resolved_at IS NULL
      ORDER BY device_kind DESC, started_at`, [site.id])).rows;
    const today = (await q(`SELECT count(*)::int AS n FROM incidents WHERE site_id=$1 AND started_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok'`, [site.id])).rows[0].n;
    return {
      title: 'รายงานอุปกรณ์ดับประจำวัน', subtitle: sub(` · ณ ${fmtDT(new Date())}`),
      summary: [['อุปกรณ์ที่ยังดับอยู่', `${rows.length} รายการ`], ['เหตุที่เกิดวันนี้', `${today} ครั้ง`], ['กล้องในทะเบียน', `${cams.length} ตัว`]],
      columns: [{ key: 'kind', label: 'ประเภท', width: 0.7 }, { key: 'device_id', label: 'อุปกรณ์', width: 2 }, { key: 'ip', label: 'IP', width: 1.1 },
        { key: 'floor', label: 'ชั้น', width: 0.9 }, { key: 'switch_stk', label: 'Switch', width: 1.4 }, { key: 'started_at', label: 'เริ่มดับ', width: 1.2 },
        { key: 'mins', label: 'ดับมาแล้ว (นาที)', width: 0.9, align: 'right' }, { key: 'cause', label: 'สาเหตุ / การแก้ไข', width: 2.4 }],
      rows: rows.map((r) => ({ ...r, kind: KIND_TH[r.device_kind], floor: floorName[r.floor] || r.floor || '', mins: Math.round(r.minutes),
        cause: [r.cause, r.action].filter(Boolean).join(' / '), _highlight: r.device_kind !== 'camera' })),
    };
  }
  if (type === 'sla') {
    const { from, to } = range(query);
    const rows = (await q(`SELECT i.*, EXTRACT(EPOCH FROM (least(coalesce(i.resolved_at, now()), $3) - greatest(i.started_at, $2))) / 60 AS minutes
      FROM incidents i WHERE site_id=$1 AND started_at <= $3 AND coalesce(resolved_at, now()) >= $2 ORDER BY started_at DESC`, [site.id, from, to])).rows;
    const camMin = rows.filter((r) => r.device_kind === 'camera').reduce((a, r) => a + Math.max(0, Number(r.minutes)), 0);
    const possible = cams.length * ((to - from) / 60000);
    return {
      title: 'ประวัติข้อขัดข้องและ SLA', subtitle: sub(` · ${fmtDT(from)} ถึง ${fmtDT(to)}`),
      summary: [['จำนวนเหตุ', `${rows.length} ครั้ง`], ['เวลากล้องดับรวม', `${Math.round(camMin)} นาที (${(camMin / 60).toFixed(1)} ชม.)`],
        ['ความพร้อมใช้งานกล้อง (Availability)', possible ? `${(100 - (camMin / possible) * 100).toFixed(3)}%` : '–']],
      columns: [{ key: 'kind', label: 'ประเภท', width: 0.7 }, { key: 'device_id', label: 'อุปกรณ์', width: 1.9 }, { key: 'ip', label: 'IP', width: 1.1 },
        { key: 'started_at', label: 'เริ่มดับ', width: 1.2 }, { key: 'end', label: 'กลับมาออนไลน์', width: 1.2 }, { key: 'mins', label: 'นาที', width: 0.6, align: 'right' },
        { key: 'cause', label: 'สาเหตุ', width: 1.8 }, { key: 'action', label: 'การแก้ไข', width: 1.8 }],
      rows: rows.map((r) => ({ ...r, kind: KIND_TH[r.device_kind], end: r.resolved_at ? fmtDT(r.resolved_at) : 'ยังไม่กลับมา', mins: Math.round(r.minutes),
        _highlight: !r.resolved_at })),
    };
  }
  if (type === 'assets') {
    const swByStk = Object.fromEntries((reg?.switches || []).map((s) => [s.switch_stk, s]));
    return {
      title: 'ทะเบียนทรัพย์สินกล้องและผังพอร์ตเครือข่าย', subtitle: sub(` · ทะเบียน ณ ${fmtDT(new Date())}`),
      summary: [['กล้อง', `${cams.length} ตัว (PTZ ${cams.filter((c) => c.type === 'PTZ').length} · FIX ${cams.filter((c) => c.type !== 'PTZ').length})`],
        ['Switch', `${reg?.switches?.length || 0} ตัว`], ['NVR', `${reg?.nvrs?.length || 0} เครื่อง`], ['ตู้ Rack', `${reg?.racks?.length || 0} ตู้`]],
      columns: [{ key: 'stk_code', label: 'รหัส STK', width: 1.1 }, { key: 'camera_name', label: 'ชื่อกล้อง (ID)', width: 1.9 }, { key: 'type', label: 'ประเภท', width: 0.6 },
        { key: 'ip', label: 'IP Address', width: 1 }, { key: 'loc', label: 'โซน / ชั้น / จุด', width: 1.6 }, { key: 'sw', label: 'Switch / Port', width: 1.7 },
        { key: 'nvr', label: 'NVR / CH', width: 1.3 }],
      rows: [...cams].sort((a, b) => a.floor - b.floor || String(a.camera_name).localeCompare(String(b.camera_name))).map((c) => ({
        ...c, loc: `${floorName[c.floor] || `ชั้น ${c.floor}`}${c.point_no !== '' ? ` · จุด ${c.point_no}` : ''}`,
        sw: c.switch_stk ? `${c.switch_stk}${swByStk[c.switch_stk]?.rack_id ? ` (${swByStk[c.switch_stk].rack_id})` : ''} / Port ${c.switch_port || '–'}` : '–',
        nvr: c.nvr_code ? `${c.nvr_code} / CH ${c.nvr_channel || '–'}` : '–',
      })),
    };
  }
  if (type === 'risk') {
    const { from, to } = range(query);
    const stats = Object.fromEntries((await q(`SELECT switch_stk,
        count(*) FILTER (WHERE device_kind='camera')::int AS cam_incidents,
        coalesce(sum(EXTRACT(EPOCH FROM (least(coalesce(resolved_at, now()), $3) - greatest(started_at, $2))) / 60) FILTER (WHERE device_kind='camera'), 0) AS cam_minutes,
        count(*) FILTER (WHERE device_kind='switch')::int AS sw_incidents
      FROM incidents WHERE site_id=$1 AND switch_stk<>'' AND started_at <= $3 AND coalesce(resolved_at, now()) >= $2 GROUP BY 1`, [site.id, from, to])).rows
      .map((r) => [r.switch_stk, r]));
    // เหตุที่กล้องหลายตัวใต้ Switch เดียวดับในรอบ RE-PING เดียวกัน = เหตุจุดเชื่อมรวม
    const aggr = Object.fromEntries((await q(`SELECT switch_stk, count(*)::int AS events, max(n)::int AS worst FROM (
        SELECT switch_stk, started_at, count(*) AS n FROM incidents WHERE site_id=$1 AND device_kind='camera' AND switch_stk<>''
          AND started_at BETWEEN $2 AND $3 GROUP BY 1,2 HAVING count(*) >= $4) t GROUP BY 1`, [site.id, from, to, AGGREGATION_MIN])).rows
      .map((r) => [r.switch_stk, r]));
    const rows = (reg?.switches || []).map((s) => {
      const st = stats[s.switch_stk] || {};
      const ag = aggr[s.switch_stk] || {};
      const camsOn = cams.filter((c) => c.switch_stk === s.switch_stk).length;
      const score = camsOn * 2 + (ag.events || 0) * 10 + (st.sw_incidents || 0) * 15 + Math.round((st.cam_minutes || 0) / 60);
      return { switch_stk: s.switch_stk, ip: s.ip, rack_id: s.rack_id, cams: camsOn, ports: `${camsOn}/${s.ports || '–'}`,
        sw_incidents: st.sw_incidents || 0, cam_incidents: st.cam_incidents || 0, cam_minutes: Math.round(st.cam_minutes || 0),
        events: ag.events || 0, worst: ag.worst || 0, score, level: score >= 60 ? 'สูง' : score >= 25 ? 'ปานกลาง' : 'ต่ำ', _highlight: score >= 60 };
    }).sort((a, b) => b.score - a.score);
    return {
      title: 'วิเคราะห์จุดเสี่ยงสวิตช์ (Single Point of Failure)', subtitle: sub(` · ${fmtDT(from)} ถึง ${fmtDT(to)}`),
      summary: [['เกณฑ์', `จุดเชื่อมรวม = กล้องใต้ Switch เดียวดับพร้อมกันตั้งแต่ ${AGGREGATION_MIN} ตัว · คะแนน = กล้องที่พึ่งพา×2 + เหตุรวม×10 + Switch ดับ×15 + ชั่วโมงกล้องดับ`]],
      columns: [{ key: 'switch_stk', label: 'Switch', width: 1.5 }, { key: 'ip', label: 'IP', width: 1 }, { key: 'rack_id', label: 'ตู้', width: 0.9 },
        { key: 'ports', label: 'กล้อง/พอร์ต', width: 0.8, align: 'right' }, { key: 'sw_incidents', label: 'Switch ดับ (ครั้ง)', width: 0.8, align: 'right' },
        { key: 'events', label: 'เหตุจุดรวม (ครั้ง)', width: 0.8, align: 'right' }, { key: 'worst', label: 'ดับพร้อมกันสูงสุด', width: 0.8, align: 'right' },
        { key: 'cam_minutes', label: 'นาทีกล้องดับรวม', width: 0.9, align: 'right' }, { key: 'score', label: 'คะแนน', width: 0.6, align: 'right' },
        { key: 'level', label: 'ระดับความเสี่ยง', width: 0.8 }],
      rows,
    };
  }
  return null;
}
export const REPORT_TYPES = { offline: 'อุปกรณ์ดับประจำวัน', sla: 'ประวัติข้อขัดข้อง SLA', assets: 'ทะเบียนทรัพย์สิน', risk: 'วิเคราะห์จุดเสี่ยงสวิตช์' };

export function createOpsRouter({ getSite, currentRegister, audit, httpError, intParam }) {
  const r = express.Router();

  r.get('/sites/:id/incidents', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const params = [site.id];
    const where = ['i.site_id=$1'];
    if (req.query.status === 'open') where.push('i.resolved_at IS NULL');
    if (req.query.device) { params.push(String(req.query.device)); where.push(`i.device_id=$${params.length}`); }
    if (req.query.from || req.query.to) {
      const { from, to } = range(req.query);
      params.push(from, to);
      where.push(`i.started_at <= $${params.length} AND coalesce(i.resolved_at, now()) >= $${params.length - 1}`);
    }
    const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 200));
    const rows = (await q(`SELECT i.*, ${MINUTES} AS minutes, u.username AS updated_by_name FROM incidents i LEFT JOIN users u ON u.id=i.updated_by
      WHERE ${where.join(' AND ')} ORDER BY i.resolved_at IS NULL DESC, i.started_at DESC LIMIT ${limit}`, params)).rows;
    res.json(rows.map(incidentApi));
  });

  r.patch('/sites/:id/incidents/:iid', requireRole('operator'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const iid = intParam(req.params.iid, 'incident');
    const b = req.body || {};
    const cause = String(b.cause ?? '').trim().slice(0, 1000);
    const action = String(b.action ?? '').trim().slice(0, 1000);
    const row = (await q(`UPDATE incidents SET cause=$3, action=$4, updated_by=$5, updated_at=now() WHERE id=$2 AND site_id=$1
      RETURNING *, ${MINUTES.replace(/i\./g, '')} AS minutes`, [site.id, iid, cause, action, req.user.id])).rows[0];
    if (!row) throw httpError(404, 'ไม่พบรายการ');
    await audit(req, 'incident_note', { siteId: site.id, target: row.device_id, detail: { incident: iid, cause, action } });
    res.json(incidentApi(row));
  });

  r.get('/sites/:id/alerts', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    res.json(await alertsFor([site.id]));
  });
  r.get('/alerts', requireRole('viewer'), async (req, res) => {
    const ids = (await q('SELECT id, province_id FROM sites WHERE NOT archived')).rows.filter((s) => canSeeProvince(req.user, s.province_id)).map((s) => s.id);
    res.json(await alertsFor(ids));
  });

  r.get('/sites/:id/devices/:dev/notes', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const rows = (await q(`SELECT n.*, u.username, u.display_name FROM maintenance_notes n LEFT JOIN users u ON u.id=n.created_by
      WHERE site_id=$1 AND device_id=$2 ORDER BY id DESC LIMIT 100`, [site.id, String(req.params.dev)])).rows;
    res.json(rows.map((n) => ({ id: String(n.id), note: n.note, by: n.display_name || n.username || '', at: n.created_at })));
  });
  r.post('/sites/:id/devices/:dev/notes', requireRole('operator'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const note = String(req.body?.note || '').trim();
    if (!note) throw httpError(400, 'กรอกบันทึกก่อน');
    if (note.length > 2000) throw httpError(400, 'บันทึกยาวเกิน 2,000 ตัวอักษร');
    const dev = String(req.params.dev).slice(0, 200);
    const n = (await q('INSERT INTO maintenance_notes (site_id, device_id, note, created_by) VALUES ($1,$2,$3,$4) RETURNING *',
      [site.id, dev, note, req.user.id])).rows[0];
    await audit(req, 'maintenance_note', { siteId: site.id, target: dev, detail: { note: note.slice(0, 200) } });
    res.status(201).json({ id: String(n.id), note: n.note, by: req.user.display_name || req.user.username, at: n.created_at });
  });

  // จุดติดตั้งครุภัณฑ์จากทะเบียนสินทรัพย์ ที่อยู่ในสถานที่ที่เชื่อมกับไซต์นี้ (แสดงบนผัง 3 มิติ)
  r.get('/sites/:id/asset-points', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    const rows = (await q(`WITH RECURSIVE sub AS (SELECT location_id FROM locations WHERE site_id=$1
        UNION ALL SELECT l.location_id FROM locations l JOIN sub ON l.parent_location_id=sub.location_id)
      SELECT e.equipment_id, e.asset_tag, e.equipment_name, e.lifecycle_status, e.operational_status, e.point_code, e.pos_floor, e.pos_x_m, e.pos_y_m,
        t.type_code, t.type_name, l.location_name,
        (SELECT started_at FROM incidents x WHERE x.site_id=$1 AND x.device_kind='asset' AND x.device_id=e.asset_tag AND x.resolved_at IS NULL) AS down_since,
        (SELECT identifier_value FROM equipment_identifiers i WHERE i.equipment_id=e.equipment_id AND i.identifier_type='IP' ORDER BY is_primary DESC LIMIT 1) AS ip
      FROM equipment e JOIN equipment_types t USING (equipment_type_id) LEFT JOIN locations l ON l.location_id=e.location_id
      WHERE e.location_id IN (SELECT location_id FROM sub) AND e.pos_floor IS NOT NULL AND e.lifecycle_status <> 'DISPOSED'
      ORDER BY e.pos_floor, e.point_code, t.type_code, e.asset_tag LIMIT 5000`, [site.id])).rows;
    const points = new Map();
    for (const x of rows) {
      const key = `${x.pos_floor}|${x.point_code || `${x.pos_x_m},${x.pos_y_m}`}`;
      if (!points.has(key)) {
        points.set(key, { key, pointCode: x.point_code || '', floor: x.pos_floor, x: Number(x.pos_x_m), y: Number(x.pos_y_m), locationName: x.location_name, items: [] });
      }
      points.get(key).items.push({ equipmentId: x.equipment_id, assetTag: x.asset_tag, name: x.equipment_name, typeCode: x.type_code, typeName: x.type_name,
        ip: x.ip, lifecycle: x.lifecycle_status, operational: x.operational_status, downSince: x.down_since });
    }
    res.json([...points.values()]);
  });

  r.get('/sites/:id/reports/:type', requireRole('viewer'), async (req, res) => {
    const site = await getSite(req, req.params.id);
    if (!REPORT_TYPES[req.params.type]) throw httpError(404, 'ไม่พบรายงาน');
    const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
    const reg = (await currentRegister(site.id))?.data;
    const report = await buildReport(req.params.type, site, reg, req.query);
    const buf = format === 'pdf' ? await toPdf(report) : await toXlsx(report);
    await audit(req, 'report', { siteId: site.id, target: `${req.params.type}.${format}` });
    const name = `report_${site.code}_${req.params.type}_${new Date().toISOString().slice(0, 10)}.${format}`;
    res.set({
      'Content-Type': format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}"`,
    }).send(buf);
  });

  return r;
}
