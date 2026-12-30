package th.go.treasury.sats.core;

import com.fasterxml.jackson.core.JsonGenerator;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonSerializer;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.databind.SerializerProvider;
import com.fasterxml.jackson.databind.module.SimpleModule;
import java.io.IOException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** JSON แบบเดียวกับ JavaScript: วันเวลาเป็น ISO 8601 (2026-12-29T07:52:00.000Z) ตัวเลข/ข้อความ/บูลีน/null */
public final class Json {
  private Json() {}
  public static final DateTimeFormatter ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);
  public static final ObjectMapper M = new ObjectMapper();
  static {
    SimpleModule m = new SimpleModule();
    m.addSerializer(Instant.class, new JsonSerializer<>() {
      @Override public void serialize(Instant v, JsonGenerator g, SerializerProvider p) throws IOException { g.writeString(ISO.format(v)); }
    });
    m.addSerializer(LocalDate.class, new JsonSerializer<>() {
      @Override public void serialize(LocalDate v, JsonGenerator g, SerializerProvider p) throws IOException { g.writeString(ISO.format(v.atStartOfDay().toInstant(ZoneOffset.UTC))); }
    });
    // ตัวเลขทศนิยมที่เป็นจำนวนเต็ม พิมพ์แบบ JavaScript (1 ไม่ใช่ 1.0)
    m.addSerializer(Double.class, new JsonSerializer<>() {
      @Override public void serialize(Double v, JsonGenerator g, SerializerProvider p) throws IOException {
        if (v.isNaN() || v.isInfinite()) g.writeNull();
        else if (v == Math.rint(v) && Math.abs(v) < 1e15) g.writeNumber(v.longValue());
        else g.writeNumber(v);
      }
    });
    M.registerModule(m);
    M.disable(SerializationFeature.FAIL_ON_EMPTY_BEANS);
    M.disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES);
  }
  public static String stringify(Object o) {
    try { return M.writeValueAsString(o); } catch (Exception e) { throw new RuntimeException(e); }
  }
  /** แปลง JSON เป็นค่า Java: Map (LinkedHashMap) / List / String / Integer|Long|Double / Boolean / null */
  public static Object parse(String s) {
    try { return M.readValue(s, Object.class); } catch (Exception e) { throw new IllegalArgumentException("JSON ไม่ถูกต้อง", e); }
  }
  public static Object parse(byte[] b) {
    try { return M.readValue(b, Object.class); } catch (Exception e) { throw new IllegalArgumentException("JSON ไม่ถูกต้อง", e); }
  }
  /** สร้างออบเจกต์แบบ JS literal: o("a", 1, "b", 2) */
  public static Map<String, Object> o(Object... kv) {
    Map<String, Object> m = new LinkedHashMap<>();
    for (int i = 0; i + 1 < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
    return m;
  }
  public static List<Object> a(Object... v) { return new ArrayList<>(Arrays.asList(v)); }
}
