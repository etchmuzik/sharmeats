// Fixed, approved replies only. No outside AI model is called and nothing the
// customer wrote is repeated back. A person still answers every conversation.
export interface Job {
  message_id: string;
  lease_token: string;
  body: string;
  reason: string | null;
  order_status: string | null;
}

const faq = {
  order: [
    "Choose your delivery address in the app, open an available menu and check the total before confirming.",
    "اختار عنوان التوصيل في التطبيق، افتح منيو متاح وراجع الإجمالي قبل التأكيد.",
  ],
  guest: [
    "You can order as a guest. Enter a reachable phone number with its country code at checkout. Keep the order tracking screen or link to check that order.",
    "تقدر تطلب كضيف. اكتب رقم تليفون شغّال بكود الدولة وقت الدفع، واحتفظ بشاشة أو رابط متابعة الطلب.",
  ],
  delivery: [
    "Enter your exact delivery address in the app to check coverage and see the fee before confirming. The fee depends on your location and kitchen.",
    "اكتب عنوانك بالظبط في التطبيق عشان تعرف لو التوصيل متاح وتشوف الرسوم قبل التأكيد. الرسوم بتختلف حسب المكان والمطعم.",
  ],
  cash: [
    "If you selected cash on delivery, pay the amount shown at checkout in Egyptian pounds to the courier. For any other payment option, check what the app offers for your order.",
    "لو اخترت الدفع عند الاستلام، ادفع المبلغ الظاهر وقت تأكيد الطلب بالجنيه المصري للمندوب. لباقي طرق الدفع، راجع المتاح في التطبيق.",
  ],
  tracking: [
    "Open the order’s tracking screen for the latest update. If something’s wrong, select Help on that order so we can link the issue. If you ordered as a guest, use your original tracking screen or link.",
    "افتح شاشة متابعة الطلب عشان تشوف آخر تحديث. لو في مشكلة، اختار المساعدة من نفس الطلب. لو طلبت كضيف، استخدم شاشة أو رابط المتابعة الأصلي.",
  ],
  unknown: [
    "I couldn’t tell what you need yet. Is it about delivery, payment, ordering as a guest, or an existing order? For an order issue, open the order and tap Help. Don’t send passwords, verification codes, or card details.",
    "محتاج توضيح بسيط: سؤالك عن التوصيل، الدفع، الطلب كضيف، ولا طلب موجود؟ لو في مشكلة في طلب، افتحه واضغط مساعدة. ما تبعتش كلمة السر أو كود التحقق أو بيانات الكارت.",
  ],
} as const;

const statusText: Record<string, readonly [string, string]> = {
  placed: ["Order received", "الطلب وصل"],
  accepted: ["Accepted by the kitchen", "المطعم قبل الطلب"],
  preparing: ["Being prepared", "الطلب بيتحضّر"],
  ready: ["Ready for pickup by the courier", "الطلب جاهز لاستلام المندوب"],
  out_for_delivery: ["Out for delivery", "الطلب في الطريق"],
  delivered: ["Marked delivered", "الطلب متسجل إنه اتسلّم"],
  cancelled: ["Cancelled", "الطلب اتلغى"],
};

type Intent = keyof typeof faq;
/** "skip" stores no reply: the message waits for a person. */
type Action = "reply" | "ops" | "urgent" | "skip";

// Keep the hours in step with platform_settings.support_opens_at / support_closes_at.
const person = [
  "A person on our team will also read this. They answer here every day from 12 PM to 12 AM, Cairo time.",
  "حد من فريقنا هيقرا رسالتك كمان. بنرد هنا كل يوم من ١٢ الضهر لحد ١٢ بالليل بتوقيت القاهرة.",
] as const;

const vocabulary = {
  order:
    /\b(ordering|menu|checkout|place an order|how (?:do|can) i order)\b|ازاي اطلب|إزاي أطلب|المنيو|القائمة|اطلب ازاي/u,
  guest:
    /\b(guest|without an account|without signup|without signing)\b|كضيف|من غير حساب|بدون حساب/u,
  delivery:
    /\b(delivery fee|deliver to|service area|coverage|delivery charge|delivery cost|hotel|address)\b|سعر التوصيل|رسوم التوصيل|مناطق التوصيل|بتوصلوا|فندق|عنوان/u,
  cash:
    /\b(cash|cod|cash on delivery|how (?:do|can) i pay)\b|كاش|نقدا|دفع عند الاستلام|ازاي ادفع|أدفع إزاي/u,
  tracking:
    /\b(where(?:'s| is) my order|tracking|track my order|status of my order|order status|late|not arrived|didn.t arrive)\b|فين الطلب|طلبي فين|متابعة الطلب|الطلب متأخر|الطلب اتأخر|موصلش/u,
} as const;

export function compose(job: Job): { body: string; action: Action } {
  const text = job.body.normalize("NFKC").toLowerCase().replace(/\p{M}/gu, "");
  const ar = /\p{Script=Arabic}/u.test(text);
  const lang = ar ? 1 : 0;
  const prefix = ar ? "رد تلقائي من شرم إيتس: " : "Automatic reply from Sharm Eats: ";
  const reply = (en: string, arabic: string, action: Action = "reply") => ({
    body: prefix + (ar ? arabic : en) + "\n\n" + person[lang],
    action,
  });

  if (
    job.reason === "food_safety" ||
    /\b(chok\w*|allerg\w*|poison\w*|vomit\w*|difficulty breathing|can.?t breathe|collaps\w*|ambulance|hospital|glass in)\b|аллерги|отравлени|задыха|скорую|حساسي[ةه]|اختناق|بيختنق|تسمم|بيرجع|مستشف[ىي]|مش (?:عارف |قادر )?[اأ]تنفس|مش بتنفس|[اإ]سعاف|زجاج/u
      .test(text)
  ) {
    return reply(
      "I can’t confirm ingredients or food safety. If someone is struggling to breathe or has other severe symptoms, contact local emergency services now. Don’t wait for this chat. For an order safety report, use Help on the affected order if you haven’t already.",
      "ما أقدرش أأكد المكونات أو سلامة الأكل. لو في صعوبة تنفس أو أعراض شديدة، اتصل بالإسعاف فورًا وما تستناش الشات. لو لسه ما بلغتّش عن الطلب، افتحه واضغط مساعدة.",
      "urgent",
    );
  }
  // Neither approved language: leave it to a person instead of guessing.
  if (/\p{Script=Cyrillic}/u.test(text)) return { body: "", action: "skip" };
  if (
    /\b(human|real person|agent|representative|speak to (?:a|some)\w*|talk to (?:a|some)\w*|call me)\b|حد يكلمني|اكلم حد|أكلم حد|موظف|بني ادم|بني آدم|خدمة العملاء/u
      .test(text)
  ) {
    return reply(
      "Your message is with our team.",
      "رسالتك وصلت لفريقنا.",
      "ops",
    );
  }
  if (
    job.reason === "refund" || job.reason === "payment" ||
    /\b(refund|double charg\w*|charged twice|wrong charge|payment failed|chargeback)\b|استرجاع|استرداد|فلوسي|اتخصم|خصم مرتين/u
      .test(text)
  ) {
    return reply(
      job.reason
        ? "Your payment or refund report is saved on this case. No refund or payment change has been made here. Don’t send card details or verification codes."
        : "I can’t issue or confirm a refund in this chat. Open the affected order and tap Help to submit a payment or refund report. Don’t send card details or verification codes.",
      job.reason
        ? "بلاغ الدفع أو الاسترداد اتسجل في الحالة دي. ما حصلش رد فلوس أو تغيير في الدفع من الشات. ما تبعتش بيانات الكارت أو كود التحقق."
        : "ما أقدرش أنفذ أو أأكد استرداد من الشات. افتح الطلب واضغط مساعدة عشان تسجل بلاغ دفع أو استرداد. ما تبعتش بيانات الكارت أو كود التحقق.",
      "ops",
    );
  }
  if (
    job.reason === "order_missing_items" || job.reason === "order_wrong" ||
    job.reason === "food_quality" || job.reason === "driver" ||
    /\b(missing items?|wrong (?:order|items?)|bad food|cancel my order|change my address|not delivered)\b|طلب غلط|ناقص|الغ[ىي] الطلب|إلغاء الطلب|غير العنوان/u
      .test(text)
  ) {
    return reply(
      job.reason
        ? "Your report is saved on this order. No order details, payment or delivery instructions have been changed."
        : "Open the affected order and tap Help to register the issue on that order. Nothing was changed in this chat.",
      job.reason
        ? "البلاغ اتسجل على الطلب. ما اتغيرتش تفاصيل الطلب أو الدفع أو تعليمات التوصيل."
        : "افتح الطلب واضغط مساعدة عشان تسجل المشكلة على الطلب نفسه. ما اتغيرش أي حاجة من الشات.",
      "ops",
    );
  }
  if (job.reason === "order_late" || vocabulary.tracking.test(text)) {
    const known =
      job.order_status && Object.hasOwn(statusText, job.order_status)
        ? statusText[job.order_status]
        : null;
    if (known) {
      return reply(
        "Latest recorded status: " + known[0] +
          ". I don’t have a confirmed new arrival time. Check the order screen for updates.",
        "آخر حالة متسجلة: " + known[1] +
          ". ما عنديش ميعاد وصول جديد مؤكّد. تابع التحديثات من شاشة الطلب.",
        job.reason === "order_late" ? "ops" : "reply",
      );
    }
    return reply(
      faq.tracking[0],
      faq.tracking[1],
      job.reason === "order_late" ? "ops" : "reply",
    );
  }
  // Two topics at once is a question for a person, so ask instead of picking one.
  const topics = (Object.keys(vocabulary) as Array<keyof typeof vocabulary>)
    .filter((key) => vocabulary[key].test(text));
  const intent: Intent = topics.length === 1 ? topics[0] : "unknown";
  if (intent === "unknown" && job.reason) {
    return reply(
      "Your message is saved in this order case. No changes have been made. Is there a specific issue you want to report?",
      "رسالتك اتسجلت في حالة الطلب دي وما حصلش أي تغيير. في مشكلة محددة عايز تبلغ عنها؟",
      "ops",
    );
  }
  return reply(faq[intent][0], faq[intent][1]);
}
