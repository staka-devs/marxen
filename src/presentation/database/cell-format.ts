// Display formats of database cells (presentation): numbers as grouped
// digits, percentages, currencies or bars, and dates written out, short or
// relative to today. Stored values never change; only their text does.

import { localDate } from "../../domain/database-formula";

/** Formats a number can be shown in. */
export const NUMBER_FORMATS = ["comma", "percent", "yen", "dollar", "euro", "bar"] as const;
/** Formats a date can be shown in. */
export const DATE_FORMATS = ["full", "short", "relative"] as const;

const CURRENCIES: Record<string, string> = { yen: "JPY", dollar: "USD", euro: "EUR" };
/** A whole cell that is a date, with an optional time. */
const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?$/;

/** Words for relative dates, from the view's translator. */
export interface RelativeWords {
  today: string;
  tomorrow: string;
  yesterday: string;
  /** Text for a day `days` ahead. */
  later: (days: number) => string;
  /** Text for a day `days` back. */
  ago: (days: number) => string;
}

/** Whether text is a plain number. */
function isNumber(value: string): boolean {
  return value.trim() !== "" && Number.isFinite(Number(value));
}

/**
 * A cell's text in a display format. Number formats apply to numbers and date
 * formats to `YYYY-MM-DD[ HH:MM]` dates; any other value stays as written.
 */
export function formattedValue(value: string, format: string | undefined, now: Date, words: RelativeWords): string {
  if (!format) return value;
  if ((NUMBER_FORMATS as readonly string[]).includes(format) && isNumber(value)) {
    const number = Number(value);
    if (format === "comma") return new Intl.NumberFormat().format(number);
    if (format === "percent") return new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 2 }).format(number);
    if (CURRENCIES[format]) return new Intl.NumberFormat(undefined, { style: "currency", currency: CURRENCIES[format] }).format(number);
    return value;
  }
  const date = DATE.test(value.trim()) ? localDate(value.trim()) : null;
  if (!date || !(DATE_FORMATS as readonly string[]).includes(format)) return value;
  const [day, clock] = value.trim().split(/[ T]/);
  const time = clock ? ` ${clock}` : "";
  if (format === "full") return `${date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}${time}`;
  if (format === "short") return `${day.replace(/-/g, "/")}${time}`;
  if (format === "relative") {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - today.getTime()) / 86_400_000);
    if (days === 0) return words.today;
    if (days === 1) return words.tomorrow;
    if (days === -1) return words.yesterday;
    return days > 0 ? words.later(days) : words.ago(-days);
  }
  return value;
}

/** Filled share 0–1 of a number shown as a bar out of 100; null for other formats or values. */
export function barShare(value: string, format: string | undefined): number | null {
  if (format !== "bar" || !isNumber(value)) return null;
  return Math.min(1, Math.max(0, Number(value) / 100));
}
