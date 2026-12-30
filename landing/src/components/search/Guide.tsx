import type { ReactNode } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { restaurantReferences } from './catalogData';
import { venueGuides } from './venueGuides';
import { ZONES } from '@/data/zones';
import { androidRelease } from '@/data/androidRelease';
import { copy, baseFees, money, orderSummary, pilots, type Pilot } from './guideData';
import { localized, languages, type Lang } from './routes';
import { RestaurantStatus, RestaurantStatusProvider } from '../RestaurantStatus';
import GuideMenu from './GuideMenu';
import { Arrow, GuideHero } from './GuideHero';
import './guide.css';

const names = { en: 'English', ar: 'العربية', ru: 'Русский', it: 'Italiano', de: 'Deutsch' };
const menu = { en: 'Menu', ar: 'القائمة', ru: 'Меню', it: 'Menu', de: 'Menü' };

function Logo({ lang }: { lang: Lang }) {
  return <a className="sg-brand" href={localized(lang)} dir="ltr" aria-label="Sharm Eats">
    <Image src="/story-art/wordmark-green-cream.png" width={600} height={135} alt="Sharm Eats" priority unoptimized/>
  </a>;
}

export function GuideFrame({ children, lang, path, title }: {
  children: ReactNode;
  lang: Lang;
  path: string;
  title: string;
}) {
  const n = copy[lang].nav;
  const destinations = [
    ['restaurants', n.menus],
    ['hotel-delivery', n.hotels],
    ['delivery-areas', n.areas],
    ['how-it-works', n.help],
  ] as const;
  const links = destinations.map(([p, label]) =>
    <a key={p} href={localized(lang, p)} aria-current={p === path ? 'page' : undefined}>{label}</a>);
  const switcher = <nav className="sg-langs" aria-label={n.languages}>
    {languages.map(l => (
      <a key={l} href={localized(l, path)} hrefLang={l} lang={l} aria-current={l === lang ? 'page' : undefined}>
        {names[l]}
      </a>
    ))}
  </nav>;
  const parent = path.startsWith('restaurants/') ? 'restaurants' : 'delivery-areas';
  return (
    <div className="search-guide">
      <header className="sg-bar">
        <div className="sg-wrap sg-bar-inner">
          <Logo lang={lang}/>
          <nav className="sg-nav" aria-label={menu[lang]}>{links}</nav>
          <div className="sg-tools">
            <GuideMenu label={n.languages} code={lang.toUpperCase()}>{switcher}</GuideMenu>
            <a className="sg-button" href={path === 'order' ? '#devices' : localized(lang, 'order')}>
              {lang === 'it' ? 'Ordina' : n.order}<Arrow down={path === 'order'}/>
            </a>
            <GuideMenu label={menu[lang]}>
              <nav className="sg-menu-links" aria-label={menu[lang]}>
                <a href={localized(lang)}>{n.home}</a>
                {links}
              </nav>
              {switcher}
            </GuideMenu>
          </div>
        </div>
        <nav className="sg-wrap sg-crumb" aria-label={n.home}>
          <a href={localized(lang)}>{n.home}</a>
          {path.includes('/') && <a href={localized(lang, parent)}>{parent === 'restaurants' ? n.menus : n.areas}</a>}
          <span aria-current="page">{title}</span>
        </nav>
      </header>
      <main className="sg-main">
        {children}
        <nav className="sg-wrap sg-related" aria-label={n.related}>
          <h2>{n.related}</h2>
          <div>
            {destinations.filter(([p]) => path !== p).map(([p, label]) => (
              <a href={localized(lang, p)} key={p}>{label}<Arrow/></a>
            ))}
          </div>
        </nav>
      </main>
      <footer className="sg-footer">
        <div className="sg-wrap">
          <Logo lang={lang}/>
          <Link href="/privacy/">{n.privacy}</Link>
          <Link href="/terms/">{n.terms}</Link>
          <a href="mailto:support@sharmeats.online">{n.support}</a>
        </div>
      </footer>
    </div>
  );
}

function Answer({
  title,
  children,
  id,
}: {
  title: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="sg-answer" id={id}>
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function AndroidDownload({ lang }: { lang: Lang }) {
  const order = copy[lang].order;
  const release = androidRelease;
  if (!release) {
    return (
      <Answer id="android" title={order.androidTitle}>
        <p><RestaurantStatus lang={lang} /></p>
        <p>{order.androidHelp}</p>
        <a href={localized(lang, 'restaurants')}>{order.androidMenus}</a>
      </Answer>
    );
  }
  const t = order.android;
  const size = new Intl.NumberFormat(lang, {
    style: 'unit', unit: 'megabyte', maximumFractionDigits: 1,
  }).format(release.bytes / 1_000_000);
  return (
    <Answer id="android" title={t.title}>
      <p><RestaurantStatus lang={lang} /></p>
      <p>{t.source}</p>
      <a className="sg-button" download href={release.path} data-customer-download="android">
        {t.download} · <bdi>{size}</bdi>
      </a>
      <p className="sg-version" dir="ltr">
        {release.packageId.endsWith('.direct') ? 'Sharm Eats Direct' : 'Sharm Eats'} {release.version} ({release.build}) · Android {release.minAndroid}+
      </p>
      <ol className="sg-install">
        {t.steps.map(step => <li key={step}>{step}</li>)}
      </ol>
      <p>{t.updates}</p>
      <details className="sg-integrity">
        <summary>{t.details}</summary>
        <dl>
          <dt>{t.package}</dt><dd dir="ltr">{release.packageId}</dd>
          <dt>APK · SHA-256</dt><dd dir="ltr">{release.sha256}</dd>
          <dt>{t.signer} · SHA-256</dt><dd dir="ltr">{release.signerSha256}</dd>
        </dl>
      </details>
    </Answer>
  );
}

function AreaLinks({ lang }: { lang: Lang }) {
  const c = copy[lang];
  return (
    <div className="sg-area-links">
      {Object.entries(pilots).map(([slug, id]) => (
        <a key={slug} href={localized(lang, 'areas/' + slug)}>
          {c[id].title}
          <Arrow/>
        </a>
      ))}
    </div>
  );
}

export function Guide({ lang, path }: { lang: Lang; path: string }) {
  const c = copy[lang];
  const appLink = '/go/ios/?lang=' + lang + '&from=order';
  if (path === 'delivery-areas')
    return (
      <>
        <GuideHero title={c.areas.title} intro={c.areas.summary} art="coast">
          <a href="#fees" className="sg-button">{c.nav.areas}<Arrow down/></a>
        </GuideHero>
        <AreaLinks lang={lang} />
        <table className="sg-fees" id="fees">
          <caption>{c.nav.asof}</caption>
          <thead>
            <tr>
              <th>{c.nav.zone}</th>
              <th>{c.nav.fee}</th>
            </tr>
          </thead>
          <tbody>
            {ZONES.map((z) => {
              const s = Object.entries(pilots).find(
                ([, id]) => id === z.id,
              )?.[0];
              const name = lang === 'ar' ? z.ar : z.en;
              return (
                <tr key={z.id}>
                  <th scope="row">
                    {s ? (
                      <a href={localized(lang, 'areas/' + s)}>{name}</a>
                    ) : (
                      name
                    )}
                  </th>
                  <td>{money(lang, baseFees[z.id])}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <Answer title={c.areas.how}>{c.areas.answer}</Answer>
        <Answer title={c.areas.map}>{c.areas.mapAnswer}</Answer>
      </>
    );
  if (path === 'hotel-delivery')
    return (
      <>
        <GuideHero title={c.hotels.title} intro={c.hotels.summary} art="rider">
          <a href={localized(lang, 'delivery-areas')} className="sg-button">{c.nav.areas}<Arrow/></a>
        </GuideHero>
        <Answer title={c.hotels.where}>{c.hotels.handoff}</Answer>
        <Answer title={c.hotels.address}>{c.hotels.pin}</Answer>
        <Answer id="beach-handoff" title={c.hotels.beach}>
          {c.hotels.beachAnswer}
        </Answer>
        <AreaLinks lang={lang} />
      </>
    );
  if (path === 'how-it-works')
    return (
      <>
        <GuideHero title={c.how.title} intro={c.how.summary} art="shawarma">
          <a className="sg-button" href={localized(lang, 'order')}>{c.nav.order}<Arrow/></a>
        </GuideHero>
        <Answer id="guest-orders" title={c.how.guest}>
          {c.how.guestAnswer}
        </Answer>
        <Answer id="delivery-fees" title={c.how.fees}>
          <p>{c.how.feesAnswer}</p>
          <a href={localized(lang, 'delivery-areas')}>{c.nav.areas}</a>
        </Answer>
        <Answer id="payment" title={c.how.payment}>
          {c.how.paymentAnswer}
        </Answer>
        <Answer id="tracking" title={c.how.tracking}>
          {c.how.trackingAnswer}
        </Answer>
      </>
    );
  if (path === 'cook')
    return (
      <>
        <GuideHero title={c.cook.title} intro={c.cook.summary} art="chef">
          <a className="sg-button" href="#apply">{c.cook.how}<Arrow down/></a>
          <a href={'/go/ios/?lang=' + lang + '&from=cook'}>{c.nav.app}<Arrow/></a>
          {androidRelease && <a href={localized(lang, 'order') + '#android'}>{c.order.android.app}<Arrow/></a>}
        </GuideHero>
        <Answer id="apply" title={c.cook.how}>
          <ol className="sg-install">
            {c.cook.steps.map(step => <li key={step}>{step}</li>)}
          </ol>
          <p>{c.cook.review}</p>
          <a href="mailto:support@sharmeats.online">{c.nav.support}</a>
        </Answer>
      </>
    );
  if (path === 'order')
    return (
      <RestaurantStatusProvider>
        <GuideHero title={c.order.title} art="bag"
          intro={<span id="devices"><RestaurantStatus lang={lang} intro={orderSummary(lang)} announce /></span>}>
            <a href={localized(lang, 'restaurants')}>{c.nav.menus}<Arrow/></a>
            <a href={localized(lang, 'delivery-areas')}>{c.nav.areas}<Arrow/></a>
          <a className="sg-button" href={appLink}>
            {c.nav.app}<Arrow/>
          </a>
          <a href="#android" className={androidRelease ? 'sg-button' : undefined}>
            {androidRelease ? c.order.android.app : c.order.androidTitle}<Arrow down/>
          </a>
        </GuideHero>
        <AndroidDownload lang={lang} />
        <Answer title={c.order.next}>{c.order.step}</Answer>
        <Answer title={c.order.total}>{c.order.end}</Answer>
      </RestaurantStatusProvider>
    );
  const slug = path.split('/')[1] as Pilot;
  const id = pilots[slug];
  const area = c[id];
  const branches = restaurantReferences[id];
  const featured = [...branches]
    .sort(
      (a, b) =>
        Number(Object.hasOwn(venueGuides, b.slug)) -
        Number(Object.hasOwn(venueGuides, a.slug)),
    )
    .slice(0, 3);
  return (
    <>
      <GuideHero title={area.title} intro={area.summary} art="rider">
        {branches.length > 0 ? <>
          <a
            className="sg-button"
            href={localized(lang, 'restaurants') + '#' + slug}
          >
            {c.area.restaurants}<Arrow/>
          </a>
          <a href={localized(lang, 'order')}>{c.nav.order}</a>
        </> : <a className="sg-button" href={localized(lang, 'order')}>{c.nav.order}<Arrow/></a>}
      </GuideHero>
      {branches.length > 0 && <section className="sg-branches">
        <h2>{c.nav.menus}</h2>
        <p>{c.restaurants.summary}</p>
        <ul>
          {featured.map((branch) => (
            <li key={branch.slug}>
              {Object.hasOwn(venueGuides, branch.slug) ? (
                <a href={localized(lang, 'restaurants/' + branch.slug)}>
                  <bdi>{branch.name}</bdi>
                </a>
              ) : (
                <bdi>{branch.name}</bdi>
              )}
            </li>
          ))}
        </ul>
      </section>}
      <section className="sg-price">
        <div>
          {c.area.base}
          <strong>{money(lang, baseFees[id])}</strong>
        </div>
        <p>{c.area.feeNote}</p>
      </section>
      <Answer title={c.area.pin}>{area.pin}</Answer>
      <Answer title={c.area.where}>{area.where}</Answer>
    </>
  );
}
