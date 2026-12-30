/**
 * Ready-to-send results. Admin decisions only reach the Driver app as a push,
 * and the restaurant site has none, so the admin gets a WhatsApp chat with the
 * message already written. Nothing is sent until a person presses Send there.
 */
import { reasonIn } from './documentReview';

export type ResultKind =
  | 'restaurant_live' | 'restaurant_rejected' | 'claim_approved' | 'claim_rejected'
  | 'rider_approved' | 'rider_login' | 'rider_needs_info' | 'rider_not_accepted' | 'document_rejected'
  | 'cook_live' | 'cook_sent_back' | 'cook_paused';

export interface ResultMessage {
  kind: ResultKind;
  /** The admin's own words, already shown to the applicant on their page. */
  reason?: string | null;
  /** Document type key, for a rejected document. */
  document?: string;
  subject?: 'driver' | 'restaurant';
  /** Which service of a cook or chef the decision is about. */
  service?: 'meals' | 'chef';
}

const MERCHANT = 'https://merchant.sharmeats.online';
const DRIVER_IPHONE = 'https://apps.apple.com/eg/app/id6777379638';

const DOCUMENTS: Record<string, [string, string]> = {
  commercial_reg: ['commercial registration', 'السجل التجاري'],
  tax_card: ['tax card', 'البطاقة الضريبية'],
  food_license: ['food licence', 'رخصة المنشأة الغذائية'],
  national_id: ['national ID', 'بطاقة الرقم القومي'],
  driving_license: ['driving licence', 'رخصة القيادة'],
  vehicle_reg: ['vehicle registration', 'رخصة المركبة'],
};

const SERVICES: Record<'meals' | 'chef', [string, string]> = {
  meals: ['homemade meals', 'الأكل البيتي'],
  chef: ['private chef', 'الشيف الخاص'],
};

/** Egyptian mobile as WhatsApp digits, or null when the number cannot be one. */
export function whatsAppDigits(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
  const local = /^(?:0020|20|0)?(1[0125]\d{8})$/.exec(digits);
  return local ? '20' + local[1] : null;
}

export function resultText(message: ResultMessage, ar: boolean): string {
  const reason = reasonIn(message.reason, ar);
  const why = reason ? (ar ? ` السبب: ${reason}.` : ` Reason: ${reason}.`) : '';
  const doc = DOCUMENTS[message.document ?? '']?.[ar ? 1 : 0] ?? (ar ? 'المستند' : 'document');
  const service = SERVICES[message.service ?? 'meals'][ar ? 1 : 0];
  const text: Record<ResultKind, [string, string]> = {
    restaurant_live: [
      `Hello, this is Sharm Eats. Your restaurant is approved and now shows as closed. Set your hours, then choose Open for orders when you are ready: ${MERCHANT}`,
      `أهلاً، معاك شرم إيتس. تمت الموافقة على مطعمك وظاهر دلوقتي كمغلق. اضبط المواعيد وبعدها اختار «افتح لاستقبال الطلبات» لما تكون جاهز: ${MERCHANT}`,
    ],
    restaurant_rejected: [
      `Hello, this is Sharm Eats. We could not approve your restaurant yet.${why} You can fix it and send it again here: ${MERCHANT}`,
      `أهلاً، معاك شرم إيتس. لسه ما قدرناش نوافق على مطعمك.${why} تقدر تعدّل وتبعت تاني من هنا: ${MERCHANT}`,
    ],
    claim_approved: [
      `Hello, this is Sharm Eats. Your request to manage your restaurant is approved. Sign in here to continue: ${MERCHANT}`,
      `أهلاً، معاك شرم إيتس. تمت الموافقة على طلبك لإدارة المطعم. سجّل الدخول من هنا للمتابعة: ${MERCHANT}`,
    ],
    claim_rejected: [
      `Hello, this is Sharm Eats. We could not approve your request to manage the restaurant.${why} Reply here if you have a question.`,
      `أهلاً، معاك شرم إيتس. ما قدرناش نوافق على طلبك لإدارة المطعم.${why} لو عندك سؤال رد علينا هنا.`,
    ],
    rider_approved: [
      'Hello, this is Sharm Eats. Your rider account is approved. Open the Sharm Eats Driver app and send yourself a test alert before your first shift. We will agree your first shift with you.',
      'أهلاً، معاك شرم إيتس. تمت الموافقة على حسابك كمندوب. افتح تطبيق Sharm Eats Driver وجرّب تنبيه الاختبار قبل أول وردية. هنتفق معاك على ميعاد أول وردية.',
    ],
    rider_login: [
      `Hello, this is Sharm Eats. Your rider login is ready and we will give it to you privately. On iPhone, install the Driver app here: ${DRIVER_IPHONE} On Android, reply here and we will help you install it. Then sign in and add photos of your national ID, driving licence and vehicle registration.`,
      `أهلاً، معاك شرم إيتس. حساب المندوب جاهز وهنسلمك بيانات الدخول بشكل خاص. لو موبايلك آيفون نزّل تطبيق المندوب من هنا: ${DRIVER_IPHONE} لو أندرويد رد علينا هنا ونساعدك في التثبيت. بعدها سجّل الدخول وارفع صور البطاقة ورخصة القيادة ورخصة المركبة.`,
    ],
    rider_needs_info: [
      'Hello, this is Sharm Eats. Thank you for applying as a rider. To continue, reply here with your vehicle plate number, whether your driving licence and vehicle registration are valid today, and whether your phone is iPhone or Android. Please do not send photos of your documents here.',
      'أهلاً، معاك شرم إيتس. شكراً على تقديمك كمندوب. عشان نكمل، رد علينا هنا برقم لوحة المركبة، وهل رخصة القيادة ورخصة المركبة ساريين النهارده، وموبايلك آيفون ولا أندرويد. من فضلك ما تبعتش صور المستندات هنا.',
    ],
    rider_not_accepted: [
      'Hello, this is Sharm Eats. Thank you for applying as a rider. We cannot accept your application right now. Reply here if you think there is a mistake.',
      'أهلاً، معاك شرم إيتس. شكراً على تقديمك كمندوب. مش هنقدر نقبل طلبك دلوقتي. لو شايف إن فيه خطأ رد علينا هنا.',
    ],
    document_rejected: message.subject === 'driver' ? [
      `Hello, this is Sharm Eats. Please upload a new photo of your ${doc} in the Driver app.${why}`,
      `أهلاً، معاك شرم إيتس. من فضلك ارفع صورة جديدة (${doc}) من تطبيق المندوب.${why}`,
    ] : [
      `Hello, this is Sharm Eats. Please upload your ${doc} again.${why} You can do it here: ${MERCHANT}`,
      `أهلاً، معاك شرم إيتس. من فضلك ارفع ${doc} مرة تانية.${why} من هنا: ${MERCHANT}`,
    ],
    cook_live: [
      `Hello, this is Sharm Eats. Your ${service} service is approved. Open the Sharm Eats app, go to your cook dashboard and add what you offer.`,
      `أهلاً، معاك شرم إيتس. تمت الموافقة على خدمة ${service}. افتح تطبيق شرم إيتس، ادخل على لوحة الطباخ وضيف اللي بتقدمه.`,
    ],
    cook_sent_back: [
      `Hello, this is Sharm Eats. We could not approve your cook or chef application yet.${why} You can correct it and send it again from the cook dashboard in the Sharm Eats app. Please do not send photos of your documents here.`,
      `أهلاً، معاك شرم إيتس. لسه ما قدرناش نوافق على طلبك كطباخ أو شيف.${why} تقدر تعدّله وتبعته تاني من لوحة الطباخ في تطبيق شرم إيتس. من فضلك ما تبعتش صور المستندات هنا.`,
    ],
    cook_paused: [
      `Hello, this is Sharm Eats. Your ${service} service is paused, so customers cannot book it for now.${why} Bookings you already agreed stay in your cook dashboard. Reply here if you have a question.`,
      `أهلاً، معاك شرم إيتس. خدمة ${service} متوقفة مؤقتاً، والعملاء مش هيقدروا يحجزوها دلوقتي.${why} الحجوزات اللي اتفقت عليها موجودة في لوحة الطباخ. لو عندك سؤال رد علينا هنا.`,
    ],
  };
  return text[message.kind][ar ? 1 : 0];
}

/** With no usable mobile, WhatsApp opens its own contact picker instead. */
export function whatsAppLink(phone: string | null | undefined, text: string): string {
  return `https://wa.me/${whatsAppDigits(phone) ?? ''}?text=${encodeURIComponent(text)}`;
}
