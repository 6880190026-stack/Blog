package th.go.treasury.sats.web;

import static th.go.treasury.sats.core.Json.o;

import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.site.SiteApi;

/**
 * ประกอบเส้นทางทั้งหมดของเซิร์ฟเวอร์ — เทียบกับ createApp() ใน src/app.js
 * ลำดับ: security headers → อ่าน JSON → loadUser → CSRF (/api) → API เดิม → API v1 → 404 → หน้าเว็บ → ตัวจัดการข้อผิดพลาด
 */
public final class WebApp {
  private WebApp() {}
  public static Router build(Router v1) {
    Router app = new Router();
    app.use((req, res) -> {
      res.set("X-Content-Type-Options", "nosniff");
      res.set("Referrer-Policy", "same-origin");
      res.set("X-Frame-Options", "DENY");
      res.set("Content-Security-Policy", String.join("; ",
          "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "script-src 'self'",
          ("frame-src 'self' " + Config.streamOrigins).trim(), "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"));
    });
    app.use(BodyParser.json(5 * 1024 * 1024));
    app.use(Auth.loadUser);
    app.use("/api", Auth.csrfGuard);
    // เส้นทางสำหรับชุดทดสอบเท่านั้น (เปิดด้วย SATS_TEST_ENDPOINTS=1 และไม่ใช่ production)
    if ("1".equals(Config.env("SATS_TEST_ENDPOINTS")) && !Config.production) {
      app.get("/__test/sms", (req, res) -> res.json(th.go.treasury.sats.modules.Sms.outbox()));
      app.post("/__test/config", (req, res) -> {
        Object mr = req.b("mfaRoles");
        if (mr instanceof java.util.List<?> l) Config.mfaRoles = l.stream().map(String::valueOf).toList();
        res.json(o("ok", true));
      });
    }
    SiteApi.mount(app);
    if (v1 != null) app.use("/api/v1", v1);
    app.use("/api", (req, res) -> res.status(404).json(o("error", "ไม่พบ API")));
    app.error((err, req, res) -> {
      if (err instanceof UploadError u) {
        res.status("LIMIT_FILE_SIZE".equals(u.code) ? 413 : 400).json(o("error", "LIMIT_FILE_SIZE".equals(u.code) ? "ไฟล์ใหญ่เกินกำหนด" : "อัปโหลดไม่สำเร็จ"));
        return true;
      }
      if (err instanceof BodyError b) {
        if (b.type.equals("entity.too.large")) res.status(413).json(o("error", "ข้อมูลใหญ่เกินกำหนด"));
        else res.status(400).json(o("error", "JSON ไม่ถูกต้อง"));
        return true;
      }
      int status = err instanceof HttpError h ? h.status : err instanceof ApiError a ? a.status : 500;
      if (status >= 600) status = 500;
      if (status >= 500 && status != 502) err.printStackTrace();
      var body = o("error", status == 500 ? "เกิดข้อผิดพลาดในเซิร์ฟเวอร์" : err.getMessage());
      if (err instanceof HttpError h) body.putAll(h.extra);
      res.status(status).json(body);
      return true;
    });
    return app;
  }
}
