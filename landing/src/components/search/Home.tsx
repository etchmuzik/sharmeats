import Link from 'next/link';
import Image from 'next/image';
import { dictionaries, locales, localeLabels, type Locale } from '@/i18n/dictionaries';
import { localized } from './routes';
import { homeCopy } from './homeCopy';
import HomeGallery from './HomeGallery';
import HomePlatformLink from './HomePlatformLink';
import { copy } from './guideData';
import { androidRelease } from '@/data/androidRelease';
import HomeCoverage from './HomeCoverage';
import './home-fonts.css';
import './home.css';

const coastalEditorial = {
  en: ['After the', 'beach.', 'Explore Naama Bay kitchens'],
  ar: ['أكلة بعد', 'البحر', 'شوف مطابخ خليج نعمة'],
  it: ['Dopo la', 'spiaggia.', 'Scopri le cucine di Naama Bay'],
  de: ['Nach dem', 'Strand.', 'Küchen in Naama Bay entdecken'],
  ru: ['После', 'пляжа.', 'Посмотреть рестораны Наама-Бей'],
};
const dishImages = ['snapper', 'koshary', 'smash'] as const;
const legalPaths = ['/terms/', '/privacy/', '/partner-terms/', '/privacy-driver/', '/privacy-restaurant/', '/delete-account/'];
const legalLabels = {
  en: ['Terms', 'Privacy', 'Partner terms', 'Driver privacy', 'Restaurant privacy', 'Delete account'],
  ar: ['الشروط', 'الخصوصية', 'شروط الشركاء', 'خصوصية المندوب', 'خصوصية المطعم', 'حذف الحساب'],
  ru: ['Условия', 'Конфиденциальность', 'Условия партнёров', 'Данные курьеров', 'Данные ресторанов', 'Удалить аккаунт'],
  it: ['Termini', 'Privacy', 'Termini per i partner', 'Privacy rider', 'Privacy ristoranti', 'Elimina account'],
  de: ['Nutzungsbedingungen', 'Datenschutz', 'Partnerbedingungen', 'Datenschutz für Fahrer', 'Datenschutz für Restaurants', 'Konto löschen'],
};
const languagesLabel = {en:'Language',ar:'اللغة',ru:'Язык',it:'Lingua',de:'Sprache'};
const paymentCopy = {
  en:'Cash in Egyptian pounds is an option. Check your available payment methods before confirming the order.',
  ar:'تقدر تدفع كاش بالجنيه المصري. راجع طرق الدفع المتاحة قبل ما تأكد الطلب.',
  ru:'Можно оплатить наличными в египетских фунтах. Проверьте доступные способы оплаты перед подтверждением заказа.',
  it:'Puoi pagare in contanti in lire egiziane. Verifica i metodi disponibili prima di confermare l’ordine.',
  de:'Du kannst bar in ägyptischen Pfund bezahlen. Prüfe die verfügbaren Zahlungsarten vor der Bestätigung.',
};

const whatsappNumber = '201116331112';
const whatsappCopy = {
  en: {
    order: { label: 'Order help on WhatsApp', text: 'Hi Sharm Eats, I need help with an order.' },
    rider: { text: 'Hi Sharm Eats, I’d like to apply as a rider.' },
    signin: { label: 'Sign-in help on WhatsApp', text: 'Hi Sharm Eats, I need help signing in.' },
  },
  ar: {
    order: { label: 'مساعدة في الطلب على واتساب', text: 'أهلاً شرم إيتس، محتاج مساعدة في طلب.' },
    rider: { text: 'أهلاً شرم إيتس، عايز أقدّم كمندوب توصيل.' },
    signin: { label: 'مساعدة في تسجيل الدخول على واتساب', text: 'أهلاً شرم إيتس، محتاج مساعدة في تسجيل الدخول.' },
  },
  ru: {
    order: { label: 'Помощь с заказом в WhatsApp', text: 'Здравствуйте! Нужна помощь с заказом в Sharm Eats.' },
    rider: { text: 'Здравствуйте! Хочу подать заявку на работу курьером в Sharm Eats.' },
    signin: { label: 'Помощь со входом в Sharm Eats через WhatsApp', text: 'Здравствуйте! Нужна помощь со входом в Sharm Eats.' },
  },
  it: {
    order: { label: 'Aiuto con un ordine su WhatsApp', text: 'Ciao Sharm Eats, mi serve aiuto con un ordine.' },
    rider: { text: 'Ciao Sharm Eats, vorrei candidarmi come rider.' },
    signin: { label: 'Aiuto con l’accesso su WhatsApp', text: 'Ciao Sharm Eats, mi serve aiuto per accedere.' },
  },
  de: {
    order: { label: 'Hilfe zur Bestellung per WhatsApp', text: 'Hallo Sharm Eats, ich brauche Hilfe bei einer Bestellung.' },
    rider: { text: 'Hallo Sharm Eats, ich möchte mich als Fahrer bewerben.' },
    signin: { label: 'Hilfe beim Einloggen per WhatsApp', text: 'Hallo Sharm Eats, ich brauche Hilfe beim Einloggen.' },
  },
} satisfies Record<Locale, {
  order: { label: string; text: string };
  rider: { text: string };
  signin: { label: string; text: string };
}>;

function whatsappLink(message: string) {
  return 'https://wa.me/' + whatsappNumber + '?text=' + encodeURIComponent(message);
}

function Brand({ lang }: { lang: Locale }) {
  return <a href={localized(lang)} className="home-brand" aria-label="Sharm Eats" dir="ltr">sharm<span>eats</span></a>;
}

function LanguageLinks({ lang }: { lang: Locale }) {
  return <div className="home-lang-links">{locales.map(value =>
    <a key={value} lang={value} hrefLang={value} href={localized(value)} aria-current={value === lang ? 'page' : undefined}>
      {localeLabels[value]}
    </a>)}</div>;
}

export default function Home({ lang }: { lang: Locale }) {
  const installUrl = '/go/ios/?lang=' + lang + '&from=home';
  const t = dictionaries[lang];
  const c = homeCopy[lang];
  const wa = whatsappCopy[lang];
  const path = (url: string) => localized(lang, url);
  const androidHref = path('/order/') + '#android';
  const order = copy[lang].order;
  const faqs = [
    [t.faq_q1, c.app], [t.faq_q2, paymentCopy[lang]], [t.faq_q3, t.faq_a3],
    [t.faq_q4, t.faq_a4], [t.faq_q5, t.faq_a5], [t.faq_q6, t.faq_a6],
  ];
  return <div className="sharm-home" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    <a className="home-skip" href="#kitchens">{c.skip}</a>
    <header className="home-header">
      <div className="home-wrap">
        <Brand lang={lang}/>
        <nav className="home-nav" aria-label="Sharm Eats">
          <a href={path('/restaurants/')}>{copy[lang].nav.menus}</a>
          <a href={path('/hotel-delivery/')}>{copy[lang].nav.hotels}</a>
          <a href="#partners">{t.nav_partner}</a>
        </nav>
        <div className="home-nav-tools">
          <details className="home-languages">
            <summary aria-label={languagesLabel[lang]}>{lang.toUpperCase()} <span aria-hidden="true">⌄</span></summary>
            <LanguageLinks lang={lang}/>
          </details>
          <HomePlatformLink iphoneHref={installUrl} iphoneLabel={t.nav_cta}
            androidHref={androidHref} androidLabel={androidRelease ? t.nav_cta : order.androidNav}/>
        </div>
      </div>
    </header>
    <main>
      <section className="home-scene" aria-labelledby="home-title">
        <div className="home-wrap home-stage">
          <div className="home-hero-content">
            <h1 id="home-title">
              {c.title}{' '}
              <strong>{c.city}
                <svg aria-hidden="true" viewBox="0 0 410 32" preserveAspectRatio="none">
                  <path pathLength="1" d="M5 24Q149 -6 404 12Q264 10 97 28"/>
                </svg>
              </strong>
            </h1>
            <p>{c.intro}</p>
            <HomePlatformLink badge={lang} iphoneHref={installUrl} iphoneLabel={c.apple}
              androidHref={androidRelease ? androidHref : path('/restaurants/')}
              androidLabel={androidRelease ? order.android.app : c.menus} offerAndroid={!!androidRelease}/>
            <div className="home-actions">
              <a href={path('/order/')} className="home-link">{c.order}<b aria-hidden="true">↗</b></a>
              <a href="#coverage" className="home-link">{c.zones}<b aria-hidden="true">↓</b></a>
            </div>
          </div>
          <HomeGallery lang={lang}/>
        </div>
      </section>

      <section className="home-band home-kitchens" id="kitchens" aria-labelledby="kitchens-title">
        <svg className="home-swell" aria-hidden="true" viewBox="0 0 1440 72" preserveAspectRatio="none">
          <path d="M0 36 Q180 -20 360 36 T720 36 T1080 36 T1440 36 V72 H0Z"/>
        </svg>
        <div className="home-wrap">
          <h2 id="kitchens-title">{c.kitchens}</h2>
          <div className="home-plates">
            {dishImages.map((file,i) => <figure key={file} className={'home-plate dish-' + file}>
              <Image unoptimized src={'/home-media/coast-' + file + '.webp'} alt="" loading="lazy" decoding="async" width="850" height="850"/>
              <figcaption>{c.dishes[i]}</figcaption>
            </figure>)}
          </div>
          <a href={path('/restaurants/')} className="home-btn">{c.menus}<b aria-hidden="true">↗</b></a>
        </div>
      </section>

      <a className="home-beach" href={path('/restaurants/') + '#naama-bay'}>
        <Image unoptimized alt="" src="/home-media/after-the-beach.webp" width="1000" height="660" loading="lazy" decoding="async"/>
        <div className="home-wrap">
          <span className="home-beach-type"><span>{coastalEditorial[lang][0]}</span><em>{coastalEditorial[lang][1]}</em></span>
          <span className="home-beach-link">{coastalEditorial[lang][2]} <b aria-hidden="true">↗</b></span>
        </div>
      </a>

      <HomeCoverage lang={lang}/>

      <section className="home-band home-partners" id="partners" aria-labelledby="partners-title">
        <div className="home-wrap">
          <div className="home-partner-layout">
            <div className="home-rider">
              <Image unoptimized alt="" src="/home-media/coast-rider.webp" loading="lazy" decoding="async" width="850" height="850"/>
            </div>
            <div><h2 id="partners-title">{c.partners}</h2>
              <section className="home-application" id="restaurants">
                <h3>{t.partner_k}</h3>
                <p>{t.partner_b}</p>
                <div className="home-partner-links">
                  <a href={'https://merchant.sharmeats.online/signup/?lang=' + (lang === 'ar' ? 'ar' : 'en')} className="home-link">{t.partner_cta}<b aria-hidden="true">↗</b></a>
                  <Link href="/partner-terms/" hrefLang="en" className="home-link">{t.partner_terms}{lang !== 'en' && ' (EN)'}</Link>
                </div>
              </section>
              <section className="home-application" id="drivers">
                <h3>{t.drv_k}</h3>
                <p>{t.drv_b}</p>
                <a href={whatsappLink(wa.rider.text)} data-whatsapp-intent="rider" className="home-link">{t.drv_cta}<b aria-hidden="true">↗</b></a>
              </section>
              <a className="home-email" href="mailto:hello@sharmeats.online">hello@sharmeats.online</a>
            </div>
          </div>
          <div className="home-info">
            <details id="how">
              <summary>{t.hiw_k}<b aria-hidden="true">+</b></summary>
              <ol>
                <li>{c.handoff}</li>
                <li>{c.pricing}</li>
                <li>{t.s3b}</li>
              </ol>
              <div className="home-actions">
                <a className="home-link" href={path('/how-it-works/')}>{c.how}<b aria-hidden="true">↗</b></a>
                <a className="home-link" href={path('/hotel-delivery/')}>{c.hotel}<b aria-hidden="true">↗</b></a>
              </div>
            </details>
            <details id="rewards">
              <summary>{t.rew_k}<b aria-hidden="true">+</b></summary>
              <dl>
                {[[t.rw1t,t.rw1b],[t.rw2t,t.rw2b],[t.rw3t,t.rw3b]].map(([title,body]) =>
                  <div key={title}><dt>{title}</dt><dd>{body}</dd></div>)}
                <div><dt>{t.tr2t}</dt><dd>{t.tr2b} <Link href="/terms/">{legalLabels[lang][0]}</Link></dd></div>
              </dl>
            </details>
            <details>
              <summary>{t.faq_k}<b aria-hidden="true">+</b></summary>
              {faqs.map(([question,answer]) => <details key={question}>
                <summary>{question}<b aria-hidden="true">+</b></summary><p>{answer}</p>
              </details>)}
              <div className="home-actions">
                <a className="home-link" href={whatsappLink(wa.order.text)} data-whatsapp-intent="order">{wa.order.label}<b aria-hidden="true">↗</b></a>
                <a className="home-link" href={whatsappLink(wa.signin.text)} data-whatsapp-intent="signin">{wa.signin.label}<b aria-hidden="true">↗</b></a>
                <a className="home-link" href="mailto:support@sharmeats.online">{c.help}<b aria-hidden="true">↗</b></a>
              </div>
            </details>
          </div>
        </div>
      </section>
    </main>
    <footer className="home-footer"><div className="home-wrap">
      <div className="home-foot-top"><Brand lang={lang}/><LanguageLinks lang={lang}/></div>
      <div className="home-foot-links">
        <a href={installUrl}>{c.apple}</a>
        {androidRelease && <a href={androidHref}>{order.android.app}</a>}
        <a href={path('/order/')}>{c.order}</a>
        <a href={path('/how-it-works/')}>{c.how}</a>
        <a href={path('/hotel-delivery/')}>{c.hotel}</a><a href={path('/delivery-areas/')}>{c.checkLocation}</a>
        <a href="https://www.instagram.com/sharmeats/">@sharmeats</a>
      </div>
      <div className="home-foot-legal">{legalPaths.map((href,i) => <a key={href} href={href}>{legalLabels[lang][i]}</a>)}</div>
    </div></footer>
  </div>;
}
