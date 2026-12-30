import { describe, expect, it } from 'vitest';
import appJson from './app.json';

// Expo's Android template asks for "draw over other apps" (SYSTEM_ALERT_WINDOW),
// and expo-image-picker asks for the microphone unless told not to. The app uses
// neither, so both stay blocked and the install screen lists only what it needs.
const { android, plugins } = appJson.expo;

describe('restaurant permissions', () => {
  it('blocks "draw over other apps" on Android', () => {
    expect(android.blockedPermissions).toContain('android.permission.SYSTEM_ALERT_WINDOW');
    expect(android.permissions ?? []).not.toContain('android.permission.SYSTEM_ALERT_WINDOW');
  });

  it('asks for no microphone on either platform', () => {
    expect(android.blockedPermissions).toContain('android.permission.RECORD_AUDIO');
    expect(android.permissions ?? []).not.toContain('android.permission.RECORD_AUDIO');
    const picker = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-image-picker');
    expect(picker?.[1]?.microphonePermission).toBe(false);
  });
});
