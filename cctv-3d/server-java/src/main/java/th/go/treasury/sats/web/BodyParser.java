package th.go.treasury.sats.web;

import java.io.InputStream;
import th.go.treasury.sats.core.Json;

/** express.json({limit}): อ่าน body ที่เป็น application/json → req.body */
public final class BodyParser {
  private BodyParser() {}
  public static Handler json(int limit) {
    return (req, res) -> {
      String ct = req.contentType();
      if (ct == null || !ct.toLowerCase().matches("^application/([a-z.+-]*\\+)?json.*")) return;
      byte[] b;
      try (InputStream in = req.raw.getInputStream()) { b = in.readNBytes(limit + 1); }
      if (b.length > limit) throw new BodyError("entity.too.large");
      if (b.length == 0) return;
      try { req.body = Json.parse(b); } catch (IllegalArgumentException e) { throw new BodyError("entity.parse.failed"); }
    };
  }
}
