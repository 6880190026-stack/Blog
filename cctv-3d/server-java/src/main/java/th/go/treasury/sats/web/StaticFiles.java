package th.go.treasury.sats.web;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

/** express.static(PUBLIC): หน้าเว็บ สไตล์ และสคริปต์ตรวจกับเซิร์ฟเวอร์ทุกครั้ง (ETag) ไฟล์อื่นแคช 1 ชั่วโมง */
public final class StaticFiles {
  private final Path root;
  public StaticFiles(String dir) { this.root = Path.of(dir).toAbsolutePath().normalize(); }
  static final Map<String, String> TYPES = Map.ofEntries(
      Map.entry("html", "text/html; charset=utf-8"), Map.entry("css", "text/css; charset=utf-8"), Map.entry("js", "text/javascript; charset=utf-8"),
      Map.entry("mjs", "text/javascript; charset=utf-8"), Map.entry("json", "application/json; charset=utf-8"), Map.entry("svg", "image/svg+xml"),
      Map.entry("png", "image/png"), Map.entry("jpg", "image/jpeg"), Map.entry("jpeg", "image/jpeg"), Map.entry("webp", "image/webp"),
      Map.entry("ico", "image/x-icon"), Map.entry("woff2", "font/woff2"), Map.entry("woff", "font/woff"), Map.entry("ttf", "font/ttf"),
      Map.entry("txt", "text/plain; charset=utf-8"), Map.entry("webmanifest", "application/manifest+json"), Map.entry("pdf", "application/pdf"),
      Map.entry("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), Map.entry("glb", "model/gltf-binary"), Map.entry("wasm", "application/wasm"));

  /** ส่งไฟล์ถ้ามี คืน false = ไม่พบ */
  public boolean serve(Req req, Res res) throws IOException {
    if (!req.method.equals("GET") && !req.method.equals("HEAD")) return false;
    String p = req.path;
    if (p.contains("\0") || p.contains("..")) return false;
    Path f = root.resolve(p.replaceFirst("^/+", "")).normalize();
    if (!f.startsWith(root)) return false;
    if (Files.isDirectory(f)) f = f.resolve("index.html");
    if (!Files.isRegularFile(f)) return false;
    String name = f.getFileName().toString();
    if (name.startsWith(".")) return false;
    String ext = name.contains(".") ? name.substring(name.lastIndexOf('.') + 1).toLowerCase() : "";
    long size = Files.size(f), mtime = Files.getLastModifiedTime(f).toMillis();
    String etag = "W/\"" + Long.toHexString(size) + "-" + Long.toHexString(mtime) + "\"";
    res.set("Content-Type", TYPES.getOrDefault(ext, "application/octet-stream"));
    res.set("Cache-Control", ext.matches("html|css|m?js") ? "no-cache" : "public, max-age=3600");
    res.set("ETag", etag);
    res.raw.setDateHeader("Last-Modified", mtime);
    if (etag.equals(req.get("If-None-Match"))) { res.status(304).end(); return true; }
    res.raw.setContentLengthLong(size);
    if (req.method.equals("HEAD")) { res.end(); return true; }
    try (InputStream in = Files.newInputStream(f)) { res.stream(in); }
    return true;
  }
}
