// ไอคอนลายเส้นประจำประเภทครุภัณฑ์ (แบบเดียวกับผัง PDF ของกรมธนารักษ์) ใช้ในผัง 2D ที่พิมพ์ คำอธิบายสัญลักษณ์ และตาราง
// ทุกไอคอนวาดในกรอบ 24×24 เส้นอย่างเดียว สีเส้นตามประเภท
import { typeColor } from './type-colors.js';

const GROUP = {
  computer: ['C', 'MAC'], aio: ['AIO'], laptop: ['NB'], tablet: ['TB', 'PP'], monitor: ['M', 'ML', 'TV', 'VW'],
  ups: ['U', 'W'], printer: ['PL', 'PC', 'DP', 'PB', 'PT', 'PO', 'COPY', 'PD'], scanner: ['SC', 'SR', 'HC'],
  network: ['SW', 'H', 'R', 'RO', 'MO', 'ME', 'IP', 'WM', 'AP', 'CON'], rack: ['RA'],
  server: ['SE', 'TS', 'ST', 'NAS', 'TAPE', 'VP'], disk: ['ED', 'EX', 'SSD', 'RAM', 'RAD', 'B'],
  shield: ['SSL', 'IDS', 'IPS', 'FW', 'FH', 'FO', 'AC'], projector: ['PJ'], board: ['SB'], camera: ['CAM', 'VDO', 'TE', 'SL'],
};
const KIND = Object.fromEntries(Object.entries(GROUP).flatMap(([k, codes]) => codes.map((c) => [c, k])));

const SHAPES = {
  // จอ + เคสแนวตั้งข้างจอ
  computer: '<rect x="1" y="3" width="14" height="10" rx="1"/><path d="M6 16h4M8 13v3"/><rect x="17" y="6" width="6" height="12" rx="1"/><path d="M19 9h2M19 11h2"/><circle cx="20" cy="15" r=".8"/><rect x="1" y="18" width="14" height="4" rx="1"/><path d="M9 20h4"/>',
  aio: '<rect x="2" y="2" width="20" height="14" rx="1.5"/><rect x="4" y="4" width="16" height="10"/><path d="M9 16l-1 5h8l-1-5"/>',
  laptop: '<rect x="4" y="4" width="16" height="11" rx="1"/><path d="M1 19h22l-3-4H4z"/>',
  tablet: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 19h2"/>',
  monitor: '<rect x="1" y="3" width="22" height="14" rx="1"/><path d="M8 21h8M12 17v4"/>',
  ups: '<rect x="6" y="1" width="12" height="22" rx="1.5"/><rect x="8.5" y="4" width="7" height="4"/><path d="M10 13l2-3v3h2l-2 3v-3z"/>',
  printer: '<path d="M6 8V2h12v6"/><rect x="2" y="8" width="20" height="9" rx="1.5"/><rect x="6" y="14" width="12" height="8"/><path d="M8 17h8M8 19.5h6"/><circle cx="18.5" cy="11" r=".9"/>',
  scanner: '<path d="M2 14l4-6h16l-4 6z"/><path d="M2 14v4h16v-4M18 18l4-6v-4"/><path d="M7 11h11"/>',
  network: '<rect x="1" y="8" width="22" height="9" rx="1.5"/><path d="M4 12h2M8 12h2M12 12h2M16 12h2M4 14.5h2M8 14.5h2M12 14.5h2M16 14.5h2"/><path d="M5 8V5M19 8V5"/>',
  rack: '<rect x="4" y="1" width="16" height="22" rx="1"/><path d="M4 6h16M4 11h16M4 16h16M7 3.5h2M7 8.5h2M7 13.5h2M7 18.5h2"/>',
  server: '<rect x="3" y="2" width="18" height="6" rx="1"/><rect x="3" y="9" width="18" height="6" rx="1"/><rect x="3" y="16" width="18" height="6" rx="1"/><path d="M6 5h6M6 12h6M6 19h6"/><circle cx="17" cy="5" r=".9"/><circle cx="17" cy="12" r=".9"/><circle cx="17" cy="19" r=".9"/>',
  disk: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8"/>',
  shield: '<path d="M12 1l9 4v6c0 6-4 10-9 12C7 21 3 17 3 11V5z"/><path d="M8 12l3 3 5-6"/>',
  projector: '<rect x="1" y="7" width="22" height="10" rx="2"/><circle cx="16" cy="12" r="3.2"/><path d="M4 10h5M4 13h5M5 17v3M19 17v3"/>',
  board: '<rect x="1" y="2" width="22" height="15" rx="1"/><path d="M12 17v5M7 22l5-5 5 5"/>',
  camera: '<rect x="2" y="7" width="14" height="10" rx="2"/><path d="M16 10l6-3v10l-6-3"/>',
};

/** สีเส้นของไอคอน: สีประเภท ปรับให้เข้มพอบนกระดาษขาว */
export function iconStroke(code) {
  const c = typeColor(code);
  let [r, g, b] = [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (lum > 140) { const k = 140 / lum; r = Math.round(r * k); g = Math.round(g * k); b = Math.round(b * k); }
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

/** เนื้อไอคอน (ไม่รวม <svg>) ในกรอบ 24×24 ประเภทที่ไม่รู้จัก = กรอบพร้อมรหัสประเภท */
export function iconBody(code) {
  const s = SHAPES[KIND[code]];
  if (s) return s;
  const t = String(code || '?').slice(0, 4).replace(/[&<>"']/g, '');
  return `<rect x="1.5" y="4" width="21" height="16" rx="2.5"/><text x="12" y="15.5" font-size="${t.length > 2 ? 6.5 : 8.5}" text-anchor="middle" stroke="none" fill="currentColor" font-family="sans-serif" font-weight="700">${t}</text>`;
}

/** วางไอคอนในผัง SVG: จุดกลาง (cx, cy) ขนาด size หน่วยของผัง */
export function iconAt(code, cx, cy, size, { ring = false } = {}) {
  const k = size / 24;
  const col = iconStroke(code);
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${k})" color="${col}">`
    + `<rect x="-1" y="-1" width="26" height="26" rx="4" fill="#fff" fill-opacity=".85" stroke="${ring ? '#dc2626' : 'none'}" stroke-width="${ring ? 2.6 : 0}"/>`
    + `<g fill="none" stroke="${col}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${iconBody(code)}</g></g>`;
}

/** ไอคอนเดี่ยวสำหรับคำอธิบายสัญลักษณ์/ตาราง (HTML) */
export function iconSvg(code, px = 16) {
  const col = iconStroke(code);
  return `<svg class="ticon" width="${px}" height="${px}" viewBox="-1 -1 26 26" color="${col}" aria-hidden="true"><g fill="none" stroke="${col}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${iconBody(code)}</g></svg>`;
}
