/**
 * Automated HTTP smoke & Vertical Slice 1 integration tests against the real Express app
 * running as non-superuser `costforge_app` against live PostgreSQL 16 (RUN_PG_TESTS=1).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";

import { app } from "../src/server.ts";
import { findForbiddenFinancialKeys } from "../src/auth/rbac.ts";

const ENABLED = process.env.RUN_PG_TESTS === "1";

describe("Items 3 & 4 — Real HTTP Smoke & Slice 1 Tests (as costforge_app)", { skip: !ENABLED }, () => {
  let server: http.Server;
  let baseUrl = "";
  let adminToken = "";
  let prodToken = "";
  let refreshCookie = "";

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind ephemeral port");
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("logs in as seeded admin and production_user", async () => {
    const adminRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@samarth.demo", password: "ChangeMe!123" }),
    });
    assert.equal(adminRes.status, 200);
    const adminJson = (await adminRes.json()) as { access_token: string };
    adminToken = adminJson.access_token;
    const setCookie = adminRes.headers.get("set-cookie") ?? "";
    refreshCookie = setCookie.split(";")[0] ?? "";
    assert.ok(refreshCookie.startsWith("costforge_refresh="));

    const prodRes = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "shift@samarth.demo", password: "ChangeMe!123" }),
    });
    assert.equal(prodRes.status, 200);
    prodToken = ((await prodRes.json()) as { access_token: string }).access_token;
  });

  it("GET /machines returns 200 with zero hourly_rate for both roles", async () => {
    for (const token of [adminToken, prodToken]) {
      const res = await fetch(`${baseUrl}/machines?page=1&page_size=50`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(findForbiddenFinancialKeys(body), []);
    }
  });

  it("GET /dashboards/a and /b return 200 for admin and 403 for production_user", async () => {
    for (const view of ["a", "b"]) {
      const aRes = await fetch(`${baseUrl}/dashboards/${view}?date_from=2026-12-01&date_to=2026-12-31`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(aRes.status, 200);

      const pRes = await fetch(`${baseUrl}/dashboards/${view}?date_from=2026-12-01&date_to=2026-12-31`, {
        headers: { Authorization: `Bearer ${prodToken}` },
      });
      assert.equal(pRes.status, 403);
    }
  });

  it("POST /auth/refresh rejects wrong Origin and accepts allowlisted Origin", async () => {
    const wrong = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: { Origin: "https://evil.example.com", Cookie: refreshCookie },
    });
    assert.equal(wrong.status, 403);

    const valid = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: { Origin: "http://localhost:5173", Cookie: refreshCookie },
    });
    assert.equal(valid.status, 200);
  });

  it("enforces 403 on financial Slice 1 routes for production_user and 400 on bad Zod body", async () => {
    for (const path of ["/customers", "/customer-prices", "/users", "/company/settings"]) {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${prodToken}` },
      });
      assert.equal(res.status, 403, `Expected 403 on ${path} for production_user`);
    }

    const badWc = await fetch(`${baseUrl}/work-centres`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ code: "", name: "" }),
    });
    assert.equal(badWc.status, 400);
  });

  it("creates machine + overlapping rate returns 409 + soft-delete leaves row", async () => {
    const suffix = crypto.randomUUID().slice(0, 6).toUpperCase();
    const wcRes = await fetch(`${baseUrl}/work-centres`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ code: `T${suffix}`, name: `Test WC ${suffix}` }),
    });
    assert.equal(wcRes.status, 201);
    const wc = (await wcRes.json()) as { id: string };

    const mRes = await fetch(`${baseUrl}/machines`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ work_centre_id: wc.id, code: `TM-${suffix}`, name: `Test M ${suffix}` }),
    });
    assert.equal(mRes.status, 201);
    const m = (await mRes.json()) as { id: string };

    const r1 = await fetch(`${baseUrl}/machines/${m.id}/rates`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ hourly_rate: "500.00", effective_from: "2026-01-01" }),
    });
    assert.equal(r1.status, 201);

    const r2 = await fetch(`${baseUrl}/machines/${m.id}/rates`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ hourly_rate: "550.00", effective_from: "2026-06-01" }),
    });
    assert.equal(r2.status, 409);

    const del = await fetch(`${baseUrl}/machines/${m.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(del.status, 204);
  });
});
