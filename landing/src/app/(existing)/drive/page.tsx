import type { Metadata } from 'next';
import RiderApplication from './RiderApplication';

export const metadata: Metadata = {
  title: 'Drive with Sharm Eats | Rider application',
  description: 'Apply to deliver in Sharm El Sheikh and check the progress of your application.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  itunes: null,
};

export default function DrivePage() { return <RiderApplication />; }
