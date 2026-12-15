# 00 — Product Understanding: CostForge (Manufacturing Costing & Profitability Intelligence)

> **Phase 0 Deliverable — Mandatory Deep Study (Rev 2)**  
> **Sources studied completely:**
> 1. `Samarth_Industries_Proposed_System_Overview.pdf` (8 pages, including visual inspection of page 8)
> 2. `CostForge_Frontend_Technical_Documentation.docx` (10 pages, v1.0, 14 December 2026)  
> **Companion specs:** [01-requirements-traceability.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/01-requirements-traceability.md), [02-conflicts-and-gaps.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/02-conflicts-and-gaps.md), [03-architecture.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/03-architecture.md), [04-costing-specification.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md), [05-import-template-spec.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/05-import-template-spec.md).

---

## 1. The Product in Our Own Words

**CostForge** is a multi-tenant B2B SaaS platform for precision manufacturing companies (anchored on **Samarth Industries** as the initial proposed deployment) that connects **shop-floor production execution**, **machine operating economics**, **versioned multi-setup part routing standards**, and **customer selling prices** into a single auditable costing and profitability system (backed by **PostgreSQL 16** with composite tenant foreign keys and Row-Level Security).

At its core, it answers a deceptively difficult daily question for machine-shop management: *are we actually making money on each part, setup, machine, shift, and customer — and if not, is it because the machine ran slower than standard, because parts were rejected, or because the machine lost time to breakdowns and blockages?*

To avoid hiding operational waste inside direct machining cost (or vice versa), the system provides **two consistent profitability views** powered by the exact same underlying production records, effective-dated masters, and reporting filters:

- **Dashboard A (Direct Cost — without downtime allocation):** Evaluates whether a part is economical to manufacture *while the machine is running*. Productive machining cost, standard vs. actual cycle time, direct cost per piece, rejection impact, and customer profit/loss are shown here. Breakdown and blockage are tracked separately, not allocated to part cost.
- **Dashboard B (Cost Including Downtime Allocation):** Evaluates the *effective* cost once machine/shift breakdown and blockage minutes are monetised and allocated proportionally by eligible productive machining time.

Layered on top of a deterministic, server-side, Decimal-safe costing engine is an **AI-Powered Improvement Advisor**. The AI **never** replaces the costing engine or invents numbers: deterministic rules detect new or materially worsening issues (cycle-time drift, machine-vs-machine gaps, recurring breakdowns, blockages, rejection spikes, price-below-cost flags), and an LLM explains findings in plain language, suggests evidence-backed causes and next steps, and supports a closed-loop workflow: **Upload → Validate → Detect → Assign (owner + due date) → Verify (compare subsequent shifts)**.

---

## 2. Target Users & Roles

From PDF p. 6 and DOCX §6.7 / §12:

| Role | Who they are | What they can do | Explicit restrictions |
|---|---|---|---|
| **Owner / Super Admin** | Platform / SaaS operator | Platform-wide configuration, tenant provisioning, and authorised company-level visibility across tenants. | Cross-tenant access must remain explicit, authorised, and audited. |
| **Company Admin / Management** | Plant owners, operations heads, finance/accounts, maintenance/production managers | Full access to their own company's dashboards (A & B), profitability, AI alerts, action tracking, master data (machines, rates, parts, routings, standards, customers, prices, shifts), users, imports, audit trail, and report exports. | Strictly isolated to their own company (`company_id`). |
| **Production User / Shift In-charge** | Shop-floor supervisors, shift leads, data-entry operators | Upload shift production and downtime reports; view upload status, previews, and row-level validation errors. | **NO access** to machine hourly rates, customer selling prices, revenue, machine-cost margin, profitability dashboards, financial fields in alerts, or costing data in import responses — enforced and redacted on the server for every endpoint. |

---

## 3. Core Business Problem

Manufacturing shops typically know their total monthly revenue and total electricity/labour/machine bills, yet lack timely **per-part, per-setup, per-machine, and per-shift** unit economics:

1. **Multi-setup blind spots:** A part routed across multiple operations (e.g., CNC Setup 1 followed by VMC Setup 1) accumulates cost across machines with different hourly rates and standard cycle times.
2. **Elapsed time vs. productive time distortion:** Shift start-to-end duration includes breaks, idle time, blockage, breakdown, and setup/changeover. Treating elapsed time as productive machining time corrupts cycle-time variance and unit cost.
3. **Downtime attribution errors:** Dumping an entire shift's breakdown or blockage onto a single part (such as the last or only row uploaded) distorts profitability unfairly.
4. **Quality & rejection opacity:** Physical pieces processed differ from accepted saleable pieces. Without distinguishing total produced, accepted, rejected, and rework quantities, true saleable cost per piece is hidden.
5. **Stale/unversioned rates and prices:** Changing a machine hourly rate, standard cycle time, or customer price retroactively alters historical profitability unless records are effective-dated and versioned.
6. **Alert fatigue and disconnected follow-up:** Without deduplicated alerts, explicit ownership, due dates, and before/after shift verification, issues are noticed once in a review meeting and forgotten.

---

## 4. Scope

### Initial Proposed Plant Scope (PDF p. 1)
- **41 machines:** 9 CNC + 32 VMC (initial Samarth Industries scope).
- **2 profitability views:** Dashboard A (direct) and Dashboard B (downtime-allocated).
- **4 starting analysis dimensions:** Machine-wise, Part-wise, Customer-wise, and Shift-wise — each drilling down to the individual production run.
- **360° coverage:** Machine, part, setup, shift, and customer.
- **Extensible multi-tenant SaaS:** Work centres and machine types are configurable per company (so sample labels from the DOCX such as PDC and SPM can also be supported without hard-coding; see `02-conflicts-and-gaps.md`).

### End-to-End Operational Flow (PDF p. 2)
1. **Master data** — machines, hourly rates (effective-dated), parts, multi-setup routings, eligible machines, standard cycle times (versioned), customers, selling prices (effective-dated), shift definitions, and configurable costing/quality/alert settings.
2. **Production & downtime upload** — Excel (`.xlsx`, `.xls`) / CSV shift-wise production runs and once-per-machine-per-shift downtime records, validated server-side by structure and content (never file extension alone), with preview, duplicate detection, row-level errors, and import history.
3. **Calculation engine** — deterministic, server-side Decimal costing engine producing standard cost, actual productive cycle, variance, direct machine cost, rejection impact, revenue/profit/margin, downtime cost, proportional downtime allocation, and data-quality labels (`actual` / `estimated` / `incomplete`).
4. **Dashboards & alerts** — Dashboard A and Dashboard B sharing identical records and filters, period and eligible-machine comparisons, management-question answers, and deduplicated alerts.
5. **Improvement advisor** — rule-based issue detection, LLM explanation/recommendation layer (behind a swappable provider interface with mock for tests), action assignment (owner + due date), and verification against subsequent shifts.

---

## 5. What Is Already Implemented vs. What Is Proposed

The supplied technical baseline (`CostForge_Frontend_Technical_Documentation.docx`) documents a **standalone frontend-only prototype** (`costforge-frontend.zip`, 9 files, not present in this workspace). The table below strictly distinguishes what existed in that prototype from what is proposed for the production SaaS we will build:

| Capability Area | Prototype Baseline Status (DOCX §1.2, §2, §14) | Target Production SaaS Status (PDF + DOCX Roadmap) |
|---|---|---|
| Navigation, shell, light/dark theme | Implemented in React 19 (`src/App.tsx`, single file) | Refactor into routed feature modules with accessibility & responsive layout |
| Overview Dashboard & Cost Reports A/B | Implemented with **hard-coded illustrative values**; Report B only flips a flag | Live API-backed dashboards driven by real records, identical filters, and drill-downs |
| Machine Master | Local in-memory list + add modal (CNC, VMC, PDC, SPM) | Persisted PostgreSQL DB, work-centre config, soft-delete, effective-dated rate history (`includes_downtime_allowance` per rate) |
| Parts & Setups Master | Local in-memory list, **one setup string & one cycle time per part** | Versioned multi-setup routing (`RoutingOperation`), `EligibleMachine`, versioned `CycleTimeStandard` (machine override > default) |
| Customer & Price Master | Not separated (customer string on part row) | Normalized `Customer` and effective-dated `CustomerPrice` with unit/tax config |
| Shift Production Import | File picker UI only; Validate & Download Template are non-functional notices | Full server-side parser (`.xlsx`/`.xls`/`.csv`), structure/content validation, preview, duplicate checks, row errors, import history, downloadable templates |
| Downtime Report & Allocation | Not implemented | Once-per-machine-per-shift `DowntimeEntry` + configurable proportional allocation engine + rate-basis double-count guard |
| Costing Engine | Not implemented (illustrative display values only) | Pure, server-side Decimal arithmetic engine with full auditability, effective dates, and data-quality labels |
| Authentication, RBAC & Tenant Isolation | Not implemented (3 static rows on Team screen) | Backend auth, server-side RBAC on every endpoint, `company_id` isolation on every query |
| Company Settings & Config | Static non-persistent form | Persisted tenant settings covering every "confirm before final design" decision |
| Audit Trail | Not implemented | Immutable `AuditLog` for master changes, rate/price changes, imports, corrections, report exports, and action events |
| AI Improvement Advisor & Action Workflow | Not implemented | Deterministic rule engine + LLM explanation adapter (server-side API key) + deduplicated `Alert` + `ActionItem` (Assign → Verify) |
| Testing, Lockfile, Docker & CI | No test framework, no lockfile, no backend/deploy config | Unit, costing golden, API contract, import, RBAC/tenant isolation, and E2E tests; lockfile; `.env.example`; Docker setup; README |

---

## 6. What Is Explicitly NOT Guaranteed or Out of Scope

Grounded in PDF pp. 1, 3, 6, 7, 8 and DOCX §2.2, §11, §14:

1. **No guaranteed business outcomes or financial savings:** Expected benefits (cycle-time control, machine utilization, maintenance planning, scrap reduction, better pricing) are *pilot hypotheses to be measured*, not guaranteed results. AI-estimated financial opportunities must always be labelled as **estimates**, never guaranteed savings.
2. **Illustrative numbers are NOT real Samarth data:** All figures in PDF p. 3 (₹600/h, ₹480/h, 60s/90s, 72s/100s, ₹24) and PDF p. 8 (12,000 pcs, ₹30,00,000, ₹31,20,000, 18.4/3.2/1.9/5.1/2.6 lakh) are **illustrative only**. They may only be used as clearly labelled demo/seed data and golden test vectors.
3. **Preliminary profitability completeness:** Until Management/Finance confirms hourly-rate inclusions (labour, operator, power, tooling, maintenance, depreciation, overhead), GST/tax treatment, freight, material, tooling, and other non-machine costs, profitability reflects *machine-cost-based manufacturing profitability*, not full absorption accounting.
4. **AI does NOT calculate or replace deterministic logic:** LLMs never compute costs, margins, variances, or downtime allocations. They only explain, recommend, and summarise verified outputs from the calculation engine.
5. **Elapsed time is NOT assumed to be productive machining time:** If productive machining time cannot be verified from the source data, actual cycle time and cost **must** be labelled `estimated` (or `incomplete` when required inputs are missing).
6. **Unsupported blame is prohibited:** AI recommendations and alerts must distinguish confirmed findings from hypotheses and avoid blaming operators or machines without recorded evidence.
7. **Prototype limitations do not carry over to production claims:** The frontend-only prototype described in the DOCX must never be treated as a production costing system until backend persistence, validated costing rules, access control, and automated tests are in place.
