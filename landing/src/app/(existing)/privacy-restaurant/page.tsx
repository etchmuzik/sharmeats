import type { Metadata } from 'next';
import Link from 'next/link';
import DocumentHeader from '../DocumentHeader';

export const metadata: Metadata = {
  alternates: { canonical: '/privacy-restaurant/' },
  title: 'Restaurant Privacy Policy — Sharm Eats',
  description:
    'How the Sharm Eats Restaurant app collects, uses, and protects restaurant staff information and the customer order details shown to your kitchen.',
};

// Static "last updated" — bump by hand when the policy materially changes.
const LAST_UPDATED = 'January 1, 2027';

/**
 * Privacy Policy for the Sharm Eats Restaurant app (eg.sharmeats.restaurant).
 *
 * Keep the staff, order contact, image upload, notification and diagnostic
 * disclosures aligned with the app and the store questionnaires.
 */
export default function PrivacyRestaurantPage() {
  return (
    <main className="public-document">
      <DocumentHeader>
        <h1>Restaurant Privacy Policy</h1>
        <p>Last updated: {LAST_UPDATED}</p>
      </DocumentHeader>

      <article className="document-copy">
        <div className="document-sections">
          <section>
            <p>
              Sharm Eats (&ldquo;we&rdquo;, &ldquo;us&rdquo;) operates a food and
              shop delivery service in Sharm el-Sheikh, Egypt. This policy covers
              the <strong>Sharm Eats Restaurant</strong> app, which partner
              restaurants use to receive incoming orders, accept or reject them,
              and update kitchen progress until an order is ready for pickup. It
              explains what the restaurant app collects, why, and the choices you
              have. It is separate from our{' '}
              <Link href="/privacy" className="font-medium text-accent hover:underline">
                customer Privacy Policy
              </Link>{' '}
              and our{' '}
              <Link href="/privacy-driver" className="font-medium text-accent hover:underline">
                driver Privacy Policy
              </Link>
              .
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">What we collect from you</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              <li>
                <strong>Staff account details.</strong> Your work email address
                and a password (stored as a secure hash by our infrastructure
                provider), your staff role, and the restaurant your account is
                linked to. Our team can create the account, or you can create it
                yourself on our Join page.
              </li>
              <li>
                <strong>Sign-up on our Join page.</strong> We save your name,
                the restaurant or shop name, mobile number, area, address and
                when you agreed. We send a code to your number on WhatsApp to
                confirm it is yours. This creates your dashboard login and a
                hidden listing. The same number also opens a customer account.
              </li>
              <li>
                <strong>Call requests from our Join page.</strong> If you ask us to
                call you, we save your name, what you do, mobile number, area
                and the time you asked. We use them to talk to you about working
                together. A call request does not create an account.
              </li>
              <li>
                <strong>Kitchen alerts.</strong> If you allow notifications,
                we register a device token for this app to send order alerts.
                We can record which notification your app received or you opened,
                when that happened and the account associated with it. This helps us
                check whether alerts reach the kitchen.
              </li>
              <li>
                <strong>Order actions.</strong> When you accept, reject, or
                advance an order (preparing, ready), that action is recorded
                against your staff account in the order&rsquo;s audit history so
                order handling stays accountable. We store messages you send in
                the order chat with the order, your staff account ID and the time sent.
              </li>
              <li>
                <strong>Restaurant logo.</strong> You can choose a logo from
                your photo library. We upload it to a public URL for the
                restaurant listing. Anyone with the image link can view it.
              </li>
              <li>
                <strong>Verification documents.</strong> When you upload them to
                get your restaurant verified, we collect the photos of business
                documents (such as commercial registration, tax card, and food
                licence) that you select from your photo library. These are
                stored privately, used only to confirm your
                restaurant is eligible to sell on the platform, and are visible
                only to your staff and our review team.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">
              Customer information the app shows you
            </h2>
            <p className="mt-3">
              To prepare an order, the app displays the order&rsquo;s items,
              quantities, kitchen notes and allergy notes, the order total and
              payment method, and a delivery address summary (for example a hotel
              name and room number). This information belongs to the customer and
              is shown to your restaurant solely so the order can be fulfilled.
              It must not be copied, retained outside the app, or used for any
              other purpose. When a customer phone number is available, the
              app can pass it to your phone&rsquo;s dialler so you can call
              about that order. You can also use the order chat.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">What we do not collect</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              <li>The app does not request the location of your device.</li>
              <li>The app does not use advertising identifiers or display ads.</li>
              <li>The app does not collect payment-card details.</li>
              <li>The app does not read your contacts or record audio.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">How we use this information</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              <li>Deliver incoming orders to your queue in real time and notify you of new ones.</li>
              <li>Record who accepted, rejected, or progressed each order (audit and dispute handling).</li>
              <li>Keep customers informed — your status updates (accepted, preparing, ready) drive the customer&rsquo;s live order tracking.</li>
              <li>Operate, secure, and improve the Sharm Eats platform.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Sharing and processors</h2>
            <p className="mt-3">
              We do not sell personal information. Data is processed by{' '}
              <strong>Supabase</strong> (our database and authentication
              provider) and <strong>Expo</strong> (push notification delivery).
              Meta&rsquo;s <strong>WhatsApp</strong> and our message provider{' '}
              <strong>Kapso</strong> carry the sign-up code.{' '}
              <strong>Sentry</strong> processes crash reports, error details,
              app and device information and performance measurements to help
              us diagnose problems. Your order-handling actions are
              visible to Sharm Eats operations staff and, as status updates, to
              the customer who placed the order.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Security and retention</h2>
            <p className="mt-3">
              All traffic between the app and our servers is encrypted in transit
              (HTTPS/TLS), and database access is restricted with row-level
              security so your account can only see your own restaurant&rsquo;s
              orders. Staff accounts and order history are retained for as long
              as the restaurant partnership is active and as needed for
              bookkeeping and dispute resolution.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Your choices</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              <li>
                <strong>Notifications</strong> can be disabled in your device
                settings at any time (you&rsquo;ll then need to check the app for
                new orders manually).
              </li>
              <li>
                <strong>Account removal.</strong> To deactivate a staff account
                or request deletion of personal information, email{' '}
                <a
                  href="mailto:support@sharmeats.online"
                  className="font-medium text-accent hover:underline"
                >
                  support@sharmeats.online
                </a>{' '}
                from the account&rsquo;s email address. We may retain records we
                are legally required to keep.
              </li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold text-ink">Changes and contact</h2>
            <p className="mt-3">
              We will update this page when the policy changes and bump the date
              above. Questions? Contact{' '}
              <a
                href="mailto:privacy@sharmeats.online"
                className="font-medium text-accent hover:underline"
              >
                privacy@sharmeats.online
              </a>
              . Sharm Eats, Sharm el-Sheikh, South Sinai, Egypt.
            </p>
          </section>
        </div>
      </article>
    </main>
  );
}
