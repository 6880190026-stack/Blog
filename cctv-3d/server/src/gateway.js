// ตัวกลางไปหา Gateway ของแต่ละไซต์ (resources/03-gateway-api.md)
// ไซต์ที่ยังไม่ตั้ง gateway_url ทำงานในโหมดจำลอง เพื่อให้ทดลองระบบได้ก่อนต่อกล้องจริง
import { config } from './config.js';

const simRebooted = new Map(); // site_id → Set(camera_name)

async function call(site, path, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), config.gatewayTimeoutMs);
  try {
    const res = await fetch(site.gateway_url.replace(/\/+$/, '') + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(site.gateway_token ? { Authorization: `Bearer ${site.gateway_token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      redirect: 'error',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || `Gateway ตอบ HTTP ${res.status}`);
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Gateway ไม่ตอบภายในเวลาที่กำหนด');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export const isSimulated = (site) => !site.gateway_url && !site.agent_token_hash;

/** คืน {mode, cameras:{name:'on'|'off'|'unk'}, switches:{}, nvrs:{}, assets:{ip:'on'|'off'|'unk'}}
 *  assetIps = IP ของครุภัณฑ์ในอาคาร (จากทะเบียนครุภัณฑ์) ตรวจพร้อมกันในรอบเดียว */
export async function ping(site, reg, assetIps = []) {
  if (isSimulated(site)) {
    const sim = reg.simulate || {};
    const fixed = simRebooted.get(site.id) || new Set();
    const offCam = new Set((sim.offline_cameras || []).filter((n) => !fixed.has(n)));
    const offSw = new Set(sim.offline_switches || []);
    const switches = Object.fromEntries(reg.switches.map((s) => [s.switch_stk, offSw.has(s.switch_stk) ? 'off' : 'on']));
    const cameras = Object.fromEntries(reg.cameras.map((c) => [c.camera_name,
      !c.ip ? 'unk' : offCam.has(c.camera_name) || switches[c.switch_stk] === 'off' ? 'off' : 'on']));
    const nvrs = Object.fromEntries(reg.nvrs.map((n) => [n.nvr_code, 'on']));
    const offIp = new Set(sim.offline_ips || []);
    const assets = Object.fromEntries(assetIps.map((ip) => [ip, offIp.has(ip) ? 'off' : 'on']));
    return { mode: 'simulated', cameras, switches, nvrs, assets };
  }
  const ips = [...new Set([...reg.cameras, ...reg.switches, ...reg.nvrs].map((d) => d.ip).filter(Boolean).concat(assetIps))];
  const { results = {} } = await call(site, '/api/ping', { ips });
  const st = (ip) => (ip && ip in results ? (results[ip] ? 'on' : 'off') : 'unk');
  return {
    mode: 'gateway',
    cameras: Object.fromEntries(reg.cameras.map((c) => [c.camera_name, st(c.ip)])),
    switches: Object.fromEntries(reg.switches.map((s) => [s.switch_stk, st(s.ip)])),
    nvrs: Object.fromEntries(reg.nvrs.map((n) => [n.nvr_code, st(n.ip)])),
    assets: Object.fromEntries(assetIps.map((ip) => [ip, st(ip)])),
  };
}

const clampUnit = (v) => Math.max(-1, Math.min(1, Number(v) || 0));

/** คำสั่งกล้อง: sync-time | reboot | ptz | preset */
export async function cameraCommand(site, cam, action, params = {}) {
  if (isSimulated(site)) {
    if (action === 'reboot') {
      if (!simRebooted.has(site.id)) simRebooted.set(site.id, new Set());
      simRebooted.get(site.id).add(cam.camera_name);
    }
    return { ok: true, simulated: true };
  }
  const ip = encodeURIComponent(cam.ip);
  switch (action) {
    case 'sync-time': return call(site, `/api/cameras/${ip}/sync-time`);
    case 'reboot': return call(site, `/api/cameras/${ip}/reboot`);
    case 'ptz': return call(site, `/api/cameras/${ip}/ptz`, {
      pan: clampUnit(params.pan), tilt: clampUnit(params.tilt), zoom: clampUnit(params.zoom), durationMs: 500,
    });
    case 'preset': {
      const n = Math.trunc(Number(params.preset));
      if (!(n >= 1 && n <= 255)) throw Object.assign(new Error('preset ต้องเป็น 1–255'), { status: 400 });
      return call(site, `/api/cameras/${ip}/preset/${n}`);
    }
    default: throw Object.assign(new Error('คำสั่งไม่รู้จัก'), { status: 400 });
  }
}

export function resetSimulation(siteId) { simRebooted.delete(siteId); }
