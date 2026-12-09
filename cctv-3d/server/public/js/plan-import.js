// อ่าน PDF ผังครุภัณฑ์คอมพิวเตอร์รูปแบบกรมธนารักษ์ในเบราว์เซอร์ (pdf.js) แล้วเตรียมข้อมูลสำหรับนำเข้า
// หน้าผังรายชั้น: ป้ายโซน 1A1..1B4 + เลขจุดตัวใหญ่ · หน้าตาราง: C.6302-0310/10.169.11.41/1A2-1
// ไฟล์ไม่ถูกส่งออกนอกเบราว์เซอร์ ส่งไปเฉพาะภาพผังที่ตัดแล้วและรายการครุภัณฑ์ไปที่เซิร์ฟเวอร์ของหน่วยงาน
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

export const TYPE_NAMES = {
  C: 'คอมพิวเตอร์', M: 'จอภาพ', ML: 'จอภาพ LED', AIO: 'คอมพิวเตอร์ All in One', NB: 'โน้ตบุ๊ก', TB: 'แท็บเล็ต', PP: 'Pocket PC',
  SE: 'เครื่องแม่ข่าย', TS: 'Terminal Server', ST: 'Storage', NAS: 'NAS', ED: 'External Disk', SSD: 'SSD', RAM: 'หน่วยความจำ RAM',
  TAPE: 'Tape Device', H: 'Hub', SW: 'Switch', R: 'Router', MO: 'Modem', ME: 'Media Converter', IP: 'IP Sharing', WM: 'Wireless Mesh',
  RA: 'Rack', SSL: 'SSL VPN', IDS: 'IDS', IPS: 'IPS', SR: 'เครื่องอ่านบัตรสมาร์ทการ์ด', HC: 'เครื่องสแกนบาร์โค้ด',
  PL: 'เครื่องพิมพ์เลเซอร์', PC: 'เครื่องพิมพ์สี', DP: 'เครื่องพิมพ์ดอทเมตริกซ์', PB: 'เครื่องพิมพ์สมุดคู่ฝาก', PT: 'เครื่องพิมพ์บาร์โค้ด',
  PO: 'พล็อตเตอร์', SC: 'สแกนเนอร์', COPY: 'เครื่องถ่ายเอกสาร', PJ: 'โปรเจคเตอร์', SB: 'Smart Board', U: 'UPS',
};
const ATTACHED = new Set(['M', 'ML', 'SSD', 'RAM', 'U']);
const ENTRY = /\b([A-Z]{1,5})\s?\.?\s?(\d{4}-\d{3,5})\s*\/\s*([0-9.]+|-)\s*\/\s*(\d+[A-Z]\d+)-(\d+)\b/g;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const ZONE = /^(\d+)([A-Z])(\d+)$/;
const DPI = 150;

/** อ่าน PDF คืนโครงข้อมูลผัง (ยังไม่สร้างภาพ) */
export async function readPlanPdf(file, onProgress = () => {}) {
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: false }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    onProgress(`อ่านหน้า ${n}/${doc.numPages}`);
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items = tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({
      str: i.str.trim(), x: i.transform[4], y: vp.height - i.transform[5], h: i.height, w: i.width,
    }));
    pages.push({ n, page, w: vp.width, h: vp.height, items, text: items.map((i) => i.str).join('\n') });
  }
  const all = pages.map((p) => p.text).join('\n');

  const namesM = all.match(/(?<!รหัส)หน่วยงาน\s*:?\s*\n?\s*:?\s*([^\n]+)/);
  const names = namesM ? namesM[1].replace(/^:\s*/, '').split('/').map((x) => x.trim()).filter(Boolean) : [];
  const codesM = all.match(/รหัสหน่วยงาน[\s\S]{0,20}?:\s*([\d\s/]+)/);
  const codes = codesM ? codesM[1].match(/\d{6,10}/g) || [] : [];
  const bm = all.match(/:\s*([^\n/]+?)\s*\/\s*ชั้น\s*\d+/);
  const building = bm ? bm[1].trim() : 'อาคารสำนักงาน';
  const officeName = names[0] || building;
  const orgs = codes.length && codes.length === names.length ? codes.map((c, i) => ({ code: c, name: names[i] }))
    : [{ code: codes[0] || 'OFFICE', name: officeName }];

  const floors = {};
  const entries = [];
  for (const p of pages) {
    const fm = p.text.match(/ชั้น\s*(\d+)/);
    const floor = fm ? Number(fm[1]) : null;
    const found = [...p.text.matchAll(ENTRY)].map((m) => ({ type: m[1], num: m[2], ip: m[3], zone: m[4], point: Number(m[5]), page: p.n }));
    const zones = p.items.filter((i) => ZONE.test(i.str) && i.h >= 15);
    if (found.length) entries.push(...found);
    else if (zones.length && floor !== null) {
      // กรอบชื่อเรื่องท้ายผังเริ่มที่ "สถานที่" ตัดส่วนนั้นออก
      const title = p.items.filter((i) => /สถานที่|ชั้น\s*\d/.test(i.str)).map((i) => i.y - i.h);
      const titleTop = title.length ? Math.min(...title) : p.h * 0.78;
      const crop = { x0: 12, y0: 12, x1: p.w - 12, y1: Math.max(p.h * 0.4, titleTop - 10) };
      // เลขจุดตัวใหญ่ บางครั้ง pdf.js รวมหลายเลขที่อยู่แนวเดียวกันเป็นข้อความเดียว เช่น "13 10" จึงแยกตามตำแหน่งตัวอักษร
      const points = [];
      for (const i of p.items) {
        if (i.h < 15 || i.y <= crop.y0 || i.y >= crop.y1 || !/^\d{1,3}(\s+\d{1,3})*$/.test(i.str)) continue;
        for (const m of i.str.matchAll(/\d{1,3}/g)) {
          const mid = (m.index + m[0].length / 2) / i.str.length;
          points.push({ num: Number(m[0]), cx: i.x + i.w * mid, cy: i.y - i.h * 0.35 });
        }
      }
      floors[floor] = { page: p.page, pageNo: p.n, crop, zones: zones.map((z) => z.str), points };
    }
  }
  const pm = officeName.match(/พื้นที่\s*(.+)$/);
  return { officeName, building, orgs, floors, entries, provinceGuess: pm ? pm[1].trim() : '', pageCount: doc.numPages };
}

/** สร้างภาพผังชั้นเป็น PNG: พื้นโปร่งใส เส้นสีขาว (ระบบลงสี blueprint ตามโหมดเอง) */
export async function renderFloorPng(info) {
  const scale = DPI / 72;
  const vp = info.page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await info.page.render({ canvasContext: ctx, viewport: vp }).promise;
  const { x0, y0, x1, y1 } = info.crop;
  const cw = Math.round((x1 - x0) * scale), ch = Math.round((y1 - y0) * scale);
  const img = ctx.getImageData(Math.round(x0 * scale), Math.round(y0 * scale), cw, ch);
  const d = img.data;
  for (let k = 0; k < d.length; k += 4) {
    const lum = (d[k] * 299 + d[k + 1] * 587 + d[k + 2] * 114) / 1000;
    d[k] = d[k + 1] = d[k + 2] = 255;
    d[k + 3] = lum > 235 ? 0 : Math.max(110, 255 - lum);
  }
  const out = document.createElement('canvas');
  out.width = cw; out.height = ch;
  out.getContext('2d').putImageData(img, 0, 0);
  return new Promise((res) => out.toBlob(res, 'image/png'));
}

/** แปลงผลอ่านเป็นแถวนำเข้า (OrgUnits / Locations / Equipment) ตามรหัสสำนักงานและขนาดผังที่เลือก */
export function buildImport(plan, { office, province, siteCode, widthM }) {
  const floorDims = {};
  for (const [f, info] of Object.entries(plan.floors)) {
    const { x0, y0, x1, y1 } = info.crop;
    floorDims[f] = { width: widthM, depth: Math.round(widthM * ((y1 - y0) / (x1 - x0)) * 10) / 10 };
  }
  const pos = (floor, num) => {
    const info = plan.floors[floor];
    if (!info) return null;
    const hits = info.points.filter((p) => p.num === num);
    if (hits.length !== 1) return null;
    const { x0, y0, x1, y1 } = info.crop;
    const { width, depth } = floorDims[floor];
    return { x: Math.round(((hits[0].cx - x0) / (x1 - x0)) * width * 100) / 100, y: Math.round(((hits[0].cy - y0) / (y1 - y0)) * depth * 100) / 100 };
  };
  const bld = `${office}-B1`;
  const zones = [...new Set([...plan.entries.map((e) => e.zone), ...Object.values(plan.floors).flatMap((f) => f.zones)])]
    .sort((a, b) => Number(a.match(ZONE)[1]) - Number(b.match(ZONE)[1]) || a.localeCompare(b));
  const floorNums = [...new Set([...zones.map((z) => Number(z.match(ZONE)[1])), ...Object.keys(plan.floors).map(Number)])].sort((a, b) => a - b);
  const locations = [
    { location_code: office, location_name: plan.officeName, location_type: 'SITE', province },
    { location_code: bld, location_name: plan.building, location_type: 'BUILDING', parent_code: office, site_code: siteCode },
    ...floorNums.map((f) => ({ location_code: `${office}-F${f}`, location_name: `${plan.building} ชั้น ${f}`, location_type: 'FLOOR', parent_code: bld })),
    ...zones.map((z) => ({ location_code: `${office}-${z}`, location_name: `โซน ${z}`, location_type: 'ROOM', parent_code: `${office}-F${z.match(ZONE)[1]}` })),
  ];
  const orgUnits = plan.orgs.map((o, i) => ({ org_unit_code: o.code, org_unit_name: o.name, parent_code: i ? plan.orgs[0].code : '' }));
  const byPoint = new Map();
  for (const e of plan.entries) {
    const k = `${e.zone}-${e.point}`;
    if (!byPoint.has(k)) byPoint.set(k, []);
    byPoint.get(k).push(`${e.type}.${e.num}`);
  }
  const seen = new Set();
  const warnings = [];
  const equipment = [];
  for (const e of plan.entries) {
    const tag = `${e.type}.${e.num}`;
    if (seen.has(tag)) { warnings.push(`รหัสซ้ำ ${tag} (หน้า ${e.page}) ข้าม`); continue; }
    seen.add(tag);
    const floor = Number(e.zone.match(ZONE)[1]);
    const p = pos(floor, e.point);
    if (!p) warnings.push(`${tag}: ไม่พบเลขจุด ${e.point} บนผังชั้น ${floor} — ไม่ใส่ตำแหน่ง`);
    const host = byPoint.get(`${e.zone}-${e.point}`).find((t) => /^(C|NB|AIO)\./.test(t));
    equipment.push({
      asset_tag: tag, equipment_name: `${TYPE_NAMES[e.type] || e.type} จุด ${e.zone}-${e.point}`, type_code: e.type, criticality: 'MEDIUM',
      lifecycle_status: 'DEPLOYED', location_code: `${office}-${e.zone}`, owner_org_unit_code: plan.orgs[0].code,
      ip: IPV4.test(e.ip) && e.ip !== '0.0.0.0' ? e.ip : '', description: ATTACHED.has(e.type) && host && host !== tag ? `ติดตั้งร่วมกับ ${host}` : '',
      point_code: `${e.zone}-${e.point}`, pos_floor: p ? floor : '', pos_x_m: p ? p.x : '', pos_y_m: p ? p.y : '',
    });
  }
  const unknown = [...new Set(equipment.map((x) => x.type_code))].filter((t) => !TYPE_NAMES[t]);
  if (unknown.length) warnings.push(`ประเภทที่ไม่รู้จัก: ${unknown.join(', ')} — เพิ่มในข้อมูลอ้างอิงก่อนนำเข้า`);
  const types = {};
  for (const x of equipment) types[x.type_code] = (types[x.type_code] || 0) + 1;
  return { orgUnits, locations, equipment, floorDims, warnings, types, points: byPoint.size };
}
