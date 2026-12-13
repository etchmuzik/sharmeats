'use client';

import Image from 'next/image';
import { useSyncExternalStore } from 'react';
import type { Locale } from '@/i18n/dictionaries';

type Props = {
  iphoneHref: string; iphoneLabel: string;
  androidHref: string; androidLabel: string;
  badge?: Locale;
};

const subscribe = () => () => {};
const isAndroid = () => /\bAndroid\b/i.test(navigator.userAgent);
const serverSnapshot = () => false;

export default function HomePlatformLink({ iphoneHref, iphoneLabel, androidHref, androidLabel, badge }: Props) {
  const android = useSyncExternalStore(subscribe, isAndroid, serverSnapshot);

  if (badge && !android) {
    return <a className="home-download" href={iphoneHref}>
      <Image unoptimized src={'/app-store/' + badge + '.svg'} width={180} height={60}
        loading="eager" alt={iphoneLabel + ' — App Store'}/>
      <Image unoptimized className="home-qr" src="/app-store/qr.svg" width={123} height={123}
        loading="eager" alt=""/>
    </a>;
  }

  return <a className={badge ? 'home-btn' : 'home-btn home-nav-app'} href={android ? androidHref : iphoneHref}>
    {android ? androidLabel : iphoneLabel}
    {android ? <span aria-hidden="true">↗</span> :
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>
      </svg>}
  </a>;
}
