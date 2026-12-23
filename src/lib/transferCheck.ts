import { formatQty } from "./format";
import type {
  EntryCheckLine,
  EntryCheckStatus,
  EntryCheckSummary,
} from "./types";

/**
 * Pure transfer-checker helpers shared by the client UI and the API
 * route, so the badge, the checker preview and the saved status can
 * never disagree. Quantities are plain numbers (2 decimal places,
 * like the rest of the app); there is no money anywhere in a check.
 */

export function roundQty(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Build one check line with its diff (received - sent). */
export function checkLine(input: {
  itemId: string;
  name: string;
  unit: string;
  sentQty: number;
  receivedQty: number;
}): EntryCheckLine {
  const sentQty = roundQty(input.sentQty);
  const receivedQty = roundQty(input.receivedQty);
  return {
    itemId: input.itemId,
    name: input.name,
    unit: input.unit,
    sentQty,
    receivedQty,
    diff: roundQty(receivedQty - sentQty),
  };
}

export interface CheckResult {
  status: EntryCheckStatus;
  shortQty: number;
  extraQty: number;
  differences: EntryCheckLine[];
}

/** Matched = every item received exactly as sent, no extras. */
export function summarizeCheck(lines: EntryCheckLine[]): CheckResult {
  const differences = lines.filter((l) => l.diff !== 0);
  return {
    status: differences.length === 0 ? "matched" : "mismatch",
    shortQty: roundQty(
      differences.reduce((s, l) => s + (l.diff < 0 ? -l.diff : 0), 0)
    ),
    extraQty: roundQty(
      differences.reduce((s, l) => s + (l.diff > 0 ? l.diff : 0), 0)
    ),
    differences,
  };
}

/**
 * Plain-language label for one differing item:
 * "Short by 2", "Extra 1", "Not received" (sent some, got none),
 * "Extra item · 3" (was not on the entry at all).
 */
export function differenceLabel(line: EntryCheckLine): string {
  if (line.sentQty > 0 && line.receivedQty === 0) return "Not received";
  if (line.sentQty === 0 && line.receivedQty > 0)
    return `Extra item · ${formatQty(line.receivedQty)} ${line.unit}`;
  if (line.diff < 0) return `Short by ${formatQty(-line.diff)}`;
  if (line.diff > 0) return `Extra ${formatQty(line.diff)}`;
  return "Matched";
}

/** Short badge summary, e.g. "Short by 2 · Extra 1". Empty if matched. */
export function checkSummaryText(
  summary: Pick<EntryCheckSummary, "shortQty" | "extraQty">
): string {
  const parts: string[] = [];
  if (summary.shortQty > 0) parts.push(`Short by ${formatQty(summary.shortQty)}`);
  if (summary.extraQty > 0) parts.push(`Extra ${formatQty(summary.extraQty)}`);
  return parts.join(" · ");
}

/** Per-item difference list for cards, e.g. "kgn robot short by 2". */
export function differencesText(differences: EntryCheckLine[]): string {
  return differences
    .map((l) => {
      if (l.sentQty > 0 && l.receivedQty === 0) return `${l.name} not received`;
      if (l.sentQty === 0) return `${l.name} extra ${formatQty(l.receivedQty)}`;
      if (l.diff < 0) return `${l.name} short by ${formatQty(-l.diff)}`;
      return `${l.name} extra ${formatQty(l.diff)}`;
    })
    .join(" · ");
}
