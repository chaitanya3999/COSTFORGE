import crypto from "node:crypto";

const FORMULA_PREFIXES = ["=", "+", "-", "@", "\t", "\r"];

export function sanitizeCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return FORMULA_PREFIXES.some((p) => text.startsWith(p)) ? `'${text}` : text;
}

export function parseIndianDate(raw: string): string {
  const trimmed = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) {
    return assertValidCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  const dmy = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(trimmed);
  if (dmy) {
    return assertValidCalendarDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  }
  throw new Error(
    `Invalid date '${raw}'. Use YYYY-MM-DD, DD/MM/YYYY, or DD-MM-YYYY (ambiguous MM/DD/YYYY rejected).`,
  );
}

function assertValidCalendarDate(year: number, month: number, day: number): string {
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) {
    throw new Error(`Invalid calendar date: ${year}-${month}-${day}`);
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function computeProductionFingerprint(params: {
  companyId: string;
  productionDate: string;
  shiftCode: string;
  machineCode: string;
  partCode: string;
  setupCode: string;
  runStart: string;
  runEnd: string;
}): string {
  const payload = [
    params.companyId,
    params.productionDate,
    params.shiftCode.toUpperCase(),
    params.machineCode.toUpperCase(),
    params.partCode.toUpperCase(),
    params.setupCode.toUpperCase(),
    params.runStart,
    params.runEnd,
  ].join("|");
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

export interface RunInterval {
  startSec: number;
  endSec: number;
}

export function timeToInterval(runStart: string, runEnd: string): RunInterval {
  const toSec = (t: string): number => {
    const parts = t.split(":").map(Number);
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  };
  const startSec = toSec(runStart);
  let endSec = toSec(runEnd);
  if (endSec < startSec) endSec += 86400; // overnight shift wrap
  return { startSec, endSec };
}

export function intervalsOverlap(a: RunInterval, b: RunInterval): boolean {
  return a.startSec < b.endSec && b.startSec < a.endSec;
}

export function checkShiftCapacity(params: {
  existingElapsedSeconds: number;
  addedElapsedSeconds: number;
  nominalMinutes: number;
}): boolean {
  return params.existingElapsedSeconds + params.addedElapsedSeconds <= params.nominalMinutes * 60;
}

export function checkDowntimeCapacity(params: {
  existingMinutes: number;
  addedMinutes: number;
  nominalMinutes: number;
}): boolean {
  return params.existingMinutes + params.addedMinutes <= params.nominalMinutes;
}
