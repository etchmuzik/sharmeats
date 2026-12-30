import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createConfig from './app.config.js';
import eas from './eas.json';

const keys = [
  'EAS_BUILD_PROFILE', 'EAS_BUILD_PLATFORM', 'SHARMEATS_RIDER_PRIVATE', 'EXPO_PUBLIC_RIDER_PRIVATE_BUILD',
  'GOOGLE_SERVICES_JSON', 'EXPO_PUBLIC_SUPABASE_URL',
  'EXPO_PUBLIC_USE_SUPABASE', 'EXPO_PUBLIC_SUPABASE_ANON_KEY',
];
const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const ref = 'ilqpsebcfbaoaogimhud';
const token = (claims) => 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
const good = {
  project_info: { project_id: 'sharm-eats', project_number: '1' },
  client: [{ client_info: { android_client_info: { package_name: 'eg.sharmeats.driver' }, mobilesdk_app_id: 'fixture-app' }, api_key: [{ current_key: 'fixture' }] }],
};
let directory;
const installFirebase = value => writeFileSync(process.env.GOOGLE_SERVICES_JSON, JSON.stringify(value));
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'rider-private-config-'));
  process.env.EAS_BUILD_PROFILE = 'rider-private';
  process.env.EAS_BUILD_PLATFORM = 'android';
  process.env.SHARMEATS_RIDER_PRIVATE = '1';
  process.env.EXPO_PUBLIC_RIDER_PRIVATE_BUILD = '1';
  process.env.GOOGLE_SERVICES_JSON = join(directory, 'firebase.json');
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://' + ref + '.supabase.co';
  process.env.EXPO_PUBLIC_USE_SUPABASE = 'true';
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = token({ ref, role: 'anon' });
  installFirebase(good);
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

describe('signed private production rider release', () => {
  it('inherits production settings, selects existing remote signing and isolates OTA', () => {
    const profile = eas.build['rider-private'];
    expect(profile).toMatchObject({ extends: 'production', environment: 'production', distribution: 'internal', channel: 'rider-private', credentialsSource: 'remote', android: { buildType: 'apk', resourceClass: 'medium' } });
    const config = createConfig().expo;
    expect(config.android.package).toBe('eg.sharmeats.driver');
    expect(config.android.googleServicesFile).toBe(process.env.GOOGLE_SERVICES_JSON);
    expect(config.runtimeVersion).toBe(config.version + '-rider-private');
    expect(config.updates.enabled).toBe(false);
    expect(config.updates.requestHeaders['expo-channel-name']).toBe('rider-private');
    expect(config.android.permissions).toContain('android.permission.ACCESS_BACKGROUND_LOCATION');
  });
  it('requires the private no-review marker on the build worker', () => {
    delete process.env.EXPO_PUBLIC_RIDER_PRIVATE_BUILD;
    expect(() => createConfig()).toThrow('disable review shifts');
  });
  it('refuses iOS and nonprivate profiles', () => {
    process.env.EAS_BUILD_PLATFORM = 'ios';
    expect(() => createConfig()).toThrow('dedicated Android profile');
    process.env.EAS_BUILD_PLATFORM = 'android';
    process.env.EAS_BUILD_PROFILE = 'preview';
    expect(() => createConfig()).toThrow('dedicated Android profile');
  });
  it('rejects missing, unreadable and malformed FCM files', () => {
    rmSync(process.env.GOOGLE_SERVICES_JSON);
    expect(() => createConfig()).toThrow('readable Firebase');
    writeFileSync(process.env.GOOGLE_SERVICES_JSON, '{');
    expect(() => createConfig()).toThrow('readable Firebase');
    delete process.env.GOOGLE_SERVICES_JSON;
    expect(() => createConfig()).toThrow('GOOGLE_SERVICES_JSON');
  });
  it('rejects staging Firebase and wrong package or incomplete client', () => {
    installFirebase({ ...good, project_info: { project_id: 'other', project_number: '2' } });
    expect(() => createConfig()).toThrow('production driver Android client');
    installFirebase({ ...good, client: [{client_info:{ android_client_info:{ package_name:'eg.sharmeats.driver.staging' }}}] });
    expect(() => createConfig()).toThrow('production driver Android client');
    installFirebase({ ...good, client: [] });
    expect(() => createConfig()).toThrow('production driver Android client');
  });
  it('rejects a different or disabled backend and privileged keys', () => {
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://invalid.example';
    expect(() => createConfig()).toThrow('production backend');
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://' + ref + '.supabase.co';
    delete process.env.EXPO_PUBLIC_USE_SUPABASE;
    expect(() => createConfig()).toThrow('production backend');
    process.env.EXPO_PUBLIC_USE_SUPABASE = 'true';
    for (const claims of [{ref,role:'service_role'}, {ref:'staging',role:'anon'}]) {
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = token(claims);
      expect(() => createConfig()).toThrow('production public anon key');
    }
    delete process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
    expect(() => createConfig()).toThrow('existing public Supabase anon JWT');
  });
  it('does not change other build runtime or OTA config', () => {
    delete process.env.SHARMEATS_RIDER_PRIVATE;
    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EAS_BUILD_PLATFORM = 'ios';
    const config = createConfig().expo;
    expect(config.runtimeVersion).toEqual({policy:'appVersion'});
    expect(config.updates.enabled).toBeUndefined();
    expect(config.updates.requestHeaders).toBeUndefined();
  });
});
