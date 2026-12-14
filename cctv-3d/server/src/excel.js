// อ่าน/เขียนไฟล์ Excel ทะเบียนอุปกรณ์ (ฝั่งเซิร์ฟเวอร์ ใช้ exceljs)
import ExcelJS from 'exceljs';
import { SHEETS, KEYS } from '../public/js/register.js';

function cellValue(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);          // สูตร
    if ('text' in v) return String(v.text);                  // ลิงก์
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    return '';
  }
  return v;
}

/** อ่าน buffer .xlsx เป็นทะเบียนดิบ คืน {raw, missingSheets} */
export async function readRegisterXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const raw = {}, missingSheets = [];
  for (const sheet of Object.keys(SHEETS)) {
    const ws = wb.getWorksheet(sheet);
    if (!ws) { missingSheets.push(sheet); raw[KEYS[sheet]] = []; continue; }
    const header = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { header[i] = String(cellValue(c.value)).trim(); });
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      if (n === 1 || rows.length >= 5000) return;
      const o = {};
      row.eachCell({ includeEmpty: true }, (c, i) => { if (header[i]) o[header[i]] = cellValue(c.value); });
      rows.push(o);
    });
    raw[KEYS[sheet]] = rows;
  }
  return { raw, missingSheets };
}

/** เขียนทะเบียนเป็น .xlsx (โครงเดียวกับแบบฟอร์ม IMPORT จึงนำกลับเข้าได้ทันที) */
export async function writeRegisterXlsx(reg, meta = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CCTV 3D';
  const info = wb.addWorksheet('README');
  info.addRows([
    ['ทะเบียนอุปกรณ์ส่งออกจากระบบ CCTV 3D'],
    ['จังหวัด', meta.province || ''],
    ['ไซต์', `${meta.siteCode || ''} ${meta.siteName || ''}`],
    ['เวอร์ชัน', meta.version ?? ''],
    ['ส่งออกเมื่อ', new Date().toLocaleString('th-TH')],
    [],
    ['แก้ไขแล้ว IMPORT กลับได้ทันที ห้ามเปลี่ยนชื่อชีตหรือชื่อคอลัมน์แถวแรก ห้ามใส่รหัสผ่านกล้องในไฟล์นี้'],
  ]);
  info.getColumn(1).width = 16;
  info.getColumn(2).width = 50;
  info.getCell('A1').font = { bold: true, size: 14 };
  for (const [sheet, cols] of Object.entries(SHEETS)) {
    const ws = wb.addWorksheet(sheet, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = cols.map((c) => ({ header: c, key: c, width: Math.max(12, Math.min(40, c.length + 6)) }));
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
    for (const r of reg[KEYS[sheet]] || []) ws.addRow(Object.fromEntries(cols.map((c) => [c, r[c] ?? ''])));
    if (sheet === 'Cameras') {
      ws.getColumn('camera_name').width = 28;
      ws.getColumn('stream_url').width = 44;
      ws.dataValidations.add('B2:B5000', { type: 'list', allowBlank: true, formulae: ['"FIX,PTZ"'] });
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
