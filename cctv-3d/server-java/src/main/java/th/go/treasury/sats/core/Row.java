package th.go.treasury.sats.core;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** แถวจากฐานข้อมูล: ชื่อคอลัมน์ → ค่า (ชนิดเดียวกับที่ node-pg คืน) พร้อมตัวช่วยอ่านค่า */
public class Row extends LinkedHashMap<String, Object> {
  public Row() { super(); }
  public Row(Map<String, ?> m) { super(m); }
  public String str(String k) { Object v = get(k); return v == null ? null : v.toString(); }
  /** ค่าเป็นข้อความ (null → "") */
  public String s(String k) { Object v = get(k); return v == null ? "" : v.toString(); }
  public Integer integer(String k) { Object v = get(k); return v == null ? null : v instanceof Number n ? n.intValue() : Integer.valueOf(v.toString()); }
  public Long lng(String k) { Object v = get(k); return v == null ? null : v instanceof Number n ? n.longValue() : Long.valueOf(v.toString()); }
  public Double dbl(String k) { Object v = get(k); return v == null ? null : v instanceof Number n ? n.doubleValue() : Double.valueOf(v.toString()); }
  public boolean bool(String k) { return Js.truthy(get(k)); }
  public Instant time(String k) { return (Instant) get(k); }
  @SuppressWarnings("unchecked") public List<Object> list(String k) { return (List<Object>) get(k); }
  @SuppressWarnings("unchecked") public Map<String, Object> map(String k) { return (Map<String, Object>) get(k); }
  public Row with(String k, Object v) { put(k, v); return this; }
}
