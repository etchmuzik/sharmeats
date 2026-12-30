import { useMerchantLanguage } from '../MerchantLanguage';

export function PartnerOverview() {
  const { text } = useMerchantLanguage();
  return (
    <div className="space-y-2 text-sm leading-relaxed text-ink2">
      <p>{text(
        'Have your menu with prices in EGP and your payout details ready. Our team checks each restaurant before it goes live.',
        'جهّز قائمة الطعام بالأسعار بالجنيه المصري وبيانات استلام مستحقاتك. يراجع فريقنا كل مطعم قبل ظهوره للعملاء.',
      )}</p>
      <p>{text(
        'Commission is 15% of food sales on delivered orders. Founding partners pay 12% for the first three months from launch only by prior written agreement. No signup or monthly fees.',
        'العمولة ١٥٪ من قيمة الطعام في الطلبات المُسلّمة. للشركاء المؤسسين فقط، وباتفاق كتابي مسبق، تكون ١٢٪ لأول ثلاثة أشهر من بدء التشغيل. لا رسوم تسجيل أو اشتراك شهري.',
      )}</p>
      <p>{text(
        'Cash collections are reconciled in your Sunday payout. Delivery fees go to drivers. After approval, you choose when to open for orders.',
        'تُسوّى التحصيلات النقدية ضمن دفعة يوم الأحد. رسوم التوصيل للمندوب. بعد الموافقة، تختار بنفسك متى تبدأ استقبال الطلبات.',
      )}</p>
    </div>
  );
}
