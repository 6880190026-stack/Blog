package th.go.treasury.sats.web;

/** ไฟล์ที่อัปโหลด (req.file ของ multer: buffer, originalname, mimetype, size) */
public record UploadedFile(String fieldname, String originalname, String mimetype, byte[] buffer) {
  public long size() { return buffer.length; }
}
