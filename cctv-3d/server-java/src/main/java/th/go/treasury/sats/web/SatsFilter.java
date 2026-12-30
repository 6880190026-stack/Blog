package th.go.treasury.sats.web;

import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.web.filter.OncePerRequestFilter;

/** สะพานจาก Servlet (Tomcat ของ Spring Boot) ไปยังตัวจัดเส้นทาง: API ก่อน แล้วจึงหน้าเว็บ static */
public class SatsFilter extends OncePerRequestFilter {
  private final Router app;
  private final StaticFiles files;
  public SatsFilter(Router app, StaticFiles files) { this.app = app; this.files = files; }

  @Override
  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws IOException {
    request.setCharacterEncoding("UTF-8");
    Req req = new Req(request);
    Res res = new Res(response);
    Router.State st = new Router.State();
    app.dispatch(req, res, req.path, st);
    if (!res.sent() && st.err == null) {
      try { if (files.serve(req, res)) return; } catch (IOException e) { /* ผู้ใช้ปิดการเชื่อมต่อ */ return; }
    }
    if (!res.sent()) {
      if (st.err != null) { st.err.printStackTrace(); res.status(500).json(java.util.Map.of("error", "เกิดข้อผิดพลาดในเซิร์ฟเวอร์")); }
      else res.status(404).send("Cannot " + req.method + " " + req.path);
    }
  }
}
