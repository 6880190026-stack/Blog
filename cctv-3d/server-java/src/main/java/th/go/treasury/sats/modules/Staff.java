package th.go.treasury.sats.modules;

import th.go.treasury.sats.web.Router;

public final class Staff {
  private Staff() {}
  public static Router adminRouter() { return new Router(); }
  public static Router publicRouter() { return new Router(); }
}
