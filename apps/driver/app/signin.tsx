import { EditorialTitle } from '../src/components/CoastalType';
import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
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
import { font, radius, spacing } from '../src/theme';
import { makeStyles, useThemeColors } from '../src/themeProvider';
import { LEGAL_URLS, openLegal } from '../src/legal';
import { DriverBrand } from '../src/components/DriverBrand';
import { LanguageToggle } from '../src/components/LanguageToggle';
import { DriverApplicationLink } from '../src/components/DriverApplicationLink';
import { useI18n } from '../src/i18n-context';
import { captureError } from '../src/lib/crash';
import { SUPPORT_WHATSAPP_DISPLAY, SUPPORT_WHATSAPP_URL } from '../src/support';

export default function SignIn() {
  const colors = useThemeColors();
  const styles = useSigninStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { signInWithPassword } = useAuth();
  const { direction, errorMessage, t } = useI18n();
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
      captureError(e, { where: 'driver.signin' });
      setError(errorMessage('signin', e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: colors.bg }}
    >
      <StatusBar style="light" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, direction: direction.direction }}>
        <View style={{ backgroundColor: colors.harbor, paddingTop: insets.top + spacing.md }}>
          <View style={styles.header}>
            <DriverBrand inverted />
            <LanguageToggle inverted />
          </View>
          <View style={styles.hero}>
            <EditorialTitle accessibilityRole="header" style={[styles.title, { textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}>
              {t('signin.gateTitle')}
            </EditorialTitle>
            <Image source={require('../assets/driver-handoff.jpg')} accessible={false} resizeMode="cover" style={styles.photo} />
          </View>
        </View>

        <View style={[styles.form, { paddingBottom: insets.bottom + spacing.xxl }]}>
          <Text style={[styles.description, { textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}>{t('signin.subtitle', { phone: SUPPORT_WHATSAPP_DISPLAY })}</Text>
          <Text style={[styles.fieldLabel, { textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}>{t('signin.email')}</Text>
          <TextInput
            testID="driver-email-input"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="username"
            placeholder={t('signin.email')}
            placeholderTextColor={colors.ink3}
            accessibilityLabel={t('signin.email')}
            style={[styles.input, { textAlign: 'left', writingDirection: 'ltr' }]}
          />
          <Text style={[styles.fieldLabel, { textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}>{t('signin.password')}</Text>
          <TextInput
            testID="driver-password-input"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            textContentType="password"
            placeholder={t('signin.password')}
            placeholderTextColor={colors.ink3}
            accessibilityLabel={t('signin.password')}
            style={[styles.input, { textAlign: 'left', writingDirection: 'ltr' }]}
            onSubmitEditing={() => email && password && submit()}
          />
          <Pressable
            testID="driver-signin-button"
            onPress={submit}
            disabled={busy || !email || !password}
            accessibilityRole="button"
            accessibilityLabel={t('signin.submit')}
            accessibilityState={{ disabled: busy || !email || !password, busy }}
            style={({ pressed }) => [styles.btn, { opacity: pressed ? 0.8 : 1 }, (busy || !email || !password) && styles.disabledBtn]}
          >
            {busy ? (
              <ActivityIndicator color={colors.ink2} />
            ) : (
              <Text style={[styles.btnText, (!email || !password) && { color: colors.ink2 }]}>{t('signin.submit')}</Text>
            )}
          </Pressable>


          {error && (
            <View accessibilityRole="alert" style={{ backgroundColor: colors.redSoft, borderRadius: radius.md, padding: spacing.md }}>
              <Text style={{ color: colors.redText, fontSize: font.sizes.sm }}>{error}</Text>
            </View>
          )}

          <DriverApplicationLink />

          <Pressable
            testID="driver-whatsapp-help"
            onPress={() => Linking.openURL(SUPPORT_WHATSAPP_URL).catch(e => captureError(e, { where: 'driver.signin.whatsapp' }))}
            accessibilityRole="link"
            accessibilityLabel={t('signin.whatsappA11y', { phone: SUPPORT_WHATSAPP_DISPLAY })}
            style={helpLink}
          >
            <Text style={[styles.helpLinkText, { writingDirection: direction.writingDirection }]}>{t('signin.whatsapp')}</Text>
          </Pressable>

          <Pressable
            onPress={() =>
              Linking.openURL(
                'mailto:support@sharmeats.online?subject=Driver%20app%20access%20help',
              )
            }
            accessibilityRole="link"
            accessibilityLabel={t('signin.helpA11y')}
            style={helpLink}
          >
            <Text style={[styles.helpLinkText, { writingDirection: direction.writingDirection }]}>{t('signin.help')}</Text>
          </Pressable>

          <Text style={{ marginTop: spacing.sm, fontSize: font.sizes.sm, color: colors.ink3, textAlign: 'center', writingDirection: direction.writingDirection }}>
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
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
    width: '100%', maxWidth: 540, alignSelf: 'center', paddingHorizontal: spacing.xxl, gap: spacing.sm,
  },
  hero: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: spacing.md, width: '100%', maxWidth: 540, minHeight: 166, marginVertical: spacing.md,
    paddingHorizontal: spacing.xxl, alignSelf: 'center',
  },
  title: {
    flex: 1, color: colors.onHarbor, fontSize: 44, fontWeight: '800', letterSpacing: -1.6,
    paddingVertical: spacing.md,
  },
  photo: {
    width: '40%', maxWidth: 154, height: 152, borderRadius: radius.lg,
  },
  form: { width: '100%', maxWidth: 540, alignSelf: 'center', padding: spacing.xxl, gap: spacing.md },
  description: { color: colors.ink2, fontSize: font.sizes.lg, lineHeight: 23, marginBottom: spacing.sm },
  disabledBtn: { backgroundColor: colors.sand },
  input: {
    minHeight: 52,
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
    marginBottom: -spacing.xs,
  },
  helpLinkText: {
    color: colors.accentDark,
    fontSize: font.sizes.sm,
    fontWeight: '700',
  },
  btn: {
    backgroundColor: colors.harbor,
    marginTop: spacing.sm,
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
