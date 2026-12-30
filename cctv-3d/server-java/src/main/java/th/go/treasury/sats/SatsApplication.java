package th.go.treasury.sats;

import org.apache.catalina.Context;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration;
import org.springframework.boot.web.embedded.tomcat.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.core.Ordered;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import th.go.treasury.sats.auth.Auth;
import th.go.treasury.sats.core.AuditArchive;
import th.go.treasury.sats.core.Config;
import th.go.treasury.sats.core.Db;
import th.go.treasury.sats.core.Storage;
import th.go.treasury.sats.modules.V1;
import th.go.treasury.sats.web.SatsFilter;
import th.go.treasury.sats.web.StaticFiles;
import th.go.treasury.sats.web.WebApp;

/**
 * จุดเริ่มเซิร์ฟเวอร์ — เทียบกับ src/index.js
 * migrate ฐานข้อมูล → ตรวจถังเก็บไฟล์ → สร้างผู้ดูแลคนแรก → บันทึกการเริ่มระบบ → เปิดพอร์ต · ล้าง session หมดอายุทุกชั่วโมง
 * คำสั่ง CLI (import-batch ฯลฯ): java -jar sats-server.jar cli <คำสั่ง> …
 */
@SpringBootApplication(exclude = DataSourceAutoConfiguration.class)
@EnableScheduling
public class SatsApplication {
  public static void main(String[] args) throws Exception {
    if (args.length > 0 && args[0].equals("cli")) { System.exit(th.go.treasury.sats.cli.Cli.run(java.util.Arrays.copyOfRange(args, 1, args.length))); return; }
    try {
      Db.init();
      Db.migrate();
      Storage.store.init();
      Auth.bootstrapAdmin();
      try { AuditArchive.logSystemStart(); } catch (Exception e) { System.err.println("system_started " + e.getMessage()); }
      AuditArchive.archiveSoon();
    } catch (Exception e) {
      System.err.println("เริ่มระบบไม่สำเร็จ: " + e.getMessage());
      System.exit(1);
    }
    SpringApplication app = new SpringApplication(SatsApplication.class);
    app.setDefaultProperties(java.util.Map.of(
        "server.port", String.valueOf(Config.port),
        "spring.main.banner-mode", "off",
        "server.tomcat.max-swallow-size", "-1",
        "spring.servlet.multipart.enabled", "false",
        "logging.level.root", "WARN"));
    app.run(args);
    System.out.println("CCTV 3D พร้อมใช้งานที่พอร์ต " + Config.port + " (Java)");
  }

  @Bean
  public FilterRegistrationBean<SatsFilter> satsFilter() {
    FilterRegistrationBean<SatsFilter> b = new FilterRegistrationBean<>(new SatsFilter(WebApp.build(V1.router()), new StaticFiles(Config.publicDir)));
    b.addUrlPatterns("/*");
    b.setOrder(Ordered.HIGHEST_PRECEDENCE);
    return b;
  }

  /** อ่าน multipart ได้จาก Filter (multer) — จำกัดขนาดคำขอรวม 60 MB */
  @Bean
  public WebServerFactoryCustomizer<TomcatServletWebServerFactory> tomcat() {
    return f -> f.addContextCustomizers((Context c) -> {
      c.setAllowCasualMultipartParsing(true);
      c.setUseHttpOnly(true);
    });
  }

  @Scheduled(fixedDelay = 3600_000, initialDelay = 3600_000)
  public void cleanup() {
    try { Auth.cleanupSessions(); } catch (Exception e) { System.err.println("session cleanup " + e.getMessage()); }
  }
}
