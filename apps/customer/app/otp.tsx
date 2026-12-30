import { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { PrimaryButton } from '../src/components/PrimaryButton';
import { IconLabel } from '../src/components/IconLabel';
import { BackButton } from '../src/components/BackButton';
import { StatusBarSpacer } from '../src/components/StatusBarSpacer';
import { font, radius } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT } from '../src/i18n';
import { useSession } from '../src/store/session';
import { success } from '../src/haptics';
import { registerForPush } from '../src/lib/push';
import { syncFavoritesFromServer } from '../src/lib/favorites';
import { db } from '../src/data';
import { captureError } from '../src/lib/analytics';
import { customerErrorKey } from '../src/lib/customerError';
import { phoneDigits } from '../src/lib/phoneInput';
import { RESEND_WAIT_SECONDS, resendClock, resendSecondsLeft } from '../src/lib/resendWait';

const LEN = 6;

export default function Otp() {
  const colors = useThemeColors();
  const styles = useStyles();
  const router = useRouter();
  const t = useT();
  const locale = useSession((s) => s.locale);
  const params = useLocalSearchParams<{ phone?: string; returnTo?: string }>();
  const fromKitchen = params.returnTo === 'kitchen-provider';
  const signInRoute = fromKitchen ? '/signin?returnTo=kitchen-provider' : '/signin';
  const signIn = useSession((s) => s.signIn);
  // No phone means the screen was opened without going through sign-in (a
  // stale deep link or a restored route). Never fall back to a made-up number:
  // a code would be sent to, and verified against, someone else's phone.
  const phoneDisplay = params.phone?.trim() ?? '';

  const [code, setCode] = useState('');
  const input = useRef<TextInput>(null);
  // The sign-in screen opens this one right after a code went out.
  const [sentAt, setSentAt] = useState(() => Date.now());
  const [seconds, setSeconds] = useState(RESEND_WAIT_SECONDS);
  const resending = useRef(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `verifying` state is read from the render that scheduled the auto-submit
  // timeout, so a button tap during the 220 ms delay (or a fast double tap)
  // still sees false. The ref is shared by every closure.
  const inFlight = useRef(false);

  useEffect(() => {
    if (!phoneDisplay) router.replace(signInRoute);
  }, [phoneDisplay, router, signInRoute]);

  useEffect(() => {
    const tt = setInterval(() => {
      const left = resendSecondsLeft(sentAt, Date.now());
      setSeconds(left);
      if (left === 0) clearInterval(tt);
    }, 1000);
    return () => clearInterval(tt);
  }, [sentAt]);

  const focusedIdx = code.length;
  const digits = Array.from({ length: LEN }, (_, i) => code[i] ?? '');
  const resendLabel =
    seconds > 0
      ? t('otp.resendCountdown', { time: resendClock(seconds, locale) })
      : t('otp.resendNow');

  // `submitted` must be passed explicitly by the auto-submit path: the timeout
  // fires against THIS render's closure, whose `code` still holds the value
  // from before the final digit's setCode — so reading state here would see a
  // 5-digit code and silently bail on the length guard.
  const verify = async (submitted: string = code) => {
    if (inFlight.current || !phoneDisplay || submitted.length !== LEN) return;
    inFlight.current = true;
    setVerifying(true);
    setError(null);
    try {
      // Real verification: links the phone to the (anonymous) session, so order
      // history is preserved. Only on success do we flip the local UI flag.
      const { phone } = await db.auth.verifyOtp(phoneDisplay, submitted);
      success();
      signIn(phone);
      // Merge favourites for the account we just landed in. This is the moment
      // the identity can CHANGE: verifying a phone that already has an account
      // swaps auth.uid(), so the guest's saved restaurants exist only on this
      // device. Merging here (rather than waiting for the next cold start)
      // uploads them before anything else can overwrite local state.
      // Not awaited — a slow network must not hold up the redirect.
      syncFavoritesFromServer();
      // Best-effort: ask for push permission now there's an account to notify.
      registerForPush();
      router.replace(fromKitchen ? '/kitchens/provider' : '/(tabs)/home');
    } catch (e) {
      captureError(e, { where: 'otp.verify' });
      setError(t(customerErrorKey(e, 'verifyOtp')));
      setCode('');
    } finally {
      inFlight.current = false;
      setVerifying(false);
    }
  };

  const resend = async () => {
    // A second tap while the first is on its way would be refused as too soon.
    if (seconds > 0 || resending.current || !phoneDisplay) return;
    resending.current = true;
    setError(null);
    try {
      await db.auth.sendOtp(phoneDisplay);
      setSentAt(Date.now());
      setSeconds(RESEND_WAIT_SECONDS);
    } catch (e) {
      captureError(e, { where: 'otp.resend' });
      setError(t(customerErrorKey(e, 'resendOtp')));
    } finally {
      resending.current = false;
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ThemedStatusBar />
      <StatusBarSpacer />
      <View style={{ paddingHorizontal: 20, paddingTop: 6 }}>
        <BackButton onPress={() => router.replace(signInRoute)} />
      </View>

      <View style={styles.top}>
        <Text style={styles.title}>{t('otp.title')}</Text>
        <View style={styles.sub}>
          <Text style={styles.subText}>{t('otp.subtitle')}</Text>
          <View style={styles.phoneRow}>
            <Text style={styles.phone}>{phoneDisplay}</Text>
            <Text style={styles.phoneSeparator}>·</Text>
            <Pressable
              onPress={() => router.replace(signInRoute)}
              accessibilityRole="button"
              accessibilityLabel={t('otp.edit')}>
              <IconLabel icon="edit" style={styles.edit}>{t('otp.edit')}</IconLabel>
            </Pressable>
          </View>
        </View>
      </View>

      <Pressable accessible={false} style={styles.boxes} onPress={() => input.current?.focus()}>
        {digits.map((d, i) => (
          <View
            key={i}
            style={[styles.box, d ? styles.boxFilled : null, i === focusedIdx ? styles.boxActive : null]}>
            <Text style={styles.boxDigit} adjustsFontSizeToFit minimumFontScale={0.75}>
              {d}
            </Text>
          </View>
        ))}
        <TextInput
          testID="customer-otp-input"
          ref={input}
          value={code}
          onChangeText={(txt) => {
            const next = phoneDigits(txt).slice(0, LEN);
            setCode(next);
            if (next.length === LEN) setTimeout(() => verify(next), 220);
          }}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          autoFocus
          caretHidden
          accessibilityLabel={t('otp.codeInput')}
          accessibilityHint={t('otp.codeHint')}
          style={styles.hiddenInput}
        />
      </Pressable>

      <View style={styles.resendRow}>
        <Text style={styles.resend}>{t('otp.resendPrompt')}</Text>
        <Pressable
          onPress={resend}
          disabled={seconds > 0}
          accessibilityRole="button"
          accessibilityState={{ disabled: seconds > 0 }}
          accessibilityLabel={resendLabel}>
          <IconLabel icon="refresh" style={[styles.resendAction, seconds > 0 && styles.resendActionDisabled]}>
            {resendLabel}
          </IconLabel>
        </Pressable>
      </View>

      {error ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ color: colors.red, textAlign: 'center', paddingHorizontal: 24, marginTop: 8 }}>
          {error}
        </Text>
      ) : null}

      <View style={{ flex: 1 }} />

      <View style={{ paddingHorizontal: 24, paddingBottom: 36 }}>
        {/* Wrapped so the press event object is not passed as `submitted`. */}
        <PrimaryButton
          testID="customer-verify-otp"
          icon="check"
          label={t('otp.cta')}
          onPress={() => verify()}
          disabled={verifying}
          loading={verifying}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) => ({
  top: { paddingHorizontal: 24, paddingTop: 14 },
  title: {
    fontSize: font.sizes['10xl'],
    fontWeight: font.weights.extrabold,
    letterSpacing: -1,
    marginBottom: 10,
    color: colors.ink,
  },
  sub: { gap: 2 },
  subText: { fontSize: font.sizes.xl, color: colors.ink2, lineHeight: 22 },
  phoneRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  phone: { fontSize: font.sizes.xl, color: colors.ink, fontWeight: font.weights.bold, lineHeight: 22 },
  phoneSeparator: { fontSize: font.sizes.xl, color: colors.ink2, lineHeight: 22 },
  edit: { color: colors.accent, fontSize: font.sizes.xl, fontWeight: font.weights.semibold, lineHeight: 22 },
  boxes: {
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 32,
  },
  box: {
    flex: 1,
    maxWidth: 48,
    minWidth: 32,
    height: 56,
    borderWidth: 1.5,
    borderColor: colors.line,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  boxFilled: { borderColor: colors.ink, backgroundColor: colors.sand },
  boxActive: { borderColor: colors.accent },
  boxDigit: { fontSize: font.sizes['5xl'], fontWeight: font.weights.bold, color: colors.ink },
  hiddenInput: { position: 'absolute', opacity: 0, width: 1, height: 1 },
  resendRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 4, paddingHorizontal: 24 },
  resend: { fontSize: font.sizes.base, color: colors.ink2 },
  resendAction: { color: colors.accent, fontSize: font.sizes.base, fontWeight: font.weights.bold },
  resendActionDisabled: { color: colors.ink2 },
}));
