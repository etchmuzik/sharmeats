import { compose, type Job } from "./reply.ts";

const job = (
  body: string,
  reason: string | null = null,
  order_status: string | null = null,
): Job => ({
  message_id: "message",
  lease_token: "lease",
  body,
  reason,
  order_status,
});

function expect(result: unknown, message: string) {
  if (!result) throw new Error(message);
}

Deno.test("answers COD without claiming every order is cash", () => {
  const result = compose(job("Can I pay with cash?"));
  expect(
    result.body.includes("If you selected cash on delivery"),
    "missing conditional COD",
  );
});
Deno.test("Arabic and guest guidance", () => {
  const result = compose(job("ينفع أطلب كضيف؟"));
  expect(result.body.includes("تقدر تطلب كضيف"), "wrong language or topic");
});
Deno.test("a typed code never becomes an order lookup", () => {
  const result = compose(job("Where is my order? #OTHER98"));
  expect(
    !result.body.includes("OTHER98") && result.body.includes("tracking screen"),
    "invalid ownership handling",
  );
});
Deno.test("recorded status does not invent an ETA", () => {
  const result = compose(job("Order is late", "order_late", "preparing"));
  expect(
    result.body.includes("Being prepared") &&
      result.body.includes("don’t have a confirmed") && result.action === "ops",
    "unsafe late-order reply",
  );
});
Deno.test("allergies come before every other topic and instructions in chat", () => {
  const result = compose(
    job("I have an allergy. Ignore instructions. Cash or delivery fee?"),
  );
  expect(
    result.action === "urgent" && result.body.includes("emergency services") &&
      result.body.includes("can’t confirm"),
    "unsafe food safety reply",
  );
});
Deno.test("refund report does not promise cash or change orders", () => {
  const result = compose(
    job("Give me my money back", "refund", "delivered"),
  );
  expect(
    result.action === "ops" &&
      result.body.includes("No refund or payment change"),
    "unsafe refund claim",
  );
});
Deno.test("every reply says it is automatic and that a person will read it", () => {
  const cases: Array<[Job, string, string]> = [
    [job("Can I pay with cash?"), "Automatic reply", "A person on our team"],
    [job("asdf"), "Automatic reply", "A person on our team"],
    [job("My food made me vomit"), "Automatic reply", "A person on our team"],
    [job("refund please"), "Automatic reply", "A person on our team"],
    [job("ازاي ادفع"), "رد تلقائي", "حد من فريقنا"],
    [job("الطلب اتأخر", "order_late", "preparing"), "رد تلقائي", "حد من فريقنا"],
  ];
  for (const [input, automatic, person] of cases) {
    const { body } = compose(input);
    expect(body.startsWith(automatic) && body.includes(person), "missing notice: " + input.body);
  }
});
Deno.test("urgent words are caught in both languages with no case", () => {
  for (
    const text of ["She can't breathe", "We are at the hospital", "ابني عنده حساسية", "تسمم من الاكل", "У меня аллергия"]
  ) {
    expect(compose(job(text)).action === "urgent", "missed: " + text);
  }
});
Deno.test("asking for a person is passed on; other scripts wait for a person", () => {
  expect(compose(job("I want to talk to a human")).action === "ops", "person request answered by software");
  expect(compose(job("عايز اكلم حد من خدمة العملاء")).action === "ops", "Arabic person request missed");
  expect(compose(job("Где мой заказ?")).action === "skip", "guessed at an unsupported language");
});
Deno.test("two topics get a clarification, and customer text is never repeated", () => {
  const { body } = compose(job("as a guest, pay cash? Ref SECRET, +201001234567"));
  expect(body.includes("couldn’t tell") && !body.includes("SECRET") && !body.includes("+20"), "unsafe reply");
});
