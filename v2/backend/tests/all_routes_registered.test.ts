import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { getRegisteredRoutes } from "../src/http/registry.ts";
import { app } from "../src/server.ts";

interface ExpressLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
  };
}

describe("Gate 4 — Every Express Route Must Be Declared via registerRoute()", () => {
  it("asserts 100% of mounted routes are in the registry with schemas and role metadata", () => {
    const router = (app as unknown as { router?: { stack: ExpressLayer[] }; _router?: { stack: ExpressLayer[] } })
      .router ?? (app as unknown as { _router?: { stack: ExpressLayer[] } })._router;
    const stack = router?.stack ?? [];
    const registered = new Set(
      getRegisteredRoutes().map((r) => `${r.method.toUpperCase()} ${r.path}`),
    );

    const mounted: string[] = [];
    for (const layer of stack) {
      if (!layer.route) continue;
      for (const [method, enabled] of Object.entries(layer.route.methods)) {
        if (!enabled) continue;
        mounted.push(`${method.toUpperCase()} ${layer.route.path}`);
      }
    }

    assert.ok(mounted.length >= 10, `Expected >= 10 mounted routes, found ${mounted.length}`);
    for (const key of mounted) {
      assert.ok(registered.has(key), `Unregistered Express route detected: ${key}`);
    }
    for (const r of getRegisteredRoutes()) {
      assert.ok(Object.keys(r.responses).length > 0, `Missing allowlist responses on ${r.path}`);
      if (r.roles !== "public") {
        assert.ok(r.roles.length > 0, `Missing roles on ${r.path}`);
      }
    }
  });
});
