import type { ChefHours, ChefWindow } from '../data/kitchens';
import { normalizedDate } from './calendar';

export const MAX_WINDOWS = 8;
export const MAX_OVERRIDES = 366;

export interface DraftWindow { start: string; end: string }
export interface HoursDraft {
  revision: number;
  weekly: DraftWindow[][];
  overrides: { date: string; windows: DraftWindow[] }[];
}

function clock(minutes: number) {
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
}

export function hoursDraft(hours: ChefHours): HoursDraft {
  const day = (windows: ChefWindow[]) => windows.map(w => ({ start: clock(w.start), end: clock(w.end) }));
  return {
    revision: hours.revision,
    weekly: hours.weekly.map(day),
    overrides: hours.overrides.map(o => ({ date: o.date, windows: day(o.windows) })),
  };
}

function minutes(input: string) {
  const local = input.trim().replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) % 16));
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(local);
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

function parseDay(day: DraftWindow[]): ChefWindow[] | null {
  if (day.length > MAX_WINDOWS) return null;
  const windows = day.map(w => ({ start: minutes(w.start), end: minutes(w.end) }))
    .sort((a, b) => a.start - b.start);
  let lastEnd = 0;
  for (const { start, end } of windows) {
    if (!(lastEnd <= start && start < end && end <= 1440)) return null;
    lastEnd = end;
  }
  return windows;
}

// A single expanded row can identify both a weekday (0..6) and a dated exception (7+).
export function parseHours(draft: HoursDraft):
  | { ok: true; value: ChefHours }
  | { ok: false; error: 'hoursInvalidTimes' | 'hoursInvalidDate'; row: number } {
  const value: ChefHours = { revision: draft.revision, weekly: [], overrides: [] };
  for (const [row, day] of draft.weekly.entries()) {
    const windows = parseDay(day);
    if (!windows) return { ok: false, error: 'hoursInvalidTimes', row };
    value.weekly.push(windows);
  }
  const dates = new Set<string>();
  for (const [i, day] of draft.overrides.entries()) {
    const date = normalizedDate(day.date);
    if (!date || date.startsWith('0000') || dates.has(date) || i >= MAX_OVERRIDES) {
      return { ok: false, error: 'hoursInvalidDate', row: 7 + i };
    }
    dates.add(date);
    const windows = parseDay(day.windows);
    if (!windows) return { ok: false, error: 'hoursInvalidTimes', row: 7 + i };
    value.overrides.push({ date, windows });
  }
  return { ok: true, value };
}
