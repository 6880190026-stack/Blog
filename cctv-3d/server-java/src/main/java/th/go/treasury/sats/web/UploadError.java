package th.go.treasury.sats.web;

/** ข้อผิดพลาดการอัปโหลด (เทียบ MulterError) code = LIMIT_FILE_SIZE / LIMIT_FILE_COUNT / ... */
public class UploadError extends RuntimeException {
  public final String code;
  public UploadError(String code) { super(code); this.code = code; }
}
