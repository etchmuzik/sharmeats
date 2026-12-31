/**
 * Links an admin sends by hand. Two kinds, kept apart:
 * a private one that gives one person their own login, and public ones that
 * open the sign-up pages. Nothing here sends anything.
 */
export type PartnerKind = 'driver' | 'restaurant';

const START = 'https://sharmeats.com/start/';
const SIGN_UP: Record<PartnerKind, string> = {
  driver: 'join/driver',
  restaurant: 'join/restaurant',
};
const lang = (ar: boolean) => `?lang=${ar ? 'ar' : 'en'}`;

/** The secret goes after the #, so no web server or log ever receives it. */
export function startLink(kind: PartnerKind, token: string, ar: boolean): string {
  return `${START}${lang(ar)}#${kind}=${token}`;
}

/** The whole message, without any password. */
export function loginMessage(kind: PartnerKind, token: string, ar: boolean): string {
  const link = startLink(kind, token, ar);
  if (kind === 'driver') return ar
    ? `أهلاً، معاك شرم إيتس. حسابك كمندوب جاهز.\n\nافتح الرابط ده من موبايلك:\n${link}\n\n1. نزّل تطبيق المندوب.\n2. اضغط «اعرض بيانات الدخول» وسجّل الدخول في التطبيق.\n3. ابعت صور البطاقة ورخصة القيادة ورخصة المركبة من التطبيق.\n\nالرابط ليك لوحدك، ما تبعتوش لحد. شغّال ٣ أيام.`
    : `Hello, this is Sharm Eats. Your driver account is ready.\n\nOpen this link on your phone:\n${link}\n\n1. Install the driver app.\n2. Press "Show my login" and sign in to the app.\n3. Send photos of your national ID, driving licence and vehicle registration in the app.\n\nThe link is only for you, please don't share it. It works for 3 days.`;
  return ar
    ? `أهلاً، معاك شرم إيتس. حساب مطعمك جاهز.\n\nافتح الرابط ده من موبايلك:\n${link}\n\n1. اضغط «اعرض بيانات الدخول».\n2. احفظها واضغط «افتح لوحة التحكم».\n3. وافق على الشروط وكمّل المنيو وبيانات استلام الفلوس.\n\nالرابط ليك لوحدك، ما تبعتوش لحد. شغّال ٣ أيام.`
    : `Hello, this is Sharm Eats. Your restaurant account is ready.\n\nOpen this link on your phone:\n${link}\n\n1. Press "Show my login".\n2. Save it, then press "Open the dashboard".\n3. Accept the terms, then add your menu and where we pay you.\n\nThe link is only for you, please don't share it. It works for 3 days.`;
}

/** The one page where every kind of partner signs up. */
export const joinLink = (ar: boolean) => `https://sharmeats.com/${ar ? 'ar/' : ''}join/`;
export const signUpLink = (kind: PartnerKind, ar: boolean) => `https://sharmeats.com/${ar ? 'ar/' : ''}${SIGN_UP[kind]}`;

export const joinMessage = (ar: boolean) => ar
  ? `أهلاً، معاك شرم إيتس. مطعم، مندوب، طباخ، شيف أو متجر؟ سجّل من موبايلك في دقايق واستلم حسابك على طول:\n${joinLink(true)}`
  : `Hello, this is Sharm Eats. Restaurant, driver, cook, chef or shop? Sign up from your phone in minutes and get your login right away:\n${joinLink(false)}`;

export function signUpMessage(kind: PartnerKind, ar: boolean): string {
  const link = signUpLink(kind, ar);
  if (kind === 'driver') return ar
    ? `أهلاً، معاك شرم إيتس. عايز تشتغل مندوب توصيل في شرم الشيخ؟ قدّم من موبايلك من هنا:\n${link}`
    : `Hello, this is Sharm Eats. Want to deliver in Sharm El Sheikh? Apply from your phone here:\n${link}`;
  return ar
    ? `أهلاً، معاك شرم إيتس. سجّل مطعمك من موبايلك من هنا:\n${link}`
    : `Hello, this is Sharm Eats. Sign up your restaurant from your phone here:\n${link}`;
}

/** One row of admin_login_status. */
export interface LoginStatus {
  record_id: string;
  profile_id: string;
  signed_in_at: string | null;
  link_state: 'sent' | 'opened' | 'used' | 'cancelled' | 'expired' | null;
  link_expires_at: string | null;
}

export const linkIsOpen = (status?: LoginStatus) => status?.link_state === 'sent' || status?.link_state === 'opened';

/** Why this person is not signed in, or null when they are. */
export function signInProblem(status?: LoginStatus): string | null {
  if (!status) return null;
  if (status.link_state === 'sent') return 'Not signed in. They haven’t used their login link yet.';
  if (status.link_state === 'opened') return 'Not signed in. They opened their login link, so call them if they are stuck.';
  if (status.link_state === 'cancelled' || status.link_state === 'expired') return 'Not signed in since their last login was made. Send a new login link.';
  return status.signed_in_at ? null : 'Never signed in. Send them a login link.';
}

/** The mobile inside a login made from it, so a private link goes to its owner. */
export function phoneOfLogin(email: string): string | null {
  return /^(?:owner-|rider-)?(\d{11,12})@/.exec(email)?.[1] ?? null;
}
