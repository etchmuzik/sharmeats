import { z } from 'zod';
import manifest from './android-release.json';

// Null keeps the menu fallback. Reject partial releases and derive a same-site
// path so a misplaced staging URL or temporary signed URL can never be shipped.
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const release = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  build: z.number().int().positive(),
  minAndroid: z.string().regex(/^\d+(?:\.\d+)?$/),
  packageId: z.enum(['eg.sharmeats.customer', 'eg.sharmeats.customer.direct']),
  bytes: z.number().int().positive(),
  sha256,
  signerSha256: sha256,
}).strict().nullable().parse(manifest.release);

export const androidRelease = release && {
  ...release,
  path: `/app/sharm-eats-${release.version}-${release.build}.apk`,
};
