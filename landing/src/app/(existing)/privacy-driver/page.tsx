import type { Metadata } from 'next';
import Link from 'next/link';
import DocumentHeader from '../DocumentHeader';

export const metadata: Metadata = {
  alternates: { canonical: '/privacy-driver/' },
  title: 'Driver Privacy Policy — Sharm Eats',
  description:
    'How the Sharm Eats Driver app collects, uses, and protects driver and customer information, including background location for nearby delivery offers, live tracking during a delivery, and proof-of-delivery photos.',
};

// Static "last updated" — bump by hand when the policy materially changes.
const LAST_UPDATED = 'January 1, 2027';

/**
 * Privacy Policy for the Sharm Eats Driver app (eg.sharmeats.driver).
 *
 * Keep the location disclosures aligned with the Driver app and Play listing.
 * Online drivers share their latest position with dispatch. Delivery tracking
 * switches to more frequent updates after pickup. Customer tracking links
 * expose the assigned delivery's position only during its tracking window.
 *
 * 2026-07-30 — two additions, both of which had shipped in the database while
 * this document still described the world before them:
 *
 *  1. FORWARDABLE SHARE LINKS (migration 195). This page said the driver's live
 *     position is shared "with the customer", which was true when it was
 *     written and is now too narrow: the customer can mint a link that shows a
 *     stranger the courier's position, first name, vehicle and rating, with no
 *     account. A driver consenting to be seen by the person they are delivering
 *     to has not thereby consented to a WhatsApp group, so it has to be said.
 *  2. PROOF-OF-DELIVERY PHOTOS (migration 194). The driver app now captures a
 *     handoff photo for dropoffs where nobody is at the door. That is a camera
 *     permission and a stored image — both are Play Data Safety declarable and
 *     neither appeared here.
 */
export default function PrivacyDriverPage() {
  return (
    <main className="public-document">
      <DocumentHeader>
        <h1>Driver Privacy Policy</h1>
        <p>Last updated: {LAST_UPDATED}</p>
      </DocumentHeader>

      <article className="document-copy">
        <div className="document-sections">
          <section>
            <p>
              Sharm Eats (&ldquo;we&rdquo;, &ldquo;us&rdquo;) operates a food and
              shop delivery service in Sharm el-Sheikh, Egypt. This policy covers our online rider application and
              the <strong>Sharm Eats Driver</strong> app, which our delivery
              drivers use to receive jobs, navigate to restaurants and customers,
              and complete deliveries. It explains what the driver app collects,
              why, and the choices you have. It is separate from our{' '}
              <Link
                href="/privacy"
                className="font-medium text-accent hover:underline"
              >
                customer Privacy Policy
              </Link>
              . We do not sell personal information or use it to track you
              across other companies&rsquo; apps or websites.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">
              Information we collect about you (the driver)
            </h2>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              <li>
                <strong>Driver applications.</strong> When you apply on our website, we save your name, mobile number, area, vehicle type, application status and consent. Only our authorized onboarding team can review that information and contact you about your application. Your private status link shows only the status, not your personal details. We do not request identity documents or credentials on this form.
              </li>
              <li>
                <strong>Signing up on our Join page.</strong> We save your name, mobile number, vehicle type, plate number, your statement that you hold a valid licence and registration, and when you agreed. We send a code to your number on WhatsApp to confirm it is yours. This creates your driver login. The same number also opens a customer account. Meta&rsquo;s <strong>WhatsApp</strong> and our message provider <strong>Kapso</strong> carry the code.
              </li>
              <li>
                <strong>Account &amp; profile</strong> — your account identifier,
                sign-in email, name, vehicle details, verification status, online/offline
                availability, and your driver rating, so we can sign you in,
                dispatch nearby orders to you, and show you to customers.
              </li>
              <li>
                <strong>Profile photo.</strong> You can choose a profile photo
                from your photo library. The app uploads it to a public URL so
                customers can recognize you during delivery. Anyone with the
                image link can view it.
              </li>
              <li>
                <strong>Order messages.</strong> We store messages you send in
                the order chat with the order, your account ID and the time sent.
              </li>
              <li>
                <strong>Delivery alerts.</strong> If you allow push notifications,
                we register a device token for this app. We can record which
                notification your app received or you opened, when that happened
                and the account associated with the notification. We use these
                records to check whether delivery offers reach drivers.
              </li>
              <li>
                <strong>Precise location while online.</strong> When you switch
                online and allow background location, the app sends your current
                GPS position to Sharm Eats so dispatch can offer you nearby orders.
                It continues between deliveries and when you use another app or
                lock your phone. Android shows a persistent notification while the
                location service runs. Switching offline stops background updates.
                With location permission, the signed-in home screen can also send
                a single position when you return to the app or switch offline.
              </li>
              <li>
                <strong>Proof-of-delivery photos</strong> — for drop-offs where
                nobody is at the door (&ldquo;leave at door&rdquo; and
                &ldquo;don&rsquo;t ring the bell&rdquo;), the app asks you to
                take a photo of the handoff before you mark the order delivered.
                The camera is used only at that moment, only when you tap to
                take the photo, and never in the background. See
                &ldquo;Proof-of-delivery photos&rdquo; below.
              </li>
              <li>
                <strong>Earnings information</strong> — daily earnings totals and
                cash-on-delivery amounts you collect, so we can show your
                earnings summary and reconcile payouts.
              </li>
              <li>
                <strong>Verification documents</strong> — when you upload them to
                get verified, we collect photos of your identity and eligibility
                documents (such as your national ID, driving licence, and vehicle
                registration). These are stored privately, used only to confirm
                you are eligible to deliver, and are visible only to you and our
                review team — never to customers or other drivers.
              </li>
              <li>
                <strong>Basic identifiers &amp; device data</strong> — an account
                identifier and standard technical data (such as app version and
                IP address from sign-in and connection logs) needed to operate
                the app reliably and prevent abuse.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">
              Live location shared while you deliver
            </h2>
            <p className="mt-3">
              After you mark an order as picked up, the app sends more frequent
              location updates so the customer who placed that order can follow
              the delivery on a map. Tracking continues when you switch apps or
              lock the phone. Customer tracking ends when the delivery is
              completed or cancelled. Dispatch uses the updates between pickup
              and drop-off to measure delivery distance. The distance record
              keeps a running total and one recent GPS point. When the delivery
              ends, we remove that point and retain the distance. If you stay
              online, dispatch continues to receive your location for nearby offers.
              We do not use your location for advertising or cross-app tracking.
            </p>
            <p className="mt-3">
              <strong>The customer can pass that view on.</strong> They can
              create a private web link that lets someone else — a friend, a
              colleague, whoever they send it to — follow the same delivery
              without a Sharm Eats account. While you are on the way, that link
              shows your position on a map, your <strong>first name only</strong>
              , your vehicle type and your rating. It does not show your full
              name, your phone number, your photo, your documents, your earnings,
              or any other delivery you have made.
            </p>
            <p className="mt-3">
              The same limits apply as above, and one more: your position appears
              on a shared link only between pickup and completion. The moment the
              order is delivered or cancelled the map stops updating, and the
              link stops working entirely a short time after that. Your location
              is never shown on such a link when you are offline, between orders,
              or before you have picked an order up.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">
              Proof-of-delivery photos
            </h2>
            <p className="mt-3">
              When a customer asks for the order to be left at the door or for
              the bell not to be rung, the app asks you to photograph the handoff
              before marking the order delivered. This exists to protect you as
              much as the customer: with cash orders and nobody at the door, a
              &ldquo;it never arrived&rdquo; dispute otherwise comes down to one
              person&rsquo;s word against another&rsquo;s.
            </p>
            <p className="mt-3">
              The photo is stored privately and is <strong>not</strong> shown to
              the customer, to other drivers, or to restaurants. Only our
              operations team can open it, and only to investigate a specific
              order. Photos are kept with that order&rsquo;s record for as long
              as it can still be disputed, then deleted. Photograph the parcel
              where you left it — please do not photograph people, and please do
              not keep a copy on your own device.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">
              Customer information the app shows you
            </h2>
            <p className="mt-3">
              To complete an assigned delivery, the app shows you the
              customer&rsquo;s <strong>delivery address</strong> (hotel and room,
              building, apartment, beach location, landmarks, and any handoff
              instructions) and the <strong>order details</strong> (items,
              quantities, and the amount to collect for cash orders). The
              customer&rsquo;s <strong>phone number</strong> is also made
              available to the app so you can contact them about the delivery
              when needed. This information is provided solely so you can
              complete the order assigned to you. Please use it only for that
              purpose, do not share it, and do not keep it after the delivery is
              done.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">How we use it</h2>
            <p className="mt-3">
              To dispatch nearby orders to you, route you to the restaurant and
              customer, share your live position with the customer during a
              delivery, track your earnings and cash collected, and keep the
              service secure and working. We do not use your information for
              advertising or cross-app tracking.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Who we share it with</h2>
            <p className="mt-3">
              Only as needed to run deliveries: your live location, first name,
              vehicle and rating are shared with the <strong>customer</strong>{' '}
              during an active delivery — and, if the customer creates a share
              link, with whoever holds that link — as described above. We use{' '}
              <strong>Supabase</strong> (secure backend and database) as a
              service provider that processes data on our behalf and serves all
              data over encrypted (HTTPS/TLS) connections.
            </p>
            <p className="mt-3">
              <strong>Expo</strong> helps deliver push notifications.{' '}
              <strong>Sentry</strong> processes crash reports, error details,
              app and device information and performance measurements to help us
              diagnose problems. The driver app does
              not handle card payments and contains no payment-card data. We may
              disclose information if required by law. We do not sell your data.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Data retention</h2>
            <p className="mt-3">
              We retain application information while reviewing your application and as needed to resolve related requests or meet applicable legal requirements. You may ask us to access, correct or delete application information using the contact details below. Customer tracking uses live updates. For dispatch, each new fix
              replaces the last recorded position in your driver profile.
              We keep account, earnings, and
              delivery records for as long as your driver account is active and as
              needed for legal, accounting, and dispute-resolution purposes, after
              which they are deleted or anonymized.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Your choices &amp; rights</h2>
            <p className="mt-3">
              When you choose to go online, the app explains how it uses
              background location before requesting permission. You can switch
              offline to stop background updates, or change location access in
              your device settings. Receiving nearby offers and providing live
              delivery tracking require location access. We ask for camera
              permission separately when you take a proof-of-delivery photo.
              You can change notification permissions in your device settings.
            </p>
            <p className="mt-3">
              <strong>Demo shift.</strong> Only a designated review account can
              open the sample shift after sign-in. Its deliveries run on the
              device. They use no GPS, register no push token and involve no
              real customers, dispatch requests or payments.
            </p>
            <p className="mt-3">
              You can request deletion of your driver account and personal data,
              or request access to or correction of your information, by
              contacting us at the address below. We will respond as required by
              applicable law. For legal and tax reasons we retain a record of
              completed deliveries and earnings, but we remove information that
              identifies you so the records can no longer be linked to you.
            </p>
          </section>

          <section lang="ar" dir="rtl">
            <h2 className="text-lg font-semibold text-ink">طلبات الانضمام والخصوصية</h2>
            <p className="mt-3">عند التقديم عبر موقعنا نحفظ اسمك ورقم الموبايل والمنطقة ونوع المركبة وحالة الطلب وموافقتك لمراجعة الطلب والتواصل معك فقط. فريق الانضمام المصرّح له يطّلع على هذه البيانات، ورابط المتابعة الخاص يعرض حالة الطلب فقط. لا نطلب مستندات الهوية أو كلمات المرور في الاستمارة. يمكنك طلب الاطّلاع على بيانات طلبك أو تصحيحها أو حذفها باستخدام بيانات التواصل أدناه. نحتفظ بالبيانات أثناء مراجعة الطلب وبما يلزم لحل الطلبات المرتبطة به أو الوفاء بالمتطلبات القانونية.</p>
            <p className="mt-3">عند التسجيل من صفحة الانضمام نحفظ اسمك ورقم الموبايل ونوع المركبة ورقم اللوحة وإقرارك بأن رخصة القيادة ورخصة المركبة ساريتان ووقت موافقتك. نرسل رمزًا إلى رقمك عبر واتساب للتأكد من أنه رقمك، ثم ننشئ حساب المندوب الخاص بك. ويفتح الرقم نفسه حساب عميل أيضًا. ينقل الرمز واتساب من <bdi>Meta</bdi> ومزوّد الرسائل <bdi>Kapso</bdi>.</p>
            <h2 className="text-lg font-semibold text-ink">متى يستخدم التطبيق موقعك؟</h2>
            <p className="mt-3">
              عندما تختار الاتصال لاستقبال الطلبات وتسمح باستخدام الموقع في الخلفية،
              يرسل التطبيق موقعك الدقيق إلى فريق التوصيل في شرم إيتس لعرض الطلبات القريبة منك.
              يستمر تحديث موقعك بين الطلبات، وعند استخدام تطبيق آخر أو قفل الهاتف.
              على أندرويد يظهر إشعار مستمر أثناء تشغيل خدمة الموقع.
              عند إيقاف استقبال الطلبات تتوقف التحديثات في الخلفية. إذا منحت إذن الموقع،
              يمكن للشاشة الرئيسية إرسال موقعك مرة واحدة عند العودة إلى التطبيق أو إيقاف استقبال الطلبات.
            </p>
            <p className="mt-3">
              بعد استلام الطلب من المطعم، تتكرر تحديثات الموقع ليتمكن العميل من تتبع التوصيل.
              ويمكن لمن يرسل إليه العميل رابط التتبع متابعة الطلب أيضًا. ينتهي التتبع عند إتمام الطلب أو إلغائه.
              يستخدم فريق التوصيل تحديثات الموقع من الاستلام حتى التسليم لحساب المسافة المقطوعة.
              يحتفظ سجل المسافة بالمجموع وآخر نقطة موقع فقط. عند انتهاء التوصيل، نحذف تلك النقطة ونحتفظ بالمسافة.
              يمكنك تعديل أذونات الموقع والإشعارات من إعدادات الهاتف.
            </p>
            <p className="mt-3">
              <strong>الوردية التجريبية.</strong> تتاح فقط بعد تسجيل الدخول بحساب مخصّص للمراجعة.
              تعمل الطلبات التجريبية على جهازك دون استخدام موقعك أو تسجيل جهازك لتلقّي الإشعارات.
              لا تشمل هذه الوردية عملاء حقيقيين أو تكليفات توصيل فعلية أو مدفوعات.
            </p>
            <p className="mt-3">
              <strong>الإشعارات وتشخيص الأعطال.</strong> إذا سمحت بالإشعارات، نسجّل معرّفًا لجهازك خاصًا بالتطبيق،
              ونستخدم <bdi>Expo</bdi> لإرسال التنبيهات. قد نسجّل معرّف الإشعار والحساب ووقت استلام الإشعار أو فتحه
              للتحقّق من وصول عروض التوصيل. تعالج خدمة <bdi>Sentry</bdi> تقارير الأعطال وتفاصيل الأخطاء
              ومعلومات التطبيق والجهاز وقياسات الأداء لمساعدتنا في تشخيص المشكلات.
            </p>
            <p className="mt-3">
              <strong>الصورة الشخصية ورسائل الطلب.</strong> إذا اخترت صورة شخصية من مكتبة الصور، نرفعها إلى
              رابط عام ليتمكّن العملاء من التعرّف عليك أثناء التوصيل. يمكن لأي شخص لديه الرابط مشاهدة الصورة.
              نحفظ رسائلك في محادثة الطلب مع معرّف الطلب ومعرّف حسابك ووقت الإرسال.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Children</h2>
            <p className="mt-3">
              The Sharm Eats Driver app is intended for adult delivery drivers and
              is not directed at children under 13. We do not knowingly collect
              personal information from children.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Contact us</h2>
            <p className="mt-3">
              Questions about this policy or your data? Email{' '}
              <a
                href="mailto:privacy@sharmeats.online"
                className="font-medium text-accent hover:underline"
              >
                privacy@sharmeats.online
              </a>
              . See also our{' '}
              <Link href="/terms" className="font-medium text-accent hover:underline">
                Terms of Service
              </Link>
              .
            </p>
          </section>
        </div>
      </article>
    </main>
  );
}
