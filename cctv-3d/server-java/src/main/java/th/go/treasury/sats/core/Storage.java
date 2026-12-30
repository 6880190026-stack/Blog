package th.go.treasury.sats.core;

import com.google.cloud.storage.Blob;
import com.google.cloud.storage.BlobId;
import com.google.cloud.storage.BlobInfo;
import com.google.cloud.storage.StorageOptions;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.channels.Channels;
import java.nio.file.Files;
import java.nio.file.Path;
import java.text.Normalizer;
import java.time.Instant;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.NoSuchBucketException;
import software.amazon.awssdk.services.s3.model.S3Exception;

/**
 * ถังเก็บข้อมูล (object storage) — แปลงจาก src/storage.js
 * โครงโฟลเดอร์ในถัง แยกตามจังหวัดและไซต์:
 *   <จังหวัด>/<รหัสไซต์>/plans/F<ชั้น>/<เวลา>-<ชื่อไฟล์>
 *   <จังหวัด>/<รหัสไซต์>/registers/v<เวอร์ชัน>-<เวลา>.xlsx
 * driver: fs (โฟลเดอร์ในเครื่อง) · gcs (Google Cloud Storage) · s3 (S3 API ทุกเจ้า)
 */
public abstract class Storage {
  /** ไฟล์ที่อ่านจากถัง: สตรีมข้อมูลและขนาด (ไบต์) */
  public record Obj(InputStream stream, Long size) {
    public byte[] readAll() throws IOException { try (InputStream in = stream) { return in.readAllBytes(); } }
  }
  public abstract void init() throws Exception;
  public abstract void put(String key, byte[] body, String contentType) throws Exception;
  public abstract Obj get(String key) throws Exception;
  public abstract void del(String key) throws Exception;
  public abstract void health() throws Exception;

  public static final Storage store = make(Config.bucket);
  /** ถังอื่นที่ใช้ driver เดียวกัน (เช่น ถังสำเนา Audit Log) */
  public static Storage make(String bucket) {
    return switch (Config.storageDriver) {
      case "fs" -> new FsStore(Config.fsRoot);
      case "gcs" -> new GcsStore(bucket);
      case "s3" -> new S3Store(bucket);
      default -> throw new IllegalStateException("STORAGE_DRIVER ต้องเป็น fs, s3, gcs");
    };
  }

  static String safeSeg(Object s) {
    String r = Normalizer.normalize(String.valueOf(s), Normalizer.Form.NFC).replaceAll("[\\\\/\\x00-\\x1f\\x7f]", "_").replaceAll("^\\.+", "_");
    r = Js.slice(r, 120);
    return r.isEmpty() ? "_" : r;
  }
  static String stamp() { return Json.ISO.format(Instant.now()).replaceAll("[-:]", "").replaceAll("\\.\\d+Z$", "Z"); }
  public static String planKey(Object province, Object site, Object floor, String filename) {
    return safeSeg(province) + "/" + safeSeg(site) + "/plans/F" + Js.numStr(Js.num(floor)) + "/" + stamp() + "-" + safeSeg(filename);
  }
  public static String registerKey(Object province, Object site, Object version) {
    return safeSeg(province) + "/" + safeSeg(site) + "/registers/v" + Js.numStr(Js.num(version)) + "-" + stamp() + ".xlsx";
  }

  // ---------------------------------------------------------------- โฟลเดอร์ในเครื่อง
  static class FsStore extends Storage {
    final Path root;
    FsStore(String dir) { root = Path.of(dir).toAbsolutePath().normalize(); }
    Path file(String key) {
      Path p = root.resolve(key).normalize();
      if (!p.startsWith(root) || p.equals(root)) throw new IllegalArgumentException("bad key");
      return p;
    }
    public void init() throws IOException { Files.createDirectories(root); }
    public void put(String key, byte[] body, String ct) throws IOException { Path p = file(key); Files.createDirectories(p.getParent()); Files.write(p, body); }
    public Obj get(String key) throws IOException { Path p = file(key); return new Obj(Files.newInputStream(p), Files.size(p)); }
    public void del(String key) throws IOException { Files.deleteIfExists(file(key)); }
    public void health() { if (!Files.isDirectory(root)) throw new IllegalStateException("no storage dir"); }
  }

  // ---------------------------------------------------------------- Google Cloud Storage (บน Cloud Run ใช้ service account ของบริการ)
  static class GcsStore extends Storage {
    final String bucket;
    com.google.cloud.storage.Storage gcs;
    GcsStore(String bucket) { this.bucket = bucket; }
    synchronized com.google.cloud.storage.Storage s() {
      if (gcs == null) {
        StorageOptions.Builder b = StorageOptions.newBuilder();
        if (Config.storageEndpoint != null) b.setHost(Config.storageEndpoint);
        gcs = b.build().getService();
      }
      return gcs;
    }
    /** ตรวจด้วยการ list ไฟล์ 1 รายการ (ใช้สิทธิ์ระดับไฟล์พอ) */
    void probe() {
      try { s().list(bucket, com.google.cloud.storage.Storage.BlobListOption.pageSize(1)); }
      catch (com.google.cloud.storage.StorageException e) {
        if (e.getCode() == 404) throw new IllegalStateException("ไม่พบ bucket " + bucket + " — สร้างด้วย deploy/gcp/setup.sh ก่อน");
        throw e;
      }
    }
    public void init() { probe(); }
    public void put(String key, byte[] body, String ct) {
      s().create(BlobInfo.newBuilder(BlobId.of(bucket, key)).setContentType(ct).build(), body, com.google.cloud.storage.Storage.BlobTargetOption.doesNotExist());
    }
    public Obj get(String key) {
      Blob b = s().get(BlobId.of(bucket, key));
      if (b == null) throw new IllegalStateException("ไม่พบไฟล์ " + key);
      return new Obj(Channels.newInputStream(b.reader()), b.getSize());
    }
    public void del(String key) { s().delete(BlobId.of(bucket, key)); }
    public void health() { probe(); }
  }

  // ---------------------------------------------------------------- S3 API
  static class S3Store extends Storage {
    final String bucket;
    final S3Client s3;
    S3Store(String bucket) {
      this.bucket = bucket;
      var b = S3Client.builder().region(Region.of(Config.s3Region)).forcePathStyle(Config.s3ForcePathStyle);
      if (Config.storageEndpoint != null) b.endpointOverride(URI.create(Config.storageEndpoint));
      if (!Config.s3AccessKey.isEmpty()) b.credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create(Config.s3AccessKey, Config.s3SecretKey)));
      s3 = b.build();
    }
    public void init() {
      try { s3.headBucket(x -> x.bucket(bucket)); }
      catch (NoSuchBucketException e) { create(); }
      catch (S3Exception e) { if (e.statusCode() != 404) throw e; create(); }
    }
    void create() { s3.createBucket(x -> x.bucket(bucket)); System.out.println("bucket created: " + bucket); }
    public void put(String key, byte[] body, String ct) { s3.putObject(x -> x.bucket(bucket).key(key).contentType(ct), RequestBody.fromBytes(body)); }
    public Obj get(String key) {
      var r = s3.getObject(x -> x.bucket(bucket).key(key));
      return new Obj(r, r.response().contentLength());
    }
    public void del(String key) { s3.deleteObject(x -> x.bucket(bucket).key(key)); }
    public void health() { s3.headBucket(x -> x.bucket(bucket)); }
  }

  public static InputStream bytes(byte[] b) { return new ByteArrayInputStream(b); }
}
