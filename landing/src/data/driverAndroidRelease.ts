import { z } from 'zod';
import manifest from './driver-android-release.json';

// Null keeps the WhatsApp fallback on /drive/. The path is derived, so an Expo
// or other expiring link can never be shipped. scripts/verify-driver-apk.mjs
// checks the hosted file against these values before every deploy.
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const release = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  build: z.number().int().positive(),
  minAndroid: z.string().regex(/^\d+(?:\.\d+)?$/),
  packageId: z.literal('eg.sharmeats.driver'),
  bytes: z.number().int().positive(),
  sha256,
  signerSha256: sha256,
}).strict().nullable().parse(manifest.release);

export const driverAndroidRelease = release && {
  ...release,
  path: `/app/sharm-eats-driver-${release.version}-${release.build}.apk`,
};
export type DriverAndroidRelease = typeof driverAndroidRelease;
