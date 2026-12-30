import type { Metadata } from 'next';
import { driverAndroidRelease } from '@/data/driverAndroidRelease';
import StartPage from './StartPage';

export const metadata: Metadata = {
  title: 'Start with Sharm Eats',
  description: 'Your steps to start working with Sharm Eats.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  itunes: null,
  openGraph: { type: 'website', siteName: 'Sharm Eats', title: 'Start with Sharm Eats | ابدأ مع شرم إيتس',
    description: 'Your steps to start working. | خطواتك عشان تبدأ الشغل.',
    images: [{ url: '/brand/og.jpg', width: 1200, height: 630 }] },
};

export default function Page() { return <StartPage android={driverAndroidRelease} />; }
