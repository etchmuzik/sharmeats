import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { driverApplicationUrl, openDriverApplication } from '../driverApplication';
import { localeDirection, translate, type Locale } from '../i18n';
import { DriverApplicationLink } from './DriverApplicationLink';

const ui = vi.hoisted(() => ({
  locale: 'en' as Locale,
  platform: { OS: 'android' },
  openURL: vi.fn(),
  failed: false,
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: () => [ui.failed, (value: boolean) => { ui.failed = value; }],
}));
vi.mock('react-native', () => ({
  Linking: { openURL: ui.openURL },
  Platform: ui.platform,
  Pressable: 'Pressable', Text: 'Text', View: 'View',
}));
vi.mock('../i18n-context', () => ({
  useI18n: () => ({
    locale: ui.locale,
    direction: localeDirection(ui.locale),
    t: (key: Parameters<typeof translate>[1]) => translate(ui.locale, key),
  }),
}));
vi.mock('../themeProvider', () => ({
  useThemeColors: () => ({ accentText: '#333', ink2: '#444', redText: '#d00' }),
}));

function render() {
  const children = DriverApplicationLink().props.children;
  return { button: children[0].props, hint: children[1].props.children, alert: children[2]?.props };
}
beforeEach(() => {
  ui.locale = 'en'; ui.platform.OS = 'android'; ui.failed = false;
  ui.openURL.mockReset().mockResolvedValue(undefined);
});

describe('driver application entry point', () => {
  it.each([
    ['android', 'ar', 'قدّم للعمل كمندوب توصيل'],
    ['ios', 'en', 'Apply to become a driver'],
  ] as const)('opens the official HTTPS route on %s in %s', async (platform, locale, label) => {
    ui.platform.OS = platform;
    ui.locale = locale;
    const { button, hint } = render();
    expect(button.testID).toBe('driver-apply-button');
    expect(button.accessibilityRole).toBe('link');
    expect(button.accessibilityLabel).toBe(label);
    expect(button.accessibilityHint).toBe(hint);
    button.onPress();
    await vi.waitFor(() => expect(ui.openURL).toHaveBeenCalledExactlyOnceWith('https://sharmeats.com/drive/?lang=' + locale));
    expect(render().alert).toBeUndefined();
  });
  it('the fixed route includes no account data or arbitrary query parameters', async () => {
    for (const locale of ['en', 'ar'] as const) {
      const url = new URL(driverApplicationUrl(locale));
      expect(url.origin).toBe('https://sharmeats.com');
      expect(url.pathname).toBe('/drive/');
      expect([...url.searchParams]).toEqual([['lang', locale]]);
      expect(url.hash).toBe('');
    }
    expect(driverApplicationUrl('ar&email=test@example.invalid' as Locale)).toBe('https://sharmeats.com/drive/?lang=en');
    expect(await openDriverApplication('en')).toBe(true);
    expect(ui.openURL).toHaveBeenCalledExactlyOnceWith('https://sharmeats.com/drive/?lang=en');
  });
  it('shows a localized accessible error and allows retry without changing auth state', async () => {
    ui.locale = 'ar';
    ui.openURL.mockRejectedValueOnce(new Error('browser unavailable'));
    render().button.onPress();
    await vi.waitFor(() => expect(render().alert).toMatchObject({
      accessibilityRole: 'alert', children: translate('ar', 'signin.applyError'),
    }));
    render().button.onPress();
    await vi.waitFor(() => expect(render().alert).toBeUndefined());
    expect(ui.openURL).toHaveBeenCalledTimes(2);
  });
  it('mounts separately from sign-in and support at the actual logged-out route', () => {
    const source = readFileSync(new URL('../../app/signin.tsx', import.meta.url), 'utf8');
    expect(source).toContain('await signInWithPassword(email, password)');
    expect(source).toContain('testID="driver-signin-button"');
    expect(source).toMatch(/<DriverApplicationLink \/>[\s\S]*testID="driver-whatsapp-help"/);
    expect(source).not.toMatch(/name="demo"|['"]\/demo['"]/);
  });
});
