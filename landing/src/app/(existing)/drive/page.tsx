import type { Metadata } from 'next';
import { driverAndroidRelease } from '@/data/driverAndroidRelease';
import RiderApplication from './RiderApplication';

export const metadata: Metadata = {
  title: 'Drive with Sharm Eats | Rider application',
  description: 'Apply to deliver in Sharm El Sheikh and check the progress of your application.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  itunes: null,
  openGraph: { type: 'website', siteName: 'Sharm Eats', title: 'Drive with Sharm Eats',
    description: 'Apply to deliver in Sharm El Sheikh and check your application status.',
    url: 'https://sharmeats.com/drive/', images: [{ url: '/brand/og.jpg', width: 1200, height: 630 }] },
  twitter: { card: 'summary_large_image', title: 'Drive with Sharm Eats', description: 'Apply to deliver in Sharm El Sheikh.', images: ['/brand/og.jpg'] },
};

export default function DrivePage() { return <RiderApplication android={driverAndroidRelease} />; }
