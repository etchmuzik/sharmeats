import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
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
      // `direction` on the root, as home.tsx does: the provider deliberately
      // avoids I18nManager.forceRTL, so each screen opts in. Without it this gate
      // translated to Arabic but stayed laid out left-to-right.
      style={{ flex: 1, backgroundColor: colors.accent, direction }}
    >
      {/* Deliberately NOT ThemedStatusBar: this gate is a full-bleed violet
          hero in BOTH themes (`accent` does not invert), so the glyphs above it
          must stay light either way. */}
      <StatusBar style="light" />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingTop: insets.top + 40 }}
      >
        <View style={{ paddingHorizontal: spacing.xxl, paddingBottom: spacing.xxxl }}>
          {/* Above the brand, like the driver app's gate: a staffer who cannot
              read this screen needs the way out before anything else on it. */}
          <View style={{ marginBottom: spacing.lg }}>
            <LanguageToggle />
          </View>
          <Text style={{ color: colors.onAccent, fontSize: font.sizes.huge, fontWeight: '800', writingDirection: direction }}>
            {t('signin.brand')}
          </Text>
          {/* onAccent, not accentSoft: this hero is filled with `accent`, identical in
              both themes, so its label must be too — accentSoft inverts to a
              near-black violet. Hierarchy comes from 36px/800 vs 16px/regular. */}
          <Text style={{ color: colors.onAccent, fontSize: font.sizes.lg, marginTop: 4, writingDirection: direction }}>
            {t('signin.role')}
          </Text>
        </View>

        <View
          style={{
            backgroundColor: colors.bg,
            borderTopLeftRadius: 28,
            borderTopRightRadius: 28,
            padding: spacing.xxl,
            paddingBottom: insets.bottom + spacing.xxl,
            gap: spacing.md,
          }}
        >
          <Text style={{ fontSize: font.sizes.xl, fontWeight: '700', color: colors.ink, writingDirection: direction }}>
            {t('signin.title')}
          </Text>
          <Text style={{ color: colors.ink2, writingDirection: direction }}>
            {t('signin.subtitle')}
          </Text>
          <Text style={[styles.fieldLabel, { writingDirection: direction }]}>{t('signin.emailLabel')}</Text>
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
          <Text style={[styles.fieldLabel, { writingDirection: direction }]}>{t('signin.passwordLabel')}</Text>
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
            onSubmitEditing={() => email && password && submit()}
          />
          <Pressable
            testID="restaurant-signin-button"
            onPress={submit}
            disabled={busy || !email || !password}
            accessibilityRole="button"
            accessibilityLabel={t('signin.submit')}
            accessibilityState={{ disabled: busy || !email || !password, busy }}
            style={[styles.btn, (busy || !email || !password) && { opacity: 0.5 }]}
          >
            {busy ? <ActivityIndicator color={colors.onAccent} /> : <Text style={styles.btnText}>{t('signin.submit')}</Text>}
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
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    fontSize: font.sizes.lg,
    color: colors.ink,
    backgroundColor: colors.surface,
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
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
  btnText: {
    color: colors.onAccent,
    fontSize: font.sizes.lg,
    fontWeight: '700',
  },
}));
