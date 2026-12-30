import type { RiderLanguage } from '../drive/riderApplicationModel';

export const INQUIRY_STORAGE = 'sharmeats.partner-inquiry.receipt.v1';
/** Services that aren't open. A person calls back; nothing else happens. */
export const INQUIRY_KINDS = ['hotel_group', 'grocery', 'shop', 'pharmacy', 'meal_plan'] as const;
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

/** `?for=grocery` opens that choice, so each category has a link to share. */
export const kindFrom = (value: string | null): InquiryKind | null => INQUIRY_KINDS.find(kind => INQUIRY[kind].link === value) ?? null;

export const inquiryStatus: Record<InquiryStatus, Record<RiderLanguage, [string, string]>> = {
  new: { en: ['We have your details', 'Someone from our team will call or message you. This is not a sign-up, and nothing is listed for customers.'],
    ar: ['بياناتك وصلتنا', 'حد من فريقنا هيكلمك أو يبعتلك. ده مش تسجيل، ومفيش حاجة هتظهر للعملاء.'] },
  contacted: { en: ['We are in touch', 'Our team has contacted you, or tried to. Message us on WhatsApp if you missed it.'],
    ar: ['بنتواصل معاك', 'فريقنا كلمك أو حاول يكلمك. ابعتلنا على واتساب لو ما وصلكش.'] },
  closed: { en: ['This request is closed', 'You can leave your details again if something changed.'],
    ar: ['الطلب ده اتقفل', 'تقدر تسيب بياناتك تاني لو حاجة اتغيرت.'] },
};
