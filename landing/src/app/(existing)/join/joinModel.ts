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

export function validInquiry(value: unknown): value is Inquiry {
  if (typeof value !== 'object' || value === null) return false;
  const { kind, status } = value as Record<string, unknown>;
  return INQUIRY_KINDS.some(known => known === kind) && (status === 'new' || status === 'contacted' || status === 'closed');
}

export const INQUIRY: Record<InquiryKind, { link: string; name: Words; note: Words }> = {
  home_cook: { link: 'home-cook', name: { en: 'Home cook', ar: 'طباخ أكل بيتي' },
    note: { en: 'No papers to apply. You show them before your first meal.', ar: 'قدّم من غير أوراق. الأوراق مطلوبة قبل أول أكلة بس.' } },
  private_chef: { link: 'chef', name: { en: 'Private chef', ar: 'شيف خاص' },
    note: { en: 'No papers to apply. You show them before your first booking.', ar: 'قدّم من غير أوراق. الأوراق مطلوبة قبل أول حجز بس.' } },
  hotel_group: { link: 'hotel-group', name: { en: 'Hotel with several outlets', ar: 'فندق فيه أكتر من مطعم' },
    note: { en: 'Each outlet can sign up on its own today. Leave your number if you want one login for all of them.', ar: 'كل مطعم أو كافيه يقدر يسجّل لوحده دلوقتي. سيب رقمك لو عايز حساب واحد ليهم كلهم.' } },
  grocery: { link: 'grocery', name: { en: 'Supermarket or grocery', ar: 'سوبر ماركت أو بقالة' },
    note: { en: 'We don’t deliver groceries yet.', ar: 'لسه ما بنوصّلش بقالة.' } },
  shop: { link: 'shop', name: { en: 'Shop', ar: 'محل' },
    note: { en: 'We don’t deliver from shops yet.', ar: 'لسه ما بنوصّلش من المحلات.' } },
  pharmacy: { link: 'pharmacy', name: { en: 'Pharmacy', ar: 'صيدلية' },
    note: { en: 'We don’t deliver from pharmacies. We only talk to licensed ones about the future.', ar: 'ما بنوصّلش من الصيدليات. بنتكلم بس مع الصيدليات المرخّصة عن المستقبل.' } },
  meal_plan: { link: 'meal-plan', name: { en: 'Meals for your staff', ar: 'وجبات لفريق شغلك' },
    note: { en: 'We don’t offer meal plans yet.', ar: 'لسه ما عندناش اشتراكات وجبات.' } },
};

/** `?for=grocery` opens that choice. The short links in public/.htaccess (/join/grocery, /ar/join/grocery) lead here. */
export const kindFrom = (value: string | null): InquiryKind | null => INQUIRY_KINDS.find(kind => INQUIRY[kind].link === value) ?? null;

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
