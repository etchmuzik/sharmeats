import type { Metadata } from 'next';

const image = { url: '/brand/og.jpg', width: 1200, height: 630 };

// Next replaces nested metadata objects rather than merging their fields.
// Keep the branded image on route overrides without inheriting another page's URL.
export function socialMetadata(
  title: string,
  description: string,
  pathname?: `/${string}/`,
): Pick<Metadata, 'openGraph' | 'twitter'> {
  return {
    openGraph: { title, description, type: 'website', ...(pathname ? { url: pathname } : {}), images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
  };
}
