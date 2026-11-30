import { beforeEach, expect, it, vi } from 'vitest';
import { nativeMapUnconfigured } from './nativeMaps';

const environment = vi.hoisted(() => ({
  os: 'android', configured: undefined as boolean | undefined, updates: true, embedded: true,
}));
vi.mock('react-native', () => ({ Platform: { get OS() { return environment.os; } } }));
vi.mock('expo-constants', () => ({
  default: { get expoConfig() { return { extra: { androidMapsConfigured: environment.configured } }; } },
}));
vi.mock('expo-updates', () => ({
  get isEnabled() { return environment.updates; },
  get isEmbeddedLaunch() { return environment.embedded; },
}));
beforeEach(() => Object.assign(environment, { os: 'android', configured: undefined, updates: true, embedded: true }));

it('uses the fallback only for known keyless native Android builds', () => {
  expect(nativeMapUnconfigured()).toBe(false);
  environment.configured = true;
  expect(nativeMapUnconfigured()).toBe(false);
  environment.configured = false;
  expect(nativeMapUnconfigured()).toBe(true);
  environment.os = 'ios';
  expect(nativeMapUnconfigured()).toBe(false);
});

it('keeps a downloaded update from overriding the installed Android SDK configuration', () => {
  environment.configured = false;
  environment.embedded = false;
  expect(nativeMapUnconfigured()).toBe(false);
  environment.updates = false;
  expect(nativeMapUnconfigured()).toBe(true);
});
