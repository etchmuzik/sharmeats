/* eslint-disable @next/next/no-img-element -- Transparent, pre-sized WebPs for the static export. */
import type { ReactNode } from 'react';
import Link from 'next/link';
import { androidRelease } from '@/data/androidRelease';
import { ZONES } from '@/data/zones';
import Motion from './Motion';
import './story.css';

const meals = [
  ['burger', 'Smash burger'],
  ['shawarma', 'Chicken shawarma'],
  ['pizza', 'Pepperoni pizza'],
];
const chapters = ['Taste Sharm', 'Local kitchens', 'The delivery', 'Time to eat'];
// Apache handles the store redirect directly, without a Next.js page.
const iphone = '/go/ios/?lang=en&from=home';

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

function Badge() {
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
      <textPath href="#stamp" startOffset="0%" textLength="414">FRESH &amp; LOCAL • FRESH &amp; LOCAL • </textPath>
    </text>
    <g fill="currentColor" transform="rotate(-14 100 100)">
      <ellipse cx="84" cy="86" rx="6" ry="15"/>
      <ellipse cx="113" cy="86" rx="6" ry="15"/>
      <path d="M61 106c7 37 64 46 78 0M55 111l11-9m68 0 11 9" stroke="currentColor" strokeWidth="7" strokeLinecap="round" fill="none"/>
    </g>
  </svg>;
}

function OrderLink({ menu = false }: { menu?: boolean }) {
  // Native links also work for the App Store redirect and before hydration.
  return <a className={menu ? 'app-link' : 'order pill'} href="/order/">
    Order in the app{!menu && <> <Icon name="diagonal"/></>}
  </a>;
}

function Header() {
  return <header>
    <a href="#story" aria-label="Sharm Eats, back to the beginning" className="brand" data-jump="0">
      <img className="logo-cream" alt="" src="/story-art/wordmark-green-cream.png"/>
      <img className="logo-ink" alt="" src="/story-art/wordmark-green-ink.png"/>
    </a>
    <nav aria-label="Main">
      <Link href="/restaurants/">Restaurants</Link>
      <Link href="/hotel-delivery/">Hotel delivery</Link>
      <button data-panel="partners">For partners</button>
    </nav>
    <div className="tools">
      <button className="lang" data-panel="languages" aria-label="Change language">
        <Icon name="globe"/> EN <Icon name="chevron"/>
      </button>
      <button type="button" className="area-button" data-panel="areas" aria-haspopup="dialog" aria-controls="areas">
        <Icon name="destination"/><span>Check area</span><Icon name="chevron"/>
      </button>
      <button className="mobile-menu circle" data-panel="menu" aria-label="Open menu"><Icon name="menu"/></button>
    </div>
  </header>;
}

function Panels() {
  function panel(id: string, title: string, body: ReactNode) {
    return <dialog id={id} aria-labelledby={id + '-title'}>
      <div className="panel">
        <form method="dialog"><button className="circle" aria-label="Close"><Icon name="close"/></button></form>
        <h2 id={id + '-title'}>{title}</h2>
        {body}
      </div>
    </dialog>;
  }
  return <>
    {panel('areas', 'Delivery areas', <>
      <p>Pick an area to see it in the story. Confirm your exact address in the app.</p>
      <div className="places">
        {ZONES.map(zone => <button type="button" key={zone.id} data-place={zone.en} aria-pressed="false">
          {zone.en}<Icon name="check"/>
        </button>)}
      </div>
      <Link className="hotel-link" href="/hotel-delivery/">Staying at a hotel?<Icon name="diagonal"/></Link>
    </>)}
    {panel('menu', 'Sharm Eats', <>
      <OrderLink menu/>
      <Link href="/restaurants/">Restaurants</Link>
      <Link href="/hotel-delivery/">Hotel delivery</Link>
      <Link href="/delivery-areas/">Delivery areas</Link>
      <Link href="/how-it-works/">How it works</Link>
      <button data-panel="partners">For partners</button>
      <button data-panel="languages">Languages</button>
      <button className="motion-option" aria-pressed="true">Full motion <span aria-hidden="true">On</span></button>
    </>)}
    {panel('download', 'Get the app', <>
      <img src="/app-store/qr.svg" width="158" height="158" alt="Scan with an iPhone to open the App Store"/>
      <p>Scan with your iPhone or choose your device below.</p>
      <a data-device="ios" href={iphone}>iPhone <Icon name="diagonal"/></a>
      {androidRelease && <Link data-device="android" href="/order/#android">Android <Icon name="diagonal"/></Link>}
    </>)}
    {panel('languages', 'Language', <>
      <button data-close="" aria-current="page">English</button>
      <Link href="/ar/" lang="ar" hrefLang="ar">العربية</Link>
      <Link href="/ru/" lang="ru" hrefLang="ru">Русский</Link>
      <Link href="/it/" lang="it" hrefLang="it">Italiano</Link>
      <Link href="/de/" lang="de" hrefLang="de">Deutsch</Link>
    </>)}
    {panel('partners', 'Join Sharm Eats', <>
      <a href="https://merchant.sharmeats.online/signup/?lang=en">Add your restaurant <Icon name="diagonal"/></a>
      <a href="https://wa.me/201116331112">Apply as a driver <Icon name="diagonal"/></a>
      <Link href="/partner-terms/">Partner terms <Icon name="diagonal"/></Link>
    </>)}
    {panel('info', 'Good to know', <>
      <Link href="/how-it-works/">How to order</Link>
      <Link href="/delivery-areas/">Delivery areas</Link>
      <Link href="/hotel-delivery/">Hotel delivery</Link>
      <a href="mailto:support@sharmeats.online">Contact support</a>
      <Link href="/terms/">Terms</Link>
      <Link href="/privacy/">Privacy</Link>
      <Link href="/privacy-driver/">Driver privacy</Link>
      <Link href="/privacy-restaurant/">Restaurant privacy</Link>
      <Link href="/delete-account/">Delete account</Link>
    </>)}
  </>;
}

function Artwork() {
  return <div className="art" aria-hidden="true">
    <div className="sun-disc" />
    <img className="coast" src="/story-art/coast.svg" alt=""/>
    <div className="rider item"><img src="/story-art/rider.webp" alt=""/></div>
    <div className="shade item"/>
    <img className="parcel item" src="/story-art/bag.webp" alt=""/>
    <div className="meal item">
      <div className="float">
        {meals.map(([file, label], index) =>
          <img key={file} data-name={label} data-selected={index === 0} alt="" src={'/story-art/' + file + '.webp'}
            fetchPriority={index === 0 ? 'high' : 'low'} />)}
        <svg className="rays" viewBox="0 0 110 92" fill="currentColor">
          <path d="M73 62C57 49 21 23 26 17s33 21 47 45ZM55 81C33 82 0 77 2 70S41 74 55 81ZM94 46C81 27 71 1 78 1s12 21 16 45Z"/>
        </svg>
        <Badge/>
      </div>
    </div>
    <img className="parcel lip item" src="/story-art/bag.webp" alt="" />
  </div>;
}

export default function StoryHome() {
  return <main id="story" data-step="0">
    <div className="stage">
      <Header/>
      <div className="daylight" aria-hidden="true"><div /></div>
      <div className="scene intro" data-beat="0">
        <h1><span>Taste</span> <span>Sharm</span></h1>
        <div className="lead">
          <p>Local food, delivered to your door or hotel in Sharm&nbsp;El&nbsp;Sheikh.</p>
          <OrderLink/>
        </div>
        <div className="pick" role="group" aria-label="Featured dishes">
          <svg className="pointer" viewBox="0 0 123 69" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M118 56C92 66 66 56 65 35C64 16 87 17 84 33C80 57 31 49 6 9M8 31 5 7l22 5"/>
          </svg>
          <p className="meal-name" aria-live="polite">{meals[0][1]}</p>
          <div className="switcher">
            <button className="circle" data-change="-1" aria-label="Previous dish"><Icon name="arrow"/></button>
            <button className="circle" data-change="1" aria-label="Next dish"><Icon name="arrow"/></button>
          </div>
        </div>
      </div>
      <div className="scene packing" data-beat="1" inert>
        <div className="copy">
          <h2>Made <br/>nearby.</h2>
          <p>Choose a local restaurant. They’ll cook your meal and pack it for the ride.</p>
          <Link href="/restaurants/" className="pill menus">Browse restaurants <Icon name="diagonal"/></Link>
        </div>
      </div>
      <div className="scene journey" data-beat="2" inert>
        <h2>On the way.</h2>
        <p>Follow your rider in the app.</p>
        <div className="way">
          <span><Icon name="kitchen"/>Kitchen</span>
          <div className="route" aria-hidden="true">
            <svg viewBox="0 0 200 44" preserveAspectRatio="none">
              <path d="M2 22C60 22 51 1 97 19S138 37 198 22" fill="none" stroke="currentColor"
                strokeDasharray="3 6" strokeWidth="2.5" strokeLinecap="round"/>
            </svg>
            <i/>
          </div>
          <span><Icon name="destination"/><b className="dest">Your door</b></span>
        </div>
      </div>
      <div className="scene finish" data-beat="3" inert>
        <div className="copy">
          <h2>Time <br/>to eat<span>.</span></h2>
          <p>Meet your rider at your door or hotel entrance. Enjoy your first bite.</p>
          <div className="actions">
            <OrderLink/>
            <button className="details" data-panel="info">Delivery info</button>
          </div>
        </div>
      </div>
      <Artwork/>
      <footer>
        <nav className="track" aria-label="Story chapters">
          <span className="count" aria-hidden="true">01</span>
          <div className="steps">
            {chapters.map((label, index) =>
              <button key={label} data-jump={index} aria-label={label} aria-current={index === 0 ? 'step' : undefined}><i/></button>)}
          </div>
          <span aria-hidden="true">04</span>
        </nav>
        <button className="scroll-cue"><Icon name="down"/><span>Scroll to explore</span></button>
        <Link className="location" href="/delivery-areas/" aria-label="Delivery areas in Sharm El Sheikh"><Icon name="pin"/> <span>Sharm El Sheikh</span></Link>
      </footer>
      <Panels/>
    </div>
    <Motion/>
  </main>;
}
