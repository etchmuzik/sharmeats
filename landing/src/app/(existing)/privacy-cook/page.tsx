import type { Metadata } from 'next';
import Link from 'next/link';
import DocumentHeader from '../DocumentHeader';

export const metadata: Metadata = {
  alternates: { canonical: '/privacy-cook/' },
  title: 'Home Cook and Chef Privacy Notice | Sharm Eats',
  description: 'What Sharm Eats saves when you apply as a home cook or private chef, who sees it, and how to have it removed. In Arabic and English.',
};

// Both languages say the same. Change them together, with the date.
const LAST_UPDATED = { en: 'January 1, 2027', ar: '١ يناير ٢٠٢٧' };
const MAIL = 'privacy@sharmeats.online';
type Part = { title: string; points: string[] };

const EN: Part[] = [
  { title: 'What we save when you apply', points: [
    'The name customers will see, your area, what you write about your cooking, and whether you cook at home, at the customer’s place, or both.',
    'Your mobile number. We send a code to it on WhatsApp to confirm it is yours. The same number also opens your Sharm Eats customer account.',
    'Whether your application is waiting, approved or refused.',
    'If you ask us to call you instead, we save only your name, number, area, what you do and when you asked.',
  ] },
  { title: 'Your papers', points: [
    'You don’t upload papers when you apply. Before your first job, you show our team your ID and a health certificate.',
    'After that we save the date your certificate ends, who on our team checked it, and when. The application has no place to store photos of your papers or your ID number.',
  ] },
  { title: 'When you start working', points: [
    'We save the meals you offer, their prices and allergens, your working hours, and your bookings.',
    'For a booking, you see the customer’s phone number, place, and notes. Use them only for that booking, and don’t share them or keep them afterwards.',
  ] },
  { title: 'Who sees your details', points: [
    'Customers see your name, area, description, meals and the times you can work, once you are approved. They don’t see your papers.',
    'Our team sees your application and your number, so we can contact you about it.',
    'Supabase keeps the data for us. Meta’s WhatsApp and our message provider Kapso carry the code. Expo delivers app notifications, and Sentry receives error reports. We don’t sell your details.',
  ] },
  { title: 'How long we keep it, and your choices', points: [
    'We keep your application while we review it and while you work with us. We keep booking records as long as we need them for accounts, disputes or the law.',
    `You can ask to see, correct or remove your details at ${MAIL}. We may have to keep some records by law.`,
  ] },
];

const AR: Part[] = [
  { title: 'بنحفظ إيه لما تقدّم', points: [
    'الاسم اللي العملاء هيشوفوه، ومنطقتك، واللي كتبته عن أكلك، وهل بتطبخ في بيتك أو عند العميل أو الاتنين.',
    'رقم موبايلك. بنبعتلك عليه كود على واتساب عشان نتأكد إنه رقمك. نفس الرقم بيفتح كمان حساب العميل بتاعك في شرم إيتس.',
    'حالة طلبك: مستني، أو اتوافق عليه، أو اترفض.',
    'لو طلبت نكلمك بدل ما تقدّم، بنحفظ اسمك ورقمك ومنطقتك وشغلك ووقت طلبك بس.',
  ] },
  { title: 'أوراقك', points: [
    'مش بترفع أوراق وإنت بتقدّم. قبل أول شغل، بتوري فريقنا البطاقة والشهادة الصحية.',
    'بعدها بنحفظ تاريخ انتهاء الشهادة، ومين من فريقنا راجعها، وإمتى. الطلب مفيهوش مكان لحفظ صور أوراقك أو رقم بطاقتك.',
  ] },
  { title: 'لما تبدأ شغل', points: [
    'بنحفظ الأكلات اللي بتقدمها وأسعارها ومسببات الحساسية فيها، ومواعيد شغلك، وحجوزاتك.',
    'في كل حجز بتشوف رقم العميل ومكانه وملاحظاته. استخدمهم للحجز ده بس، وما تشاركهمش وما تحتفظش بيهم بعده.',
  ] },
  { title: 'مين بيشوف بياناتك', points: [
    'العملاء بيشوفوا اسمك ومنطقتك والوصف وأكلاتك والمواعيد اللي تقدر تشتغل فيها، بعد الموافقة عليك. مش بيشوفوا أوراقك.',
    'فريقنا بيشوف طلبك ورقمك عشان يتواصل معاك بخصوصه.',
    'شركة Supabase بتحفظ البيانات لينا. واتساب من Meta وشركة الرسايل Kapso بيوصلوا الكود. Expo بتوصل إشعارات التطبيق، وSentry بتستلم تقارير الأعطال. مش بنبيع بياناتك.',
  ] },
  { title: 'بنحتفظ بيها قد إيه، واختياراتك', points: [
    'بنحتفظ بطلبك وإحنا بنراجعه وطول ما إنت شغّال معانا. وبنحتفظ بسجلات الحجوزات طول ما محتاجينها للحسابات أو الخلافات أو القانون.',
    `تقدر تطلب تشوف بياناتك أو تصححها أو تمسحها على ${MAIL}. ممكن القانون يلزمنا نحتفظ ببعض السجلات.`,
  ] },
];

/** What the sign-up, the kitchen tables and the app really hold (migrations 224, 303, 307 and 325). */
export default function PrivacyCookPage() {
  const notice = (lang: 'ar' | 'en', parts: Part[], lead: string) => <div id={lang} lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    <section lang={lang}><p>{lead}</p></section>
    {parts.map(part => <section key={part.title} lang={lang}><h2>{part.title}</h2>
      <ul className="mt-3 list-disc space-y-2 ps-5">{part.points.map(point => <li key={point}>{point}</li>)}</ul></section>)}
  </div>;
  return (
    <main className="public-document">
      <DocumentHeader>
        <h1>Privacy for home cooks and chefs</h1>
        <p>Last updated: {LAST_UPDATED.en}</p>
        <p><a href="#ar" lang="ar">اقرأها بالعربي</a> · <a href="#en">Read it in English</a></p>
      </DocumentHeader>
      <article className="document-copy"><div className="document-sections">
        {notice('ar', AR, `الصفحة دي لأي حد بيقدّم طباخ أكل بيتي أو شيف خاص في شرم إيتس. آخر تحديث: ${LAST_UPDATED.ar}.`)}
        {notice('en', EN, 'This page is for anyone who applies to Sharm Eats as a home cook or private chef.')}
        <section><p>As a customer, our <Link href="/privacy">customer privacy policy</Link> also covers you.{' '}
          <span lang="ar" dir="rtl">وكعميل، بتنطبق عليك كمان سياسة خصوصية العملاء.</span></p></section>
      </div></article>
    </main>
  );
}
