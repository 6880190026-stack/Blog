package th.go.treasury.sats.web;

import jakarta.servlet.http.HttpServletRequest;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Js;
import th.go.treasury.sats.core.Row;

/** คำขอ HTTP แบบ req ของ Express: method, path, params, query, body, user, ip, requestId, file */
public class Req {
  public final HttpServletRequest raw;
  public final String method;
  public final String path;
  public Map<String, String> params = new HashMap<>();
  public final Map<String, Object> query = new LinkedHashMap<>();
  /** body ที่แปลงจาก JSON แล้ว (Map / List / ...) ไม่มี body = null */
  public Object body;
  /** ผู้ใช้ที่เข้าระบบอยู่ (แถวจากตาราง users) ไม่ได้เข้าระบบ = null */
  public Row user;
  /** เจ้าหน้าที่ที่เข้าพอร์ทัล (staff_directory) */
  public Row staff;
  public String requestId;
  public UploadedFile file;
  /** ช่องเก็บค่าอื่นระหว่าง middleware */
  public final Map<String, Object> attrs = new HashMap<>();
  private String ipCache;

  public Req(HttpServletRequest raw) {
    this.raw = raw;
    this.method = raw.getMethod().toUpperCase();
    String uri = raw.getRequestURI();
    String ctx = raw.getContextPath();
    this.path = uri.substring(ctx == null ? 0 : ctx.length());
    String qs = raw.getQueryString();
    if (qs != null) {
      for (String kv : qs.split("&")) {
        if (kv.isEmpty()) continue;
        String[] p = kv.split("=", 2);
        String k = dec(p[0]), v = p.length > 1 ? dec(p[1]) : "";
        k = k.replaceAll("\\[]$", "");
        Object cur = query.get(k);
        if (cur == null) query.put(k, v);
        else if (cur instanceof List<?> l) { @SuppressWarnings("unchecked") List<Object> lo = (List<Object>) l; lo.add(v); }
        else { List<Object> l = new ArrayList<>(); l.add(cur); l.add(v); query.put(k, l); }
      }
    }
  }
  static String dec(String s) { try { return URLDecoder.decode(s, StandardCharsets.UTF_8); } catch (Exception e) { return s; } }

  public String param(String k) { return params.get(k); }
  /** req.query.x เป็นข้อความ (ไม่มี = null) */
  public String q(String k) { Object v = query.get(k); return v == null ? null : v instanceof List<?> l ? Js.string(l.get(0)) : v.toString(); }
  public Object qRaw(String k) { return query.get(k); }
  /** req.body?.x */
  public Object b(String k) { return Js.get(body, k); }
  public Map<String, Object> bodyMap() { Map<String, Object> m = Js.map(body); return m == null ? new LinkedHashMap<>() : m; }
  public boolean hasBodyKey(String k) { Map<String, Object> m = Js.map(body); return m != null && m.containsKey(k); }
  /** req.get(header) */
  public String get(String header) { return raw.getHeader(header); }
  public String header(String header) { return raw.getHeader(header); }
  public String cookie(String name) {
    String h = raw.getHeader("Cookie");
    if (h == null) return null;
    for (String part : h.split(";")) {
      String[] kv = part.trim().split("=", 2);
      if (kv[0].equals(name)) return kv.length > 1 ? dec(kv[1]) : "";
    }
    return null;
  }
  /** req.ip ตามค่า TRUST_PROXY (true = ที่อยู่แรกใน X-Forwarded-For · ตัวเลข n = นับจากขวา n ชั้น) */
  public String ip() {
    if (ipCache != null) return ipCache;
    String remote = raw.getRemoteAddr();
    String tp = Config.trustProxy;
    String xff = raw.getHeader("X-Forwarded-For");
    if (tp == null || tp.isEmpty() || tp.equals("false") || xff == null) return ipCache = remote;
    List<String> chain = new ArrayList<>();
    for (String x : xff.split(",")) if (!x.isBlank()) chain.add(x.trim());
    chain.add(remote);
    if (tp.equals("true")) return ipCache = chain.get(0);
    try {
      int n = Integer.parseInt(tp);
      int idx = Math.max(0, chain.size() - 1 - n);
      return ipCache = chain.get(idx);
    } catch (NumberFormatException e) { return ipCache = chain.get(0); }
  }
  public String protocol() {
    String p = Config.trustProxy.isEmpty() ? null : raw.getHeader("X-Forwarded-Proto");
    return p != null ? p.split(",")[0].trim() : raw.getScheme();
  }
  public String host() {
    String h = Config.trustProxy.isEmpty() ? null : raw.getHeader("X-Forwarded-Host");
    return h != null ? h : raw.getHeader("Host");
  }
  public String contentType() { return raw.getContentType(); }
}
