// ทะเบียนอุปกรณ์: คอลัมน์ การแปลงค่า และการตรวจความถูกต้อง
// ใช้ร่วมกันทั้งเซิร์ฟเวอร์ (ตอน IMPORT/บันทึก) และเบราว์เซอร์ (ตอนแก้ไข) เพื่อให้กติกาตรงกันที่เดียว

export const SHEETS = {
  Floors: ['floor', 'name', 'plan_file', 'width_m', 'depth_m', 'elevation_m'],
  Racks: ['rack_id', 'name', 'floor', 'x_m', 'y_m', 'uplink_to'],
  Switches: ['switch_stk', 'ip', 'rack_id', 'ports', 'sfp_ports', 'surge_stk', 'psu_sn'],
  NVRs: ['nvr_code', 'ip', 'rack_id', 'channels'],
  Cameras: ['camera_name', 'type', 'stk_code', 'ip', 'floor', 'point_no', 'x_m', 'y_m', 'direction_deg', 'fov_deg',
    'range_m', 'stream_url', 'switch_stk', 'switch_port', 'rack_id', 'nvr_code', 'nvr_channel', 'in_out', 'cable_path'],
};
export const KEYS = { Floors: 'floors', Racks: 'racks', Switches: 'switches', NVRs: 'nvrs', Cameras: 'cameras' };

const NUMERIC = new Set(['floor', 'width_m', 'depth_m', 'elevation_m', 'x_m', 'y_m', 'ports', 'sfp_ports', 'channels',
  'point_no', 'direction_deg', 'fov_deg', 'range_m', 'switch_port', 'nvr_channel']);
const MAX_ROWS = 5000;
const MAX_TEXT = 300;
/** เส้นทางสาย LAN ที่ลากเอง: จุด x,y (เมตรบนผัง) คั่นด้วย ; ไม่เกิน 50 จุด */
const CABLE_PATH = /^-?\d+(\.\d+)?,-?\d+(\.\d+)?(;-?\d+(\.\d+)?,-?\d+(\.\d+)?){0,49}$/;
export function parseCablePath(v) {
  if (!v || !CABLE_PATH.test(String(v))) return [];
  return String(v).split(';').map((p) => p.split(',').map(Number)).map(([x, y]) => ({ x, y }));
}
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** แปลงแถวดิบ (จาก Excel หรือ JSON) ให้มีเฉพาะคอลัมน์ที่รู้จัก ค่าตัวเลขเป็น number ค่าว่างเป็น '' */
export function normalizeRow(row, cols) {
  const o = {};
  for (const k of cols) {
    let v = row?.[k];
    if (v === undefined || v === null) v = '';
    if (typeof v === 'string') v = v.trim();
    if (NUMERIC.has(k)) {
      if (v === '') o[k] = '';
      else { const n = Number(v); o[k] = Number.isFinite(n) ? n : NaN; }
    } else {
      o[k] = String(v).slice(0, k === 'cable_path' ? 1000 : MAX_TEXT);
    }
  }
  return o;
}

/** ทำให้ทะเบียนทั้งชุดอยู่ในรูปมาตรฐาน และเติมค่าเริ่มต้นที่ขาด */
export function normalizeRegister(input) {
  const reg = {};
  for (const [sheet, cols] of Object.entries(SHEETS)) {
    const rows = Array.isArray(input?.[KEYS[sheet]]) ? input[KEYS[sheet]] : [];
    reg[KEYS[sheet]] = rows.slice(0, MAX_ROWS).map((r) => normalizeRow(r, cols))
      .filter((r) => Object.values(r).some((v) => v !== ''));
  }
  for (const c of reg.cameras) {
    const f = reg.floors.find((x) => x.floor === c.floor);
    if (f) {
      if (c.x_m === '') c.x_m = f.width_m / 2;
      if (c.y_m === '') c.y_m = f.depth_m / 2;
    }
    if (c.type) c.type = String(c.type).toUpperCase();
    if (c.direction_deg === '') c.direction_deg = 0;
    if (c.fov_deg === '') c.fov_deg = 90;
    if (c.range_m === '') c.range_m = 7;
    if (c.in_out === '') c.in_out = 'in';
  }
  for (const f of reg.floors) {
    if (f.name === '') f.name = `ชั้น ${f.floor}`;
    if (f.elevation_m === '') f.elevation_m = 0;
  }
  // ช่องจำลองสถานะ (ใช้เมื่อไซต์ยังไม่มี Gateway) เก็บต่อได้ ไม่บังคับ
  if (input?.simulate && typeof input.simulate === 'object') {
    reg.simulate = {
      offline_cameras: (input.simulate.offline_cameras || []).map(String).slice(0, 500),
      offline_switches: (input.simulate.offline_switches || []).map(String).slice(0, 500),
      offline_ips: (input.simulate.offline_ips || []).map(String).slice(0, 2000),
    };
  }
  return reg;
}

/** ตรวจทะเบียน คืน {errors, warnings} — มี errors แล้วห้ามบันทึก */
export function validateRegister(reg) {
  const errors = [], warnings = [];
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  for (const [sheet, cols] of Object.entries(SHEETS)) {
    for (const r of reg[KEYS[sheet]]) {
      for (const k of cols) if (Number.isNaN(r[k])) errors.push(`${sheet}: ค่า ${k} ต้องเป็นตัวเลข (${r[cols[0]] || 'แถวไม่มีรหัส'})`);
    }
  }
  if (!reg.floors.length) errors.push('ต้องมีอย่างน้อย 1 ชั้นในชีต Floors');
  const floors = new Set();
  for (const f of reg.floors) {
    if (!num(f.floor)) { errors.push('Floors: ทุกแถวต้องมีเลขชั้น'); continue; }
    if (floors.has(f.floor)) errors.push(`Floors: ชั้น ${f.floor} ซ้ำ`);
    floors.add(f.floor);
    if (!(f.width_m > 0 && f.depth_m > 0)) errors.push(`ชั้น ${f.floor}: ต้องมี width_m และ depth_m มากกว่า 0 เพื่อตั้งสเกล`);
  }
  const uniq = (list, key, label) => {
    const seen = new Set();
    for (const r of list) {
      if (!r[key]) { errors.push(`${label}: มีแถวที่ไม่มี ${key}`); continue; }
      if (seen.has(r[key])) errors.push(`${label}: ${key} ซ้ำ ${r[key]}`);
      seen.add(r[key]);
    }
    return seen;
  };
  const racks = uniq(reg.racks, 'rack_id', 'Racks');
  uniq(reg.switches, 'switch_stk', 'Switches');
  const nvrs = uniq(reg.nvrs, 'nvr_code', 'NVRs');
  uniq(reg.cameras, 'camera_name', 'Cameras');
  const sws = Object.fromEntries(reg.switches.map((s) => [s.switch_stk, s]));

  const ips = {};
  for (const d of [...reg.cameras, ...reg.switches, ...reg.nvrs]) {
    const id = d.camera_name || d.switch_stk || d.nvr_code;
    if (!d.ip) { if (d.camera_name) warnings.push(`${id}: ไม่มี IP (RE-PING ตรวจไม่ได้)`); continue; }
    if (!IPV4.test(d.ip)) errors.push(`${id}: IP ไม่ถูกรูปแบบ (${d.ip})`);
    if (ips[d.ip]) errors.push(`IP ซ้ำ ${d.ip}: ${ips[d.ip]} กับ ${id}`); else ips[d.ip] = id;
  }
  for (const r of reg.racks) {
    if (!floors.has(r.floor)) errors.push(`ตู้ ${r.rack_id}: ชั้น ${r.floor} ไม่มีในชีต Floors`);
    if (r.uplink_to && !racks.has(r.uplink_to)) warnings.push(`ตู้ ${r.rack_id}: uplink_to ${r.uplink_to} ไม่มีในชีต Racks`);
  }
  for (const s of reg.switches) if (s.rack_id && !racks.has(s.rack_id)) errors.push(`Switch ${s.switch_stk}: rack_id ${s.rack_id} ไม่มีในชีต Racks`);
  for (const n of reg.nvrs) if (n.rack_id && !racks.has(n.rack_id)) errors.push(`NVR ${n.nvr_code}: rack_id ${n.rack_id} ไม่มีในชีต Racks`);
  const portUse = {};
  for (const c of reg.cameras) {
    const id = c.camera_name;
    if (!floors.has(c.floor)) errors.push(`${id}: ชั้น ${c.floor} ไม่มีในชีต Floors`);
    if (c.type && !['FIX', 'PTZ'].includes(c.type)) warnings.push(`${id}: type ควรเป็น FIX หรือ PTZ`);
    if (c.cable_path && !CABLE_PATH.test(String(c.cable_path))) errors.push(`${id}: cable_path ต้องเป็นจุด x,y คั่นด้วย ; เช่น 12.5,3;12.5,8 (ไม่เกิน 50 จุด)`);
    if (c.stream_url && !/^https?:\/\//i.test(c.stream_url)) warnings.push(`${id}: stream_url ควรขึ้นต้นด้วย http:// หรือ https://`);
    if (c.rack_id && !racks.has(c.rack_id)) errors.push(`${id}: rack_id ${c.rack_id} ไม่มีในชีต Racks`);
    if (c.switch_stk && !sws[c.switch_stk]) errors.push(`${id}: switch_stk ${c.switch_stk} ไม่มีในชีต Switches`);
    if (c.nvr_code && !nvrs.has(c.nvr_code)) errors.push(`${id}: nvr_code ${c.nvr_code} ไม่มีในชีต NVRs`);
    const sw = sws[c.switch_stk];
    if (sw && c.rack_id && sw.rack_id !== c.rack_id) warnings.push(`${id}: Switch อยู่ตู้ ${sw.rack_id} แต่กล้องระบุตู้ ${c.rack_id}`);
    if (sw && num(c.switch_port) && num(sw.ports) && c.switch_port > sw.ports) errors.push(`${id}: พอร์ต ${c.switch_port} เกินจำนวนพอร์ตของ ${c.switch_stk}`);
    if (c.switch_stk && c.switch_port !== '') {
      const key = `${c.switch_stk}#${c.switch_port}`;
      if (portUse[key]) errors.push(`พอร์ตซ้ำ ${c.switch_stk} พอร์ต ${c.switch_port}: ${portUse[key]} กับ ${id}`);
      else portUse[key] = id;
    }
  }
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
}

/** ทะเบียนเริ่มต้นของไซต์ใหม่: มีแต่ชั้น */
export function emptyRegister(floorCount, width, depth) {
  const floors = [];
  for (let f = 1; f <= floorCount; f++) {
    floors.push({ floor: f, name: `ชั้น ${f}`, plan_file: `F${f}`, width_m: width, depth_m: depth, elevation_m: (f - 1) * 4 });
  }
  return { floors, racks: [], switches: [], nvrs: [], cameras: [] };
}
