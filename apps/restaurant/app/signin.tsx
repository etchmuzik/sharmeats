import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Icon } from '../src/components/Icon';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../src/auth';
import { useLocale } from '../src/locale';
import { LanguageToggle } from '../src/components/LanguageToggle';
import { font, radius, spacing } from '../src/theme';
import { makeStyles, useThemeColors } from '../src/themeProvider';
import { LEGAL_URLS, openLegal } from '../src/legal';

export default function SignIn() {
  const colors = useThemeColors();
  const styles = useSigninStyles();
  const { width, fontScale } = useWindowDimensions();
  const stackCover = fontScale >= 1.3;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { signInWithPassword } = useAuth();
  const { direction, t } = useLocale();
  // Root `direction` mirrors LAYOUT (the language pill moves right), but text
  // alignment does not follow on its own, because I18nManager.forceRTL is
  // deliberately off. Two different fixes, verified on the iOS simulator only
  // (writingDirection is a TextStyleIOS prop in RN 0.86; Android is unverified):
  //   - Text: set writingDirection, and natural alignment follows it. A
  //     physical textAlign does NOT work here: under an RTL-direction parent
  //     RN treats Text's 'left'/'right' as start/end, so 'right' renders LEFT.
  //   - TextInput: takes a physical textAlign as-is, so it gets one.
  const inputAlign = direction === 'rtl' ? 'right' : 'left';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = Boolean(email && password) && !busy;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await signInWithPassword(email, password);
      router.replace('/home');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not sign in');
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.bg, direction }}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.page, { paddingTop: insets.top + spacing.lg, paddingBottom: insets.bottom + spacing.xxl }]}
      >
        <View style={styles.brandBar}>
          <View style={styles.wordmark}>
            <View style={styles.mark}><Icon name="restaurant" size={22} color={colors.onAccent} /></View>
            <Text style={[styles.brand, { writingDirection: direction }]}>{t('signin.brand')}</Text>
          </View>
          <LanguageToggle />
        </View>

        <View style={[styles.cover, stackCover && { flexDirection: 'column-reverse' }]}>
          <View style={styles.coverText}>
            <Text accessibilityRole="header" style={[styles.coverTitle, width < 360 && { fontSize: 22 }, { writingDirection: direction }]}>
              {t('signin.role')}
            </Text>
          </View>
          <View style={[styles.photoFrame, stackCover && { width: '100%', height: 125, minHeight: 125 }]}>
            <Image source={require('../assets/koshary.jpg')} resizeMode="cover" accessible={false} style={styles.coverPhoto} />
          </View>
        </View>

        <View style={styles.form}>
          <Text style={{ fontSize: font.sizes.xxxl, fontWeight: '800', color: colors.ink, writingDirection: direction }}>
            {t('signin.title')}
          </Text>
          <Text style={{ color: colors.ink2, fontSize: font.sizes.base, lineHeight: 21, marginBottom: spacing.sm, writingDirection: direction }}>
            {t('signin.subtitle')}
          </Text>
          <Text style={[styles.fieldLabel, { writingDirection: direction }]}>{t('signin.emailLabel')}</Text>
          <View style={styles.field}>
            <Icon name="mail" size={18} color={colors.ink3} />
            <TextInput
              testID="restaurant-email-input"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="username"
              placeholder="owner@restaurant.com"
              placeholderTextColor={colors.ink3}
              accessibilityLabel={t('signin.emailLabel')}
              // Pinned LTR in both languages: an address is Latin data, and it
              // must read the same way it will be typed.
              style={[styles.input, { textAlign: 'left' }]}
            />
          </View>
          <Text style={[styles.fieldLabel, { writingDirection: direction }]}>{t('signin.passwordLabel')}</Text>
          <View style={styles.field}>
            <Icon name="lock" size={18} color={colors.ink3} />
            <TextInput
              testID="restaurant-password-input"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              textContentType="password"
              placeholder={t('signin.passwordPlaceholder')}
              placeholderTextColor={colors.ink3}
              accessibilityLabel={t('signin.passwordLabel')}
              style={[styles.input, { textAlign: inputAlign }]}
              onSubmitEditing={() => canSubmit && submit()}
            />
          </View>
          <Pressable
            testID="restaurant-signin-button"
            onPress={submit}
            disabled={!canSubmit}
            accessibilityRole="button"
            accessibilityLabel={t('signin.submit')}
            accessibilityState={{ disabled: !canSubmit, busy }}
            style={({ pressed }) => [styles.btn, !canSubmit && { backgroundColor: colors.bgSoft }, pressed && { opacity: 0.85 }]}
          >
            {busy ? <ActivityIndicator color={colors.ink2} /> : (
              <>
                <Text style={[styles.btnText, !canSubmit && { color: colors.ink2 }]}>{t('signin.submit')}</Text>
                <Icon name={direction === 'rtl' ? 'chevronBack' : 'chevronForward'} size={16} color={canSubmit ? colors.onAccent : colors.ink2} />
              </>
            )}
          </Pressable>

          {error && (
            <View accessibilityRole="alert" style={{ backgroundColor: colors.redSoft, borderRadius: radius.md, padding: spacing.md }}>
              <Text style={{ color: colors.redText, fontSize: font.sizes.sm }}>{error}</Text>
            </View>
          )}

          <Pressable
            onPress={() => Linking.openURL('https://merchant.sharmeats.online/login')}
            accessibilityRole="link"
            accessibilityLabel={t('signin.forgotA11y')}
            style={helpLink}
          >
            <Text style={styles.helpLinkText}>{t('signin.forgotLink')}</Text>
          </Pressable>

          <Text style={{ marginTop: spacing.sm, fontSize: font.sizes.sm, color: colors.ink3, textAlign: 'center' }}>
            {t('signin.agreementPrefix')}{' '}
            <Text
              style={{ color: colors.accentText, fontWeight: '600' }}
              onPress={() => openLegal(LEGAL_URLS.terms)}
              accessibilityRole="link"
              accessibilityLabel={t('signin.terms')}
            >
              {t('signin.terms')}
            </Text>
            {' · '}
            <Text
              style={{ color: colors.accentText, fontWeight: '600' }}
              onPress={() => openLegal(LEGAL_URLS.privacy)}
              accessibilityRole="link"
              accessibilityLabel={t('signin.privacy')}
            >
              {t('signin.privacy')}
            </Text>
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const helpLink = {
  minHeight: 44,
  alignItems: 'center',
  justifyContent: 'center',
} as const;

/**
 * These were module-scope constants, which is exactly the pattern that cannot
 * survive a theme switch: the palette values were copied in at import time.
 */
const useSigninStyles = makeStyles((colors) => ({
  page: {
    flexGrow: 1, width: '100%', maxWidth: 520, alignSelf: 'center',
    paddingHorizontal: spacing.xl, gap: spacing.xl,
  },
  brandBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  wordmark: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  mark: {
    width: 36, height: 36, borderRadius: radius.md, alignItems: 'center',
    justifyContent: 'center', backgroundColor: colors.accent,
  },
  brand: { flexShrink: 1, color: colors.ink, fontSize: font.sizes.xxl, fontWeight: '800' },
  cover: {
    flexDirection: 'row', minHeight: 160, borderRadius: radius.xxl, overflow: 'hidden', backgroundColor: colors.masthead,
  },
  coverText: { flex: 1, minWidth: 0, padding: spacing.xl, justifyContent: 'flex-end' },
  coverTitle: { color: colors.mastheadText, fontSize: font.sizes.xxxl, fontWeight: '700' },
  photoFrame: { width: '43%', minHeight: 160, alignSelf: 'stretch' },
  coverPhoto: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  form: { gap: spacing.md },
  field: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
  },
  input: {
    flex: 1, minWidth: 0, minHeight: 52,
    paddingVertical: spacing.md,
    color: colors.ink, fontSize: font.sizes.lg,
  },
  fieldLabel: {
    color: colors.ink,
    fontSize: font.sizes.sm,
    fontWeight: '700',
    marginBottom: -spacing.sm,
  },
  helpLinkText: {
    color: colors.accentDark,
    fontSize: font.sizes.sm,
    fontWeight: '700',
    textAlign: 'center',
  },
  btn: {
    backgroundColor: colors.accent,
    borderRadius: radius.lg,
    minHeight: 52, flexDirection: 'row', gap: spacing.sm, justifyContent: 'center',
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  btnText: {
    color: colors.onAccent,
    fontSize: font.sizes.lg,
    fontWeight: '700',
  },
}));
