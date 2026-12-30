import { useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrderSupportForm } from '../src/components/OrderSupportForm';
import { useDirection } from '../src/lib/direction';
import { BackButton } from '../src/components/BackButton';
import { font, radius, shadow } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT } from '../src/i18n';
import { tap } from '../src/haptics';
import { Icon } from '../src/components/Icon';
import { getSupportWhatsAppPhone } from '../src/lib/supportWhatsApp';

/**
 * FAQ copy lives in the locale files, not here (Package 05 Slice A).
 *
 * The previous hardcoded-English version carried two claims that were simply
 * false in production — "We accept Visa and Mastercard from any country" while
 * the app ships cash-only (EXPO_PUBLIC_PAYMENTS_CARD_ENABLED=false), and "at
 * the daily FX rate" while the rate table is static and manually reviewed. It
 * also promised "direct partnerships with the major Sharm resorts" (unverified
 * marketing) and a "30+ days accurate hours" badge mechanism that does not
 * exist. Because the strings were hardcoded EN, none of it was translated and
 * none of it went through locale review.
 *
 * The replacement keys state only what the product verifiably does: cash today
 * with cards "when available", indicative conversion, the SLA credit WITH its
 * EGP 100 cap, and allergy flags as communication rather than medical
 * guarantee. Card copy must not change here until Package 04 Slice B's
 * enablement gate — the truth changes first, then the copy.
 */
const SUPPORT_EMAIL = 'support@sharmeats.online';
const FAQ_KEYS = [
  { q: 'help.q1', a: 'help.a1' },
  { q: 'help.q2', a: 'help.a2' },
  { q: 'help.q3', a: 'help.a3' },
  { q: 'help.q4', a: 'help.a4' },
] as const;

export default function Help() {
  const colors = useThemeColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const t = useT();
  const { orderId, orderCode } = useLocalSearchParams<{ orderId?: string; orderCode?: string }>();
  const router = useRouter();
  const dir = useDirection();
  const [linkFailed, setLinkFailed] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<'copied' | 'copyFailed' | 'mailFailed' | null>(null);
  const supportWhatsAppPhone = getSupportWhatsAppPhone();

  const contactByEmail = async (copy: boolean) => {
    tap();
    setEmailFeedback(null);
    try {
      if (copy) {
        setEmailFeedback(await Clipboard.setStringAsync(SUPPORT_EMAIL) ? 'copied' : 'copyFailed');
      } else {
        await Linking.openURL('mailto:' + SUPPORT_EMAIL);
      }
    } catch {
      setEmailFeedback(copy ? 'copyFailed' : 'mailFailed');
    }
  };

  const openWhatsApp = async () => {
    if (!supportWhatsAppPhone) return;
    tap();
    const msg = orderCode
      ? t('help.whatsAppOrderMessage', { orderCode })
      : t('help.whatsAppMessage');
    const url = `whatsapp://send?phone=${supportWhatsAppPhone}&text=${encodeURIComponent(msg)}`;
    setLinkFailed(false);
    try {
      await Linking.openURL(url);
    } catch {
      try { await Linking.openURL(`https://wa.me/${supportWhatsAppPhone}?text=${encodeURIComponent(msg)}`); }
      catch { setLinkFailed(true); }
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.head, { paddingTop: insets.top + 12 }]}>
        <BackButton />
        <Text style={styles.title}>{t('help.title')}</Text>
        <View style={{ width: 38 }} />
      </View>

      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 60 + insets.bottom, gap: 16 }}>
        {typeof orderId === 'string' && orderId && <OrderSupportForm key={orderId} orderId={orderId} />}
        <View style={styles.card}>
          <Text style={[styles.cardTitle, dir.text]}>{t('help.contact')}</Text>
          <Pressable accessibilityRole="button" onPress={() => router.push('/support')} style={[styles.chat, dir.row]}>
            <Icon name="chat" size={20} color={colors.sea} />
            <Text style={[styles.contactRow, dir.text]}>{t('orderHelp.conversation')}</Text>
          </Pressable>
          {linkFailed && <Text style={[styles.contactRow, dir.text]} accessibilityRole="alert">{t('orderHelp.linkError')}</Text>}
          {supportWhatsAppPhone && (
            <Pressable
              onPress={openWhatsApp}
              accessibilityRole="button"
              accessibilityLabel={t('help.openWhatsApp')}
              style={[styles.waBtn, dir.row]}
            >
              <Icon name="chat" size={20} color={colors.onAccent} />
              <Text style={styles.waBtnText}>{t('help.openWhatsApp')}</Text>
              {orderCode && <Text style={styles.waBtnSub}>#{orderCode}</Text>}
            </Pressable>
          )}
          <View style={[styles.contactLine, dir.row]}>
            <Pressable accessibilityRole="link" accessibilityLabel={SUPPORT_EMAIL}
              onPress={() => contactByEmail(false)} style={[styles.emailLink, dir.row]}>
              <Icon name="mail" size={18} color={colors.sea} />
              <Text style={styles.email}>{SUPPORT_EMAIL}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={t('help.copyEmail')}
              onPress={() => contactByEmail(true)} style={styles.copy}>
              <Icon name={emailFeedback === 'copied' ? 'check' : 'copy'} size={20} color={colors.sea} />
            </Pressable>
          </View>
          {emailFeedback && (
            <Text selectable accessibilityLiveRegion="polite" style={[styles.contactRow, dir.text]}>
              {emailFeedback === 'copied' ? t('order.copied')
                : emailFeedback === 'mailFailed' ? t('help.emailUnavailable')
                : t('help.emailCopyFailed', { email: SUPPORT_EMAIL })}
            </Text>
          )}
          <View style={[styles.contactLine, dir.row]}>
            <Icon name="history" size={18} color={colors.sea} />
            <Text style={styles.contactRow}>{t('help.hours')}</Text>
          </View>
        </View>

        <Text style={styles.faqHead}>{t('help.faq')}</Text>
        {FAQ_KEYS.map((f) => (
          <View key={f.q} style={styles.card}>
            <Text style={styles.q}>{t(f.q)}</Text>
            <Text style={styles.a}>{t(f.a)}</Text>
          </View>
        ))}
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
  cardTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink, marginBottom: 8 },
  contactRow: { fontSize: font.sizes.lg, color: colors.ink, paddingVertical: 4 },
  emailLink: { flex: 1, minHeight: 44, alignItems: 'center', gap: 8 },
  email: { flexShrink: 1, writingDirection: 'ltr', color: colors.sea, fontSize: font.sizes.lg, textDecorationLine: 'underline' },
  copy: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  waBtn: {
    backgroundColor: '#25D366',
    borderRadius: radius.lg,
    paddingVertical: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginVertical: 6,
  },
  waBtnText: { color: colors.onAccent, fontSize: font.sizes.xl, fontWeight: font.weights.bold },
  waBtnSub: { color: colors.onAccent, fontSize: font.sizes.md, opacity: 0.85 },
  faqHead: { fontSize: font.sizes.xs, fontWeight: font.weights.bold, color: colors.ink2, letterSpacing: 1, textTransform: 'uppercase', marginTop: 6 },
  q: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  a: { fontSize: font.sizes.lg, color: colors.ink2, marginTop: 6, lineHeight: 21 },
  chat: { minHeight: 44, gap: 8, alignItems: 'center' },
  contactLine: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8 },
}));
