import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as StoreReview from 'expo-store-review';
import { recordReviewPrompt, reviewPromptEligibility } from '../../../src/lib/reviewPrompt';
import { BackButton } from '../../../src/components/BackButton';
import { useDirection } from '../../../src/lib/direction';
import { Icon } from '../../../src/components/Icon';
import { PrimaryButton } from '../../../src/components/PrimaryButton';
import { font, radius } from '../../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../../src/themeProvider';
import { useT } from '../../../src/i18n';
import { trackingCopy } from '../../../src/lib/trackingCopy';
import type { VerticalId } from '../../../src/data/types';
import { db } from '../../../src/data';
import { success } from '../../../src/haptics';
import { track } from '../../../src/lib/analytics';

function Stars({
  value,
  onChange,
  label,
  disabled,
}: {
  disabled: boolean;
  value: number;
  onChange: (n: number) => void;
  label: string;
}) {
  const colors = useThemeColors();
  const dir = useDirection();
  const t = useT();
  return (
    <View style={[{ gap: 6 }, dir.row]}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Pressable
          key={n}
          disabled={disabled}
          onPress={() => onChange(n)}
          style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
          accessibilityRole="radio"
          accessibilityState={{ checked: value === n }}
          accessibilityLabel={t('review.ratingValue', { label, value: n })}>
          <Icon name="rating" appearance="symbol" active={value >= n} size={36} color={value >= n ? colors.star : colors.ink3} />
        </Pressable>
      ))}
    </View>
  );
}

export default function Review() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RatingForm key={id} id={id} />;
}

function RatingForm({ id }: { id: string }) {
  const colors = useThemeColors();
  const styles = useStyles();
  const dir = useDirection();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [vertical, setVertical] = useState<VerticalId>();
  const t = trackingCopy(useT(), vertical);
  const [food, setFood] = useState(0);
  const [delivery, setDelivery] = useState(0);
  const [state, setState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [revision, setRevision] = useState(0);
  const [code, setCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [comment, setComment] = useState('');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    let current = true;
    setState('loading');
    void db.orders.get(id).then(order => {
      if (!current) return;
      if (!order || order.status !== 'delivered') { setState('error'); return; }
      setCode(order.shortCode);
      setVertical(order.verticalId);
      setFood(order.ratingFood ?? 0);
      setDelivery(order.ratingDelivery ?? 0);
      setComment(order.ratingComment ?? '');
      setState('ready');
    }).catch(() => { if (current) setState('error'); });
    return () => { current = false; };
  }, [id, revision]);

  const submit = async () => {
    if (!id || !food || !delivery || saving || state !== 'ready') return;
    setSaving(true);
    setFailed(false);
    try {
      const saved = await db.orders.submitReview(id, food, delivery, comment.trim());
      if (!saved) throw new Error('Review was not confirmed');
    } catch {
      setFailed(true);
      setSaving(false);
      return;
    }
    success();
    setSubmitted(true);
    // Keep the app's existing frequency rules for the native rating prompt.
    if (food >= 4 && delivery >= 4) {
      try {
        // [P05-F] Local frequency policy on top of the OS throttle: cooldown,
        // once per app version, lifetime cap. The refusal reason is recorded so
        // "eligible but suppressed" is distinguishable from "asked".
        const gate = await reviewPromptEligibility();
        if (!gate.eligible) {
          track('review_prompt_result', { result: 'suppressed', reason: gate.reason });
          return;
        }
        const available = await StoreReview.isAvailableAsync();
        // "shown" here means WE ASKED THE OS, not that a human saw a dialog:
        // iOS silently rate-limits requestReview() and resolves either way, so
        // claiming a display would be the same lie as calling an Expo ticket a
        // delivery. The result property records exactly what we can observe.
        track('review_prompt_shown', { trigger: 'high_rating', available });
        if (available) {
          await StoreReview.requestReview();
          await recordReviewPrompt();
          track('review_prompt_result', { result: 'requested' });
        } else {
          track('review_prompt_result', { result: 'unavailable' });
        }
      } catch {
        // best-effort; never block the flow
        track('review_prompt_result', { result: 'error' });
      }
    }
  };

  if (submitted) {
    return (
      <ScrollView contentContainerStyle={[styles.confirm, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 }]}>
        <ThemedStatusBar />
        <View style={styles.successMark} accessible={false}>
          <Icon name="check" size={34} color={colors.onAccent} />
        </View>
        <Text style={styles.thanks}>{t('review.thanks')}</Text>
        {(food < 4 || delivery < 4) && (
          <PrimaryButton icon="help" label={t('order.getHelp')} style={{ marginTop: 20 }}
            onPress={() => router.replace({ pathname: '/help', params: { orderId: id, orderCode: code } })} />
        )}
        <PrimaryButton variant="secondary" icon="orderReceipt" label={t('order.backToOrders')}
          style={{ marginTop: 12 }} onPress={() => router.replace('/(tabs)/orders')} />
      </ScrollView>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ThemedStatusBar />
      <View style={[styles.head, dir.row, { paddingTop: insets.top + 12 }]}>
        <BackButton />
        <Text style={styles.title}>{t('review.title')}</Text>
        <View style={{ width: 38 }} />
      </View>

      {state === 'loading' ? <ActivityIndicator color={colors.accent} /> : state === 'error' ? (
        <View style={styles.wrap}>
          <Text style={[styles.notice, dir.text]}>{t('order.loadErrorTitle')}</Text>
          <PrimaryButton label={t('common.retry')} onPress={() => setRevision(n => n + 1)} />
        </View>
      ) : <>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 18 }}>
          <View style={styles.block}>
            <Text style={[styles.label, dir.text]}>{t('review.food')}</Text>
            <Stars disabled={saving} value={food} onChange={setFood} label={t('review.food')} />
          </View>
          <View style={styles.block}>
            <Text style={[styles.label, dir.text]}>{t('review.delivery')}</Text>
            <Stars disabled={saving} value={delivery} onChange={setDelivery} label={t('review.delivery')} />
          </View>
          <TextInput
            editable={!saving}
            value={comment}
            onChangeText={setComment}
            multiline
            placeholder={t('review.placeholder')}
            placeholderTextColor={colors.ink3}
            accessibilityLabel={t('review.placeholder')}
            style={[styles.input, dir.text]}
          />
        </ScrollView>
        <View style={[styles.bottom, { paddingBottom: 24 + insets.bottom }]}>
          {(!food || !delivery) && <Text style={[styles.notice, dir.text]}>{t('review.pickBoth')}</Text>}
          {failed && <Text style={[styles.notice, dir.text]} accessibilityRole="alert">{t('review.failed')}</Text>}
          <PrimaryButton icon="send" label={t('review.submit')} onPress={submit}
            loading={saving} disabled={!food || !delivery} />
        </View>
      </>}
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors) => ({
  confirm: { alignItems: 'center', paddingHorizontal: 16 },
  wrap: { flex: 1, alignItems: 'center', paddingHorizontal: 16 },
  notice: { color: colors.ink2, marginBottom: 10, fontSize: font.sizes.md },
  successMark: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thanks: { textAlign: 'center', marginTop: 14, fontSize: font.sizes['7xl'], fontWeight: font.weights.extrabold, color: colors.ink },
  head: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { flexShrink: 1, textAlign: 'center', fontSize: font.sizes['5xl'], fontWeight: font.weights.extrabold, letterSpacing: -0.4, color: colors.ink },
  block: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: radius.xl, padding: 16, gap: 12 },
  label: { fontSize: font.sizes.xl, fontWeight: font.weights.bold, color: colors.ink },
  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.xl,
    padding: 16,
    fontSize: font.sizes.lg,
    color: colors.ink,
    minHeight: 90,
    textAlignVertical: 'top',
  },
  bottom: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
}));
