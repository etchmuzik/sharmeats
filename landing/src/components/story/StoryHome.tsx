/* eslint-disable @next/next/no-img-element -- Transparent, pre-sized WebPs for the static export. */
import type { ReactNode } from 'react';
import Link from 'next/link';
import { androidRelease } from '@/data/androidRelease';
import { ZONES } from '@/data/zones';
import { languages, localized, type Lang } from '@/components/search/routes';
import { copy } from '@/components/search/guideData';
import { languageNames, placeName, storyCopy } from './storyCopy';
import Motion from './Motion';
import { RestaurantStatus, RestaurantStatusProvider } from '../RestaurantStatus';
import OrderLink from './OrderLink';
import './story.css';

const whatsappNumber = '201116331112';
const whatsappCopy = {
  en: {
    partner: { label: 'Help joining as a restaurant or shop', text: 'Hi Sharm Eats, I run a restaurant or shop and need help signing up.' },
    availability: { label: 'Ask what’s open on WhatsApp', text: 'Hi Sharm Eats, which restaurants or shops are open for delivery in my area?' },
    order: { label: 'Order help on WhatsApp', text: 'Hi Sharm Eats, I need help with an order.' },
    rider: { label: 'Rider application help on WhatsApp', text: 'Hi Sharm Eats, I’d like to apply as a rider.' },
    signin: { label: 'Sign-in help on WhatsApp', text: 'Hi Sharm Eats, I need help signing in.' },
  },
  ar: {
    partner: { label: 'مساعدة في تسجيل مطعم أو محل', text: 'أهلاً شرم إيتس، عندي مطعم أو محل ومحتاج مساعدة في التسجيل.' },
    availability: { label: 'اسأل على واتساب إيه المفتوح', text: 'أهلاً شرم إيتس، إيه المطاعم والمحلات المفتوحة اللي بتوصّل لمنطقتي؟' },
    order: { label: 'مساعدة في الطلب على واتساب', text: 'أهلاً شرم إيتس، محتاج مساعدة في طلب.' },
    rider: { label: 'مساعدة في التقديم على واتساب', text: 'أهلاً شرم إيتس، عايز أقدّم كمندوب توصيل.' },
    signin: { label: 'مساعدة في تسجيل الدخول على واتساب', text: 'أهلاً شرم إيتس، محتاج مساعدة في تسجيل الدخول.' },
  },
  ru: {
    partner: { label: 'Помощь с регистрацией заведения', text: 'Здравствуйте! Помогите зарегистрировать мой ресторан или магазин в Sharm Eats.' },
    availability: { label: 'Узнать в WhatsApp, что открыто', text: 'Здравствуйте! Какие рестораны и магазины сейчас доставляют в мой район?' },
    order: { label: 'Помощь с заказом в WhatsApp', text: 'Здравствуйте! Нужна помощь с заказом в Sharm Eats.' },
    rider: { label: 'Помощь с заявкой курьера в WhatsApp', text: 'Здравствуйте! Хочу подать заявку на работу курьером в Sharm Eats.' },
    signin: { label: 'Помощь со входом в Sharm Eats через WhatsApp', text: 'Здравствуйте! Нужна помощь со входом в Sharm Eats.' },
  },
  it: {
    partner: { label: 'Aiuto per registrare un locale', text: 'Ciao Sharm Eats, vorrei aiuto per registrare il mio ristorante o negozio.' },
    availability: { label: 'Chiedi su WhatsApp cosa è aperto', text: 'Ciao Sharm Eats, quali ristoranti o negozi consegnano adesso nella mia zona?' },
    order: { label: 'Aiuto con un ordine su WhatsApp', text: 'Ciao Sharm Eats, mi serve aiuto con un ordine.' },
    rider: { label: 'Aiuto con la candidatura su WhatsApp', text: 'Ciao Sharm Eats, vorrei candidarmi come rider.' },
    signin: { label: 'Aiuto con l’accesso su WhatsApp', text: 'Ciao Sharm Eats, mi serve aiuto per accedere.' },
  },
  de: {
    partner: { label: 'Hilfe für Restaurants und Geschäfte', text: 'Hallo Sharm Eats, ich brauche Hilfe bei der Anmeldung meines Restaurants oder Geschäfts.' },
    availability: { label: 'Über WhatsApp nach Öffnungszeiten fragen', text: 'Hallo Sharm Eats, welche Restaurants oder Geschäfte liefern gerade in meine Gegend?' },
    order: { label: 'Hilfe zur Bestellung per WhatsApp', text: 'Hallo Sharm Eats, ich brauche Hilfe bei einer Bestellung.' },
    rider: { label: 'Bewerbungshilfe per WhatsApp', text: 'Hallo Sharm Eats, ich möchte mich als Fahrer bewerben.' },
    signin: { label: 'Hilfe beim Einloggen per WhatsApp', text: 'Hallo Sharm Eats, ich brauche Hilfe beim Einloggen.' },
  },
} satisfies Record<Lang, {
  partner: { label: string; text: string };
  availability: { label: string; text: string };
  order: { label: string; text: string };
  rider: { label: string; text: string };
  signin: { label: string; text: string };
}>;

function whatsappLink(message: string) {
  return 'https://wa.me/' + whatsappNumber + '?text=' + encodeURIComponent(message);
}

function content(lang: Lang) {
  const t = storyCopy[lang];
  const path = (slug: string) => localized(lang, slug);
  // Apache handles the store redirect directly, without a Next.js page.
  const appLinks = { iphone: '/go/ios/?lang=' + lang + '&from=home', android: !!androidRelease,
    order: path('order'), text: t.order };
  return { lang, t, path, appLinks, nav: copy[lang].nav };
}
type Content = ReturnType<typeof content>;

const paths = {
  arrow: 'M3 12h18m-8-8 8 8-8 8',
  diagonal: 'M5 19 19 5M5 5h14v14',
  down: 'M12 3v18m-7-7 7 7 7-7',
  chevron: 'm6 9 6 6 6-6',
  pin: 'M20 10c0 5.4-8 12-8 12S4 15.4 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5.5 5-5.5 15 0 20 5.5-5 5.5-15 0-20Z',
  menu: 'M2 8h20M2 16h20',
  close: 'M5 5l14 14M19 5 5 19',
  destination: 'M19.5 10c0 5.2-7.5 12-7.5 12S4.5 15.2 4.5 10a7.5 7.5 0 1 1 15 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  kitchen: 'M4 11v10h16V11M2 9l2.4-6h15.2L22 9a3.4 3.4 0 0 1-6.65 1 3.5 3.5 0 0 1-6.7 0A3.4 3.4 0 0 1 2 9ZM9 21v-6h6v6',
  check: 'M5 12l5 5L20 7',
};

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

function Badge({ seal, rtl }: { seal: string; rtl: boolean }) {
  // Alternate the radii of the rim to make a die-cut seal.
  const points = Array.from({ length: 44 }, (_, i) => {
    const angle = i * Math.PI / 22, radius = i % 2 ? 91 : 100;
    return [100 + radius * Math.sin(angle), 100 - radius * Math.cos(angle)]
      .map(v => v.toFixed(2)).join(',');
  }).join(' ');
  return <svg className="badge" viewBox="0 0 200 200" aria-hidden="true">
    <polygon fill="var(--sun)" points={points} />
    <path id="stamp" fill="none" d="M100 100m-66 0a66 66 0 1 1 132 0a66 66 0 1 1-132 0"/>
    <text fill="currentColor" fontSize="18.8" fontWeight="800" letterSpacing="2.05">
      <textPath href="#stamp" startOffset={rtl ? '100%' : '0%'} textLength="414"
        lengthAdjust={rtl ? 'spacingAndGlyphs' : undefined}>{seal} • {seal} • </textPath>
    </text>
    <g fill="currentColor" transform="rotate(-14 100 100)">
      <ellipse cx="84" cy="86" rx="6" ry="15"/>
      <ellipse cx="113" cy="86" rx="6" ry="15"/>
      <path d="M61 106c7 37 64 46 78 0M55 111l11-9m68 0 11 9" stroke="currentColor" strokeWidth="7" strokeLinecap="round" fill="none"/>
    </g>
  </svg>;
}

function Header({ lang, t, path, nav }: Content) {
  return <header>
    <a href="#story" aria-label={t.back} className="brand" data-jump="0">
      <img className="logo-cream" alt="" src="/story-art/wordmark-green-cream.png"/>
      <img className="logo-ink" alt="" src="/story-art/wordmark-green-ink.png"/>
    </a>
    <nav aria-label={t.main}>
      <Link href={path('restaurants')}>{nav.menus}</Link>
      <Link href={path('hotel-delivery')}>{nav.hotels}</Link>
      <button data-panel="partners">{t.partners}</button>
    </nav>
    <div className="tools">
      <button className="lang" data-panel="languages" aria-label={t.language}>
        <Icon name="globe"/> {lang.toUpperCase()} <Icon name="chevron"/>
      </button>
      <button type="button" className="area-button" data-panel="areas" aria-haspopup="dialog" aria-controls="areas">
        <Icon name="destination"/><span>{t.check}</span><Icon name="chevron"/>
      </button>
      <button className="mobile-menu circle" data-panel="menu" aria-label={t.menu}><Icon name="menu"/></button>
    </div>
  </header>;
}

function Panels({ lang, t, path, appLinks, nav }: Content) {
  const wa = whatsappCopy[lang];
  function panel(id: string, title: string, body: ReactNode) {
    return <dialog id={id} aria-labelledby={id + '-title'}>
      <div className="panel">
        <form method="dialog"><button className="circle" aria-label={t.close}><Icon name="close"/></button></form>
        <h2 id={id + '-title'}>{title}</h2>
        {body}
      </div>
    </dialog>;
  }
  return <>
    {panel('areas', nav.areas, <>
      <p>{t.area}</p>
      <div className="places">
        {ZONES.map(zone => <button type="button" key={zone.id} data-place={placeName(lang, zone)} aria-pressed="false">
          {placeName(lang, zone)}<Icon name="check"/>
        </button>)}
      </div>
      <a href={whatsappLink(wa.availability.text)} data-whatsapp-intent="availability">{wa.availability.label} <Icon name="diagonal"/></a>
      <Link className="hotel-link" href={path('hotel-delivery')}>{t.hotel}<Icon name="diagonal"/></Link>
    </>)}
    {panel('menu', 'Sharm Eats', <>
      <OrderLink {...appLinks}/>
      <Link href={path('restaurants')}>{nav.menus}</Link>
      <Link href={path('hotel-delivery')}>{nav.hotels}</Link>
      <Link href={path('delivery-areas')}>{nav.areas}</Link>
      <Link href={path('how-it-works')}>{t.how}</Link>
      <button data-panel="partners">{t.partners}</button>
      <button data-panel="languages">{t.languages}</button>
      <button className="motion-option" aria-pressed="true" data-on={t.on} data-off={t.off}>{t.motion} <span aria-hidden="true">{t.on}</span></button>
    </>)}
    {panel('download', t.download, <>
      <img src="/app-store/qr-ios-global-v2.svg" width="158" height="158" alt={t.qr}/>
      <p><RestaurantStatus lang={lang} /></p>
      <p>{t.scan}</p>
      <a href={appLinks.iphone}>iPhone <Icon name="diagonal"/></a>
      {androidRelease && <Link href={appLinks.order + '#android'}>Android <Icon name="diagonal"/></Link>}
    </>)}
    {panel('languages', nav.languages, <>
      {languages.map(value => value === lang
        ? <button key={value} data-close="" aria-current="page">{languageNames[value]}</button>
        : <Link key={value} href={localized(value)} lang={value} hrefLang={value}>{languageNames[value]}</Link>)}
    </>)}
    {panel('partners', t.join, <>
      <a href={'https://merchant.sharmeats.online/signup/?lang=' + (lang === 'ar' ? 'ar' : 'en')}>{t.add} <Icon name="diagonal"/></a>
      <a href={whatsappLink(wa.partner.text)} data-whatsapp-intent="partner">{wa.partner.label} <Icon name="diagonal"/></a>
      <Link href={path('cook')}>{copy[lang].cook.link} <Icon name="diagonal"/></Link>
      <Link href={`/drive/?lang=${lang === 'ar' ? 'ar' : 'en'}`}>{t.driver} <Icon name="diagonal"/></Link>
      <a href={whatsappLink(wa.rider.text)} data-whatsapp-intent="rider">{wa.rider.label} <Icon name="diagonal"/></a>
      <Link href="/partner-terms/">{t.partnerTerms} <Icon name="diagonal"/></Link>
    </>)}
    {panel('info', t.info, <>
      <Link href={path('how-it-works')}>{nav.help}</Link>
      <Link href={path('delivery-areas')}>{nav.areas}</Link>
      <Link href={path('hotel-delivery')}>{nav.hotels}</Link>
      <a href={whatsappLink(wa.order.text)} data-whatsapp-intent="order">{wa.order.label} <Icon name="diagonal"/></a>
      <a href={whatsappLink(wa.signin.text)} data-whatsapp-intent="signin">{wa.signin.label} <Icon name="diagonal"/></a>
      <a href="mailto:support@sharmeats.online">{t.contact}</a>
      <Link href="/terms/">{nav.terms}</Link>
      <Link href="/privacy/">{nav.privacy}</Link>
      <Link href="/privacy-driver/">{t.driverPrivacy}</Link>
      <Link href="/privacy-restaurant/">{t.restaurantPrivacy}</Link>
      <Link href="/delete-account/">{t.remove}</Link>
    </>)}
  </>;
}

function Artwork({ t, lang }: Content) {
  return <div className="art" aria-hidden="true">
    <div className="sun-disc" />
    <img className="coast" src="/story-art/coast.svg" alt=""/>
    <div className="rider item"><img src="/story-art/rider.webp" alt=""/></div>
    <div className="shade item"/>
    <img className="parcel item" src="/story-art/bag.webp" alt=""/>
    <div className="meal item">
      <div className="float">
        {['burger', 'shawarma', 'pizza'].map((file, index) =>
          <img key={file} data-name={t.meals[index]} data-selected={index === 0} alt="" src={'/story-art/' + file + '.webp'}
            fetchPriority={index === 0 ? 'high' : 'low'} />)}
        <svg className="rays" viewBox="0 0 110 92" fill="currentColor">
          <path d="M73 62C57 49 21 23 26 17s33 21 47 45ZM55 81C33 82 0 77 2 70S41 74 55 81ZM94 46C81 27 71 1 78 1s12 21 16 45Z"/>
        </svg>
        <Badge seal={t.seal} rtl={lang === 'ar'}/>
      </div>
    </div>
    <img className="parcel lip item" src="/story-art/bag.webp" alt="" />
    <div className="portrait item">
      <img src="/story-art/chef.webp" fetchPriority="low" alt=""/>
    </div>
    <div className="mahshi item">
      <img src="/story-art/mahshi.webp" fetchPriority="low" alt=""/>
    </div>
  </div>;
}

export default function StoryHome({ lang = 'en' }: { lang?: Lang }) {
  const strings = content(lang);
  const { t, path, appLinks, nav } = strings;
  return <RestaurantStatusProvider><main id="story" data-step="0" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'} key={lang}>
    <div className="stage">
      <Header {...strings}/>
      <div className="daylight" aria-hidden="true"><div /></div>
      <div className="scene intro" data-beat="0">
        <h1><span>{t.title[0]}</span> <span>{t.title[1]}</span></h1>
        <div className="lead">
          <p><RestaurantStatus lang={lang} announce /></p>
          <OrderLink {...appLinks}><Icon name="diagonal"/></OrderLink>
        </div>
        <div className="pick" role="group" aria-label={t.dishes}>
          <svg className="pointer" viewBox="0 0 123 69" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M118 56C92 66 66 56 65 35C64 16 87 17 84 33C80 57 31 49 6 9M8 31 5 7l22 5"/>
          </svg>
          <p className="meal-name" aria-live="polite">{t.meals[0]}</p>
          <div className="switcher">
            <button className="circle" data-change="-1" aria-label={t.prev}><Icon name="arrow"/></button>
            <button className="circle" data-change="1" aria-label={t.next}><Icon name="arrow"/></button>
          </div>
        </div>
      </div>
      <div className="scene packing" data-beat="1" inert>
        <div className="copy">
          <h2>{t.packing[0]} <br/>{t.packing[1]}</h2>
          <p>{t.cook}</p>
          <Link href={path('restaurants')} className="pill menus">{t.browse} <Icon name="diagonal"/></Link>
        </div>
      </div>
      <div className="scene journey" data-beat="2" inert>
        <h2>{t.journey}</h2>
        <p>{t.follow}</p>
        <div className="way">
          <span><Icon name="kitchen"/>{t.kitchen}</span>
          <div className="route" aria-hidden="true">
            <svg viewBox="0 0 200 44" preserveAspectRatio="none">
              <path d="M2 22C60 22 51 1 97 19S138 37 198 22" fill="none" stroke="currentColor"
                strokeDasharray="3 6" strokeWidth="2.5" strokeLinecap="round"/>
            </svg>
            <i/>
          </div>
          <span><Icon name="destination"/><b className="dest">{t.door}</b></span>
        </div>
      </div>
      <div className="scene arrival" data-beat="3" inert>
        <div className="copy">
          <h2>{t.arrival[0]} <br/>{t.arrival[1]}<span>.</span></h2>
          <p data-delivery={t.delivery}>{t.meeting}</p>
          <Link href={path('hotel-delivery')} className="pill menus">{nav.hotels} <Icon name="diagonal"/></Link>
        </div>
      </div>
      <div className="scene homemade" data-beat="4" inert>
        <div className="copy">
          <h2>{t.homemade[0]} <br/>{t.homemade[1]}<span>.</span></h2>
          <p>{t.preorder}</p>
          <OrderLink {...appLinks} text={t.download}><Icon name="diagonal"/></OrderLink>
        </div>
      </div>
      <div className="scene chefs" data-beat="5" inert>
        <div className="copy">
          <h2>{t.chefs[0]} <br/>{t.chefs[1]}<span>.</span></h2>
          <p>{t.quote}</p>
          <OrderLink {...appLinks} text={t.download}><Icon name="diagonal"/></OrderLink>
        </div>
      </div>
      <div className="scene finish" data-beat="6" inert>
        <div className="copy">
          <h2>{t.finish[0]} <br/>{t.finish[1]}<span>.</span></h2>
          <p data-delivery={t.nearby}>{t.enjoy}</p>
          <div className="actions">
            <OrderLink {...appLinks}><Icon name="diagonal"/></OrderLink>
            <button className="details" data-panel="info">{t.details}</button>
          </div>
        </div>
      </div>
      <Artwork {...strings}/>
      <footer>
        <nav className="track" aria-label={t.chapters}>
          <span className="count" aria-hidden="true">01</span>
          <div className="steps">
            {t.steps.map((label, index) =>
              <button key={label} data-jump={index} data-cue={t.cues[index]} aria-label={label} aria-current={index === 0 ? 'step' : undefined}><i/></button>)}
          </div>
          <span aria-hidden="true">{String(t.steps.length).padStart(2, '0')}</span>
        </nav>
        <button className="scroll-cue"><Icon name="down"/><span>{t.cues[0]}</span></button>
        <Link className="location" href={path('delivery-areas')} aria-label={t.coverage}><Icon name="pin"/> <span>{t.city}</span></Link>
      </footer>
      <Panels {...strings}/>
    </div>
    <Motion/>
  </main></RestaurantStatusProvider>;
}
