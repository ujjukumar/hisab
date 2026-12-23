/**
 * Date-only helpers. Dates are 'YYYY-MM-DD' strings and months are 'YYYY-MM'.
 * Nothing here creates a local Date from a date string, so there are no timezone shifts.
 */

export type IsoDate = string; // YYYY-MM-DD
export type IsoMonth = string; // YYYY-MM

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

export function isValidDate(date: string): date is IsoDate {
  if (!DATE_RE.test(date)) return false;
  const { year, month, day } = parts(date);
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
}

export function isValidMonth(month: string): month is IsoMonth {
  if (!MONTH_RE.test(month)) return false;
  const m = Number(month.slice(5, 7));
  return m >= 1 && m <= 12;
}

export function parts(date: IsoDate): { year: number; month: number; day: number } {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

export function makeDate(year: number, month: number, day: number): IsoDate {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Today in India (UTC+05:30 all year), whatever timezone the server runs in. */
export function today(now: Date = new Date()): IsoDate {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return makeDate(ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate());
}

export function currentMonth(now: Date = new Date()): IsoMonth {
  return today(now).slice(0, 7);
}

export function monthOf(date: IsoDate): IsoMonth {
  return date.slice(0, 7);
}

export function startOfMonth(month: IsoMonth): IsoDate {
  return `${month}-01`;
}

export function endOfMonth(month: IsoMonth): IsoDate {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return `${month}-${pad(daysInMonth(year, m))}`;
}

export function addMonths(month: IsoMonth, delta: number): IsoMonth {
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const total = year * 12 + (m - 1) + delta;
  return `${pad(Math.floor(total / 12), 4)}-${pad((total % 12) + 1)}`;
}

/** Proleptic Gregorian civil date to integer epoch day (1970-01-01 = 0), zero allocations. */
function epochDay(date: IsoDate): number {
  let y =
    (date.charCodeAt(0) - 48) * 1000 +
    (date.charCodeAt(1) - 48) * 100 +
    (date.charCodeAt(2) - 48) * 10 +
    (date.charCodeAt(3) - 48);
  const m = (date.charCodeAt(5) - 48) * 10 + (date.charCodeAt(6) - 48);
  const d = (date.charCodeAt(8) - 48) * 10 + (date.charCodeAt(9) - 48);
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}

function fromEpochDay(day: number): IsoDate {
  const z = day + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return makeDate(yoe + era * 400 + (m <= 2 ? 1 : 0), m, d);
}

/** Add days to a date using pure Gregorian integer math (timezone-free). */
export function addDays(date: IsoDate, delta: number): IsoDate {
  return fromEpochDay(epochDay(date) + delta);
}

/** Add months to a date, clamping to the month's last day: 2024-02-29 + 12 → 2025-02-28. */
export function addMonthsToDate(date: IsoDate, delta: number): IsoDate {
  const month = addMonths(monthOf(date), delta);
  const { year, month: m } = parts(`${month}-01`);
  return makeDate(year, m, Math.min(parts(date).day, daysInMonth(year, m)));
}

/** Sunday = 0, Saturday = 6, independent of the machine's timezone. */
export function dayOfWeek(date: IsoDate): number {
  return (((epochDay(date) + 4) % 7) + 7) % 7;
}

/** Whole days from `from` to `to`. Negative when `to` is earlier. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return epochDay(to) - epochDay(from);
}

/** Years between two dates on a 365-day year, the convention used for XIRR and FD maths. */
export function yearsBetween(from: IsoDate, to: IsoDate): number {
  return daysBetween(from, to) / 365;
}

/** The last day of each month from `fromMonth` to `toMonth`, inclusive. */
export function monthEndsBetween(fromMonth: IsoMonth, toMonth: IsoMonth): IsoDate[] {
  const out: IsoDate[] = [];
  let m = fromMonth;
  while (m <= toMonth) {
    out.push(endOfMonth(m));
    m = addMonths(m, 1);
  }
  return out;
}

/* ---------- financial year (India: April to March by default) ---------- */

/** The financial year a date belongs to, named by its starting year. 2026-03-31 → 2025. */
export function financialYearOf(date: IsoDate, startMonth = 4): number {
  const { year, month } = parts(date);
  return month >= startMonth ? year : year - 1;
}

export function financialYearRange(
  startYear: number,
  startMonth = 4,
): { from: IsoDate; to: IsoDate } {
  const from = makeDate(startYear, startMonth, 1);
  const endMonth = startMonth === 1 ? 12 : startMonth - 1;
  const endYear = startMonth === 1 ? startYear : startYear + 1;
  return { from, to: makeDate(endYear, endMonth, daysInMonth(endYear, endMonth)) };
}

export function financialYearLabel(startYear: number, startMonth = 4): string {
  if (startMonth === 1) return String(startYear);
  return `${startYear}–${String(startYear + 1).slice(2)}`;
}

/* ---------- labels ---------- */

/** 'September 2026' */
export function monthLabel(month: IsoMonth): string {
  const m = Number(month.slice(5, 7));
  return `${MONTH_NAMES[m - 1]} ${month.slice(0, 4)}`;
}

/** 'Sep 2026' */
export function shortMonthLabel(month: IsoMonth): string {
  const m = Number(month.slice(5, 7));
  return `${SHORT_MONTHS[m - 1]} ${month.slice(0, 4)}`;
}
