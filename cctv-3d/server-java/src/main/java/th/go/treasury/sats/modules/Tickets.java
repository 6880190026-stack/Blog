package th.go.treasury.sats.modules;

import th.go.treasury.sats.web.Router;

public final class Tickets {
  private Tickets() {}
  public static Router router() { return new Router(); }
  public static Router publicRouter() { return new Router(); }
}
