import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  alternates: { canonical: 'https://sharmeats.online/privacy/' },
  title: 'Privacy Policy — Sharm Eats',
  description:
    'How Sharm Eats collects, uses, and protects your information when you order food delivery in Sharm el-Sheikh.',
};

// Static "last updated" — bump by hand when the policy materially changes.
const LAST_UPDATED = 'December 13, 2026';

/**
 * Privacy Policy for the Sharm Eats apps + site.
 *
 * The app uses optional foreground location for suggestions and delivery pins.
 * Keep the location, notification and analytics disclosures in sync with
 * the App Store Connect data-collection questionnaire.
 *
 * 2026-07-30 — two corrections, both of which had made this document WRONG
 * about live behaviour, which for a privacy policy is the failure that matters:
 *
 *  1. PAYMOB IS NOT A PROCESSOR TODAY. Card checkout is dark in production
 *     (`EXPO_PUBLIC_PAYMENTS_CARD_ENABLED=false`, apps/customer/eas.json), so
 *     no card is ever entered and no data reaches Paymob — yet this page named
 *     it as a live sub-processor and told users their card went to a third
 *     party. Naming a processor that receives nothing is not a harmless
 *     over-disclosure: it is an untrue statement about where data goes. When
 *     card is switched on, restore the Paymob paragraphs AND this comment.
 *  2. SHARE LINKS WERE UNDISCLOSED. Migration 195 lets a customer mint an
 *     unguessable link that shows a stranger the courier's live position, name,
 *     vehicle and rating. Whatever the customer chooses to do with that link,
 *     the policy has to say the capability exists before they use it.
 */
export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-bg">
      <header className="border-b border-black/5">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-6 py-5">
          <Link href="/" className="text-lg font-semibold tracking-tight text-ink">
            sharmeats
          </Link>
          <Link href="/" className="text-sm text-ink/60 hover:text-ink">
            ← Home
          </Link>
        </div>
      </header>

      <article className="mx-auto max-w-3xl px-6 py-12">
        <h1 className="text-3xl font-bold tracking-tight text-ink">Privacy Policy</h1>
        <p className="mt-2 text-sm text-ink/50">Last updated: {LAST_UPDATED}</p>

        <div className="mt-8 space-y-8 text-[15px] leading-relaxed text-ink/80">
          <section>
            <p>
              Sharm Eats (&ldquo;we&rdquo;, &ldquo;us&rdquo;) operates a food and
              shop delivery service in Sharm el-Sheikh, Egypt, through our mobile
              app and website. This policy explains what we collect, why, and your
              choices. We do not sell your personal information, and we do not use it
              to track you across other companies&rsquo; apps or websites.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Information we collect</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              <li>
                <strong>Contact details</strong> — your name and phone number, so
                the restaurant and driver can reach you about your order.
              </li>
              <li>
                <strong>Delivery address</strong> — the hotel and room, apartment,
                or beach location you choose, including any map pin you confirm
                so the driver can find you.
              </li>
              <li>
                <strong>Optional device location</strong> — we ask for permission
                when you tap <strong>Use my current location</strong>. With permission,
                the app can check your location once when you open Home without
                a selected address or when you set a delivery address. You can
                move or remove the suggested pin. We save it with your address
                only when you confirm. We never collect your location in the background.
              </li>
              <li>
                <strong>Order information</strong> — the items you order, notes to
                the kitchen, messages you send in the order chat and your order history.
              </li>
              <li>
                <strong>Optional allergies.</strong> If you save allergies in your
                profile, we use them to flag possible conflicts and preselect your
                choices when you add a dish. The kitchen receives the allergy
                information you include with your order. You can change or clear
                your saved choices in <strong>Profile → Allergies</strong>.
              </li>
              <li>
                <strong>Payment information</strong> — Sharm Eats is{' '}
                <strong>cash on delivery</strong>. You pay the driver when your
                order arrives, so we never ask for and never hold card details.
                We record the amount due and whether it was collected, so the
                order can be reconciled. If we add card payment later, it will be
                handled by a licensed payment provider on their own checkout and
                this policy will be updated before that happens.
              </li>
              <li>
                <strong>Basic identifiers &amp; device data</strong> — an account
                identifier and standard technical data needed to operate the app
                reliably and prevent abuse.
              </li>
              <li>
                <strong>Notifications.</strong> If you allow push notifications,
                we register a device token for this app. We can record which
                notification your app received or you opened, when that happened
                and the account associated with the notification.
              </li>
              <li>
                <strong>App usage and diagnostics.</strong> We record actions
                such as viewing a restaurant, adding items to your basket and
                placing an order. We also collect crash reports, error details,
                app and device information and performance measurements.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">How we use it</h2>
            <p className="mt-3">
              We use your information to process and deliver orders, provide
              support, send order updates and keep the service secure. Your
              location helps us suggest nearby restaurants, hotels in your area
              and saved addresses, and place a delivery pin. We use app activity
              and notification records to understand how people use Sharm Eats
              and to check whether alerts reach them.
            </p>
            <p className="mt-3">
              You can turn offers and news on or off under <strong>Promotions</strong>{' '}
              in your notification settings. Turning off routine updates still
              allows important alerts, such as a request for a reply about an
              order. Your device settings control whether the app can send push
              notifications.
            </p>
            <p className="mt-3">
              Restaurants can pay for a spot marked <strong>Sponsored</strong> on
              Home or Browse. We count how often each placement is viewed or
              tapped. The totals do not identify individual customers. We
              don&rsquo;t use your location, contact details or order history
              to choose sponsors or track you across apps.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Who we share it with</h2>
            <p className="mt-3">
              The restaurant or shop and the delivery driver receive the details
              needed to prepare and deliver your order. <strong>Supabase</strong>
              {' '}hosts our backend and database. When a map loads, the map
              provider may receive requests for the area shown. On mobile,
              your device&rsquo;s location service may process your coordinates
              to suggest a street name. <strong>Expo</strong> helps deliver push
              notifications.
            </p>
            <p className="mt-3">
              <strong>PostHog</strong> processes app usage events, including
              notification opens. <strong>Sentry</strong> processes crash reports,
              errors and performance data to help us diagnose problems. When
              you sign in with a verified phone number, the app sends your
              account ID to both services to associate these records with your
              account. We may disclose information if required by law. We do not
              sell your data.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">
              Sharing your delivery with someone else
            </h2>
            <p className="mt-3">
              If you tap <strong>Share</strong> on an order, we create a private
              web link that lets whoever you send it to follow that delivery
              without an account. Anyone holding the link can see it — so treat
              it like a key and send it only to people you mean to.
            </p>
            <p className="mt-3">
              The link shows the order&rsquo;s status, the estimated arrival
              time, and — while the courier is on the way — their live position
              on a map together with their first name, vehicle and rating. It
              deliberately does <em>not</em> show your delivery address, your
              hotel or room number, your name, your phone number, what you
              ordered, or what you paid.
            </p>
            <p className="mt-3">
              You can stop sharing at any time from the order screen, which kills
              that link immediately and permanently — sharing again mints a new
              one rather than reviving it. Links also expire on their own: the
              courier&rsquo;s position disappears the moment the order is
              delivered or cancelled, and the link stops answering altogether
              about two hours later.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Data retention</h2>
            <p className="mt-3">
              We keep order and account information for as long as your account is
              active and as needed for legal, accounting, and dispute-resolution
              purposes, after which it is deleted or anonymized.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Your choices &amp; rights</h2>
            <p className="mt-3">
              You can use the app as a guest without creating an account. You may
              decline the location permission and still enter an address manually.
            </p>
            <p className="mt-3">
              You can delete your account at any time directly in the app:
              open <strong>Profile → Delete account</strong> and confirm. This
              permanently removes your profile, saved addresses, payment methods,
              favourites, and notification settings, and signs you out. For legal
              and tax reasons we retain a record of completed orders, but we remove
              your name, phone, address, and location from them so they can no
              longer be linked to you.
            </p>
            <p className="mt-3">
              You can also request access to or correction of your personal
              information by contacting us at the address below; we will respond as
              required by applicable law.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-ink">Children</h2>
            <p className="mt-3">
              Sharm Eats is intended for general audiences and is not directed at
              children under 13. We do not knowingly collect personal information
              from children.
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
