/**
 * Tiny inline-SVG icon set for the operations dashboard.
 *
 * Replaces emoji-as-UI (📍🛵⭐ …) which renders inconsistently across
 * platforms and reads poorly to screen readers. Zero dependency (no icon
 * library / bundle cost) — just a few stroked paths. Icons paired with a text
 * label are decorative and hidden from assistive tech.
 *
 * Stroke icons use currentColor, so set color via the parent's text color.
 */
export type IconName =
  | 'queue' | 'headset' | 'verify' | 'door' | 'kitchen' | 'book' | 'announce'
  | 'chart' | 'wallet' | 'payout' | 'cash' | 'rates' | 'lock' | 'logout' | 'menu'
  | 'users' | 'layers' | 'signal'
  | 'location'
  | 'scooter'
  | 'star'
  | 'check'
  | 'x'
  | 'clock'
  | 'utensils'
  | 'plus'
  | 'trash'
  | 'edit'
  | 'chevronRight'
  | 'back'
  | 'image';

const PATHS: Record<IconName, React.ReactNode> = {
  queue: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  headset: <><path d="M4 14v-3a8 8 0 0 1 16 0v5c0 3-2 5-5 5h-2" /><rect x="3" y="10" width="4" height="7" rx="2" /><rect x="17" y="10" width="4" height="7" rx="2" /></>,
  verify: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="11" r="2" /><path d="M6 16c1-3 5-3 6 0m2-5 2 2 3-4" /></>,
  door: <><path d="M12 4h7v16h-7M3 12h11m-4-4 4 4-4 4" /></>,
  kitchen: <><path d="M6 14a4 4 0 0 1-1-8 5 5 0 0 1 8-2 4 4 0 0 1 6 2 4 4 0 0 1-1 8v6H6zM7 16h10" /></>,
  book: <><path d="M4 4h7a3 3 0 0 1 2 1 3 3 0 0 1 2-1h5v15h-6l-1 1-2-1H4zM13 5v14" /></>,
  announce: <><path d="m4 10 14-5v14L4 14zM6 15l2 5h3l-2-4M21 10v4" /></>,
  chart: <><path d="M4 3v17h17M8 15v-3m5 3V7m5 8v-5" /></>,
  wallet: <><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M4 6 16 3l1 3m4 5h-5v4h5" /></>,
  payout: <><path d="M3 7h16m-4-4 4 4-4 4M21 17H5m4-4-4 4 4 4" /></>,
  cash: <><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M5 12h1m12 0h1" /></>,
  rates: <><path d="m6 18 12-12" /><circle cx="7" cy="7" r="2.5" /><circle cx="17" cy="17" r="2.5" /></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2" /></>,
  logout: <><path d="M11 4H5v16h6m2-13 5 5-5 5m-5-5h11" /></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  users: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2m0-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5" /></>,
  layers: <><path d="m3 7 9-4 9 4-9 4zm0 5 9 4 9-4m-18 5 9 4 9-4" /></>,
  signal: <><circle cx="12" cy="12" r="1.5" /><path d="M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14m14-14a10 10 0 0 1 0 14" /></>,
  location: (
    <>
      <path d="M12 21s-6-5.4-6-10a6 6 0 1 1 12 0c0 4.6-6 10-6 10Z" />
      <circle cx="12" cy="11" r="2" />
    </>
  ),
  scooter: (
    <>
      <circle cx="6" cy="17" r="2.2" />
      <circle cx="17" cy="17" r="2.2" />
      <path d="M8.2 17h6.6M19 17h1.5a1.5 1.5 0 0 0 1.5-1.5V13l-3-4h-3" />
      <path d="M5 8h4l2.5 7" />
    </>
  ),
  star: <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 17l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5Z" />,
  check: <path d="M4 12.5l5 5L20 6.5" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  utensils: (
    <>
      <path d="M5 3v7a2 2 0 0 0 2 2h0a2 2 0 0 0 2-2V3M7 12v9" />
      <path d="M17 3c-1.7 0-3 2-3 4.5S15.3 12 17 12v9" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  trash: (
    <>
      <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
      <path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" />
    </>
  ),
  edit: (
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" />
    </>
  ),
  chevronRight: <path d="M9 6l6 6-6 6" />,
  back: <path d="M15 6l-6 6 6 6" />,
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="M21 16l-5-5L5 20" />
    </>
  ),
};

export function Icon({
  name,
  size = 16,
  className,
  label,
}: {
  name: IconName;
  size?: number;
  className?: string;
  label?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {PATHS[name]}
    </svg>
  );
}
