/**
 * Indian numbering & currency formatting helpers (₹ lakh / crore, negative in parentheses).
 * Accepts numeric strings from backend Decimal APIs to avoid JS float precision loss in display.
 */

export function formatINR(value: string | number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return "—";
  }
  const abs = Math.abs(num);
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(abs);
  return num < 0 ? `(₹${formatted})` : `₹${formatted}`;
}

export function formatINRLakh(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return "—";
  }
  const abs = Math.abs(num);
  let text: string;
  if (abs >= 1_00_00_000) {
    text = `₹${(abs / 1_00_00_000).toFixed(2)} Cr`;
  } else if (abs >= 1_00_000) {
    text = `₹${(abs / 1_00_000).toFixed(2)} L`;
  } else {
    text = `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(abs)}`;
  }
  return num < 0 ? `(${text})` : text;
}

export function formatQty(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return new Intl.NumberFormat("en-IN").format(value);
}

export function formatSeconds(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return "—";
  }
  return `${Number.isInteger(num) ? num : num.toFixed(1)}s`;
}

export function formatPct(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return "—";
  }
  const sign = num > 0 ? "+" : "";
  return `${sign}${num.toFixed(2)}%`;
}
