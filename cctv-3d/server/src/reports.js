// ตัวสร้างรายงานตาราง เป็น Excel (exceljs) หรือ PDF (pdfkit + ฟอนต์ Sarabun ซึ่งเป็นฟอนต์ไทย OFL)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

const FONTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
const REGULAR = path.join(FONTS, 'Sarabun-Regular.ttf');
const BOLD = path.join(FONTS, 'Sarabun-Bold.ttf');

const text = (v) => (v === null || v === undefined ? '' : v instanceof Date ? fmtDT(v) : String(v));
export const fmtDT = (d) => (d ? new Date(d).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', hour12: false, dateStyle: 'short', timeStyle: 'short' }) : '');

/**
 * report = { title, subtitle, columns:[{key,label,width(สัดส่วน),align}], rows:[{...}], summary:[[label,value]] }
 */
export async function toXlsx(report) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Enterprise Asset Platform';
  const ws = wb.addWorksheet('Report', { views: [{ state: 'frozen', ySplit: 4 + (report.summary?.length || 0) }] });
  ws.addRow([report.title]).font = { bold: true, size: 14 };
  ws.addRow([report.subtitle || '']).font = { color: { argb: 'FF555555' } };
  for (const [k, v] of report.summary || []) ws.addRow([k, v]);
  ws.addRow([]);
  const head = ws.addRow(report.columns.map((c) => c.label));
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } }; });
  for (const r of report.rows) {
    ws.addRow(report.columns.map((c) => {
      const v = r[c.key];
      return v instanceof Date ? fmtDT(v) : v ?? '';
    }));
  }
  report.columns.forEach((c, i) => { ws.getColumn(i + 1).width = Math.max(10, Math.round((c.width || 1) * 14)); });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** ตัดคำภาษาไทยด้วย Intl.Segmenter แล้วห่อบรรทัดให้พอดีความกว้าง (pdfkit ตัดคำไทยเองไม่ได้) */
const seg = new Intl.Segmenter('th', { granularity: 'word' });
function wrap(doc, str, width) {
  const lines = [];
  for (const para of String(str).split('\n')) {
    let line = '';
    for (const { segment } of seg.segment(para)) {
      const next = line + segment;
      if (line && doc.widthOfString(next) > width) {
        lines.push(line.trimEnd());
        line = segment.trimStart();
        // คำเดียวยาวเกินช่อง ตัดเป็นตัวอักษร
        while (doc.widthOfString(line) > width && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && doc.widthOfString(line.slice(0, k)) > width) k--;
          lines.push(line.slice(0, k));
          line = line.slice(k);
        }
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

export function toPdf(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, bufferPages: true, info: { Title: report.title, Producer: 'Enterprise Asset Platform' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('r', REGULAR);
    doc.registerFont('b', BOLD);
    const left = doc.page.margins.left;
    const usable = doc.page.width - left - doc.page.margins.right;
    const total = report.columns.reduce((a, c) => a + (c.width || 1), 0);
    const widths = report.columns.map((c) => ((c.width || 1) / total) * usable);
    const pad = 3;
    const fs = 8.5;
    const bottom = doc.page.height - doc.page.margins.bottom - 14;

    doc.font('b').fontSize(15).fillColor('#111').text(report.title, left, doc.page.margins.top);
    doc.font('r').fontSize(9).fillColor('#555').text(report.subtitle || '');
    for (const [k, v] of report.summary || []) doc.text(`${k}: ${v}`);
    doc.moveDown(0.4);

    const header = () => {
      const y = doc.y;
      doc.font('b').fontSize(fs);
      const h = Math.max(...report.columns.map((c, i) => wrap(doc, c.label, widths[i] - pad * 2).length)) * (fs + 2.5) + pad * 2;
      doc.rect(left, y, usable, h).fill('#1f3a5f');
      let x = left;
      report.columns.forEach((c, i) => {
        wrap(doc, c.label, widths[i] - pad * 2).forEach((ln, k) => doc.fillColor('#fff').text(ln, x + pad, y + pad + k * (fs + 2.5), { lineBreak: false }));
        x += widths[i];
      });
      doc.y = y + h;
    };
    header();
    doc.font('r').fontSize(fs);
    report.rows.forEach((r, idx) => {
      const cells = report.columns.map((c, i) => wrap(doc, text(r[c.key]), widths[i] - pad * 2));
      const h = Math.max(1, ...cells.map((l) => l.length)) * (fs + 2.5) + pad * 2;
      if (doc.y + h > bottom) { doc.addPage(); doc.y = doc.page.margins.top; header(); doc.font('r').fontSize(fs); }
      const y = doc.y;
      if (idx % 2) doc.rect(left, y, usable, h).fill('#f1f4f9');
      if (r._highlight) doc.rect(left, y, usable, h).fill('#fde8e8');
      let x = left;
      cells.forEach((lines, i) => {
        lines.forEach((ln, k) => {
          const opts = { lineBreak: false };
          const w = doc.widthOfString(ln);
          const tx = report.columns[i].align === 'right' ? x + widths[i] - pad - w : x + pad;
          doc.fillColor('#111').text(ln, tx, y + pad + k * (fs + 2.5), opts);
        });
        x += widths[i];
      });
      doc.moveTo(left, y + h).lineTo(left + usable, y + h).lineWidth(0.3).strokeColor('#cfd6e2').stroke();
      doc.y = y + h;
    });
    if (!report.rows.length) doc.font('r').fontSize(10).fillColor('#555').text('ไม่มีรายการ', left, doc.y + 8);
    // เลขหน้า
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const mb = doc.page.margins.bottom;
      doc.page.margins.bottom = 0; // ไม่ให้ข้อความท้ายหน้าทำให้ขึ้นหน้าใหม่
      doc.font('r').fontSize(8).fillColor('#777')
        .text(`หน้า ${i + 1}/${range.count} · พิมพ์ ${fmtDT(new Date())}`, left, doc.page.height - doc.page.margins.bottom - 8, { width: usable, align: 'right', lineBreak: false });
      doc.page.margins.bottom = mb;
    }
    doc.end();
  });
}
