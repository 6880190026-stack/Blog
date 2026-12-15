// ถังเก็บข้อมูล (object storage)
// โครงโฟลเดอร์ในถัง แยกตามจังหวัดและไซต์:
//   <จังหวัด>/<รหัสไซต์>/plans/F<ชั้น>/<เวลา>-<ชื่อไฟล์>
//   <จังหวัด>/<รหัสไซต์>/registers/v<เวอร์ชัน>-<เวลา>.xlsx
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand, CreateBucketCommand,
} from '@aws-sdk/client-s3';
import { config } from './config.js';

const safeSeg = (s) => String(s).normalize('NFC').replace(/[\\/\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || '_';
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

export const keys = {
  plan: (province, site, floor, filename) =>
    `${safeSeg(province)}/${safeSeg(site)}/plans/F${Number(floor)}/${stamp()}-${safeSeg(filename)}`,
  register: (province, site, version) =>
    `${safeSeg(province)}/${safeSeg(site)}/registers/v${Number(version)}-${stamp()}.xlsx`,
};

class S3Store {
  constructor(o) {
    this.bucket = o.bucket;
    this.s3 = new S3Client({
      region: o.region, endpoint: o.endpoint, forcePathStyle: o.forcePathStyle,
      credentials: o.accessKeyId ? { accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey } : undefined,
    });
  }
  async init() {
    try { await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket })); }
    catch (e) {
      if (e?.$metadata?.httpStatusCode !== 404 && e?.name !== 'NotFound' && e?.name !== 'NoSuchBucket') throw e;
      await this.s3.send(new CreateBucketCommand({ Bucket: this.bucket }));
      console.log(`bucket created: ${this.bucket}`);
    }
  }
  async put(key, body, contentType) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }
  async get(key) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return { stream: r.Body, size: r.ContentLength };
  }
  async del(key) { await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })); }
  async health() { await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket })); }
}

class FsStore {
  constructor(o) { this.root = path.resolve(o.fsRoot); }
  file(key) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(this.root + path.sep)) throw new Error('bad key');
    return p;
  }
  async init() { await fsp.mkdir(this.root, { recursive: true }); }
  async put(key, body) {
    const p = this.file(key);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, body);
  }
  async get(key) {
    const p = this.file(key);
    const st = await fsp.stat(p);
    return { stream: fs.createReadStream(p), size: st.size };
  }
  async del(key) { await fsp.rm(this.file(key), { force: true }); }
  async health() { await fsp.access(this.root); }
}

// Google Cloud Storage: บน Cloud Run ใช้ service account ของบริการ ไม่ต้องมีคีย์
// bucket ต้องสร้างไว้ก่อน (deploy/gcp/setup.sh) แอปมีสิทธิ์แค่อ่าน/เขียนไฟล์ ไม่มีสิทธิ์สร้างหรือลบ bucket
class GcsStore {
  constructor(o) { this.bucketName = o.bucket; this.apiEndpoint = o.endpoint; }
  async bucket() {
    if (!this.b) {
      const { Storage } = await import('@google-cloud/storage');
      const storage = new Storage(this.apiEndpoint ? { apiEndpoint: this.apiEndpoint } : {});
      this.b = storage.bucket(this.bucketName);
    }
    return this.b;
  }
  // ตรวจด้วยการ list ไฟล์ 1 รายการ: ใช้สิทธิ์ระดับไฟล์ (roles/storage.objectUser) พอ ไม่ต้องมีสิทธิ์อ่านข้อมูลของ bucket
  async probe() {
    try { await (await this.bucket()).getFiles({ maxResults: 1, autoPaginate: false }); }
    catch (e) {
      if (e.code === 404) throw new Error(`ไม่พบ bucket ${this.bucketName} — สร้างด้วย deploy/gcp/setup.sh ก่อน`);
      throw e;
    }
  }
  async init() { await this.probe(); }
  async put(key, body, contentType) {
    await (await this.bucket()).file(key).save(body, { contentType, resumable: false, preconditionOpts: { ifGenerationMatch: 0 } });
  }
  async get(key) {
    const f = (await this.bucket()).file(key);
    const [meta] = await f.getMetadata();
    return { stream: f.createReadStream(), size: Number(meta.size) };
  }
  async del(key) { await (await this.bucket()).file(key).delete({ ignoreNotFound: true }); }
  async health() { await this.probe(); }
}

const DRIVERS = { fs: FsStore, s3: S3Store, gcs: GcsStore };
const Driver = DRIVERS[config.storage.driver];
if (!Driver) throw new Error(`STORAGE_DRIVER ต้องเป็น ${Object.keys(DRIVERS).join(', ')}`);
export const store = new Driver(config.storage);
/** ถังอื่นที่ใช้ driver เดียวกัน (เช่น ถังสำเนา Audit Log) */
export const makeStore = (opts) => new Driver(opts);

export function toNodeStream(body) {
  if (body instanceof Readable) return body;
  if (body?.transformToWebStream) return Readable.fromWeb(body.transformToWebStream());
  return Readable.from(body);
}
