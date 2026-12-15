/**
 * Vertical Slice 2 — Imports API for CostForge v2.
 * All routes go through registerRoute() with explicit Zod schemas, allowlist responses,
 * role metadata, tenant RLS transactions, and ZERO financial fields exposed to production_user.
 */

import crypto from "node:crypto";
import type { Express } from "express";
import multer from "multer";
import { z } from "zod";

import { readSheet } from "read-excel-file/node";
import { writeAuditLog } from "../audit/service.ts";
import { validateXlsxStructure } from "../imports/xlsx_guard.ts";
import {
  ROLE_COMPANY_ADMIN,
  ROLE_PRODUCTION_USER,
  ROLE_SUPER_ADMIN,
  requireAuth,
  requireRoles,
} from "../auth/rbac.ts";
import { config } from "../config.ts";
import { deriveElapsedSeconds } from "../costing/engine.ts";
import { withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";
import {
  checkDowntimeCapacity,
  checkShiftCapacity,
  computeProductionFingerprint,
  intervalsOverlap,
  parseIndianDate,
  timeToInterval,
  type RunInterval,
} from "../imports/validator.ts";

const API = "/api/v1/imports";
const ALL_ROLES = [ROLE_SUPER_ADMIN, ROLE_COMPANY_ADMIN, ROLE_PRODUCTION_USER];
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];

const PRODUCTION_HEADERS = [
  "production_date",
  "shift_code",
  "machine_code",
  "part_code",
  "setup_code",
  "run_start",
  "run_end",
  "productive_minutes",
  "setup_changeover_minutes",
  "total_produced_qty",
  "accepted_qty",
  "rejected_qty",
  "rework_qty",
  "rejection_reason",
  "operator_note",
] as const;

const DOWNTIME_HEADERS = [
  "production_date",
  "shift_code",
  "machine_code",
  "category",
  "duration_minutes",
  "reason_code",
  "reason_description",
] as const;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_IMPORT_BYTES, files: 1 },
});

const importTypeParam = z.object({
  import_type: z.enum(["production", "downtime"]),
});

const batchIdParam = z.object({
  batch_id: z.string().uuid(),
});

const errSchema = z.object({ detail: z.string() });

const importRowErrorSchema = z.object({
  row_number: z.number().int(),
  column_name: z.string().nullable(),
  severity: z.string(),
  code: z.string(),
  message: z.string(),
});

const importBatchSummarySchema = z.object({
  id: z.string().uuid(),
  import_type: z.string(),
  file_name: z.string(),
  file_hash: z.string(),
  file_size_bytes: z.number().int(),
  status: z.string(),
  total_rows: z.number().int(),
  valid_rows: z.number().int(),
  error_rows: z.number().int(),
  duplicate_rows: z.number().int(),
  commit_mode: z.string(),
  created_at: z.string(),
  committed_at: z.string().nullable(),
  voided_at: z.string().nullable(),
  void_reason: z.string().nullable(),
  errors: z.array(importRowErrorSchema).optional(),
});

const historyResponseSchema = z.object({
  items: z.array(importBatchSummarySchema),
  total: z.number().int(),
  page: z.number().int(),
  page_size: z.number().int(),
});

const historyQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(25),
});

interface ParsedCsvRow {
  rowNumber: number;
  data: Record<string, string>;
}

interface RowError {
  row_number: number;
  column_name: string | null;
  severity: "error" | "warning";
  code: string;
  message: string;
  raw_row_json: Record<string, string>;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCsvBuffer(buf: Buffer): { headers: string[]; rows: ParsedCsvRow[] } {
  const text = buf.toString("utf8").replace(/^\uFEFF/, "");
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    throw new Error("CSV file is empty.");
  }
  const headers = parseCsvLine(lines[0]!).map((h) => h.toLowerCase());
  const rows: ParsedCsvRow[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (rows.length >= config.MAX_IMPORT_ROWS) {
      throw Object.assign(
        new Error(`Import exceeds maximum row limit of ${config.MAX_IMPORT_ROWS}.`),
        { statusCode: 400 },
      );
    }
    const vals = parseCsvLine(lines[i]!);
    const data: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      data[headers[c]!] = vals[c] ?? "";
    }
    rows.push({ rowNumber: i + 1, data });
  }
  return { headers, rows };
}

function parseNonNegativeInt(raw: string, label: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${label} must be a non-negative integer, got '${raw}'.`);
  }
  return Number.parseInt(raw.trim(), 10);
}

function parseOptionalMinutesToSeconds(raw: string, label: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${label} must be a non-negative number, got '${raw}'.`);
  }
  return Math.round(n * 60);
}

async function parseXlsxBuffer(buf: Buffer): Promise<{ headers: string[]; rows: ParsedCsvRow[] }> {
  try {
    validateXlsxStructure(buf);
  } catch (err) {
    throw Object.assign(new Error(err instanceof Error ? err.message : "INVALID_XLSX_STRUCTURE"), {
      statusCode: 400,
    });
  }
  const sheetRows = await readSheet(buf);
  if (sheetRows.length === 0) {
    throw Object.assign(new Error("XLSX first worksheet is empty."), { statusCode: 400 });
  }
  const rawHeaders = sheetRows[0] ?? [];
  const headers = rawHeaders.map((h) => String(h ?? "").trim().toLowerCase());
  const rows: ParsedCsvRow[] = [];
  for (let i = 1; i < sheetRows.length; i += 1) {
    if (rows.length >= config.MAX_IMPORT_ROWS) {
      throw Object.assign(
        new Error(`Import exceeds maximum row limit of ${config.MAX_IMPORT_ROWS}.`),
        { statusCode: 400 },
      );
    }
    const vals = sheetRows[i] ?? [];
    const data: Record<string, string> = {};
    let hasValue = false;
    for (let c = 0; c < headers.length; c += 1) {
      const cell = vals[c];
      let text = "";
      if (cell instanceof Date) {
        text = cell.toISOString().slice(0, 10);
      } else if (cell !== null && cell !== undefined) {
        text = String(cell).trim();
      }
      if (text) hasValue = true;
      data[headers[c]!] = text;
    }
    if (hasValue) rows.push({ rowNumber: i + 1, data });
  }
  return { headers, rows };
}

function normalizeTime(raw: string): string {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (!m) throw new Error(`Invalid time '${raw}'. Use HH:MM or HH:MM:SS.`);
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = m[3] ? Number(m[3]) : 0;
  if (hh > 23 || mm > 59 || ss > 59) throw new Error(`Time out of range: '${raw}'.`);
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export function registerImportRoutes(app: Express): void {
  // GET /api/v1/imports/templates/:import_type
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/templates/:import_type`,
      summary: "Download CSV import template headers",
      tags: ["imports"],
      roles: ALL_ROLES,
      params: importTypeParam,
      responses: { "200": z.string() },
      handler: async (req, res) => {
        const importType = String(req.params.import_type);
        const headers = importType === "production" ? PRODUCTION_HEADERS : DOWNTIME_HEADERS;
        res
          .type("text/csv; charset=utf-8")
          .setHeader("Content-Disposition", `attachment; filename="costforge_${importType}_template.csv"`)
          .send(`${headers.join(",")}\n`);
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
  );

  // Shared preview/commit processor (no financial fields ever returned)
  async function processImport(
    mode: "preview" | "commit",
    companyId: string,
    actorId: string,
    importType: "production" | "downtime",
    file: Express.Multer.File,
    requestId: string | undefined,
    actor: NonNullable<Express.Request["user"]>,
    replacesBatchId?: string,
  ) {
    const lowerName = file.originalname.toLowerCase();
    const isZip = file.buffer.length >= 4 && file.buffer[0] === 0x50 && file.buffer[1] === 0x4b && file.buffer[2] === 0x03 && file.buffer[3] === 0x04;
    const isOle = file.buffer.length >= 4 && file.buffer[0] === 0xd0 && file.buffer[1] === 0xcf && file.buffer[2] === 0x11 && file.buffer[3] === 0xe0;
    if (lowerName.endsWith(".xls") || isOle) {
      throw Object.assign(
        new Error("Legacy .xls files are not supported. Please save as .xlsx or UTF-8 .csv and re-upload."),
        { statusCode: 400 },
      );
    }
    const isXlsx = lowerName.endsWith(".xlsx") || isZip;
    if (!isXlsx && file.buffer.includes(0x00)) {
      throw Object.assign(
        new Error("INVALID_FILE_SIGNATURE: CSV file contains null bytes and was rejected."),
        { statusCode: 400 },
      );
    }
    const fileHash = crypto.createHash("sha256").update(file.buffer).digest("hex");
    const parsed = isXlsx ? await parseXlsxBuffer(file.buffer) : parseCsvBuffer(file.buffer);
    const required =
      importType === "production"
        ? ["production_date", "shift_code", "machine_code", "part_code", "setup_code", "run_start", "run_end", "total_produced_qty", "accepted_qty", "rejected_qty"]
        : ["production_date", "shift_code", "machine_code", "category", "duration_minutes"];

    for (const col of required) {
      if (!parsed.headers.includes(col)) {
        throw Object.assign(new Error(`Missing required CSV column: '${col}'.`), { statusCode: 400 });
      }
    }

    return withTenantTransaction(companyId, async (client) => {
      const shiftRes = await client.query<{ id: string; code: string; nominal_minutes: number }>(
        "SELECT id, UPPER(code) AS code, nominal_minutes FROM shifts WHERE company_id = $1 AND deleted_at IS NULL",
        [companyId],
      );
      const machineRes = await client.query<{ id: string; code: string }>(
        "SELECT id, UPPER(code) AS code FROM machines WHERE company_id = $1 AND deleted_at IS NULL",
        [companyId],
      );
      const partRes = await client.query<{ id: string; part_code: string }>(
        "SELECT id, UPPER(code) AS part_code FROM parts WHERE company_id = $1 AND deleted_at IS NULL",
        [companyId],
      );
      const routingRes = await client.query<{ id: string; part_id: string; setup_code: string }>(
        `SELECT id, part_id, UPPER(setup_code) AS setup_code
         FROM routing_operations
         WHERE company_id = $1 AND deleted_at IS NULL
         ORDER BY effective_from DESC, revision DESC`,
        [companyId],
      );

      const shifts = new Map(shiftRes.rows.map((r) => [r.code, r.id]));
      const shiftNominalMinutes = new Map(shiftRes.rows.map((r) => [r.id, r.nominal_minutes]));
      const machines = new Map(machineRes.rows.map((r) => [r.code, r.id]));
      const parts = new Map(partRes.rows.map((r) => [r.part_code, r.id]));
      const routings = new Map<string, string>();
      for (const r of routingRes.rows) {
        const key = `${r.part_id}:${r.setup_code}`;
        if (!routings.has(key)) routings.set(key, r.id);
      }

      const existingFpRes = replacesBatchId
        ? await client.query<{
            row_fingerprint: string;
            production_date: Date | string;
            shift_id: string;
            machine_id: string;
            run_start: string;
            run_end: string;
            elapsed_seconds: number;
          }>(
            `SELECT row_fingerprint, production_date::text AS production_date, shift_id, machine_id, run_start::text, run_end::text, elapsed_seconds
             FROM production_entries
             WHERE company_id = $1 AND voided_at IS NULL AND import_batch_id <> $2`,
            [companyId, replacesBatchId],
          )
        : await client.query<{
            row_fingerprint: string;
            production_date: Date | string;
            shift_id: string;
            machine_id: string;
            run_start: string;
            run_end: string;
            elapsed_seconds: number;
          }>(
            `SELECT row_fingerprint, production_date::text AS production_date, shift_id, machine_id, run_start::text, run_end::text, elapsed_seconds
             FROM production_entries
             WHERE company_id = $1 AND voided_at IS NULL`,
            [companyId],
          );
      const existingFps = new Set(existingFpRes.rows.map((r) => r.row_fingerprint));

      const bucketIntervals = new Map<string, RunInterval[]>();
      const bucketElapsed = new Map<string, number>();
      for (const r of existingFpRes.rows) {
        const dStr = typeof r.production_date === "string" ? r.production_date.slice(0, 10) : r.production_date.toISOString().slice(0, 10);
        const bKey = `${dStr}|${r.shift_id}|${r.machine_id}`;
        const list = bucketIntervals.get(bKey) ?? [];
        list.push(timeToInterval(r.run_start, r.run_end));
        bucketIntervals.set(bKey, list);
        bucketElapsed.set(bKey, (bucketElapsed.get(bKey) ?? 0) + r.elapsed_seconds);
      }

      const existingDtRes = replacesBatchId
        ? await client.query<{ production_date: Date | string; shift_id: string; machine_id: string; duration_minutes: number }>(
            `SELECT production_date::text AS production_date, shift_id, machine_id, duration_minutes
             FROM downtime_entries
             WHERE company_id = $1 AND voided_at IS NULL AND import_batch_id <> $2`,
            [companyId, replacesBatchId],
          )
        : await client.query<{ production_date: Date | string; shift_id: string; machine_id: string; duration_minutes: number }>(
            `SELECT production_date::text AS production_date, shift_id, machine_id, duration_minutes
             FROM downtime_entries
             WHERE company_id = $1 AND voided_at IS NULL`,
            [companyId],
          );
      const bucketDowntimeMin = new Map<string, number>();
      for (const r of existingDtRes.rows) {
        const dStr = typeof r.production_date === "string" ? r.production_date.slice(0, 10) : r.production_date.toISOString().slice(0, 10);
        const bKey = `${dStr}|${r.shift_id}|${r.machine_id}`;
        bucketDowntimeMin.set(bKey, (bucketDowntimeMin.get(bKey) ?? 0) + r.duration_minutes);
      }

      const errors: RowError[] = [];
      let duplicateRows = 0;

      interface ProdInsert {
        production_date: string;
        shift_id: string;
        machine_id: string;
        part_id: string;
        routing_operation_id: string;
        run_start: string;
        run_end: string;
        elapsed_seconds: number;
        productive_seconds: number | null;
        productive_time_source: string;
        setup_changeover_seconds: number | null;
        total_produced_qty: number;
        accepted_qty: number;
        rejected_qty: number;
        rework_qty: number;
        rejection_reason: string | null;
        operator_note: string | null;
        row_fingerprint: string;
      }

      interface DtInsert {
        production_date: string;
        shift_id: string;
        machine_id: string;
        category: string;
        duration_minutes: number;
        reason_code: string | null;
        reason_description: string | null;
      }

      const prodInserts: ProdInsert[] = [];
      const dtInserts: DtInsert[] = [];
      const batchSeenFps = new Set<string>();
      const batchSeenDt = new Set<string>();

      for (const { rowNumber, data } of parsed.rows) {
        try {
          const prodDate = parseIndianDate(data.production_date ?? "");
          const shiftCode = (data.shift_code ?? "").trim().toUpperCase();
          const machineCode = (data.machine_code ?? "").trim().toUpperCase();
          const shiftId = shifts.get(shiftCode);
          if (!shiftId) throw new Error(`Unknown shift_code '${shiftCode}'.`);
          const machineId = machines.get(machineCode);
          if (!machineId) throw new Error(`Unknown machine_code '${machineCode}'.`);

          if (importType === "production") {
            const partCode = (data.part_code ?? "").trim().toUpperCase();
            const setupCode = (data.setup_code ?? "").trim().toUpperCase();
            const partId = parts.get(partCode);
            if (!partId) throw new Error(`Unknown part_code '${partCode}'.`);
            const routingId = routings.get(`${partId}:${setupCode}`);
            if (!routingId) throw new Error(`Unknown setup_code '${setupCode}' for part '${partCode}'.`);

            const runStart = normalizeTime(data.run_start ?? "");
            const runEnd = normalizeTime(data.run_end ?? "");
            const elapsedSec = deriveElapsedSeconds(runStart, runEnd);
            const productiveSec = parseOptionalMinutesToSeconds(data.productive_minutes ?? "", "productive_minutes");
            const setupChangeoverSec = parseOptionalMinutesToSeconds(
              data.setup_changeover_minutes ?? "",
              "setup_changeover_minutes",
            );
            const totalQty = parseNonNegativeInt(data.total_produced_qty ?? "", "total_produced_qty");
            const acceptedQty = parseNonNegativeInt(data.accepted_qty ?? "", "accepted_qty");
            const rejectedQty = parseNonNegativeInt(data.rejected_qty ?? "", "rejected_qty");
            const reworkQty = (data.rework_qty ?? "").trim()
              ? parseNonNegativeInt(data.rework_qty ?? "", "rework_qty")
              : 0;

            if (acceptedQty + rejectedQty + reworkQty > totalQty) {
              throw new Error(
                `Quantity mismatch: accepted (${acceptedQty}) + rejected (${rejectedQty}) + rework (${reworkQty}) > total (${totalQty}).`,
              );
            }

            const fp = computeProductionFingerprint({
              companyId,
              productionDate: prodDate,
              shiftCode,
              machineCode,
              partCode,
              setupCode,
              runStart,
              runEnd,
            });
            if (existingFps.has(fp) || batchSeenFps.has(fp)) {
              duplicateRows += 1;
              errors.push({
                row_number: rowNumber,
                column_name: null,
                severity: "error",
                code: "DUPLICATE_ROW",
                message: "Duplicate production entry detected by SHA-256 fingerprint.",
                raw_row_json: data,
              });
              continue;
            }
            const bKey = `${prodDate}|${shiftId}|${machineId}`;
            const curInterval = timeToInterval(runStart, runEnd);
            const seenIntervals = bucketIntervals.get(bKey) ?? [];
            if (seenIntervals.some((existing) => intervalsOverlap(existing, curInterval))) {
              errors.push({
                row_number: rowNumber,
                column_name: "run_start",
                severity: "error",
                code: "OVERLAPPING_RUN",
                message: `Run interval ${runStart}–${runEnd} overlaps another active run on the same machine and shift.`,
                raw_row_json: data,
              });
              continue;
            }
            const nominalMin = shiftNominalMinutes.get(shiftId) ?? 480;
            const prevElapsed = bucketElapsed.get(bKey) ?? 0;
            if (!checkShiftCapacity({ existingElapsedSeconds: prevElapsed, addedElapsedSeconds: elapsedSec, nominalMinutes: nominalMin })) {
              errors.push({
                row_number: rowNumber,
                column_name: "run_end",
                severity: "error",
                code: "EXCEEDS_SHIFT_CAPACITY",
                message: `Total elapsed time exceeds shift capacity (${nominalMin} min).`,
                raw_row_json: data,
              });
              continue;
            }
            seenIntervals.push(curInterval);
            bucketIntervals.set(bKey, seenIntervals);
            bucketElapsed.set(bKey, prevElapsed + elapsedSec);
            batchSeenFps.add(fp);

            prodInserts.push({
              production_date: prodDate,
              shift_id: shiftId,
              machine_id: machineId,
              part_id: partId,
              routing_operation_id: routingId,
              run_start: runStart,
              run_end: runEnd,
              elapsed_seconds: elapsedSec,
              productive_seconds: productiveSec,
              productive_time_source: productiveSec !== null ? "verified_reported" : "missing",
              setup_changeover_seconds: setupChangeoverSec,
              total_produced_qty: totalQty,
              accepted_qty: acceptedQty,
              rejected_qty: rejectedQty,
              rework_qty: reworkQty,
              rejection_reason: (data.rejection_reason ?? "").trim() || null,
              operator_note: (data.operator_note ?? "").trim() || null,
              row_fingerprint: fp,
            });
          } else {
            const category = (data.category ?? "").trim().toLowerCase();
            if (!["breakdown", "blockage", "other"].includes(category)) {
              throw new Error(`Invalid downtime category '${category}'. Use breakdown, blockage, or other.`);
            }
            const durationMinutes = parseNonNegativeInt(data.duration_minutes ?? "", "duration_minutes");
            const reasonCode = (data.reason_code ?? "").trim() || null;
            const dtKey = `${prodDate}|${shiftId}|${machineId}|${category}|${reasonCode ?? ""}`;
            if (batchSeenDt.has(dtKey)) {
              duplicateRows += 1;
              errors.push({
                row_number: rowNumber,
                column_name: "category",
                severity: "error",
                code: "DUPLICATE_DOWNTIME",
                message: "Duplicate downtime entry for same machine, shift, date, category, and reason.",
                raw_row_json: data,
              });
              continue;
            }
            const dtBucket = `${prodDate}|${shiftId}|${machineId}`;
            const nominalMin = shiftNominalMinutes.get(shiftId) ?? 480;
            const prevDtMin = bucketDowntimeMin.get(dtBucket) ?? 0;
            if (!checkDowntimeCapacity({ existingMinutes: prevDtMin, addedMinutes: durationMinutes, nominalMinutes: nominalMin })) {
              errors.push({
                row_number: rowNumber,
                column_name: "duration_minutes",
                severity: "error",
                code: "DOWNTIME_EXCEEDS_SHIFT",
                message: `Total downtime (${prevDtMin + durationMinutes} min) exceeds shift capacity (${nominalMin} min).`,
                raw_row_json: data,
              });
              continue;
            }
            bucketDowntimeMin.set(dtBucket, prevDtMin + durationMinutes);
            batchSeenDt.add(dtKey);

            dtInserts.push({
              production_date: prodDate,
              shift_id: shiftId,
              machine_id: machineId,
              category,
              duration_minutes: durationMinutes,
              reason_code: reasonCode,
              reason_description: (data.reason_description ?? "").trim() || null,
            });
          }
        } catch (err) {
          errors.push({
            row_number: rowNumber,
            column_name: null,
            severity: "error",
            code: "VALIDATION_ERROR",
            message: err instanceof Error ? err.message : "Invalid row",
            raw_row_json: data,
          });
        }
      }

      const validRows = importType === "production" ? prodInserts.length : dtInserts.length;
      const batchId = crypto.randomUUID();
      const status =
        mode === "preview"
          ? "previewed"
          : errors.length > 0 && validRows === 0
            ? "failed"
            : "committed";

      const batchRes = await client.query<{
        id: string;
        import_type: string;
        file_name: string;
        file_hash: string;
        file_size_bytes: number;
        status: string;
        total_rows: number;
        valid_rows: number;
        error_rows: number;
        duplicate_rows: number;
        commit_mode: string;
        created_at: Date;
        committed_at: Date | null;
        voided_at: Date | null;
        void_reason: string | null;
      }>(
        `INSERT INTO import_batches
           (id, company_id, import_type, file_name, file_hash, file_size_bytes, status,
            total_rows, valid_rows, error_rows, duplicate_rows, commit_mode, uploaded_by, committed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::varchar, $8, $9, $10, $11, 'partial_valid_only', $12,
                 CASE WHEN $7::varchar = 'committed' THEN now() ELSE NULL END)
         RETURNING id, import_type, file_name, file_hash, file_size_bytes, status,
                   total_rows, valid_rows, error_rows, duplicate_rows, commit_mode,
                   created_at, committed_at, voided_at, void_reason`,
        [
          batchId,
          companyId,
          importType,
          file.originalname.slice(0, 255),
          fileHash,
          file.size,
          status,
          parsed.rows.length,
          validRows,
          errors.length,
          duplicateRows,
          actorId,
        ],
      );

      for (const e of errors) {
        await client.query(
          `INSERT INTO import_row_errors
             (id, company_id, batch_id, row_number, column_name, severity, code, message, raw_row_json)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
          [companyId, batchId, e.row_number, e.column_name, e.severity, e.code, e.message, JSON.stringify(e.raw_row_json)],
        );
      }

      if (mode === "commit" && status === "committed") {
        if (replacesBatchId) {
          await client.query(
            `UPDATE import_batches
             SET status = 'voided', voided_at = now(), voided_by = $3, void_reason = $4
             WHERE company_id = $1 AND id = $2`,
            [companyId, replacesBatchId, actorId, `Replaced by batch ${batchId}`],
          );
          if (importType === "production") {
            await client.query(
              `UPDATE costing_results SET superseded_at = now()
               WHERE company_id = $1 AND superseded_at IS NULL
                 AND production_entry_id IN (
                   SELECT id FROM production_entries WHERE company_id = $1 AND import_batch_id = $2
                 )`,
              [companyId, replacesBatchId],
            );
            await client.query(
              `UPDATE production_entries SET voided_at = now()
               WHERE company_id = $1 AND import_batch_id = $2 AND voided_at IS NULL`,
              [companyId, replacesBatchId],
            );
          } else {
            await client.query(
              `UPDATE downtime_entries SET voided_at = now()
               WHERE company_id = $1 AND import_batch_id = $2 AND voided_at IS NULL`,
              [companyId, replacesBatchId],
            );
          }
          await client.query(
            `UPDATE import_batches SET replaces_batch_id = $3 WHERE company_id = $1 AND id = $2`,
            [companyId, batchId, replacesBatchId],
          );
        }
        if (importType === "production") {
          for (const row of prodInserts) {
            await client.query(
              `INSERT INTO production_entries
                 (id, company_id, import_batch_id, production_date, shift_id, machine_id, part_id,
                  routing_operation_id, run_start, run_end, elapsed_seconds, productive_seconds,
                  productive_time_source, setup_changeover_seconds, total_produced_qty, accepted_qty,
                  rejected_qty, rework_qty, rejection_reason, scrap_value, material_cost, operator_note, row_fingerprint)
               VALUES (gen_random_uuid(), $1, $2, $3::date, $4, $5, $6, $7, $8::time, $9::time, $10, $11,
                       $12, $13, $14, $15, $16, $17, $18, 0, 0, $19, $20)`,
              [
                companyId,
                batchId,
                row.production_date,
                row.shift_id,
                row.machine_id,
                row.part_id,
                row.routing_operation_id,
                row.run_start,
                row.run_end,
                row.elapsed_seconds,
                row.productive_seconds,
                row.productive_time_source,
                row.setup_changeover_seconds,
                row.total_produced_qty,
                row.accepted_qty,
                row.rejected_qty,
                row.rework_qty,
                row.rejection_reason,
                row.operator_note,
                row.row_fingerprint,
              ],
            );
          }
        } else {
          for (const row of dtInserts) {
            await client.query(
              `INSERT INTO downtime_entries
                 (id, company_id, import_batch_id, production_date, shift_id, machine_id,
                  category, duration_minutes, reason_code, reason_description)
               VALUES (gen_random_uuid(), $1, $2, $3::date, $4, $5, $6, $7, $8, $9)
               ON CONFLICT (company_id, production_date, shift_id, machine_id, category, reason_code)
               WHERE voided_at IS NULL DO NOTHING`,
              [
                companyId,
                batchId,
                row.production_date,
                row.shift_id,
                row.machine_id,
                row.category,
                row.duration_minutes,
                row.reason_code,
                row.reason_description,
              ],
            );
          }
        }

        await writeAuditLog(client, {
          companyId,
          actor,
          action: "import.commit",
          entityType: "import_batch",
          entityId: batchId,
          after: {
            import_type: importType,
            valid_rows: validRows,
            error_rows: errors.length,
            duplicate_rows: duplicateRows,
          },
          requestId,
        });
      }

      const b = batchRes.rows[0]!;
      return {
        id: b.id,
        import_type: b.import_type,
        file_name: b.file_name,
        file_hash: b.file_hash,
        file_size_bytes: b.file_size_bytes,
        status: b.status,
        total_rows: b.total_rows,
        valid_rows: b.valid_rows,
        error_rows: b.error_rows,
        duplicate_rows: b.duplicate_rows,
        commit_mode: b.commit_mode,
        created_at: b.created_at.toISOString(),
        committed_at: b.committed_at ? b.committed_at.toISOString() : null,
        voided_at: b.voided_at ? b.voided_at.toISOString() : null,
        void_reason: b.void_reason,
        errors: errors.slice(0, 100).map((e) => ({
          row_number: e.row_number,
          column_name: e.column_name,
          severity: e.severity,
          code: e.code,
          message: e.message,
        })),
      };
    });
  }

  // POST /api/v1/imports/:import_type/preview
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/:import_type/preview`,
      summary: "Validate and preview a CSV upload without committing rows",
      tags: ["imports"],
      roles: ALL_ROLES,
      params: importTypeParam,
      responses: { "200": importBatchSummarySchema, "400": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          if (!req.file) { res.status(400).json({ detail: "CSV file field 'file' is required." }); return; }
          const result = await processImport(
            "preview",
            cid,
            req.user!.id,
            req.params.import_type as "production" | "downtime",
            req.file,
            req.requestId,
            req.user!,
          );
          res.json(result);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 400) {
            res.status(400).json({ detail: (err as Error).message });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
    upload.single("file"),
  );

  // POST /api/v1/imports/:import_type/commit
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/:import_type/commit`,
      summary: "Validate and commit valid CSV rows into production/downtime tables",
      tags: ["imports"],
      roles: ALL_ROLES,
      params: importTypeParam,
      responses: { "201": importBatchSummarySchema, "400": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          if (!req.file) { res.status(400).json({ detail: "CSV file field 'file' is required." }); return; }
          const result = await processImport(
            "commit",
            cid,
            req.user!.id,
            req.params.import_type as "production" | "downtime",
            req.file,
            req.requestId,
            req.user!,
          );
          res.status(201).json(result);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 400) {
            res.status(400).json({ detail: (err as Error).message });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
    upload.single("file"),
  );

  // POST /api/v1/imports/:batch_id/void
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/:batch_id/void`,
      summary: "Void a committed import batch and soft-void its entries",
      tags: ["imports"],
      roles: ADMIN_ROLES,
      params: batchIdParam,
      body: z.object({ reason: z.string().min(3).max(500) }).optional(),
      responses: { "200": importBatchSummarySchema, "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const batchId = String(req.params.batch_id);
          const reason = req.body?.reason ?? "Voided by administrator";

          const out = await withTenantTransaction(cid, async (client) => {
            const bRes = await client.query<{
              id: string;
              import_type: string;
              file_name: string;
              file_hash: string;
              file_size_bytes: number;
              status: string;
              total_rows: number;
              valid_rows: number;
              error_rows: number;
              duplicate_rows: number;
              commit_mode: string;
              created_at: Date;
              committed_at: Date | null;
              voided_at: Date | null;
              void_reason: string | null;
            }>(
              `UPDATE import_batches
               SET status = 'voided', voided_at = now(), voided_by = $3, void_reason = $4
               WHERE company_id = $1 AND id = $2
               RETURNING id, import_type, file_name, file_hash, file_size_bytes, status,
                         total_rows, valid_rows, error_rows, duplicate_rows, commit_mode,
                         created_at, committed_at, voided_at, void_reason`,
              [cid, batchId, req.user!.id, reason],
            );
            if (!bRes.rows[0]) return null;
            const b = bRes.rows[0];
            if (b.import_type === "production") {
              await client.query(
                `UPDATE costing_results SET superseded_at = now()
                 WHERE company_id = $1 AND superseded_at IS NULL
                   AND production_entry_id IN (
                     SELECT id FROM production_entries WHERE company_id = $1 AND import_batch_id = $2
                   )`,
                [cid, batchId],
              );
              await client.query(
                `UPDATE production_entries SET voided_at = now()
                 WHERE company_id = $1 AND import_batch_id = $2 AND voided_at IS NULL`,
                [cid, batchId],
              );
            } else {
              await client.query(
                `UPDATE downtime_entries SET voided_at = now()
                 WHERE company_id = $1 AND import_batch_id = $2 AND voided_at IS NULL`,
                [cid, batchId],
              );
            }
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "import.void",
              entityType: "import_batch",
              entityId: batchId,
              after: { void_reason: reason },
              requestId: req.requestId,
            });
            return {
              id: b.id,
              import_type: b.import_type,
              file_name: b.file_name,
              file_hash: b.file_hash,
              file_size_bytes: b.file_size_bytes,
              status: b.status,
              total_rows: b.total_rows,
              valid_rows: b.valid_rows,
              error_rows: b.error_rows,
              duplicate_rows: b.duplicate_rows,
              commit_mode: b.commit_mode,
              created_at: b.created_at.toISOString(),
              committed_at: b.committed_at ? b.committed_at.toISOString() : null,
              voided_at: b.voided_at ? b.voided_at.toISOString() : null,
              void_reason: b.void_reason,
            };
          });
          if (!out) { res.status(404).json({ detail: "Import batch not found" }); return; }
          res.json(out);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // POST /api/v1/imports/:batch_id/correct (atomic void + replace in one transaction)
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/:batch_id/correct`,
      summary: "Atomically void an existing batch and replace it with a corrected CSV upload",
      tags: ["imports"],
      roles: ADMIN_ROLES,
      params: batchIdParam,
      responses: { "201": importBatchSummarySchema, "400": errSchema, "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          if (!req.file) { res.status(400).json({ detail: "CSV file field 'file' is required." }); return; }
          const oldBatchId = String(req.params.batch_id);
          const existingType = await withTenantTransaction(cid, async (client) => {
            const r = await client.query<{ import_type: string; status: string }>(
              "SELECT import_type, status FROM import_batches WHERE company_id = $1 AND id = $2",
              [cid, oldBatchId],
            );
            return r.rows[0] ?? null;
          });
          if (!existingType) { res.status(404).json({ detail: "Import batch not found" }); return; }
          if (existingType.status !== "committed") {
            res.status(400).json({ detail: "Only committed batches can be corrected." });
            return;
          }
          const result = await processImport(
            "commit",
            cid,
            req.user!.id,
            existingType.import_type as "production" | "downtime",
            req.file,
            req.requestId,
            req.user!,
            oldBatchId,
          );
          res.status(201).json(result);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 400) {
            res.status(400).json({ detail: (err as Error).message });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
    upload.single("file"),
  );

  // GET /api/v1/imports/history
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/history`,
      summary: "List import batch history (paginated)",
      tags: ["imports"],
      roles: ALL_ROLES,
      query: historyQuerySchema,
      responses: { "200": historyResponseSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const page = Number(req.query.page ?? 1);
          const pageSize = Number(req.query.page_size ?? 25);
          const offset = (page - 1) * pageSize;
          const out = await withTenantTransaction(cid, async (client) => {
            const countRes = await client.query<{ total: string }>(
              "SELECT COUNT(*)::text AS total FROM import_batches WHERE company_id = $1",
              [cid],
            );
            const rowsRes = await client.query<{
              id: string;
              import_type: string;
              file_name: string;
              file_hash: string;
              file_size_bytes: number;
              status: string;
              total_rows: number;
              valid_rows: number;
              error_rows: number;
              duplicate_rows: number;
              commit_mode: string;
              created_at: Date;
              committed_at: Date | null;
              voided_at: Date | null;
              void_reason: string | null;
            }>(
              `SELECT id, import_type, file_name, file_hash, file_size_bytes, status,
                      total_rows, valid_rows, error_rows, duplicate_rows, commit_mode,
                      created_at, committed_at, voided_at, void_reason
               FROM import_batches
               WHERE company_id = $1
               ORDER BY created_at DESC
               LIMIT $2 OFFSET $3`,
              [cid, pageSize, offset],
            );
            return {
              items: rowsRes.rows.map((b) => ({
                id: b.id,
                import_type: b.import_type,
                file_name: b.file_name,
                file_hash: b.file_hash,
                file_size_bytes: b.file_size_bytes,
                status: b.status,
                total_rows: b.total_rows,
                valid_rows: b.valid_rows,
                error_rows: b.error_rows,
                duplicate_rows: b.duplicate_rows,
                commit_mode: b.commit_mode,
                created_at: b.created_at.toISOString(),
                committed_at: b.committed_at ? b.committed_at.toISOString() : null,
                voided_at: b.voided_at ? b.voided_at.toISOString() : null,
                void_reason: b.void_reason,
              })),
              total: Number.parseInt(countRes.rows[0]?.total ?? "0", 10),
              page,
              page_size: pageSize,
            };
          });
          res.json(out);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
  );
}
