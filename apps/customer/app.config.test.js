import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import createConfig from './app.config.js';
import eas from './eas.json';
import app from './app.json';

const original = {
  profile: process.env.EAS_BUILD_PROFILE,
  platform: process.env.EAS_BUILD_PLATFORM,
  maps: process.env.GOOGLE_MAPS_API_KEY_ANDROID,
  services: process.env.GOOGLE_SERVICES_JSON,
  fixtures: process.env.SHARMEATS_PRIVATE_QA_FIXTURES,
};

afterEach(() => {
  for (const [key, value] of [
    ['EAS_BUILD_PROFILE', original.profile],
    ['EAS_BUILD_PLATFORM', original.platform],
    ['GOOGLE_MAPS_API_KEY_ANDROID', original.maps],
    ['GOOGLE_SERVICES_JSON', original.services],
    ['SHARMEATS_PRIVATE_QA_FIXTURES', original.fixtures],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  delete process.env.SHARMEATS_PRIVATE_QA_FIXTURES;
  vi.stubEnv('SHARMEATS_DISTRIBUTION', undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('customer private fixtures', () => {
  it('does not opt public artifacts into fixtures', () => {
    delete process.env.EAS_BUILD_PROFILE;
    expect(createConfig().expo.extra.privateQaFixtures).toBe(false);
    expect(createConfig().expo.updates.enabled).not.toBe(false);
  });

  it('disables updates in an explicitly built disposable fixture app', () => {
    delete process.env.EAS_BUILD_PROFILE;
    process.env.SHARMEATS_PRIVATE_QA_FIXTURES = '1';
    expect(createConfig().expo.extra.privateQaFixtures).toBe(true);
    expect(createConfig().expo.updates.enabled).toBe(false);
  });

  it.each(['production', 'preview', 'development', 'direct'])('rejects fixture artifacts on the %s EAS profile', profile => {
    process.env.EAS_BUILD_PROFILE = profile;
    process.env.SHARMEATS_PRIVATE_QA_FIXTURES = '1';
    expect(() => createConfig()).toThrow('Private QA fixtures cannot be enabled in an EAS build');
  });
});

describe('website Android distribution', () => {
  const packageName = 'eg.sharmeats.customer.direct';
  let dir;
  function firebaseFile(file, packageId, project = 'production') {
    const path = join(dir, file);
    writeFileSync(path, JSON.stringify({
      project_info: { project_number: '123', project_id: project },
      client: [{
        client_info: { android_client_info: { package_name: packageId }, mobilesdk_app_id: '1:123:android:test' },
        api_key: [{ current_key: 'test-only' }],
      }],
    }));
    return path;
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'direct-config-'));
    const env = {
      ...eas.build.production.env, ...eas.build.direct.env,
      EAS_BUILD_PLATFORM: 'android', EAS_BUILD_PROFILE: 'direct',
      GOOGLE_SERVICES_JSON: firebaseFile('play.json', app.expo.android.package),
      GOOGLE_SERVICES_JSON_DIRECT: firebaseFile('direct.json', packageName),
      GOOGLE_MAPS_API_KEY_ANDROID: 'test-only',
      EXPO_PUBLIC_SUPABASE_ANON_KEY: 'test-only',
    };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uses local signing and an Android release APK on the production environment', () => {
    expect(eas.build.direct).toEqual({
      extends: 'production', distribution: 'internal', channel: 'direct',
      environment: 'production', credentialsSource: 'local',
      android: { buildType: 'apk' }, env: { SHARMEATS_DISTRIBUTION: 'direct' },
    });
    expect(eas.build.production.autoIncrement).toBe(true);
    expect(eas.cli.appVersionSource).toBe('local');
    expect(eas.submit.direct).toBeUndefined();
  });

  it('creates an unsigned Direct handoff only in the isolated Android job', () => {
    vi.stubEnv('EAS_BUILD_PROFILE', 'preview');
    vi.stubEnv('SHARMEATS_UNSIGNED_HANDOFF', '1');
    const { expo } = createConfig();
    expect(expo.android.package).toBe(packageName);
    expect(expo.android.versionCode).toBe(4);
    expect(expo.plugins).toContain('./plugins/withUnsignedHandoff');
    expect(eas.build.preview.withoutCredentials).toBe(true);
    expect(eas.build.preview.autoIncrement).toBe(false);
    vi.stubEnv('EAS_BUILD_PROFILE', 'production');
    expect(() => createConfig()).toThrow('signing handoff');
  });

  it('resolves the same package before the CLI has access to secrets and on the worker', () => {
    const { expo } = createConfig();
    expect(expo.name).toBe('Sharm Eats Direct');
    expect(expo.scheme).toBe('sharmeats-direct');
    expect(expo.runtimeVersion).toBe(`${app.expo.version}-direct`);
    expect(expo.updates.requestHeaders['expo-channel-name']).toBe(eas.build.direct.channel);
    expect(expo.updates.url).toBe(app.expo.updates.url);
    expect(expo.extra.eas.projectId).toBe(app.expo.extra.eas.projectId);
    expect(expo.extra.privateQaFixtures).toBe(false);
    expect(expo.android.googleServicesFile).toBe(join(dir, 'direct.json'));
    expect(expo.android.package).toBe(packageName);
    expect(expo.android.config.googleMaps.apiKey).toBe('test-only');
    for (const key of ['EAS_BUILD_PROFILE', 'EAS_BUILD_PLATFORM', 'GOOGLE_SERVICES_JSON_DIRECT', 'GOOGLE_MAPS_API_KEY_ANDROID']) {
      vi.stubEnv(key, undefined);
    }
    const local = createConfig().expo;
    expect(local.android.package).toBe(packageName);
    expect(local.runtimeVersion).toBe(expo.runtimeVersion);
    expect(local.android.googleServicesFile).toBeUndefined();
  });

  it('does not change Play identity or select the Direct Firebase client on a Play build', () => {
    vi.stubEnv('SHARMEATS_DISTRIBUTION', undefined);
    vi.stubEnv('EAS_BUILD_PROFILE', 'production');
    const { expo } = createConfig();
    expect(expo.android.package).toBe('eg.sharmeats.customer');
    expect(expo.android.googleServicesFile).toBe(join(dir, 'play.json'));
    expect(expo.scheme).toBe('sharmeats');
    expect(expo.runtimeVersion).toEqual({ policy: 'appVersion' });
    expect(expo.updates.requestHeaders).toBeUndefined();
  });

  it.each([
    ['GOOGLE_SERVICES_JSON_DIRECT', undefined], ['GOOGLE_MAPS_API_KEY_ANDROID', ''],
    ['EXPO_PUBLIC_SUPABASE_URL', 'https://staging.invalid'], ['EXPO_PUBLIC_USE_SUPABASE', 'false'],
    ['EXPO_PUBLIC_SUPABASE_ANON_KEY', undefined], ['EXPO_PUBLIC_PAYMENTS_CARD_ENABLED', 'true'],
    ['EXPO_PUBLIC_SCHEDULED_ORDERS_ENABLED', 'true'], ['EAS_BUILD_PROFILE', 'production'],
    ['EAS_BUILD_PLATFORM', 'ios'],
  ])('rejects an invalid %s on a worker', (key, value) => {
    vi.stubEnv(key, value);
    expect(() => createConfig()).toThrow();
  });

  it('rejects unreadable, wrong-package and different-project Firebase clients', () => {
    vi.stubEnv('GOOGLE_SERVICES_JSON_DIRECT', join(dir, 'missing.json'));
    expect(() => createConfig()).toThrow('Invalid Firebase config');
    vi.stubEnv('GOOGLE_SERVICES_JSON_DIRECT', join(dir, 'play.json'));
    expect(() => createConfig()).toThrow('Direct Android Firebase client');
    vi.stubEnv('GOOGLE_SERVICES_JSON_DIRECT', firebaseFile('other.json', packageName, 'staging'));
    expect(() => createConfig()).toThrow('same production Firebase project');
  });
});

describe('customer production build configuration', () => {
  it('fails Android production builds instead of shipping blank maps', () => {
    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EAS_BUILD_PLATFORM = 'android';
    delete process.env.GOOGLE_MAPS_API_KEY_ANDROID;
    process.env.GOOGLE_SERVICES_JSON = '/tmp/google-services.json';

    expect(() => createConfig()).toThrow('GOOGLE_MAPS_API_KEY_ANDROID');
  });

  it('fails Android production builds when push credentials are absent', () => {
    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EAS_BUILD_PLATFORM = 'android';
    process.env.GOOGLE_MAPS_API_KEY_ANDROID = 'maps-key';
    delete process.env.GOOGLE_SERVICES_JSON;

    expect(() => createConfig()).toThrow('GOOGLE_SERVICES_JSON');
  });

  it('does not fail an iOS production build on Android-only values', () => {
    // Both gated values are consumed only under expo.android. The EAS worker
    // evaluates this file with EAS_BUILD_PROFILE/PLATFORM set, so an unscoped
    // gate would break every iOS release AFTER upload — burning a capped build
    // credit for a key that build never reads.
    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EAS_BUILD_PLATFORM = 'ios';
    delete process.env.GOOGLE_MAPS_API_KEY_ANDROID;
    delete process.env.GOOGLE_SERVICES_JSON;

    expect(() => createConfig()).not.toThrow();
  });

  it('keeps local development optional and injects configured production values', () => {
    delete process.env.EAS_BUILD_PROFILE;
    delete process.env.EAS_BUILD_PLATFORM;
    delete process.env.GOOGLE_MAPS_API_KEY_ANDROID;
    delete process.env.GOOGLE_SERVICES_JSON;
    expect(createConfig().expo.android.config).toBeUndefined();
    expect(createConfig().expo.extra.androidMapsConfigured).toBe(false);

    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EAS_BUILD_PLATFORM = 'android';
    process.env.GOOGLE_MAPS_API_KEY_ANDROID = 'maps-key';
    process.env.GOOGLE_SERVICES_JSON = '/secure/google-services.json';
    const config = createConfig();
    expect(config.expo.extra.androidMapsConfigured).toBe(true);
    expect(config.expo.android.googleServicesFile).toBe('/secure/google-services.json');
    expect(config.expo.android.config.googleMaps.apiKey).toBe('maps-key');
  });
});
