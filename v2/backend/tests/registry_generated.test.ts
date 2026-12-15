/**
 * Registry-driven generated HTTP matrix tests across EVERY registered route.
 * Automatically checks:
 *   1. Unauthenticated request -> 401 on every non-public route.
 *   2. Forbidden role (production_user) -> 403 on every admin-only route.
 *   3. Invalid UUID path param -> 400 Zod validation rejection on every :id / :batch_id route.
 *   4. Allowed role (company_admin) -> 2xx on every list/read GET route.
 */

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";

import { getRegisteredRoutes } from "../src/http/registry.ts";
import { app } from "../src/server.ts";

const ENABLED = process.env.RUN_PG_TESTS === "1";

describe("Item 4 — Registry-Driven Generated Auth, RBAC, Validation & 2xx Matrix", { skip: !ENABLED }, () => {
  let server: http.Server;
  let baseUrl = "";
  let prodToken = "";
  let adminToken = "";

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind port");
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const prodRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "shift@samarth.demo", password: "ChangeMe!123" }),
    });
    assert.equal(prodRes.status, 200);
    prodToken = ((await prodRes.json()) as { access_token: string }).access_token;

    const adminRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@samarth.demo", password: "ChangeMe!123" }),
    });
    assert.equal(adminRes.status, 200);
    adminToken = ((await adminRes.json()) as { access_token: string }).access_token;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const sampleUuid = "00000000-0000-4000-8000-000000000001";
  const fillParams = (p: string, uuid = sampleUuid) =>
    p.replace(":id", uuid).replace(":batch_id", uuid).replace(":import_type", "production");

  it("checks every registered non-public route returns 401 when unauthenticated", async () => {
    const routes = getRegisteredRoutes().filter((r) => r.roles !== "public");
    assert.ok(routes.length >= 25, `Expected >= 25 protected routes, got ${routes.length}`);
    for (const r of routes) {
      const res = await fetch(`${baseUrl}${fillParams(r.path)}`, { method: r.method.toUpperCase() });
      assert.equal(res.status, 401, `Expected 401 unauthenticated for ${r.method.toUpperCase()} ${r.path}`);
    }
  });

  it("checks every admin-only registered route returns 403 for production_user", async () => {
    const adminRoutes = getRegisteredRoutes().filter(
      (r) => Array.isArray(r.roles) && !r.roles.includes("production_user"),
    );
    assert.ok(adminRoutes.length >= 20, `Expected >= 20 admin-only routes, got ${adminRoutes.length}`);
    for (const r of adminRoutes) {
      const res = await fetch(`${baseUrl}${fillParams(r.path)}`, {
        method: r.method.toUpperCase(),
        headers: { Authorization: `Bearer ${prodToken}` },
      });
      assert.equal(res.status, 403, `Expected 403 for production_user on ${r.method.toUpperCase()} ${r.path}`);
    }
  });

  it("checks every parameterized :id/:batch_id route rejects malformed UUID with 400", async () => {
    const paramRoutes = getRegisteredRoutes().filter(
      (r) => r.path.includes(":id") || r.path.includes(":batch_id"),
    );
    assert.ok(paramRoutes.length >= 8, `Expected >= 8 UUID-param routes, got ${paramRoutes.length}`);
    for (const r of paramRoutes) {
      const res = await fetch(`${baseUrl}${fillParams(r.path, "not-a-uuid")}`, {
        method: r.method.toUpperCase(),
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(res.status, 400, `Expected 400 bad UUID for ${r.method.toUpperCase()} ${r.path}`);
    }
  });

  const SAMPLE_QUERY: Record<string, string> = {
    "/api/v1/data-quality/completeness": "?date=2026-12-01",
    "/api/v1/analytics/quote-helper": "?actual_cost_per_piece=25.33&target_margin_pct=20",
  };

  it("checks every non-parameterized GET route returns 2xx for allowed company_admin", async () => {
    const getRoutes = getRegisteredRoutes().filter(
      (r) =>
        r.method === "get" &&
        !r.path.includes(":") &&
        (r.roles === "public" || r.roles.includes("company_admin")),
    );
    assert.ok(getRoutes.length >= 10, `Expected >= 10 GET routes, got ${getRoutes.length}`);
    for (const r of getRoutes) {
      const q = SAMPLE_QUERY[r.path] ?? "";
      const res = await fetch(`${baseUrl}${r.path}${q}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.ok(
        res.status >= 200 && res.status < 300,
        `Expected 2xx for company_admin on GET ${r.path}${q}, got ${res.status}`,
      );
    }
  });
});
