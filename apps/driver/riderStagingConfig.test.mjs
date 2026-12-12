import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'vitest';
import appJson from './app.json';
import eas from './eas.json';

const { build: profiles } = eas;

const project = 'pyrncwbdavitwbmnnfds';
const pkg = 'eg.sharmeats.driver.staging';
const validFirebase = {
  project_info: { project_id: 'sharm-location-staging' },
  client: [{ client_info: { android_client_info: { package_name: pkg }, mobilesdk_app_id: 'fixture-id' } }],
};
const key = (ref = project, role = 'anon') =>
  'header.' + Buffer.from(JSON.stringify({ ref, role })).toString('base64url') + '.signature';
function resolve(override = {}, firebase = validFirebase) {
  const env = {
    ...profiles['rider-staging'].env,
    EAS_BUILD: 'true',
    EAS_BUILD_PROFILE: 'rider-staging',
    EAS_BUILD_PLATFORM: 'android',
    RIDER_STAGING_SUPABASE_ANON_KEY: key(),
    RIDER_STAGING_FIREBASE_PROJECT_ID: 'sharm-location-staging',
    RIDER_STAGING_GOOGLE_SERVICES_JSON: '/firebase-staging.json',
    ...override,
  };
  const moduleFixture = { exports: {} };
  vm.runInNewContext(readFileSync(new URL('./app.config.js', import.meta.url), 'utf8'), {
    Buffer,
    process: { env },
    require: (specifier) => {
      if (specifier === 'node:fs') return { readFileSync: () => JSON.stringify(firebase) };
      if (specifier === './app.json') return appJson;
      throw new Error('Unexpected import');
    },
    module: moduleFixture,
  });
  return moduleFixture.exports().expo;
}

test('rider staging APK cannot replace production and keeps GPS/push setup without OTA', () => {
  const config = resolve();
  assert.equal(config.android.package, pkg);
  assert.notEqual(config.scheme, appJson.expo.scheme);
  assert.equal(config.updates.enabled, false);
  assert.equal(config.extra.riderStaging.url, 'https://' + project + '.supabase.co');
  assert.equal(resolve({ EXPO_PUBLIC_SUPABASE_ANON_KEY: 'unrelated-preview-value' }).extra.riderStaging.anonKey, key());
  assert.ok(config.android.permissions.includes('android.permission.ACCESS_BACKGROUND_LOCATION'));
  assert.ok(config.plugins.includes('expo-notifications'));
  assert.equal(config.android.googleServicesFile, '/firebase-staging.json');
  assert.equal(profiles['rider-staging'].android.buildType, 'apk');
  assert.equal(profiles['rider-staging'].distribution, 'internal');
});

test('local Expo credential lookup resolves staging package without a secret file', () =>
  assert.equal(resolve({ EAS_BUILD: undefined, EAS_BUILD_PROFILE: undefined, RIDER_STAGING_GOOGLE_SERVICES_JSON: undefined }).android.package, pkg));

test('staging refuses other backends, privileged keys, non-Android and wrong or missing FCM', () => {
  assert.throws(() => resolve({ EXPO_PUBLIC_SUPABASE_URL: 'https://ilqpsebcfbaoaogimhud.supabase.co' }), /exact Supabase staging URL/);
  assert.throws(() => resolve({ RIDER_STAGING_SUPABASE_ANON_KEY: key('wrong-project') }), /anon key for the staging project/);
  assert.throws(() => resolve({ RIDER_STAGING_SUPABASE_ANON_KEY: key(project, 'service_role') }), /privileged/);
  assert.throws(() => resolve({ RIDER_STAGING_SUPABASE_ANON_KEY: undefined }), /legacy anon JWT/);
  assert.throws(() => resolve({ EXPO_PUBLIC_SHARMEATS_RIDER_STAGING: undefined }), /do not match/);
  assert.throws(() => resolve({ EAS_BUILD_PLATFORM: 'ios' }), /Android-only/);
  assert.throws(() => resolve({ RIDER_STAGING_GOOGLE_SERVICES_JSON: undefined }), /requires configured Firebase/);
  assert.throws(() => resolve({ RIDER_STAGING_FIREBASE_PROJECT_ID: 'wrong-project' }), /wrong project/);
  assert.throws(() => resolve({}, { ...validFirebase, client: [] }), /no client/);
});

test('current production profile still uses its existing package and FCM variable', () => {
  const env = { EXPO_PUBLIC_SHARMEATS_RIDER_STAGING: undefined, EAS_BUILD_PROFILE: 'production' };
  assert.throws(() => resolve(env), /GOOGLE_SERVICES_JSON/);
  const config = resolve({ ...env, GOOGLE_SERVICES_JSON: '/firebase-production.json' });
  assert.equal(config.android.package, appJson.expo.android.package);
  assert.equal(config.android.googleServicesFile, '/firebase-production.json');
  assert.equal(config.updates.url, appJson.expo.updates.url);
});
