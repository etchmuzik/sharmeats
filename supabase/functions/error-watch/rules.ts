// Which Sentry problems are worth a Telegram line, and how the line reads.
// Import-free so rules_test.ts runs without the network.

/** The part of Sentry's issue list this reads. */
export interface SentryIssue {
  shortId?: string;
  permalink?: string;
  level?: string;
  isUnhandled?: boolean;
  project?: { slug?: string };
  metadata?: { type?: string; value?: string };
  count?: string | number;
  userCount?: number;
  /** Present when the query filters events: the same numbers for matching events only. */
  filtered?: { count?: string | number; userCount?: number } | null;
}

export interface AppError {
  issue: string;
  people: number;
  line: string;
}

const APPS: Record<string, string> = {
  "sharmeats-customer": "Customer app",
  "sharmeats-driver": "Rider app",
  "sharmeats-restaurant": "Restaurant app",
  "sharmeats-merchant-web": "Restaurant dashboard",
  "sharmeats-admin-web": "Admin dashboard",
};

/** Our own step names (captureError's `where`), in words Etch uses. */
const STEPS: Record<string, string> = {
  "signin.sendOtp": "sending a sign-in code failed",
  "otp.resend": "sending a sign-in code again failed",
  "otp.verify": "checking a sign-in code failed",
  "checkout.place": "placing an order failed",
  "driver.home.acceptOffer": "accepting a delivery failed",
  "driver.job.advance": "moving a delivery on failed",
  "driver.job.completeDelivery": "finishing a delivery failed",
  "driver.job.settleCod": "recording cash failed",
  "driver.home.toggleOnline": "going online failed",
  "restaurant.ticket.advance": "moving an order on failed",
  "restaurant.home.toggleOpen": "opening or closing the restaurant failed",
};

/** "signin.sendOtp failed (502)": written by our apps, so safe to read. */
const OUR_MESSAGE = /^([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*) failed(?: \((\d{3})\))?$/;
const SAFE_TYPE = /^[A-Za-z][A-Za-z0-9_.]{0,40}(?: [A-Z0-9]{5,8})?$/;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The error to report, or null when it can wait for the daily review. */
export function appError(issue: SentryIssue): AppError | null {
  const app = APPS[issue.project?.slug ?? ""];
  const id = issue.shortId ?? "";
  if (!app || !/^[A-Z0-9-]{3,80}$/.test(id)) return null;
  if (issue.level !== "error" && issue.level !== "fatal") return null;

  const numbers = issue.filtered ?? issue;
  const times = Number(numbers.count ?? 0);
  const people = Number(numbers.userCount ?? 0);
  if (!(times > 0)) return null;

  const ours = OUR_MESSAGE.exec(issue.metadata?.value ?? "");
  const step = ours?.[1] ?? "";
  const status = Number(ours?.[2] ?? 0);

  const type = issue.metadata?.type ?? "";
  // The dashboards report only pages that broke, never a failed step.
  const crash = issue.isUnhandled === true || issue.level === "fatal" ||
    /ScreenErrorBoundary$/.test(step) || issue.project!.slug!.endsWith("-web");

  // A 4xx on our own step is usually the person's input (a wrong code, a number
  // that isn't a mobile), and a phone without push is normal. Several people is not.
  const expected = (status >= 400 && status < 500) || /push/i.test(step);
  const serious = expected
    ? people >= 3
    : type === "ChunkLoadError" // A tab left open while a new version went up.
    ? times >= 5
    : crash || people >= 2 || times >= 3;
  if (!serious) return null;

  // Never the raw message: a crash can quote what someone typed.
  const what = !crash
    ? (step ? STEPS[step] ?? `a step failed (${step})` : "a step failed")
    : `crashed${SAFE_TYPE.test(type) && type !== "Error" ? ` (${type})` : ""}`;
  const who = people > 0 ? `${plural(people, "person", "people")}, ` : "";
  return {
    issue: id,
    people,
    line: `🐞 ${app}: ${what} · ${who}${plural(times, "time", "times")} in 24 hours · ` +
      `https://beyond-mngmt.sentry.io/issues/${id}`,
  };
}

export function appErrors(issues: SentryIssue[]): AppError[] {
  return issues.map(appError).filter((e): e is AppError => e !== null);
}

/**
 * Google opens every new Android build on its own test machines, which press all
 * the buttons and type nonsense. They call themselves "OnePlus8Pro"; a real
 * OnePlus 8 Pro reports IN2020 to IN2025.
 */
export const QUERY = "is:unresolved issue.category:error !device.family:OnePlus8Pro";
