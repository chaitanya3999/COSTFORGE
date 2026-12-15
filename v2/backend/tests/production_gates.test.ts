import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { validateProductionSafety, type AppConfig } from "../src/config.ts";
import {
  allocateLargestRemainder,
  calculateCapacityReconciliation,
  calculateCostWaterfall,
  calculateYieldChainedSaleableCost,
  checkCrossSetupQuantities,
  prorateDeductionsLargestRemainder,
} from "../src/costing/advanced.ts";
import { Dec, sumDec } from "../src/costing/decimal.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(__dirname, "../../../docs/conformance/costing-fixtures.json");

describe("Gate 0 — Shared Conformance Fixtures", () => {
  const fixtures = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
    cases: Array<{
      name: string;
      total_amount?: string;
      weights?: string[];
      expected_shares?: string[];
      input?: string;
      decimal_places?: number;
      expected_half_up?: string;
      expected_half_even?: string;
    }>;
  };

  it("matches largest_remainder_three_way_split_100 fixture", () => {
    const c = fixtures.cases.find((x) => x.name === "largest_remainder_three_way_split_100")!;
    const out = allocateLargestRemainder(
      Dec.from(c.total_amount!),
      c.weights!.map((w, i) => ({ id: `r${i}`, weight: Dec.from(w) })),
      2,
    );
    const actual = c.weights!.map((_, i) => out.get(`r${i}`)!.toFixed(2));
    assert.deepEqual(actual, c.expected_shares);
  });

  it("matches rounding_modes_10_005 fixture", () => {
    const c = fixtures.cases.find((x) => x.name === "rounding_modes_10_005")!;
    assert.equal(Dec.from(c.input!).toFixed(c.decimal_places!, "ROUND_HALF_UP"), c.expected_half_up);
    assert.equal(Dec.from(c.input!).toFixed(c.decimal_places!, "ROUND_HALF_EVEN"), c.expected_half_even);
  });
});

describe("Gate 2 — Production Startup Safety", () => {
  const baseProd: AppConfig = {
    NODE_ENV: "production",
    PORT: 8000,
    TRUST_PROXY: "1",
    DATABASE_URL: "postgresql://costforge_app:strong@db:5432/costforge",
    PLATFORM_DATABASE_URL: "postgresql://costforge_platform:other_strong@db:5432/costforge",
    JWT_SECRET_KEY: "a".repeat(48),
    ACCESS_TOKEN_EXPIRE_MINUTES: 15,
    REFRESH_TOKEN_EXPIRE_DAYS: 7,
    COOKIE_SECURE: true,
    CORS_ORIGINS: "https://costforge.example.com",
    LOGIN_RATE_LIMIT_PER_IP_EMAIL: 5,
    LOGIN_RATE_LIMIT_PER_IP: 20,
    MAX_IMPORT_BYTES: 10485760,
    MAX_IMPORT_ROWS: 10000,
  };

  it("passes with strong secret and COOKIE_SECURE=true", () => {
    assert.doesNotThrow(() => validateProductionSafety(baseProd));
  });

  it("refuses default or short JWT secret in production", () => {
    assert.throws(() => validateProductionSafety({ ...baseProd, JWT_SECRET_KEY: "short_secret_1234" }));
    assert.throws(() => validateProductionSafety({ ...baseProd, JWT_SECRET_KEY: "change_me_" + "x".repeat(40) }));
  });

  it("refuses COOKIE_SECURE=false in production", () => {
    assert.throws(() => validateProductionSafety({ ...baseProd, COOKIE_SECURE: false }));
  });

  it("refuses default DB passwords or identical app/platform URLs in production", () => {
    assert.throws(() =>
      validateProductionSafety({
        ...baseProd,
        DATABASE_URL: "postgresql://costforge_app:change_me_app_role@db:5432/costforge",
      }),
    );
    assert.throws(() =>
      validateProductionSafety({
        ...baseProd,
        PLATFORM_DATABASE_URL: "postgresql://costforge_platform:strong@db:5432/costforge",
        DATABASE_URL: "postgresql://costforge_platform:strong@db:5432/costforge",
      }),
    );
  });
});

describe("Gate 8 — Costing Engine Mathematical Fixes", () => {
  it("8a: computes yield-chained saleable cost matching ₹27.41", () => {
    const cost = calculateYieldChainedSaleableCost([
      { sequence: 1, setupCode: "CNC-S1", batchCost: Dec.from("1200.00"), totalProducedQty: 100, acceptedQty: 95 },
      { sequence: 2, setupCode: "VMC-S1", batchCost: Dec.from("1266.666667"), totalProducedQty: 95, acceptedQty: 90 },
    ]);
    assert.ok(cost);
    assert.equal(cost.toFixed(2), "27.41");
  });

  it("8b: reconciles machine-shift capacity exactly", () => {
    const rec = calculateCapacityReconciliation({
      availableSeconds: 27000, // 450 min
      productiveSeconds: 10800, // 180 min
      downtimeSeconds: 3600, // 60 min
      setupSeconds: 1800, // 30 min
      hourlyRate: Dec.from("480"),
    });
    const sum = rec.productiveCost.add(rec.downtimeCost).add(rec.setupCost).add(rec.unaccountedCost);
    assert.equal(sum.toFixed(2), rec.availableCost.toFixed(2));
    assert.equal(rec.overReported, false);
  });

  it("8c/8f: computes exact cost waterfall for Dashboard A and B", () => {
    const wf = calculateCostWaterfall({
      standardBaseCost: Dec.from("2200.00"),
      productiveDirectCost: Dec.from("2533.00"),
      allocatedBreakdownCost: Dec.from("320.00"),
      allocatedBlockageCost: Dec.from("160.00"),
      allocatedOtherCost: Dec.from("0.00"),
      unallocatedDowntimeCost: Dec.from("120.00"),
    });
    assert.equal(wf.cycleTimeVarianceImpact, "333.00");
    assert.equal(wf.dashboardATotal, "2533.00");
    assert.equal(wf.dashboardBTotal, "3133.00");
  });

  it("8d (property-based): largest-remainder allocation sums EXACTLY across 200 seeded random cases", () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed % 10000) + 1;
    };
    for (let trial = 0; trial < 200; trial++) {
      const totalCents = rand() * 7;
      const total = Dec.from((totalCents / 100).toFixed(2));
      const count = (trial % 7) + 1;
      const items = Array.from({ length: count }, (_, idx) => ({
        id: `e-${idx}`,
        weight: Dec.from(rand()),
      }));
      const alloc = allocateLargestRemainder(total, items, 2);
      const sum = sumDec([...alloc.values()]);
      assert.equal(sum.toFixed(2), total.toFixed(2), `drift on trial ${trial}`);
    }
  });

  it("8e: flags cross-setup qty exceeded and prorates deductions exactly", () => {
    const warnings = checkCrossSetupQuantities([
      { sequence: 1, setupCode: "CNC-S1", batchCost: Dec.from("100"), totalProducedQty: 100, acceptedQty: 95 },
      { sequence: 2, setupCode: "VMC-S1", batchCost: Dec.from("100"), totalProducedQty: 98, acceptedQty: 95 },
    ]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0]!.includes("CROSS_SETUP_QTY_EXCEEDED"));

    const prorated = prorateDeductionsLargestRemainder(100, [
      { id: "r1", elapsedSeconds: 3600 },
      { id: "r2", elapsedSeconds: 3600 },
      { id: "r3", elapsedSeconds: 3600 },
    ]);
    const totalSec = [...prorated.values()].reduce((a, b) => a + b, 0);
    assert.equal(totalSec, 100);
  });
});
