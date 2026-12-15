import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { z } from "zod";

import { checkRefreshOrigin } from "../src/http/csrf.ts";
import {
  generateOpenApiSpec,
  getRegisteredRoutes,
  registerRoute,
  resetRegistryForTests,
} from "../src/http/registry.ts";

describe("Gate 3/4/7 — Typed Route Registry & OpenAPI Generation", () => {
  it("refuses routes missing allowlist response schemas or explicit role metadata", () => {
    resetRegistryForTests();
    const fakeApp = { get: () => {}, post: () => {}, put: () => {}, patch: () => {}, delete: () => {} };

    assert.throws(() =>
      registerRoute(fakeApp as never, {
        method: "get",
        path: "/api/v1/bad",
        summary: "Missing responses",
        tags: ["test"],
        roles: ["company_admin"],
        responses: {},
        handler: () => {},
      }),
    );

    assert.throws(() =>
      registerRoute(fakeApp as never, {
        method: "get",
        path: "/api/v1/bad-roles",
        summary: "Empty roles",
        tags: ["test"],
        roles: [],
        responses: { default: z.object({ ok: z.boolean() }) },
        handler: () => {},
      }),
    );
  });

  it("registers valid contract and generates OpenAPI 3.1 JSON", () => {
    resetRegistryForTests();
    const fakeApp = { get: () => {}, post: () => {}, put: () => {}, patch: () => {}, delete: () => {} };

    registerRoute(fakeApp as never, {
      method: "get",
      path: "/api/v1/machines/:id/rates",
      summary: "List machine rates",
      tags: ["masters"],
      roles: ["company_admin", "owner_super_admin"],
      params: z.object({ id: z.string().uuid() }),
      responses: { "200": z.array(z.object({ id: z.string(), hourly_rate: z.string() })) },
      handler: () => {},
    });

    assert.equal(getRegisteredRoutes().length, 1);
    const oas = generateOpenApiSpec("CostForge v2", "2.0.0") as {
      openapi: string;
      paths: Record<string, { get: { "x-allowed-roles": string[] } }>;
    };
    assert.equal(oas.openapi, "3.1.0");
    assert.ok(oas.paths["/api/v1/machines/{id}/rates"]?.get);
    assert.deepEqual(oas.paths["/api/v1/machines/{id}/rates"].get["x-allowed-roles"], [
      "company_admin",
      "owner_super_admin",
    ]);
  });

  it("enforces Origin/CSRF check on /auth/refresh (missing, wrong, and valid Origin)", () => {
    const allowed = ["https://costforge.example.com", "http://localhost:5173"];

    // Missing origin rejected in strict/production mode
    const missing = checkRefreshOrigin(undefined, allowed, true);
    assert.equal(missing.allowed, false);
    assert.equal(missing.reason, "missing_origin");

    // Wrong origin always rejected
    const wrong = checkRefreshOrigin("https://evil.example.com", allowed, true);
    assert.equal(wrong.allowed, false);
    assert.equal(wrong.reason, "disallowed_origin");

    const wrongDev = checkRefreshOrigin("https://evil.example.com", allowed, false);
    assert.equal(wrongDev.allowed, false);

    // Valid allowlisted origin accepted
    const valid = checkRefreshOrigin("http://localhost:5173", allowed, true);
    assert.equal(valid.allowed, true);
    assert.equal(valid.reason, "valid");
  });
});
