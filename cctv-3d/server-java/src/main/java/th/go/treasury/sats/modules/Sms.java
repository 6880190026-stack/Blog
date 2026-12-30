package th.go.treasury.sats.modules;

import static th.go.treasury.sats.core.Json.o;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Json;

/**
 * ส่ง SMS (OTP ของพอร์ทัลผู้ใช้เครื่อง) — แปลงจาก src/sms.js
 *   SMS_PROVIDER=thaibulksms  SMS_API_KEY / SMS_API_SECRET · SMS_SENDER
 *   SMS_PROVIDER=webhook      SMS_WEBHOOK_URL (https) · SMS_WEBHOOK_TOKEN → POST {"to","message"}
 *   SMS_PROVIDER=console      ทดสอบเท่านั้น (เก็บข้อความไว้ในหน่วยความจำ) ห้ามใช้บนระบบจริง
 */
public final class Sms {
  private Sms() {}
  private static final List<Object> OUTBOX = new ArrayList<>();
  public static synchronized List<Object> outbox() { return new ArrayList<>(OUTBOX); }
  public static String provider() {
    String p = Config.env("SMS_PROVIDER", "");
    if (p.equals("thaibulksms") && !Config.env("SMS_API_KEY", "").isEmpty() && !Config.env("SMS_API_SECRET", "").isEmpty()) return p;
    if (p.equals("webhook") && Config.env("SMS_WEBHOOK_URL", "").startsWith("https://")) return p;
    if (p.equals("console") && !Config.production) return p;
    return null;
  }
  static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

  public static void send(String to, String message) throws Exception {
    String p = provider();
    if (p == null) throw new IllegalStateException("ยังไม่ได้ตั้งค่าบริการ SMS");
    if (p.equals("console")) {
      synchronized (Sms.class) {
        OUTBOX.add(o("to", to, "message", message, "at", Instant.now()));
        if ("1".equals(Config.env("SMS_CONSOLE_LOG"))) System.out.println("[SMS ทดสอบ] " + to + ": " + message);
        if (OUTBOX.size() > 50) OUTBOX.remove(0);
      }
      return;
    }
    HttpRequest req;
    if (p.equals("thaibulksms")) {
      String auth = Base64.getEncoder().encodeToString((Config.env("SMS_API_KEY") + ":" + Config.env("SMS_API_SECRET")).getBytes(StandardCharsets.UTF_8));
      String form = "msisdn=" + URLEncoder.encode(to, StandardCharsets.UTF_8) + "&message=" + URLEncoder.encode(message, StandardCharsets.UTF_8)
          + "&sender=" + URLEncoder.encode(Config.env("SMS_SENDER", ""), StandardCharsets.UTF_8);
      req = HttpRequest.newBuilder(URI.create("https://api-v2.thaibulksms.com/sms")).timeout(Duration.ofSeconds(10))
          .header("Authorization", "Basic " + auth).header("Content-Type", "application/x-www-form-urlencoded").POST(HttpRequest.BodyPublishers.ofString(form)).build();
    } else {
      HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(Config.env("SMS_WEBHOOK_URL"))).timeout(Duration.ofSeconds(10)).header("Content-Type", "application/json")
          .POST(HttpRequest.BodyPublishers.ofString(Json.stringify(o("to", to, "message", message))));
      if (!Config.env("SMS_WEBHOOK_TOKEN", "").isEmpty()) b.header("Authorization", "Bearer " + Config.env("SMS_WEBHOOK_TOKEN"));
      req = b.build();
    }
    HttpResponse<String> res = HTTP.send(req, HttpResponse.BodyHandlers.ofString());
    if (res.statusCode() < 200 || res.statusCode() >= 300) throw new RuntimeException("ผู้ให้บริการ SMS ตอบกลับ HTTP " + res.statusCode());
  }
}
