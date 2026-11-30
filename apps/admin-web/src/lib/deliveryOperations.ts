export const CAIRO = 'Africa/Cairo';
export const UNASSIGNED = '00000000-0000-0000-0000-000000000000';
export type Grain = 'hour' | 'day' | 'week' | 'month';

const cairoDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: CAIRO,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export function cairoDay(value: Date): string {
  const parts = cairoDate.formatToParts(value);
  return ['year', 'month', 'day'].map((key) => parts.find((p) => p.type === key)?.value).join('-');
}
export function shiftDay(day: string, by: number): string {
  const value = new Date(day + 'T12:00:00Z');
  value.setUTCDate(value.getUTCDate() + by);
  return value.toISOString().slice(0, 10);
}
// Midnight can be skipped in Cairo. Find the first real instant belonging
// to the requested civil date instead of assuming a fixed UTC offset.
function startOfCairoDay(day: string): number {
  const utc = Date.parse(day + 'T00:00:00Z');
  let lo = utc - 86400000;
  let hi = utc + 86400000;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (cairoDay(new Date(mid)) < day) lo = mid;
    else hi = mid;
  }
  return hi;
}
function validDay(day: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day + 'T12:00:00Z')) &&
    shiftDay(day, 0) === day
  );
}
export function reportingWindow(from: string, through: string, grain: Grain) {
  if (!validDay(from) || !validDay(through) || through < from) return null;
  const days = 1 + (Date.parse(through) - Date.parse(from)) / 86400000;
  if (days > (grain === 'hour' ? 31 : 366)) return null;
  return {
    start: new Date(startOfCairoDay(from)).toISOString(),
    end: new Date(startOfCairoDay(shiftDay(through, 1))).toISOString(),
  };
}
const timestamp = new Intl.DateTimeFormat('en-GB', {
  timeZone: CAIRO,
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'shortOffset',
});
export const cairoTime = (value: string) => timestamp.format(new Date(value));
export const rate = (n: number, d: number) =>
  d === 0 ? '— (0/0)' : `${Number(((100 * n) / d).toFixed(1))}% (${n}/${d})`;
export interface CompanyOption {
  id: string;
  name: string;
  commission_percent: number | null;
}
export interface DriverOption {
  id: string;
  name: string;
  company_id: string | null;
}
interface Counts {
  placed: number;
  completed: number;
  cancelled: number;
}
interface Distance {
  gps_km: number | null;
  estimated_km: number | null;
  missing_distance: number;
}
export interface CompanyTotals extends Counts, Distance {
  company_id: string | null;
  company_name: string;
  commission_percent: number | null;
  registered: number;
  online: number;
  on_job: number;
  active_drivers: number;
  all_completed: number;
  completed_cohort: number;
  placed_cohort: number;
}
export interface DriverTotals extends Counts, Distance {
  driver_id: string | null;
  driver_name: string | null;
  company_id: string | null;
  company_name: string | null;
}
export interface DriverLocation {
  id: string;
  name: string;
  company_id: string | null;
  company_name: string | null;
  status: string;
  latitude: number | null;
  longitude: number | null;
  last_ping_at: string | null;
  stale: boolean;
  order_id: string | null;
  order_reference: string | null;
  assignments: { order_id: string; order_reference: string | null }[] | null;
}
export interface Delivery {
  order_id: string;
  order_reference: string;
  driver_name: string | null;
  company_name: string | null;
  delivered_at: string;
  distance_km: number | null;
  distance_source: 'gps' | 'estimated' | 'unavailable';
}
export interface DeliveryReport {
  undated_terminal_orders: number;
  company_options: CompanyOption[];
  driver_options: DriverOption[];
  drivers: DriverLocation[];
  companies: CompanyTotals[];
  driver_totals: DriverTotals[];
  buckets: (Counts & { bucket_start: string })[];
}
