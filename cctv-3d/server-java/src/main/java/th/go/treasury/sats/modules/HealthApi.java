package th.go.treasury.sats.modules;

import th.go.treasury.sats.web.Router;

public final class HealthApi {
  private HealthApi() {}
  public static Router router() { return new Router(); }
}
