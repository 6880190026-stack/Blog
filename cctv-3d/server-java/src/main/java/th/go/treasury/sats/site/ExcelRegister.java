package th.go.treasury.sats.site;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.DataValidationHelper;
import org.apache.poi.ss.usermodel.DateUtil;
import org.apache.poi.ss.usermodel.FillPatternType;
import org.apache.poi.ss.util.CellRangeAddressList;
import org.apache.poi.xssf.usermodel.XSSFCellStyle;
import org.apache.poi.xssf.usermodel.XSSFColor;
import org.apache.poi.xssf.usermodel.XSSFFont;
import org.apache.poi.xssf.usermodel.XSSFRow;
import org.apache.poi.xssf.usermodel.XSSFSheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Json;

/** อ่าน/เขียนไฟล์ Excel ทะเบียนอุปกรณ์กล้อง — แปลงจาก src/excel.js (ใช้ Apache POI แทน exceljs) */
public final class ExcelRegister {
  private ExcelRegister() {}

  /** ค่าในเซลล์แบบ exceljs: วันที่ → ISO, สูตร → ผลลัพธ์, ข้อความ/ตัวเลข/บูลีน */
  public static Object cellValue(Cell c) {
    if (c == null) return "";
    CellType t = c.getCellType() == CellType.FORMULA ? c.getCachedFormulaResultType() : c.getCellType();
    return switch (t) {
      case NUMERIC -> DateUtil.isCellDateFormatted(c) ? Json.ISO.format(c.getDateCellValue().toInstant()) : (Object) c.getNumericCellValue();
      case STRING -> c.getStringCellValue();
      case BOOLEAN -> c.getBooleanCellValue();
      default -> "";
    };
  }

  public record Parsed(Map<String, Object> raw, List<String> missingSheets) {}

  /** อ่าน .xlsx เป็นทะเบียนดิบ */
  public static Parsed read(byte[] buffer) throws Exception {
    try (XSSFWorkbook wb = new XSSFWorkbook(new ByteArrayInputStream(buffer))) {
      Map<String, Object> raw = new LinkedHashMap<>();
      List<String> missing = new ArrayList<>();
      for (String sheet : Register.SHEETS.keySet()) {
        XSSFSheet ws = wb.getSheet(sheet);
        if (ws == null) { missing.add(sheet); raw.put(Register.KEYS.get(sheet), new ArrayList<>()); continue; }
        Map<Integer, String> header = new LinkedHashMap<>();
        XSSFRow h = ws.getRow(ws.getFirstRowNum() < 0 ? 0 : 0);
        if (h != null) for (Cell c : h) header.put(c.getColumnIndex(), Js.string(cellValue(c)).trim());
        List<Object> rows = new ArrayList<>();
        for (int i = 1; i <= ws.getLastRowNum() && rows.size() < 5000; i++) {
          XSSFRow row = ws.getRow(i);
          if (row == null) continue;
          Map<String, Object> o = new LinkedHashMap<>();
          boolean any = false;
          for (Cell c : row) {
            String key = header.get(c.getColumnIndex());
            if (key == null || key.isEmpty()) continue;
            Object v = cellValue(c);
            if (!"".equals(v)) any = true;
            o.put(key, v);
          }
          if (any) rows.add(o);
        }
        raw.put(Register.KEYS.get(sheet), rows);
      }
      return new Parsed(raw, missing);
    }
  }

  /** เขียนทะเบียนเป็น .xlsx (โครงเดียวกับแบบฟอร์ม IMPORT จึงนำกลับเข้าได้ทันที) */
  public static byte[] write(Map<String, Object> reg, String province, String siteCode, String siteName, Object version) throws Exception {
    try (XSSFWorkbook wb = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      XSSFSheet info = wb.createSheet("README");
      Object[][] lines = {
          {"ทะเบียนอุปกรณ์ส่งออกจากระบบ CCTV 3D"}, {"จังหวัด", province == null ? "" : province},
          {"ไซต์", (siteCode == null ? "" : siteCode) + " " + (siteName == null ? "" : siteName)}, {"เวอร์ชัน", version == null ? "" : version},
          {"ส่งออกเมื่อ", DateTimeFormatter.ofPattern("d/M/yyyy HH:mm:ss").withZone(ZoneId.of("Asia/Bangkok")).format(Instant.now())}, {},
          {"แก้ไขแล้ว IMPORT กลับได้ทันที ห้ามเปลี่ยนชื่อชีตหรือชื่อคอลัมน์แถวแรก ห้ามใส่รหัสผ่านกล้องในไฟล์นี้"}};
      for (int i = 0; i < lines.length; i++) {
        XSSFRow r = info.createRow(i);
        for (int j = 0; j < lines[i].length; j++) set(r.createCell(j), lines[i][j]);
      }
      info.setColumnWidth(0, 16 * 256);
      info.setColumnWidth(1, 50 * 256);
      XSSFCellStyle titleStyle = wb.createCellStyle();
      XSSFFont tf = wb.createFont(); tf.setBold(true); tf.setFontHeightInPoints((short) 14); titleStyle.setFont(tf);
      info.getRow(0).getCell(0).setCellStyle(titleStyle);
      XSSFCellStyle head = wb.createCellStyle();
      XSSFFont hf = wb.createFont(); hf.setBold(true); hf.setColor(new XSSFColor(new byte[] {(byte) 255, (byte) 255, (byte) 255}, null));
      head.setFont(hf);
      head.setFillForegroundColor(new XSSFColor(new byte[] {0x1F, 0x3A, 0x5F}, null));
      head.setFillPattern(FillPatternType.SOLID_FOREGROUND);
      for (var e : Register.SHEETS.entrySet()) {
        XSSFSheet ws = wb.createSheet(e.getKey());
        ws.createFreezePane(0, 1);
        List<String> cols = e.getValue();
        XSSFRow hr = ws.createRow(0);
        for (int j = 0; j < cols.size(); j++) {
          Cell c = hr.createCell(j);
          c.setCellValue(cols.get(j));
          c.setCellStyle(head);
          ws.setColumnWidth(j, Math.max(12, Math.min(40, cols.get(j).length() + 6)) * 256);
        }
        List<Object> rows = Js.list(reg.get(Register.KEYS.get(e.getKey())));
        int n = 1;
        if (rows != null) for (Object r : rows) {
          XSSFRow xr = ws.createRow(n++);
          for (int j = 0; j < cols.size(); j++) set(xr.createCell(j), Js.get(r, cols.get(j)));
        }
        if (e.getKey().equals("Cameras")) {
          ws.setColumnWidth(cols.indexOf("camera_name"), 28 * 256);
          ws.setColumnWidth(cols.indexOf("stream_url"), 44 * 256);
          DataValidationHelper dv = ws.getDataValidationHelper();
          ws.addValidationData(dv.createValidation(dv.createExplicitListConstraint(new String[] {"FIX", "PTZ"}), new CellRangeAddressList(1, 4999, 1, 1)));
        }
      }
      wb.write(out);
      return out.toByteArray();
    }
  }
  static void set(Cell c, Object v) {
    if (v == null || "".equals(v)) c.setBlank();
    else if (v instanceof Number num) { if (!Double.isNaN(num.doubleValue())) c.setCellValue(num.doubleValue()); }
    else if (v instanceof Boolean b) c.setCellValue(b);
    else c.setCellValue(Js.string(v));
  }
}
