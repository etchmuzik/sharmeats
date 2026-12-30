import { useMemo, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCallback } from 'react';
import { Icon } from '../src/components/Icon';
import { IconLabel } from '../src/components/IconLabel';
import { PrimaryButton } from '../src/components/PrimaryButton';
import { BackButton } from '../src/components/BackButton';
import { font, radius, shadow } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT, LOCALE_LABELS, ALL_LOCALES } from '../src/i18n';
import { useSession, type Locale, type Currency, type ThemeMode } from '../src/store/session';
import { selection, tap } from '../src/haptics';
import { ALL_CURRENCIES } from '../src/currency/fx';
import { db } from '../src/data';
import type { NotificationPrefs, NotificationPrefsPatch } from '../src/data/types';
import { formatQuietWindow } from '../src/lib/notificationPrefs';
import { syncLocaleToProfile } from '../src/lib/localeSync';
import { getReleaseInfo, formatReleaseLine } from '../src/lib/release';
import { usePushSettings } from '../src/hooks/usePushSettings';
import { radioAccessibilityState } from '../src/lib/accessibility';
import { useDirection } from '../src/lib/direction';

// 22:00–08:00 local. Sharm dines late, so a window starting much earlier would
// suppress offers during real ordering hours.
const DEFAULT_QUIET_START = 22;
const DEFAULT_QUIET_END = 8;

// System first: it is the default, and the one most people want.
const THEME_MODES: { key: ThemeMode; tKey: string }[] = [
  { key: 'system', tKey: 'profile.appearanceSystem' },
  { key: 'light', tKey: 'profile.appearanceLight' },
  { key: 'dark', tKey: 'profile.appearanceDark' },
];

export default function Settings() {
  return <AccountSettings key={useSession(s => s.favoriteIdentityVersion)} />;
}

function AccountSettings() {
  const colors = useThemeColors();
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const t = useT();
  const dir = useDirection();
  const locale = useSession((s) => s.locale);
  const setLocale = useSession((s) => s.setLocale);
  const currency = useSession((s) => s.currency);
  const setCurrency = useSession((s) => s.setCurrency);
  const themeMode = useSession((s) => s.themeMode);
  const setThemeMode = useSession((s) => s.setThemeMode);
  // Turning this on never prompts: Home only reuses an existing OS grant.
  const nearbySuggestions = useSession((s) => s.nearbySuggestionsEnabled);
  const setNearbySuggestions = useSession((s) => s.setNearbySuggestions);
  const [allergyCount, setAllergyCount] = useState<number>();
  const [prefs, setPrefs] = useState<NotificationPrefs | null>();
  const [prefsRevision, setPrefsRevision] = useState(0);
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [writeFailed, setWriteFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const push = usePushSettings();

  // Release identity is fixed for the lifetime of the process — resolve once.
  const release = useMemo(() => getReleaseInfo(), []);
  const updateLabel = release.isEmbedded ? t('settings.embeddedBuild') : release.updateId
    ? t('settings.appliedUpdate', { id: release.updateId.slice(0, 8) }) : t('settings.unknownUpdate');

  const copyDiagnostics = useCallback(async () => {
    // The full commit, not the shortened display form: support needs the value
    // that can actually be looked up in git.
    const detail = [
      formatReleaseLine(release),
      release.commit ? `commit: ${release.commit}` : null,
      release.runtimeVersion ? `runtime: ${release.runtimeVersion}` : null,
      release.updateId ? `update: ${release.updateId}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    await Clipboard.setStringAsync(detail);
    tap();
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [release]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setAllergyCount(undefined);
      db.user.getMe().then((u) => { if (active) setAllergyCount(u.allergyProfile?.length ?? 0); })
        .catch(() => { if (active) setAllergyCount(undefined); });
      return () => { active = false; };
    }, []),
  );

  useFocusEffect(useCallback(() => {
    let cancelled = false;
    setPrefs(undefined);
    setWriteFailed(false);
    db.user
      .getNotificationPrefs()
      .then((p) => {
        if (!cancelled) setPrefs(p);
      })
      .catch(() => { if (!cancelled) setPrefs(null); });
    return () => {
      cancelled = true;
    };
  }, [prefsRevision]));

  const savePrefs = async (patch: NotificationPrefsPatch) => {
    if (!prefs || prefsBusy) return;
    setWriteFailed(false);
    setPrefsBusy(true);
    selection();
    try {
      const saved = await db.user.setNotificationPrefs(patch);
      setPrefs(saved);
    } catch {
      // A network failure may also mean the write succeeded but its response
      // was lost. Ask for a fresh read before showing any preference value.
      setWriteFailed(true);
      setPrefs(null);
    } finally {
      setPrefsBusy(false);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.head, { paddingTop: insets.top + 12 }]}>
        <BackButton />
        <Text style={styles.title}>{t('settings.title')}</Text>
        <View style={{ width: 38 }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 60 + insets.bottom }}>
        <View style={styles.card}>
          <IconLabel icon="globe" size={20} style={styles.cardTitle}>{t('profile.language')}</IconLabel>
          <View style={{ marginTop: 10, gap: 6 }}>
            {ALL_LOCALES.map((l) => {
              const isSel = locale === l;
              return (
                <Pressable
                  key={l}
                  onPress={() => {
                    selection();
                    setLocale(l as Locale);
                    // [202 F-03] Also tell the SERVER, which composes every push
                    // from users.locale — that column was stuck at its 'ar'
                    // signup default, so notifications ignored this choice.
                    // Best-effort: never blocks the tap.
                    void syncLocaleToProfile(l as Locale);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={radioAccessibilityState(isSel)}
                  accessibilityLabel={LOCALE_LABELS[l]}
                  style={[styles.row, dir.row, isSel && styles.rowActive]}>
                  <Text style={[styles.rowText, dir.text, isSel && { color: colors.accent, fontWeight: font.weights.bold }]}>
                    {LOCALE_LABELS[l]}
                  </Text>
                  {isSel && <Icon name="check" size={18} color={colors.accent} />}
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          <IconLabel icon="currency" size={20} style={styles.cardTitle}>{t('profile.currency')}</IconLabel>
          <View style={{ marginTop: 10, gap: 6 }}>
            {ALL_CURRENCIES.map((c) => {
              const isSel = currency === c;
              return (
                <Pressable
                  key={c}
                  onPress={() => {
                    selection();
                    setCurrency(c as Currency);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={radioAccessibilityState(isSel)}
                  accessibilityLabel={c}
                  style={[styles.row, dir.row, isSel && styles.rowActive]}>
                  <Text style={[styles.rowText, dir.text, isSel && { color: colors.accent, fontWeight: font.weights.bold }]}>
                    {c}
                  </Text>
                  {isSel && <Icon name="check" size={18} color={colors.accent} />}
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.card}>
          <IconLabel icon="appearance" size={20} style={styles.cardTitle}>{t('profile.appearance')}</IconLabel>
          <View style={{ marginTop: 10, gap: 6 }}>
            {THEME_MODES.map((m) => {
              const isSel = themeMode === m.key;
              return (
                <Pressable
                  key={m.key}
                  onPress={() => {
                    selection();
                    setThemeMode(m.key);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={radioAccessibilityState(isSel)}
                  accessibilityLabel={t(m.tKey)}
                  style={[styles.row, dir.row, isSel && styles.rowActive]}>
                  <Text style={[styles.rowText, dir.text, isSel && { color: colors.accent, fontWeight: font.weights.bold }]}>
                    {t(m.tKey)}
                  </Text>
                  {isSel && <Icon name="check" size={18} color={colors.accent} />}
                </Pressable>
              );
            })}
          </View>
          <Text style={[styles.prefHint, dir.text, { paddingHorizontal: 10 }]}>{t('profile.appearanceHint')}</Text>
        </View>

        <Pressable
          onPress={() => {
            tap();
            router.push('/settings/allergies');
          }}
          accessibilityRole="button"
          accessibilityLabel={t('profile.allergies')}
          style={styles.card}>
          <View style={[styles.allergyRow, dir.row]}>
            <IconLabel icon="warning" size={20} style={styles.cardTitle}>{t('profile.allergies')}</IconLabel>
            {allergyCount === undefined ? <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={18} /> : allergyCount > 0
              ? <Text style={styles.allergyCount}>{t('allergy.savedCount', { n: allergyCount })}</Text>
              : <Icon name="add" size={20} color={colors.accent} />}
          </View>
        </Pressable>

        <View style={styles.card}>
          <IconLabel icon="location" size={20} style={styles.cardTitle}>{t('settings.location')}</IconLabel>
          <View style={[styles.prefRow, dir.row, { marginTop: 10 }]}>
            <View style={styles.prefLabel}>
              <Text style={[styles.rowText, dir.text]}>{t('settings.nearbySuggestions')}</Text>
              <Text style={[styles.prefHint, dir.text]}>{t('settings.nearbySuggestionsHint')}</Text>
            </View>
            <Switch
              testID="settings-nearby-suggestions"
              value={nearbySuggestions}
              onValueChange={(v) => { selection(); setNearbySuggestions(v); }}
              trackColor={{ false: colors.line2, true: colors.accent }}
              accessibilityLabel={t('settings.nearbySuggestions')}
            />
          </View>
        </View>
        <View style={styles.card}>
          <IconLabel icon="bell" size={20} style={styles.cardTitle}>{t('profile.notifications')}</IconLabel>

          {push.notice === 'blocked' ? (
            <View style={styles.blockedBox}>
              <Text style={[styles.blockedTitle, dir.text]}>{t('push.blockedTitle')}</Text>
              <Text style={[styles.prefHint, dir.text]}>{t('push.blockedBody')}</Text>
              <Pressable
                onPress={() => {
                  tap();
                  void Linking.openSettings();
                }}
                accessibilityRole="button"
              >
                <IconLabel icon="settings" style={styles.blockedLink}>{t('push.openSettings')}</IconLabel>
              </Pressable>
            </View>
          ) : push.notice ? (
            <View style={styles.blockedBox}>
              <Text style={[styles.prefHint, dir.text]} accessibilityLiveRegion="polite">
                {t(push.notice === 'retry' ? 'push.enableFailed' : 'push.enableBody')}
              </Text>
              <Pressable
                testID="settings-enable-notifications"
                onPress={push.enable}
                disabled={push.busy}
                accessibilityRole="button"
                accessibilityState={{ disabled: push.busy, busy: push.busy }}
              >
                <IconLabel icon={push.notice === 'retry' ? 'refresh' : 'bell'} style={styles.blockedLink}>
                  {t(push.notice === 'retry' ? 'common.retry' : 'push.primerAllow')}
                </IconLabel>
              </Pressable>
            </View>
          ) : null}

          <Text style={[styles.prefHint, dir.text]}>{t('profile.notificationsEssential')}</Text>
          {push.canTest && (
            <View style={{ marginTop: 12, gap: 6 }}>
              <PrimaryButton
                testID="settings-test-notifications"
                label={t('push.testButton')}
                variant="secondary"
                icon="bell"
                onPress={push.test}
                disabled={push.coolingDown}
                loading={push.busy}
              />
              {push.testResult && (
                <Text style={[styles.prefHint, dir.text]} accessibilityLiveRegion="polite" accessibilityRole="alert">
                  {t(`push.test.${push.testResult}`)}
                </Text>
              )}
            </View>
          )}
          {prefs === undefined ? (
            <Text style={[styles.prefHint, dir.text]}>{t('common.loading')}</Text>
          ) : !prefs ? (
            <View style={{ gap: 10 }}>
              <Text accessibilityRole="alert" style={[styles.prefHint, dir.text]}>
                {t(writeFailed ? 'profile.notificationsSaveFailed' : 'common.error')}
              </Text>
              <PrimaryButton icon="refresh" variant="secondary" label={t('common.retry')}
                onPress={() => setPrefsRevision(revision => revision + 1)} />
            </View>
          ) : <>
          <View style={[styles.prefRow, dir.row, { marginTop: 10 }]}>
            <View style={styles.prefLabel}>
              <Text style={[styles.rowText, dir.text]}>{t('profile.notificationsOrderUpdates')}</Text>
              <Text style={[styles.prefHint, dir.text]}>{t('profile.notificationsOrderUpdatesHint')}</Text>
            </View>
            <Switch
              value={prefs.transactional}
              disabled={prefsBusy}
              onValueChange={(v) => savePrefs({ transactional: v })}
              trackColor={{ false: colors.line2, true: colors.accent }}
              accessibilityLabel={t('profile.notificationsOrderUpdates')}
            />
          </View>

          <View style={[styles.prefRow, dir.row]}>
            <View style={styles.prefLabel}>
              <Text style={[styles.rowText, dir.text]}>{t('profile.notificationsPromotions')}</Text>
              <Text style={[styles.prefHint, dir.text]}>{t('profile.notificationsPromotionsHint')}</Text>
            </View>
            <Switch
              value={prefs.marketing}
              disabled={prefsBusy}
              onValueChange={(v) => savePrefs({ marketing: v })}
              trackColor={{ false: colors.line2, true: colors.accent }}
              accessibilityLabel={t('profile.notificationsPromotions')}
            />
          </View>

          {/* Quiet hours only affect promotions, so offering them while
              promotions are off would be a control with nothing to control. */}
          {prefs.marketing ? (
            <View style={[styles.prefRow, dir.row]}>
              <View style={styles.prefLabel}>
                <Text style={[styles.rowText, dir.text]}>{t('profile.notificationsQuietHours')}</Text>
                <Text style={[styles.prefHint, dir.text]}>{t('profile.notificationsQuietHoursHint')}</Text>
              </View>
              <Switch
                value={prefs.quietHoursStart !== null}
                disabled={prefsBusy}
                onValueChange={(v) =>
                  savePrefs(
                    v
                      ? { quietHoursStart: DEFAULT_QUIET_START, quietHoursEnd: DEFAULT_QUIET_END }
                      : { clearQuietHours: true },
                  )
                }
                trackColor={{ false: colors.line2, true: colors.accent }}
                accessibilityLabel={t('profile.notificationsQuietHours')}
              />
            </View>
          ) : null}

          {prefs.marketing && formatQuietWindow(prefs, locale) ? (
            <Text style={[styles.quietWindow, dir.text]}>{formatQuietWindow(prefs, locale)}</Text>
          ) : null}
          </>}
        </View>

        {/* Build diagnostics (package 01 §3).
            Long-press copies the whole block: support needs to RECEIVE this,
            and a customer reading a build number down the phone gets it wrong.
            Deliberately last and visually quiet — operators need it, ordinary
            customers should not trip over it. */}
        <Pressable
          onLongPress={copyDiagnostics}
          delayLongPress={600}
          accessibilityRole="button"
          accessibilityLabel={t('settings.buildInfo')}
          accessibilityHint={t('settings.buildInfoCopyHint')}
          style={styles.card}>
          <IconLabel icon={copied ? 'check' : 'copy'} style={styles.cardTitle}>{t('settings.buildInfo')}</IconLabel>
          <Text style={styles.buildLine} selectable>
            {formatReleaseLine(release, updateLabel)}
          </Text>
          <Text style={[styles.prefHint, dir.text]}>
            {copied ? t('settings.buildInfoCopied') : t('settings.buildInfoCopyHint')}
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  head: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { fontSize: font.sizes['5xl'], fontWeight: font.weights.extrabold, letterSpacing: -0.4, color: colors.ink },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 14,
    ...shadow.soft,
  },
  cardTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: radius.md,
  },
  rowActive: { backgroundColor: colors.accentSoft },
  rowText: { fontSize: font.sizes.xl, color: colors.ink },
  prefRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 10,
  },
  prefLabel: { flex: 1 },
  prefHint: { fontSize: font.sizes.md, color: colors.ink3, marginTop: 2, lineHeight: 18 },
  quietWindow: {
    fontSize: font.sizes.lg,
    fontWeight: font.weights.bold,
    color: colors.ink2,
    paddingHorizontal: 10,
    paddingBottom: 6,
  },
  // Monospace so a build number read aloud or compared by eye is unambiguous
  // (l/1 and O/0 in a proportional face are a support-call hazard). Always LTR:
  // a SHA is not natural language and must not mirror under RTL.
  blockedBox: {
    marginTop: 10,
    padding: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.sand,
  },
  blockedTitle: {
    fontSize: font.sizes.lg,
    fontWeight: font.weights.bold,
    color: colors.ink,
    marginBottom: 4,
  },
  blockedLink: {
    marginTop: 8,
    fontSize: font.sizes.lg,
    fontWeight: font.weights.bold,
    color: colors.accent,
  },
  buildLine: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: font.sizes.md,
    color: colors.ink2,
    marginTop: 8,
    writingDirection: 'ltr',
  },
  allergyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  allergyCount: {
    fontSize: font.sizes.lg,
    color: colors.accent,
    fontWeight: font.weights.bold,
  },
}));
