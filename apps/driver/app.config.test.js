import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import createConfig from './app.config.js';

const original = {
  profile: process.env.EAS_BUILD_PROFILE,
  platform: process.env.EAS_BUILD_PLATFORM,
  services: process.env.GOOGLE_SERVICES_JSON,
};

let fixtureDirectory;

function writeFirebaseFixture(packageName) {
  fixtureDirectory = mkdtempSync(join(tmpdir(), 'driver-firebase-test-'));
  const filename = join(fixtureDirectory, 'google-services.json');
  writeFileSync(filename, JSON.stringify({ client: [{
    client_info: { android_client_info: { package_name: packageName } },
  }] }));
  return filename;
}

afterEach(() => {
  if (fixtureDirectory) {
    rmSync(fixtureDirectory, { recursive: true, force: true });
    fixtureDirectory = undefined;
  }
  for (const [key, value] of [
    ['EAS_BUILD_PROFILE', original.profile],
    ['EAS_BUILD_PLATFORM', original.platform],
    ['GOOGLE_SERVICES_JSON', original.services],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('driver production Android build configuration', () => {
  it('fails instead of shipping a driver build without FCM', () => {
    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EAS_BUILD_PLATFORM = 'android';
    delete process.env.GOOGLE_SERVICES_JSON;

    expect(() => createConfig()).toThrow('GOOGLE_SERVICES_JSON');
  });

  it('does not require Android-only FCM configuration for an iOS build', () => {
    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EAS_BUILD_PLATFORM = 'ios';
    delete process.env.GOOGLE_SERVICES_JSON;

    expect(() => createConfig()).not.toThrow();
  });

  it('keeps preview Android builds usable before FCM is configured', () => {
    process.env.EAS_BUILD_PROFILE = 'preview';
    process.env.EAS_BUILD_PLATFORM = 'android';
    delete process.env.GOOGLE_SERVICES_JSON;

    expect(() => createConfig()).not.toThrow();
  });

  it.each(['production', 'rider-private'])('uses a matching FCM file for %s', (profile) => {
    process.env.EAS_BUILD_PROFILE = profile;
    process.env.EAS_BUILD_PLATFORM = 'android';
    const filename = writeFirebaseFixture('eg.sharmeats.driver');
    process.env.GOOGLE_SERVICES_JSON = filename;

    expect(createConfig().expo.android.googleServicesFile).toBe(filename);
  });
  it.each(['production', 'rider-private'])('rejects the customer Firebase file for %s', (profile) => {
    process.env.EAS_BUILD_PROFILE = profile;
    process.env.EAS_BUILD_PLATFORM = 'android';
    process.env.GOOGLE_SERVICES_JSON = writeFirebaseFixture('eg.sharmeats.customer');

    expect(() => createConfig()).toThrow('does not include the driver Android package');
  });
});
