const MS_PER_DAY = 86_400_000;
const cairoDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo', calendar: 'gregory', numberingSystem: 'latn',
  year: 'numeric', month: '2-digit', day: '2-digit',
});

export function cairoToday(now = new Date()): string {
  const parts = Object.fromEntries(cairoDate.formatToParts(now).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function normalizedDate(value: string): string | null {
  const normalized = value.trim().replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) % 16));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return null;
  const day = new Date(`${normalized}T12:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === normalized ? normalized : null;
}

/** Gregorian dates use UTC noon only for calendar arithmetic. The service's clock remains Cairo time. */
export function shiftMonth(month: string, delta: number): string {
  const day = new Date(`${month}-01T12:00:00Z`);
  day.setUTCMonth(day.getUTCMonth() + delta);
  return day.toISOString().slice(0, 7);
}

export function weeksForMonth(month: string): (string | null)[][] {
  const first = new Date(`${month}-01T12:00:00Z`);
  const offset = (first.getUTCDay() + 1) % 7; // Weeks in Egypt begin on Saturday.
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const cells: (string | null)[] = Array(offset).fill(null);
  for (let i = 0; i < last.getUTCDate(); i++) {
    cells.push(new Date(first.getTime() + i * MS_PER_DAY).toISOString().slice(0, 10));
  }
  while (cells.length % 7) cells.push(null);
  const rows = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
  return rows;
}
