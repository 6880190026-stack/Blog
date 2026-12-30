package th.go.treasury.sats.modules;

import th.go.treasury.sats.web.Router;

/** API v1 (ทะเบียนสินทรัพย์ ฯลฯ) — แปลงจาก createAssetRouter() ใน src/assets.js */
public final class V1 {
  private V1() {}
  public static Router router() { return Assets.router(); }
}
