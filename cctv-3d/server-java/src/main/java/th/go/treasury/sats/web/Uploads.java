package th.go.treasury.sats.web;

import jakarta.servlet.http.Part;
import java.io.InputStream;
import java.util.Map;

/** multer.single(field) ในหน่วยความจำ: ไฟล์ → req.file, ช่องข้อความ → req.body · เกินขนาด = UploadError(LIMIT_FILE_SIZE) */
public final class Uploads {
  private Uploads() {}
  public static Handler single(String field, long maxBytes) {
    return (req, res) -> {
      String ct = req.contentType();
      if (ct == null || !ct.toLowerCase().startsWith("multipart/form-data")) return;
      Map<String, Object> body = req.bodyMap();
      int files = 0, fields = 0;
      for (Part p : req.raw.getParts()) {
        if (p.getSubmittedFileName() == null) {
          if (++fields > 5) throw new UploadError("LIMIT_FIELD_COUNT");
          try (InputStream in = p.getInputStream()) { body.put(p.getName(), new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8)); }
          continue;
        }
        if (!p.getName().equals(field)) throw new UploadError("LIMIT_UNEXPECTED_FILE");
        if (++files > 1) throw new UploadError("LIMIT_FILE_COUNT");
        if (p.getSize() > maxBytes) throw new UploadError("LIMIT_FILE_SIZE");
        byte[] buf;
        try (InputStream in = p.getInputStream()) { buf = in.readNBytes((int) Math.min(p.getSize(), maxBytes + 1)); }
        if (buf.length > maxBytes) throw new UploadError("LIMIT_FILE_SIZE");
        String name = p.getSubmittedFileName();
        // multer ให้ชื่อไฟล์แบบ latin1 ของไบต์ UTF-8 เดิม (เบราว์เซอร์ส่ง UTF-8) — Tomcat อ่านเป็น UTF-8 แล้ว ใช้ได้เลย
        req.file = new UploadedFile(p.getName(), name, p.getContentType(), buf);
      }
      req.body = body;
    };
  }
}
