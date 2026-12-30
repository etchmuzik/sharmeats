import type { Metadata } from 'next';
import JoinPage from './JoinPage';

export const metadata: Metadata = {
  title: 'Join Sharm Eats | Restaurants, drivers, cooks and shops',
  description: 'Choose how you want to work with Sharm Eats in Sharm El Sheikh.',
  // Not listed in search until the team opens it.
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  itunes: null,
  openGraph: { type: 'website', siteName: 'Sharm Eats', title: 'Join Sharm Eats',
    description: 'Choose how you want to work with Sharm Eats in Sharm El Sheikh.',
    url: 'https://sharmeats.com/join/', images: [{ url: '/brand/og.jpg', width: 1200, height: 630 }] },
};

export default function Join() { return <JoinPage />; }
