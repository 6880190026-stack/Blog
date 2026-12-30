package th.go.treasury.sats.core;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.DateUtil;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;

/** อ่านชีต Excel แบบ exceljs + cellText() ของโค้ดเดิม (วันที่ → YYYY-MM-DD, สูตร → ผลลัพธ์, ตัดช่องว่าง) */
public final class Xlsx {
  private Xlsx() {}
  public static String cellText(Cell c) {
    if (c == null) return "";
    CellType t = c.getCellType() == CellType.FORMULA ? c.getCachedFormulaResultType() : c.getCellType();
    return switch (t) {
      case NUMERIC -> DateUtil.isCellDateFormatted(c) ? Json.ISO.format(c.getDateCellValue().toInstant()).substring(0, 10) : Js.numStr(c.getNumericCellValue());
      case STRING -> c.getStringCellValue().trim();
      case BOOLEAN -> String.valueOf(c.getBooleanCellValue());
      default -> "";
    };
  }
  /** แถวในชีต: เลขแถว (เริ่ม 1 แบบ Excel) และค่าตามคอลัมน์ (เริ่ม 1) */
  public record XRow(int n, Map<Integer, String> cells) {}
  public static List<XRow> rows(Sheet ws) {
    List<XRow> out = new ArrayList<>();
    for (Row r : ws) {
      Map<Integer, String> m = new LinkedHashMap<>();
      boolean any = false;
      for (Cell c : r) { String v = cellText(c); m.put(c.getColumnIndex() + 1, v); if (!v.isEmpty() || c.getCellType() != CellType.BLANK) any = true; }
      if (any) out.add(new XRow(r.getRowNum() + 1, m));
    }
    return out;
  }
  /** หัวคอลัมน์แถวแรก (คอลัมน์ → ข้อความ) */
  public static Map<Integer, String> header(Sheet ws) {
    Map<Integer, String> h = new LinkedHashMap<>();
    Row r = ws.getRow(0);
    if (r != null) for (Cell c : r) h.put(c.getColumnIndex() + 1, cellText(c));
    return h;
  }
}
