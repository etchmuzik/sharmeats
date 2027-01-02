import type { RiderLanguage } from '../drive/riderApplicationModel';

export const INQUIRY_STORAGE = 'sharmeats.partner-inquiry.receipt.v1';
/** They leave a name, a number and an area. A person calls back; nothing else happens. */
export const START_KINDS = ['home_cook', 'private_chef'] as const;
/** These services aren't open. */
export const LATER_KINDS = ['grocery', 'shop', 'pharmacy', 'hotel_group', 'meal_plan'] as const;
export const INQUIRY_KINDS = [...START_KINDS, ...LATER_KINDS] as const;
export type InquiryKind = typeof INQUIRY_KINDS[number];
export type InquiryStatus = 'new' | 'contacted' | 'closed';
export type Inquiry = { kind: InquiryKind; status: InquiryStatus };
type Words = Record<RiderLanguage, string>;

/** These end in a login, or for cooks and chefs in an application, in one sitting. */
export const SIGNUP_KINDS = ['restaurant', 'driver', 'home_cook', 'private_chef', 'grocery', 'pharmacy'] as const;
export type SignupKind = typeof SIGNUP_KINDS[number];
export type JoinKind = SignupKind | InquiryKind;
export const isSignup = (kind: JoinKind | null): kind is SignupKind => SIGNUP_KINDS.some(known => known === kind);
export const isInquiry = (kind: JoinKind | null): kind is InquiryKind => INQUIRY_KINDS.some(known => known === kind);

export function validInquiry(value: unknown): value is Inquiry {
  if (typeof value !== 'object' || value === null) return false;
  const { kind, status } = value as Record<string, unknown>;
  return INQUIRY_KINDS.some(known => known === kind) && (status === 'new' || status === 'contacted' || status === 'closed');
}

type Choice = { link: string; name: Words; note: Words };
export const SIGNUP: Record<'restaurant' | 'driver', Choice> = {
  restaurant: { link: 'restaurant', name: { en: 'Restaurant or café', ar: 'مطعم أو كافيه' },
    note: { en: 'Get your login now. No papers to sign up.', ar: 'استلم حسابك دلوقتي. من غير أوراق عشان تسجّل.' } },
  driver: { link: 'driver', name: { en: 'Delivery driver', ar: 'مندوب توصيل' },
    note: { en: 'Get your login now. No papers to sign up.', ar: 'استلم حسابك دلوقتي. من غير أوراق عشان تسجّل.' } },
};

export const INQUIRY: Record<InquiryKind, Choice> = {
  home_cook: { link: 'home-cook', name: { en: 'Home cook', ar: 'طباخ أكل بيتي' },
    note: { en: 'No papers to apply. You show them before your first meal.', ar: 'قدّم من غير أوراق. الأوراق مطلوبة قبل أول أكلة بس.' } },
  private_chef: { link: 'chef', name: { en: 'Private chef', ar: 'شيف خاص' },
    note: { en: 'No papers to apply. You show them before your first booking.', ar: 'قدّم من غير أوراق. الأوراق مطلوبة قبل أول حجز بس.' } },
  hotel_group: { link: 'hotel-group', name: { en: 'Hotel with several outlets', ar: 'فندق فيه أكتر من مطعم' },
    note: { en: 'Each outlet can sign up on its own today. Leave your number if you want one login for all of them.', ar: 'كل مطعم أو كافيه يقدر يسجّل لوحده دلوقتي. سيب رقمك لو عايز حساب واحد ليهم كلهم.' } },
  grocery: { link: 'grocery', name: { en: 'Supermarket or grocery', ar: 'سوبر ماركت أو بقالة' },
    note: { en: 'We don’t deliver groceries yet. Get your login now and prepare your shop.', ar: 'لسه ما بنوصّلش بقالة. استلم حسابك دلوقتي وجهّز متجرك.' } },
  shop: { link: 'shop', name: { en: 'Shop', ar: 'محل' },
    note: { en: 'We don’t deliver from shops yet.', ar: 'لسه ما بنوصّلش من المحلات.' } },
  pharmacy: { link: 'pharmacy', name: { en: 'Pharmacy', ar: 'صيدلية' },
    note: { en: 'We don’t deliver from pharmacies yet. A licensed pharmacy can get its login now and prepare personal care products.', ar: 'لسه ما بنوصّلش من الصيدليات. الصيدلية المرخّصة تقدر تستلم حسابها دلوقتي وتجهّز منتجات العناية الشخصية.' } },
  meal_plan: { link: 'meal-plan', name: { en: 'Meals for your staff', ar: 'وجبات لفريق شغلك' },
    note: { en: 'We don’t offer meal plans yet.', ar: 'لسه ما عندناش اشتراكات وجبات.' } },
};

/** `?for=grocery` opens that choice. The short links in public/.htaccess (/join/grocery, /ar/join/grocery) lead here. */
export const choice = (kind: JoinKind): Choice => kind === 'restaurant' || kind === 'driver' ? SIGNUP[kind] : INQUIRY[kind];
export const kindFrom = (value: string | null): JoinKind | null =>
  [...SIGNUP_KINDS, ...INQUIRY_KINDS].find(kind => choice(kind).link === value) ?? null;

export type JoinStart = { kind: 'driver' | 'restaurant'; token: string; waits: boolean };
/** Only the answer the start page can open. */
export function startFrom(data: unknown): JoinStart | null {
  const row = data as Partial<JoinStart> | null;
  return (row?.kind === 'driver' || row?.kind === 'restaurant') && typeof row.token === 'string' && /^[0-9a-f]{40}$/.test(row.token)
    ? { kind: row.kind, token: row.token, waits: row.waits !== false } : null;
}

export type Listed = { name: string; area: string };
/** The listings a refusal names, if it is one the page can show. */
export function listedFrom(data: unknown): Listed[] {
  const places = (data as { places?: unknown } | null)?.places;
  return Array.isArray(places) ? places.filter((p): p is Listed => typeof p?.name === 'string' && p.name !== '' && typeof p?.area === 'string').slice(0, 3) : [];
}

/** What the page says when the sign-up is refused. Anything else is "try again". */
export const REFUSED: Record<string, Words> = {
  join_invalid: { en: 'Check what you filled in, then try again.', ar: 'راجع البيانات اللي كتبتها وجرّب تاني.' },
  location_required: { en: 'Write the street or a landmark.', ar: 'اكتب الشارع أو علامة مميزة.' },
  already_listed: { en: 'This place is already on our list. Ask to manage it instead.', ar: 'المكان ده موجود عندنا. اطلب إدارته بدل ما تسجّله من جديد.' },
  maybe_listed: { en: 'Is it one of these? We may have prepared it for you already.', ar: 'هل هو واحد من دول؟ ممكن نكون جهّزناه ليك.' },
  account_exists: { en: 'This number already has a login. Sign in with it, or ask us for a new link.', ar: 'الرقم ده ليه حساب عندنا. سجّل الدخول بيه، أو اطلب مننا رابط جديد.' },
  join_unavailable: { en: 'Too many tries for today. Message us and we will help.', ar: 'محاولات كتير النهارده. كلّمنا وهنساعدك.' },
  phone_not_confirmed: { en: 'Confirm your number again with a new code.', ar: 'أكّد رقمك تاني بكود جديد.' },
  application_already_exists: { en: 'You already applied with this number. Open the Sharm Eats app to see it.', ar: 'قدّمت قبل كده بالرقم ده. افتح تطبيق شرم إيتس عشان تشوف طلبك.' },
};

/** Etch's rule: apply with no papers, show them before the first job. */
export const papers: Words = {
  en: 'No papers now. Before your first job, you show our team your ID and a health certificate.',
  ar: 'مش محتاج أوراق دلوقتي. قبل أول شغل، هتوري فريقنا البطاقة والشهادة الصحية.',
};

export const inquiryStatus: Record<InquiryStatus, Record<RiderLanguage, [string, string]>> = {
  new: { en: ['We have your details', 'Someone from our team will call or message you. Nothing is shown to customers yet.'],
    ar: ['بياناتك وصلتنا', 'حد من فريقنا هيكلمك أو يبعتلك. لسه مفيش حاجة هتظهر للعملاء.'] },
  contacted: { en: ['We are in touch', 'Our team has contacted you, or tried to. Message us on WhatsApp if you missed it.'],
    ar: ['بنتواصل معاك', 'فريقنا كلمك أو حاول يكلمك. ابعتلنا على واتساب لو ما وصلكش.'] },
  closed: { en: ['This request is closed', 'You can leave your details again if something changed.'],
    ar: ['الطلب ده اتقفل', 'تقدر تسيب بياناتك تاني لو حاجة اتغيرت.'] },
};
