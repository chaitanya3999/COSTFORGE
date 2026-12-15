/**
 * Exact fixed-point Decimal arithmetic using Node.js BigInt (zero external deps).
 * Intermediate scale: 10^12 (12 fractional digits) for ultra-precise division.
 * Persisted internal scale: 6 decimals (PostgreSQL NUMERIC(18,6)).
 * Strictly forbids JS number/float inputs for money or rates (INV-06).
 */

export type RoundingMode = "ROUND_HALF_UP" | "ROUND_HALF_EVEN";

const INTERNAL_SCALE = 12;
const INTERNAL_FACTOR = 10n ** BigInt(INTERNAL_SCALE);

export class Dec {
  readonly raw: bigint; // scaled by 10^INTERNAL_SCALE

  private constructor(raw: bigint) {
    this.raw = raw;
  }

  static readonly ZERO = new Dec(0n);
  static readonly ONE = new Dec(INTERNAL_FACTOR);
  static readonly SIXTY = new Dec(60n * INTERNAL_FACTOR);
  static readonly HUNDRED = new Dec(100n * INTERNAL_FACTOR);
  static readonly SECONDS_PER_HOUR = new Dec(3600n * INTERNAL_FACTOR);

  static fromRaw(raw: bigint): Dec {
    return new Dec(raw);
  }

  static from(value: Dec | string | bigint | number, fieldName = "value"): Dec {
    if (value instanceof Dec) return value;
    if (typeof value === "number") {
      if (!Number.isInteger(value)) {
        throw new TypeError(
          `${fieldName} must NOT be a floating-point number; use string or Dec`,
        );
      }
      return new Dec(BigInt(value) * INTERNAL_FACTOR);
    }
    if (typeof value === "bigint") {
      return new Dec(value * INTERNAL_FACTOR);
    }
    if (typeof value === "string") {
      const trimmed = value.trim();
      const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
      if (!match) {
        throw new Error(`Invalid decimal string for ${fieldName}: "${value}"`);
      }
      const sign = match[1] === "-" ? -1n : 1n;
      const intPart = BigInt(match[2] ?? "0");
      const fracStr = match[3] ?? "";
      if (fracStr.length <= INTERNAL_SCALE) {
        const padded = fracStr.padEnd(INTERNAL_SCALE, "0");
        return new Dec(sign * (intPart * INTERNAL_FACTOR + BigInt(padded)));
      }
      // Round excess fractional digits HALF_UP
      const kept = BigInt(fracStr.slice(0, INTERNAL_SCALE));
      const nextDigit = Number(fracStr[INTERNAL_SCALE] ?? "0");
      const bump = nextDigit >= 5 ? 1n : 0n;
      return new Dec(sign * (intPart * INTERNAL_FACTOR + kept + bump));
    }
    throw new TypeError(`${fieldName} has unsupported type`);
  }

  add(other: Dec): Dec {
    return new Dec(this.raw + other.raw);
  }

  sub(other: Dec): Dec {
    return new Dec(this.raw - other.raw);
  }

  mul(other: Dec): Dec {
    return new Dec(divRound(this.raw * other.raw, INTERNAL_FACTOR, "ROUND_HALF_UP"));
  }

  div(other: Dec): Dec {
    if (other.raw === 0n) {
      throw new Error("Division by zero in Dec");
    }
    return new Dec(divRound(this.raw * INTERNAL_FACTOR, other.raw, "ROUND_HALF_UP"));
  }

  abs(): Dec {
    return new Dec(this.raw < 0n ? -this.raw : this.raw);
  }

  isZero(): boolean {
    return this.raw === 0n;
  }

  gt(other: Dec): boolean {
    return this.raw > other.raw;
  }

  gte(other: Dec): boolean {
    return this.raw >= other.raw;
  }

  lt(other: Dec): boolean {
    return this.raw < other.raw;
  }

  lte(other: Dec): boolean {
    return this.raw <= other.raw;
  }

  eq(other: Dec): boolean {
    return this.raw === other.raw;
  }

  toFixed(places: number, mode: RoundingMode = "ROUND_HALF_UP"): string {
    if (places < 0 || places > INTERNAL_SCALE) {
      throw new Error(`places must be between 0 and ${INTERNAL_SCALE}`);
    }
    const diff = INTERNAL_SCALE - places;
    const divisor = 10n ** BigInt(diff);
    const rounded = divRound(this.raw, divisor, mode);
    const sign = rounded < 0n ? "-" : "";
    const absVal = rounded < 0n ? -rounded : rounded;
    if (places === 0) {
      return `${sign}${absVal.toString()}`;
    }
    const scalePow = 10n ** BigInt(places);
    const whole = absVal / scalePow;
    const frac = (absVal % scalePow).toString().padStart(places, "0");
    return `${sign}${whole.toString()}.${frac}`;
  }

  quantize(places: number, mode: RoundingMode = "ROUND_HALF_UP"): Dec {
    return Dec.from(this.toFixed(places, mode));
  }

  toString(): string {
    return this.toFixed(6, "ROUND_HALF_UP");
  }
}

function divRound(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  if (denominator === 0n) throw new Error("Division by zero");
  const neg = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;

  let q = absNum / absDen;
  const r = absNum % absDen;
  const twiceR = r * 2n;

  if (twiceR > absDen) {
    q += 1n;
  } else if (twiceR === absDen) {
    if (mode === "ROUND_HALF_UP") {
      q += 1n;
    } else if (q % 2n !== 0n) {
      // ROUND_HALF_EVEN (banker's rounding)
      q += 1n;
    }
  }
  return neg && q !== 0n ? -q : q;
}

export function sumDec(values: Dec[]): Dec {
  let acc = 0n;
  for (const v of values) acc += v.raw;
  return Dec.fromRaw(acc);
}

export function assertNoFloat(value: unknown, fieldName = "value"): Dec {
  if (typeof value === "number") {
    throw new TypeError(`${fieldName} must NOT be float; pass string or Dec`);
  }
  if (typeof value === "boolean") {
    throw new TypeError(`${fieldName} must NOT be boolean`);
  }
  if (value instanceof Dec) return value;
  if (typeof value === "string" || typeof value === "bigint") {
    return Dec.from(value, fieldName);
  }
  throw new TypeError(`${fieldName} has unsupported type ${typeof value}`);
}
