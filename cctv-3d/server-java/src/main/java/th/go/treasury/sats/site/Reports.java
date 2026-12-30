package th.go.treasury.sats.site;

import com.lowagie.text.Document;
import com.lowagie.text.PageSize;
import com.lowagie.text.pdf.BaseFont;
import com.lowagie.text.pdf.PdfContentByte;
import com.lowagie.text.pdf.PdfReader;
import com.lowagie.text.pdf.PdfStamper;
import com.lowagie.text.pdf.PdfWriter;
import java.awt.Color;
import java.io.ByteArrayOutputStream;
import java.nio.file.Path;
import java.text.BreakIterator;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFRow;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Th;

/**
 * ตัวสร้างรายงานตาราง เป็น Excel หรือ PDF (ฟอนต์ Sarabun ซึ่งเป็นฟอนต์ไทย OFL) — แปลงจาก src/reports.js
 * report = { title, subtitle, columns:[{key,label,width(สัดส่วน),align}], rows:[{...}], summary:[[label,value]] }
 */
public final class Reports {
  private Reports() {}
  public record Col(String key, String label, double width, String align) {
    public Col(String key, String label, double width) { this(key, label, width, null); }
  }
  public record Report(String title, String subtitle, List<String[]> summary, List<Col> columns, List<Map<String, Object>> rows) {}

  static final Path FONTS = Path.of(Config.env("FONTS_DIR", "../server/assets/fonts"));
  static String text(Object v) { return v == null ? "" : v instanceof Instant t ? Th.fmtDT(t) : Js.string(v); }

  public static byte[] toXlsx(Report report) throws Exception {
    try (XSSFWorkbook wb = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      XSSFSheet ws = wb.createSheet("Report");
      int n = 0;
      XSSFCellStyle title = wb.createCellStyle(); XSSFFont tf = wb.createFont(); tf.setBold(true); tf.setFontHeightInPoints((short) 14); title.setFont(tf);
      XSSFCellStyle grey = wb.createCellStyle(); XSSFFont gf = wb.createFont(); gf.setColor(new XSSFColor(new byte[] {0x55, 0x55, 0x55}, null)); grey.setFont(gf);
      XSSFRow r0 = ws.createRow(n++); r0.createCell(0).setCellValue(report.title()); r0.getCell(0).setCellStyle(title);
      XSSFRow r1 = ws.createRow(n++); r1.createCell(0).setCellValue(report.subtitle() == null ? "" : report.subtitle()); r1.getCell(0).setCellStyle(grey);
      for (String[] kv : report.summary()) { XSSFRow r = ws.createRow(n++); r.createCell(0).setCellValue(kv[0]); r.createCell(1).setCellValue(kv[1]); }
      n++;
      XSSFCellStyle head = wb.createCellStyle(); XSSFFont hf = wb.createFont(); hf.setBold(true); hf.setColor(new XSSFColor(new byte[] {(byte) 255, (byte) 255, (byte) 255}, null));
      head.setFont(hf); head.setFillForegroundColor(new XSSFColor(new byte[] {0x1F, 0x3A, 0x5F}, null)); head.setFillPattern(FillPatternType.SOLID_FOREGROUND);
      XSSFRow h = ws.createRow(n++);
      for (int i = 0; i < report.columns().size(); i++) { h.createCell(i).setCellValue(report.columns().get(i).label()); h.getCell(i).setCellStyle(head); }
      ws.createFreezePane(0, 4 + report.summary().size());
      for (Map<String, Object> row : report.rows()) {
        XSSFRow r = ws.createRow(n++);
        for (int i = 0; i < report.columns().size(); i++) {
          Object v = row.get(report.columns().get(i).key());
          if (v instanceof Number num) r.createCell(i).setCellValue(num.doubleValue());
          else r.createCell(i).setCellValue(v instanceof Instant t ? Th.fmtDT(t) : v == null ? "" : Js.string(v));
        }
      }
      for (int i = 0; i < report.columns().size(); i++) ws.setColumnWidth(i, (int) Math.max(10, Math.round(report.columns().get(i).width() * 14)) * 256);
      wb.write(out);
      return out.toByteArray();
    }
  }

  /** ตัดคำภาษาไทยด้วย BreakIterator แล้วห่อบรรทัดให้พอดีความกว้าง */
  static List<String> wrap(BaseFont f, float size, String str, float width) {
    List<String> lines = new ArrayList<>();
    for (String para : String.valueOf(str).split("\n", -1)) {
      BreakIterator bi = BreakIterator.getWordInstance(Locale.forLanguageTag("th"));
      bi.setText(para);
      String line = "";
      int start = bi.first();
      for (int end = bi.next(); end != BreakIterator.DONE; start = end, end = bi.next()) {
        String segment = para.substring(start, end);
        String next = line + segment;
        if (!line.isEmpty() && f.getWidthPoint(next, size) > width) {
          lines.add(line.stripTrailing());
          line = segment.stripLeading();
          while (f.getWidthPoint(line, size) > width && line.length() > 1) {
            int k = line.length() - 1;
            while (k > 1 && f.getWidthPoint(line.substring(0, k), size) > width) k--;
            lines.add(line.substring(0, k));
            line = line.substring(k);
          }
        } else line = next;
      }
      lines.add(line);
    }
    return lines;
  }

  public static byte[] toPdf(Report report) throws Exception {
    BaseFont reg = BaseFont.createFont(FONTS.resolve("Sarabun-Regular.ttf").toString(), BaseFont.IDENTITY_H, BaseFont.EMBEDDED);
    BaseFont bold = BaseFont.createFont(FONTS.resolve("Sarabun-Bold.ttf").toString(), BaseFont.IDENTITY_H, BaseFont.EMBEDDED);
    ByteArrayOutputStream buf = new ByteArrayOutputStream();
    Document doc = new Document(PageSize.A4.rotate(), 30, 30, 30, 30);
    PdfWriter w = PdfWriter.getInstance(doc, buf);
    doc.addTitle(report.title());
    doc.addProducer();
    doc.open();
    PdfContentByte cb = w.getDirectContent();
    float pw = doc.getPageSize().getWidth(), ph = doc.getPageSize().getHeight();
    float left = 30, usable = pw - 60, pad = 3, fs = 8.5f, lh = fs + 2.5f;
    float bottom = 30 + 14;
    double total = report.columns().stream().mapToDouble(c -> c.width() == 0 ? 1 : c.width()).sum();
    float[] widths = new float[report.columns().size()];
    for (int i = 0; i < widths.length; i++) widths[i] = (float) ((report.columns().get(i).width() == 0 ? 1 : report.columns().get(i).width()) / total * usable);
    // y นับจากบนลงล่างแบบ pdfkit แล้วแปลงเป็นพิกัด PDF (นับจากล่าง)
    float[] y = {30};
    java.util.function.BiConsumer<Object[], float[]> textAt = (a, pos) -> {
      cb.beginText(); cb.setFontAndSize((BaseFont) a[0], (Float) a[1]); cb.setColorFill((Color) a[2]);
      cb.setTextMatrix(pos[0], ph - pos[1] - (Float) a[1]); cb.showText((String) a[3]); cb.endText();
    };
    textAt.accept(new Object[] {bold, 15f, new Color(0x11, 0x11, 0x11), report.title()}, new float[] {left, y[0]});
    y[0] += 20;
    textAt.accept(new Object[] {reg, 9f, new Color(0x55, 0x55, 0x55), report.subtitle() == null ? "" : report.subtitle()}, new float[] {left, y[0]});
    y[0] += 12;
    for (String[] kv : report.summary()) { textAt.accept(new Object[] {reg, 9f, new Color(0x55, 0x55, 0x55), kv[0] + ": " + kv[1]}, new float[] {left, y[0]}); y[0] += 12; }
    y[0] += 5;
    Runnable header = () -> {
      int maxLines = 1;
      for (int i = 0; i < widths.length; i++) maxLines = Math.max(maxLines, wrap(bold, fs, report.columns().get(i).label(), widths[i] - pad * 2).size());
      float h = maxLines * lh + pad * 2;
      cb.setColorFill(new Color(0x1f, 0x3a, 0x5f)); cb.rectangle(left, ph - y[0] - h, usable, h); cb.fill();
      float x = left;
      for (int i = 0; i < widths.length; i++) {
        List<String> ls = wrap(bold, fs, report.columns().get(i).label(), widths[i] - pad * 2);
        for (int k = 0; k < ls.size(); k++) textAt.accept(new Object[] {bold, fs, Color.WHITE, ls.get(k)}, new float[] {x + pad, y[0] + pad + k * lh});
        x += widths[i];
      }
      y[0] += h;
    };
    header.run();
    int idx = 0;
    for (Map<String, Object> r : report.rows()) {
      List<List<String>> cells = new ArrayList<>();
      int maxLines = 1;
      for (int i = 0; i < widths.length; i++) { List<String> l = wrap(reg, fs, text(r.get(report.columns().get(i).key())), widths[i] - pad * 2); cells.add(l); maxLines = Math.max(maxLines, l.size()); }
      float h = maxLines * lh + pad * 2;
      if (y[0] + h > ph - bottom) { doc.newPage(); y[0] = 30; header.run(); }
      if (idx % 2 == 1) { cb.setColorFill(new Color(0xf1, 0xf4, 0xf9)); cb.rectangle(left, ph - y[0] - h, usable, h); cb.fill(); }
      if (Js.truthy(r.get("_highlight"))) { cb.setColorFill(new Color(0xfd, 0xe8, 0xe8)); cb.rectangle(left, ph - y[0] - h, usable, h); cb.fill(); }
      float x = left;
      for (int i = 0; i < widths.length; i++) {
        for (int k = 0; k < cells.get(i).size(); k++) {
          String ln = cells.get(i).get(k);
          float tw = reg.getWidthPoint(ln, fs);
          float tx = "right".equals(report.columns().get(i).align()) ? x + widths[i] - pad - tw : x + pad;
          textAt.accept(new Object[] {reg, fs, new Color(0x11, 0x11, 0x11), ln}, new float[] {tx, y[0] + pad + k * lh});
        }
        x += widths[i];
      }
      cb.setColorStroke(new Color(0xcf, 0xd6, 0xe2)); cb.setLineWidth(0.3f);
      cb.moveTo(left, ph - y[0] - h); cb.lineTo(left + usable, ph - y[0] - h); cb.stroke();
      y[0] += h;
      idx++;
    }
    if (report.rows().isEmpty()) textAt.accept(new Object[] {reg, 10f, new Color(0x55, 0x55, 0x55), "ไม่มีรายการ"}, new float[] {left, y[0] + 8});
    doc.close();
    // เลขหน้า
    PdfReader rd = new PdfReader(buf.toByteArray());
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    PdfStamper st = new PdfStamper(rd, out);
    int pages = rd.getNumberOfPages();
    String printed = Th.fmtDT(Instant.now());
    for (int i = 1; i <= pages; i++) {
      PdfContentByte c = st.getOverContent(i);
      String s = "หน้า " + i + "/" + pages + " · พิมพ์ " + printed;
      c.beginText(); c.setFontAndSize(reg, 8); c.setColorFill(new Color(0x77, 0x77, 0x77));
      c.setTextMatrix(left + usable - reg.getWidthPoint(s, 8), 30 - 8 + 2); c.showText(s); c.endText();
    }
    st.close();
    return out.toByteArray();
  }
}
