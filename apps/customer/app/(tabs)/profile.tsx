import { useTabsClearance, useTabsScroll } from '../../src/navigation/TabsScroll';
import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { font, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { Icon, type IconName } from '../../src/components/Icon';
import { formatLocalizedNumber, useT, LOCALE_LABELS } from '../../src/i18n';
import { useDirection } from '../../src/lib/direction';
import { useSession } from '../../src/store/session';
import { tap, warn } from '../../src/haptics';
import { db } from '../../src/data';
import { PrimaryButton } from '../../src/components/PrimaryButton';
import { LegalRows } from '../../src/components/LegalRows';
import { useInboxBadge } from '../../src/hooks/useInboxBadge';
import { useUnreadBadges } from '../../src/hooks/useUnreadBadges';
import type { User } from '../../src/data/types';
import { transitionIdentity } from '../../src/lib/identityTeardown';
import { ACCOUNT_ROUTES } from '../../src/navigation/mainNavigation';

interface Row {
  icon: IconName;
  label: string;
  value?: string;
  badge?: number;
  onPress: () => void;
  destructive?: boolean;
}

export default function ProfileTab() {
  const colors = useThemeColors();
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const onTabsScroll = useTabsScroll();
  const clearance = useTabsClearance();
  const t = useT();
  const dir = useDirection();
  const locale = useSession((s) => s.locale);
  const currency = useSession((s) => s.currency);
  const phone = useSession((s) => s.phone);
  const [profile, setProfile] = useState<{ owner: string | null; user: User } | null>(null);
  const me = profile?.owner === phone ? profile.user : null;
  const unread = useUnreadBadges();
  const inbox = useInboxBadge();

  useFocusEffect(useCallback(() => {
    let current = true;
    db.user.getMe().then(user => {
      if (current) setProfile({ owner: phone, user });
    }).catch(() => {});
    return () => { current = false; };
  }, [phone]));

  const displayName = me?.displayName && me.displayName !== 'Guest' ? me.displayName : null;
  const guest = !phone || phone === 'guest';
  const profilePhone = guest ? null : phone;

  const account: Row[] = [
    ...(inbox.enabled ? [{ icon: 'bell' as const, label: t('inbox.title'), badge: inbox.count, onPress: () => router.push('/inbox') }] : []),
    { icon: 'edit', label: t('profile.editProfile'), onPress: () => router.push('/edit-profile') },
    { icon: 'location', label: t('profile.addresses'), onPress: () => router.push('/address/picker') },
    { icon: 'warning', label: t('profile.allergies'), onPress: () => router.push('/settings/allergies') },
    { icon: 'globe', label: t('journey.preferences'), value: LOCALE_LABELS[locale] + ' · ' + currency, onPress: () => router.push('/settings') },
  ];
  const savings: Row[] = [
    { icon: 'favorite', label: t('saved.title'), onPress: () => router.push('/saved') },
    {
      icon: 'gift',
      label: t('rewards.title'),
      onPress: () => router.push(ACCOUNT_ROUTES.rewards),
    },
    { icon: 'share', label: t('profile.invite'), onPress: () => router.push('/invite') },
  ];
  const help: Row[] = [
    { icon: 'chat', label: t('profile.support'), badge: unread.support, onPress: () => router.push('/support') },
    { icon: 'help', label: t('profile.help'), onPress: () => router.push('/help') },
    {
      icon: 'signout',
      label: t('profile.signOut'),
      onPress: async () => {
        // ONE awaited transition, shared with account deletion. This screen used
        // to unregister push and clear the Zustand session but never called
        // Supabase signOut() — so the SDK kept valid tokens for the departing
        // account — and never cleared the cart, leaving the previous person's
        // item names, notes and allergen selections on a shared device.
        //
        // Awaited before navigating: the next screen must not mount while the
        // old identity's state is still live.
        const result = await transitionIdentity();
        if (!result.isolationComplete) {
          // A credential or a cached basket survived. Navigating to onboarding
          // would present the device as handed over while the previous person's
          // data is still on it. Tell the truth and stay put so the customer can
          // retry — they are still signed in, which is the accurate state.
          warn();
          Alert.alert(t('profile.signOut'), t('profile.signOutIncomplete'));
          return;
        }
        router.replace('/onboarding');
      },
      destructive: true,
    },
    {
      // Apple Guideline 5.1.1(v): apps with account creation must offer
      // in-app account deletion. Routes to a dedicated confirmation screen.
      icon: 'trash',
      label: t('profile.deleteAccount'),
      onPress: () => router.push('/delete-account'),
      destructive: true,
    },
  ];

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <ScrollView style={{ marginTop: insets.top }} onScroll={onTabsScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingBottom: Math.max(120 + insets.bottom, clearance) }}>
        <View style={[styles.head, { paddingTop: 14 }]}>
          <View style={styles.avatar}>
            {displayName ? (
              <Text style={styles.avatarInitial}>{displayName.charAt(0).toUpperCase()}</Text>
            ) : (
              <Icon name="person" size={40} color={colors.sea} />
            )}
          </View>
          <Text style={styles.name}>{displayName ?? profilePhone ?? t('profile.guest')}</Text>
          {guest && <PrimaryButton style={{marginTop: 12}} icon="signIn" label={t('journey.signin')} onPress={() => router.push('/signin')} />}
          {!!displayName && !!profilePhone && <Text style={styles.phone}>{profilePhone}</Text>}
        </View>

        {[
          { title: t('profile.title'), rows: account },
          { title: t('journey.savings'), rows: savings },
          { title: t('profile.help'), rows: help },
        ].map(({title, rows}) => <View key={title}>
          <Text accessibilityRole="header" style={[styles.sectionLabel, dir.text]}>{title}</Text>
          <View style={styles.section}>
          {rows.map((r, i) => (
            <Pressable
              key={r.label}
              onPress={() => {
                tap();
                r.onPress();
              }}
              accessibilityRole="button"
              accessibilityLabel={r.badge ? r.label + ', ' + t('profile.unread', { count: r.badge }) : r.value ? `${r.label}, ${r.value}` : r.label}
              style={({ pressed }) => [
                styles.row,
                dir.row,
                i < rows.length - 1 && { borderBottomWidth: 1, borderBottomColor: colors.line },
                pressed && { backgroundColor: colors.bgSoft },
              ]}>
              <View style={styles.rowIcon}>
                <Icon name={r.icon} size={20} color={r.destructive ? colors.red : colors.ink2} />
              </View>
              <Text style={[styles.rowLabel, dir.text, r.destructive && { color: colors.red }]}>
                {r.label}
              </Text>
              {r.value && <Text style={styles.rowValue}>{r.value}</Text>}
              {r.badge != null && r.badge > 0 && (
                <View style={styles.rowBadge} accessibilityLabel={t('profile.unread', { count: r.badge })}>
                  <Text style={styles.rowBadgeText}>{formatLocalizedNumber(r.badge, locale)}</Text>
                </View>
              )}
              <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={18} color={colors.ink3} />
            </Pressable>
          ))}
          </View>
        </View>)}

        <Text style={[styles.sectionLabel, dir.text]}>{t('legal.section')}</Text>
        <View style={styles.section}>
          <LegalRows />
        </View>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  head: { paddingHorizontal: 24, paddingBottom: 2, alignItems: 'center' },
  avatar: {
    width: 70,
    height: 70,
    borderRadius: 44,
    overflow: 'hidden',
    backgroundColor: colors.seaSoft,
    borderWidth: 3,
    borderColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.card,
  },
  avatarInitial: { fontSize: 38, fontWeight: font.weights.extrabold, color: colors.sea },
  name: { fontSize: font.sizes['7xl'], fontWeight: font.weights.extrabold, color: colors.ink, marginTop: 12, letterSpacing: -0.4 },
  phone: { fontSize: font.sizes.lg, color: colors.ink2, marginTop: 4 },
  section: {
    marginHorizontal: 16,
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
    ...shadow.soft,
  },
  sectionLabel: {
    marginHorizontal: 24,
    marginTop: 22,
    marginBottom: 10,
    fontSize: font.sizes.md,
    fontWeight: font.weights.bold,
    color: colors.ink3,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14, gap: 14 },
  rowIcon: { width: 26, alignItems: 'center' },
  rowLabel: { flex: 1, fontSize: font.sizes.xl, color: colors.ink, fontWeight: font.weights.semibold },
  rowValue: { maxWidth: '42%', fontSize: font.sizes.lg, color: colors.ink2, marginHorizontal: 4 },
  rowBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
    marginHorizontal: 4,
  },
  rowBadgeText: { color: colors.onAccent, fontSize: font.sizes.xs, fontWeight: font.weights.bold },
}));
