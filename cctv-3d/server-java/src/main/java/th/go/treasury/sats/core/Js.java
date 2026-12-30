package th.go.treasury.sats.core;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;

/**
 * ตัวช่วยให้โค้ด Java ทำงานแบบเดียวกับนิพจน์ JavaScript ในฉบับ Node
 * (ค่า "จริง/เท็จ", String(), Number(), Number.isInteger ฯลฯ) เพื่อให้กฎตรวจข้อมูลได้ผลตรงกันทุกกรณี
 */
public final class Js {
  private Js() {}

  /** ค่าเป็น "จริง" แบบ JS: null, false, 0, NaN และ "" เป็นเท็จ */
  public static boolean truthy(Object v) {
    if (v == null) return false;
    if (v instanceof Boolean b) return b;
    if (v instanceof Number n) { double d = n.doubleValue(); return d != 0 && !Double.isNaN(d); }
    if (v instanceof String s) return !s.isEmpty();
    return true;
  }
  /** a || b */
  public static Object or(Object a, Object b) { return truthy(a) ? a : b; }

  /** String(v) โดย null → "" (ตรงกับ String(x || '') หรือ s(x) ที่ใช้ในโค้ดเดิม) */
  public static String string(Object v) {
    if (v == null) return "";
    if (v instanceof Double d) return numStr(d);
    if (v instanceof Float f) return numStr(f.doubleValue());
    if (v instanceof List<?> l) { List<String> p = new ArrayList<>(); for (Object x : l) p.add(string(x)); return String.join(",", p); }
    if (v instanceof Map) return "[object Object]";
    return v.toString();
  }
  /** s(v) ในโค้ดเดิม: String(v).trim() โดย null → "" */
  public static String s(Object v) { return string(v).trim(); }

  /** ตัวเลขแบบ JS: 1.0 → "1", 0.1 → "0.1" */
  public static String numStr(double d) {
    if (Double.isNaN(d)) return "NaN";
    if (Double.isInfinite(d)) return d > 0 ? "Infinity" : "-Infinity";
    if (d == Math.rint(d) && Math.abs(d) < 1e21) return Long.toString((long) d);
    String r = Double.toString(d);
    if (r.contains("E")) r = new java.math.BigDecimal(d).stripTrailingZeros().toPlainString();
    return r;
  }

  /** Number(v): null (undefined) → NaN, "" → 0, true → 1, ข้อความที่ไม่ใช่ตัวเลข → NaN */
  public static double num(Object v) {
    if (v == null) return Double.NaN;
    if (v instanceof Number n) return n.doubleValue();
    if (v instanceof Boolean b) return b ? 1 : 0;
    if (v instanceof String s) {
      String t = s.trim();
      if (t.isEmpty()) return 0;
      try {
        if (t.startsWith("0x") || t.startsWith("0X")) return Long.parseLong(t.substring(2), 16);
        if (t.equals("Infinity") || t.equals("+Infinity")) return Double.POSITIVE_INFINITY;
        if (t.equals("-Infinity")) return Double.NEGATIVE_INFINITY;
        if (!t.matches("[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?")) return Double.NaN;
        return Double.parseDouble(t);
      } catch (NumberFormatException e) { return Double.NaN; }
    }
    if (v instanceof List<?> l) return l.isEmpty() ? 0 : l.size() == 1 ? num(l.get(0)) : Double.NaN;
    return Double.NaN;
  }
  /** Number(v) ที่ null → 0 (ตรงกับ Number(null) ของ JS เมื่อค่ามาจากฐานข้อมูล) */
  public static double numOrZero(Object v) { return v == null ? 0 : num(v); }
  /** Number.isInteger(v): ต้องเป็นชนิดตัวเลขจริง */
  public static boolean isInteger(Object v) {
    if (!(v instanceof Number n)) return false;
    double d = n.doubleValue();
    return !Double.isNaN(d) && !Double.isInfinite(d) && d == Math.rint(d);
  }
  /** Number.isFinite(v): ต้องเป็นชนิดตัวเลขจริง */
  public static boolean isFinite(Object v) {
    if (!(v instanceof Number n)) return false;
    double d = n.doubleValue();
    return !Double.isNaN(d) && !Double.isInfinite(d);
  }
  public static boolean isFinite(double d) { return !Double.isNaN(d) && !Double.isInfinite(d); }
  /** Math.trunc */
  public static double trunc(double d) { return d < 0 ? Math.ceil(d) : Math.floor(d); }
  /** Math.round แบบ JS (ปัด .5 ขึ้นเสมอ) */
  public static double round(double d) { return Math.floor(d + 0.5); }
  /** str.slice(0, n) ที่ไม่ล้มเมื่อสั้นกว่า (นับตาม UTF-16 แบบ JS) */
  public static String slice(String s, int n) { if (s == null) return ""; return s.length() <= n ? s : s.substring(0, n); }
  public static String slice(String s, int from, int to) {
    if (s == null) return "";
    int len = s.length();
    int a = from < 0 ? Math.max(len + from, 0) : Math.min(from, len);
    int b = to < 0 ? Math.max(len + to, 0) : Math.min(to, len);
    return a >= b ? "" : s.substring(a, b);
  }
  public static boolean isArray(Object v) { return v instanceof List; }
  public static boolean isObject(Object v) { return v instanceof Map; }
  @SuppressWarnings("unchecked") public static List<Object> list(Object v) { return v instanceof List ? (List<Object>) v : null; }
  @SuppressWarnings("unchecked") public static Map<String, Object> map(Object v) { return v instanceof Map ? (Map<String, Object>) v : null; }
  /** ค่า b.x ของออบเจกต์ (body ว่าง = null) */
  public static Object get(Object obj, String key) { Map<String, Object> m = map(obj); return m == null ? null : m.get(key); }
  public static boolean has(Object obj, String key) { Map<String, Object> m = map(obj); return m != null && m.containsKey(key) && m.get(key) != null; }
  public static <T> List<T> listOf(Collection<T> c) { return new ArrayList<>(c); }
  /** ทำให้ค่าตัวเลขจาก JSON เป็น Integer เมื่อเป็นจำนวนเต็ม (เทียบ === กับเลขจากฐานข้อมูลได้) */
  public static Integer intOrNull(Object v) { return isInteger(v) ? ((Number) v).intValue() : null; }
  /** a === b สำหรับตัวเลข/ข้อความ */
  public static boolean same(Object a, Object b) {
    if (a == null || b == null) return a == b;
    if (a instanceof Number x && b instanceof Number y) return x.doubleValue() == y.doubleValue();
    if (a instanceof Number || b instanceof Number) return false;
    return a.equals(b);
  }
}
