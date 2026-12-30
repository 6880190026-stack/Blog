package th.go.treasury.sats.web;

import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import th.go.treasury.sats.core.Json;

/** คำตอบ HTTP แบบ res ของ Express: status(), set(), json(), send(), cookie() */
public class Res {
  public final HttpServletResponse raw;
  private int status = 200;
  private boolean sent = false;
  public Res(HttpServletResponse raw) { this.raw = raw; }

  public boolean sent() { return sent; }
  public int statusCode() { return status; }
  public Res status(int s) { status = s; return this; }
  public Res set(String header, String value) { raw.setHeader(header, value); return this; }
  public String getHeader(String h) { return raw.getHeader(h); }

  /** res.json(obj) */
  public void json(Object o) {
    byte[] b = Json.stringify(o).getBytes(StandardCharsets.UTF_8);
    if (raw.getHeader("Content-Type") == null) raw.setHeader("Content-Type", "application/json; charset=utf-8");
    write(b);
  }
  /** res.send(buffer) */
  public void send(byte[] b) {
    if (raw.getHeader("Content-Type") == null) raw.setHeader("Content-Type", "application/octet-stream");
    write(b);
  }
  public void send(String s) {
    if (raw.getHeader("Content-Type") == null) raw.setHeader("Content-Type", "text/html; charset=utf-8");
    write(s.getBytes(StandardCharsets.UTF_8));
  }
  private void write(byte[] b) {
    raw.setStatus(status);
    raw.setContentLength(b.length);
    sent = true;
    try (OutputStream os = raw.getOutputStream()) { os.write(b); } catch (IOException e) { /* ผู้ใช้ปิดการเชื่อมต่อ */ }
  }
  /** ส่งข้อมูลแบบสตรีม (ไฟล์จากถัง) */
  public void stream(InputStream in) {
    raw.setStatus(status);
    sent = true;
    try (in; OutputStream os = raw.getOutputStream()) { in.transferTo(os); } catch (IOException e) { /* ผู้ใช้ปิดการเชื่อมต่อ */ }
  }
  /** res.end() */
  public void end() {
    raw.setStatus(status);
    sent = true;
    try { raw.getOutputStream().close(); } catch (IOException e) { /* ข้าม */ }
  }
  private static final DateTimeFormatter HTTP_DATE = DateTimeFormatter.RFC_1123_DATE_TIME.withZone(ZoneOffset.UTC);
  /** res.cookie(name, value, {httpOnly, sameSite, secure, maxAge|expires, path:'/'}) */
  public void cookie(String name, String value, boolean httpOnly, String sameSite, boolean secure, Instant expires, Long maxAgeMs) {
    StringBuilder sb = new StringBuilder(name).append('=').append(URLEncoder.encode(value, StandardCharsets.UTF_8)).append("; Path=/");
    if (maxAgeMs != null) {
      sb.append("; Max-Age=").append(maxAgeMs / 1000);
      sb.append("; Expires=").append(HTTP_DATE.format(Instant.now().plusMillis(maxAgeMs)));
    } else if (expires != null) sb.append("; Expires=").append(HTTP_DATE.format(expires));
    if (httpOnly) sb.append("; HttpOnly");
    if (secure) sb.append("; Secure");
    if (sameSite != null) sb.append("; SameSite=").append(Character.toUpperCase(sameSite.charAt(0))).append(sameSite.substring(1));
    raw.addHeader("Set-Cookie", sb.toString());
  }
  /** res.clearCookie(name, {path:'/'}) */
  public void clearCookie(String name) {
    raw.addHeader("Set-Cookie", name + "=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  }
}
