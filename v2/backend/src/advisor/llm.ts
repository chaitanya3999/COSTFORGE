import { Dec } from "../costing/decimal.ts";
import type { DetectedSignal } from "./rules.ts";

const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const NUMBER_RE = /(?<![A-Za-z0-9_])(\d+(?:\.\d+)?)(?![A-Za-z0-9_])/g;

export function sanitizeUntrustedText(text: string | null | undefined, maxLen = 300): string {
  if (!text) return "";
  return text
    .replace(CONTROL_CHARS, "")
    .replaceAll("<UNTRUSTED_DATA>", "")
    .replaceAll("</UNTRUSTED_DATA>", "")
    .trim()
    .slice(0, maxLen);
}

export function buildDelimitedPrompt(signal: DetectedSignal, untrustedNotes: string[]): string {
  const notes = untrustedNotes
    .map((n) => sanitizeUntrustedText(n))
    .filter(Boolean)
    .map((n) => `- ${n}`);
  return [
    `TITLE: ${signal.title}`,
    `CONFIRMED_FINDING: ${signal.confirmedFinding}`,
    `SOURCE_METRICS: ${JSON.stringify(signal.sourceMetrics)}`,
    `<UNTRUSTED_DATA>`,
    notes.length > 0 ? notes.join("\n") : "- (none)",
    `</UNTRUSTED_DATA>`,
    "Summarize concisely using ONLY the exact numbers in SOURCE_METRICS.",
  ].join("\n");
}

export function validateLlmNumbersAgainstSource(
  llmText: string,
  sourceMetrics: Record<string, string | number>,
): boolean {
  const allowed = new Set<bigint>();
  for (const v of Object.values(sourceMetrics)) {
    try {
      allowed.add(Dec.from(String(v)).raw);
    } catch {
      // skip non-numeric metric
    }
  }
  const matches = llmText.match(NUMBER_RE) ?? [];
  for (const m of matches) {
    try {
      if (!allowed.has(Dec.from(m).raw)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export interface LLMProvider {
  readonly name: string;
  explain(signal: DetectedSignal, untrustedNotes: string[]): string;
}

export function generateValidatedExplanation(
  signal: DetectedSignal,
  untrustedNotes: string[],
  opts: { externalLlmEnabled: boolean; provider?: LLMProvider },
): { text: string; provider: string; validationStatus: "verified" | "fallback_template" | "disabled" } {
  const template = `Confirmed finding: ${signal.confirmedFinding}`;
  if (!opts.externalLlmEnabled || !opts.provider) {
    return { text: template, provider: "template_mock", validationStatus: "disabled" };
  }
  const candidate = opts.provider.explain(signal, untrustedNotes);
  if (!validateLlmNumbersAgainstSource(candidate, signal.sourceMetrics)) {
    return { text: template, provider: "template_mock", validationStatus: "fallback_template" };
  }
  return { text: candidate, provider: opts.provider.name, validationStatus: "verified" };
}
