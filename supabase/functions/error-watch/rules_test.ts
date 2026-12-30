import { assertEquals, assertMatch } from "jsr:@std/assert@1";
import { appError, type SentryIssue } from "./rules.ts";

const base: SentryIssue = {
  shortId: "SHARMEATS-CUSTOMER-N",
  level: "error",
  isUnhandled: false,
  project: { slug: "sharmeats-customer" },
  metadata: { type: "Error", value: "signin.sendOtp failed (502)" },
  count: "1",
  userCount: 1,
};

Deno.test("one person, once, waits for the daily review", () => {
  assertEquals(appError(base), null);
});

Deno.test("two people is an alert, in plain words", () => {
  assertEquals(appError({ ...base, count: "3", userCount: 2 }), {
    issue: "SHARMEATS-CUSTOMER-N",
    people: 2,
    line: "🐞 Customer app: sending a sign-in code failed · 2 people, 3 times in 24 hours · " +
      "https://beyond-mngmt.sentry.io/issues/SHARMEATS-CUSTOMER-N",
  });
});

Deno.test("a crash is an alert the first time", () => {
  const line = appError({ ...base, isUnhandled: true, metadata: { type: "TypeError", value: "x" } })?.line;
  assertMatch(line ?? "", /crashed \(TypeError\) · 1 person, 1 time in/);
});

Deno.test("a broken dashboard page counts the first time, an old tab does not", () => {
  const page = { ...base, project: { slug: "sharmeats-admin-web" }, userCount: 0, metadata: { type: "Error", value: "Operation failed" } };
  assertMatch(appError(page)?.line ?? "", /Admin dashboard: crashed · 1 time in/);
  assertEquals(appError({ ...page, metadata: { type: "ChunkLoadError", value: "Operation failed" } }), null);
});

Deno.test("wrong codes and phones without push need several people", () => {
  const wrong = { ...base, metadata: { type: "Error", value: "otp.verify failed (403)" }, count: "9" };
  assertEquals(appError({ ...wrong, userCount: 2 }), null);
  assertMatch(appError({ ...wrong, userCount: 3 })?.line ?? "", /checking a sign-in code failed/);
  const push = { ...base, metadata: { type: "Error", value: "driver.registerForPush.rpc failed" }, count: "7" };
  assertEquals(appError(push), null);
});

Deno.test("numbers come from the filtered events, without Google's test machines", () => {
  assertEquals(appError({ ...base, count: "21", userCount: 7, filtered: { count: "0", userCount: 0 } }), null);
});

Deno.test("nothing someone typed gets through", () => {
  const leaky = {
    ...base,
    isUnhandled: true,
    metadata: { type: "Error: +20 100 123 4567", value: "No user +20 100 123 4567 at Villa 5" },
  };
  const line = appError(leaky)?.line ?? "";
  assertEquals(/\+20|Villa|4567/.test(line), false);
  assertMatch(line, /Customer app: crashed ·/);
});

Deno.test("other projects and low levels are left alone", () => {
  assertEquals(appError({ ...base, userCount: 9, project: { slug: "rosterplus" } }), null);
  assertEquals(appError({ ...base, userCount: 9, level: "warning" }), null);
});
