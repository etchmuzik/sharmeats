export type RiderStatus = 'new' | 'contacted' | 'needs_info' | 'approved' | 'rejected' | 'onboarding' | 'verified';
export type RiderLanguage = 'en' | 'ar';
export const RECEIPT_STORAGE = 'sharmeats.rider-application.receipt.v1';
export const validReceipt = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const validStatus = (value: unknown): value is RiderStatus => typeof value === 'string' &&
  ['new', 'contacted', 'needs_info', 'approved', 'rejected', 'onboarding', 'verified'].includes(value);

export function freshReceipt(random: Crypto = window.crypto): string {
  return Array.from(random.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Matches private.partner_mobile, including Egyptian Arabic-Indic digits. */
export function mobileNumber(value: string): string | null {
  const digits = value.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) - (c.charCodeAt(0) >= 1776 ? 1776 : 1632)))
    .replace(/[\s().-]/g, '');
  const match = /^(?:\+20|0020|20|0)?(1[0125][0-9]{8})$/.exec(digits);
  return match ? `+20${match[1]}` : null;
}

export function receiptFrom(input: string): string | null {
  const value = input.trim();
  if (validReceipt(value)) return value;
  try {
    const url = new URL(value);
    const receipt = new URLSearchParams(url.hash.slice(1)).get('receipt');
    return validReceipt(receipt) ? receipt : null;
  } catch { return null; }
}

export const statusText: Record<RiderStatus, Record<RiderLanguage, [string, string]>> = {
  new: { en: ['Application received', 'Your details are saved. The team will review your application.'], ar: ['تم استلام طلبك', 'تم حفظ بياناتك. فريقنا هيراجع طلبك.'] },
  contacted: { en: ['Under review', 'Our team is reviewing your application and may contact you.'], ar: ['طلبك قيد المراجعة', 'فريقنا بيراجع طلبك وممكن يتواصل معاك.'] },
  needs_info: { en: ['More information needed', 'Please contact our team on WhatsApp to continue. Do not send identity documents here.'], ar: ['محتاجين معلومات إضافية', 'تواصل مع فريقنا على واتساب عشان تكمل التقديم. ما تبعتش صور مستنداتك هنا.'] },
  approved: { en: ['Accepted for onboarding', 'Contact the team to receive your driver sign-in privately. You are not yet eligible to deliver.'], ar: ['تم قبول طلب الانضمام', 'تواصل مع الفريق لاستلام بيانات دخول تطبيق المندوب بشكل خاص. لسه مش مسموح لك تبدأ التوصيل.'] },
  rejected: { en: ['Application not accepted', 'Contact the team if you believe there is a mistake.'], ar: ['الطلب غير مقبول', 'تواصل مع الفريق لو شايف إن فيه خطأ.'] },
  onboarding: { en: ['Driver onboarding', 'Sign in to the Driver app and submit your required documents. Wait for verification before delivering.'], ar: ['استكمال تسجيل المندوب', 'سجّل دخولك في تطبيق المندوب وارفع المستندات المطلوبة. استنى الموافقة قبل ما تبدأ التوصيل.'] },
  verified: { en: ['Driver verification complete', 'Coordinate your first shift with dispatch before switching online in the Driver app.'], ar: ['تم التحقق من بيانات المندوب', 'نسّق أول وردية مع فريق التشغيل قبل ما تفتح استقبال الطلبات من التطبيق.'] },
};
