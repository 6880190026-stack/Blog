package th.go.treasury.sats.core;

import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;

/** รูปแบบวันเวลาไทย (ปี พ.ศ.) แบบเดียวกับ toLocaleString('th-TH', …) ของ Node */
public final class Th {
  private Th() {}
  public static final ZoneId BKK = ZoneId.of("Asia/Bangkok");
  static String p2(int n) { return n < 10 ? "0" + n : Integer.toString(n); }
  /** dateStyle short + timeStyle short เช่น 29/12/69 07:52 */
  public static String fmtDT(Object d) {
    if (d == null) return "";
    Instant t = d instanceof Instant i ? i : Instant.parse(d.toString());
    ZonedDateTime z = t.atZone(BKK);
    return z.getDayOfMonth() + "/" + z.getMonthValue() + "/" + p2((z.getYear() + 543) % 100) + " " + p2(z.getHour()) + ":" + p2(z.getMinute());
  }
  static final String[] MON = {"ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."};
  /** วันที่แบบ medium เช่น 29 ธ.ค. 2569 */
  public static String fmtDate(Object d) {
    if (d == null) return "-";
    Instant t = d instanceof Instant i ? i : Instant.parse(d.toString());
    ZonedDateTime z = t.atZone(BKK);
    return z.getDayOfMonth() + " " + MON[z.getMonthValue() - 1] + " " + (z.getYear() + 543);
  }
  /** วันที่ + เวลา เช่น 29 ธ.ค. 2569 07:52 */
  public static String fmtDateTime(Object d) {
    if (d == null) return "-";
    Instant t = d instanceof Instant i ? i : Instant.parse(d.toString());
    ZonedDateTime z = t.atZone(BKK);
    return fmtDate(t) + " " + p2(z.getHour()) + ":" + p2(z.getMinute());
  }
  /** แบบ toLocaleString('th-TH', {timeZone:'Asia/Bangkok'}) เช่น 30/12/2569 10:28:44 */
  public static String fmtFull(Object d) {
    if (d == null) return "";
    Instant t = d instanceof Instant i ? i : Instant.parse(d.toString());
    ZonedDateTime z = t.atZone(BKK);
    return z.getDayOfMonth() + "/" + z.getMonthValue() + "/" + (z.getYear() + 543) + " " + p2(z.getHour()) + ":" + p2(z.getMinute()) + ":" + p2(z.getSecond());
  }
  /** วันที่วันนี้ตามเวลาไทย YYYY-MM-DD */
  public static String today() { return Instant.now().atZone(BKK).toLocalDate().toString(); }
  /** วันที่ ISO (YYYY-MM-DD) ตามเวลาไทย */
  public static String isoDay(Instant t) { return t.atZone(BKK).toLocalDate().toString(); }
}
