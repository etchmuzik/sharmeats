import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { confirmDriverAction } from '../confirmDriverAction';
import {
  courierCode, courierStage, courierStep, getCourierWork, liveOffers, respondToCourierOffer,
  type CourierStep, type CourierWork,
} from '../courier';
import { courierLabel, type CourierLabel } from '../courierCopy';
import { dialablePhone } from '../dialablePhone';
import { useI18n } from '../i18n-context';
import { captureError } from '../lib/crash';
import { notifyError, notifySuccess } from '../lib/haptics';
import { openDirections } from '../navigation';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { DeliveryAction } from './DeliveryAction';
import { useToast } from './Toast';

const POLL_MS = 15_000;
const reasons = {
  cannot_collect: ['no_answer', 'wrong_address', 'not_allowed'],
  cannot_deliver: ['no_answer', 'wrong_address', 'refused'],
} as const;

/** Parcel offers and the parcel in hand, on the rider's home screen. Draws
 * nothing for a rider without parcel work, so food riders see no change. */
export function CourierPanel({ refreshKey, onBusyChange }: { refreshKey: number; onBusyChange: (busy: boolean) => void }) {
  const colors = useThemeColors();
  const { direction, locale } = useI18n();
  const { toast } = useToast();
  const [work, setWork] = useState<CourierWork | null>(null);
  const [now, setNow] = useState(Date.now);
  const [code, setCode] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // Without parcel work there is one question per visit to this screen, not a
  // timer: food riders pay nothing for a service they don't do.
  const following = useRef(true);
  const request = useRef(0);
  const say = (key: CourierLabel, values?: Record<string, string | number>) => courierLabel(locale, key, values);
  const number = (value: number) => value.toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-EG', { maximumFractionDigits: 1 });

  const load = useCallback(async () => {
    if (AppState.currentState === 'background') return;
    const current = ++request.current;
    try {
      const next = await getCourierWork();
      if (current !== request.current) return;
      following.current = next?.allowed === true;
      if (!next) return;
      setWork(next);
      onBusyChange(Boolean(next.job));
    } catch (error) {
      // Keep the parcel on screen through a dead zone. The next tick retries.
      captureError(error, { where: 'driver.courier.load' });
    }
  }, [onBusyChange]);

  useFocusEffect(useCallback(() => {
    void load();
    const timer = setInterval(() => { if (following.current) void load(); }, POLL_MS);
    const foreground = AppState.addEventListener('change', state => { if (state === 'active') void load(); });
    return () => { ++request.current; clearInterval(timer); foreground.remove(); };
  }, [load, refreshKey]));

  const offers = liveOffers(work?.offers ?? [], now);
  const waiting = (work?.offers.length ?? 0) > 0;
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [waiting]);

  const job = work?.job ?? null;
  // A code or a half-chosen reason belongs to one step only.
  useEffect(() => { setCode(''); setAsking(false); }, [job?.id, job?.status]);

  async function once(work: () => Promise<void>, failure: CourierLabel) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try { await work(); } catch (error) {
      captureError(error, { where: 'driver.courier.step' });
      notifyError();
      toast(say(failure), 'error');
    } finally {
      await load();
      inFlight.current = false;
      setBusy(false);
    }
  }

  const answer = (id: string, accept: boolean) => once(async () => {
    await respondToCourierOffer(id, accept);
    if (accept) notifySuccess();
  }, 'gone');

  const take = (step: CourierStep, extra?: { code?: string; reason?: string }) => once(async () => {
    if (!job) return;
    const result = await courierStep(job, step, extra);
    if (result.ok) { notifySuccess(); return; }
    notifyError();
    setCode('');
    toast(result.error === 'WRONG_CODE' ? say('wrongCode', { n: number(result.attempts_left ?? 0) }) : say('codeLocked'), 'error');
  }, 'failed');

  if (!job && offers.length === 0 && !work?.week.count) return null;

  const text = { color: colors.ink, fontSize: font.sizes.base, textAlign: direction.textAlign } as const;
  const muted = { ...text, color: colors.ink2 } as const;
  const strong = { ...text, fontSize: font.sizes.xl, fontWeight: '700' } as const;
  const card = {
    padding: spacing.lg, gap: spacing.md, borderRadius: radius.lg, borderWidth: 1,
    borderColor: colors.accent, backgroundColor: colors.surface,
  } as const;
  const plain = (label: string, onPress: () => void) => <Pressable key={label} accessibilityRole="button" disabled={busy} onPress={onPress}
    accessibilityState={{ disabled: busy }}
    style={{ minHeight: 48, justifyContent: 'center', alignItems: 'center', flexGrow: 1, paddingHorizontal: spacing.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, opacity: busy ? 0.6 : 1 }}>
    <Text style={{ color: colors.ink, fontWeight: '700', textAlign: 'center' }}>{label}</Text>
  </Pressable>;
  const money = (amounts: { earn_egp: number; collect_egp: number }) => <>
    <Text style={text}>{say('earn', { amount: number(amounts.earn_egp) })}</Text>
    {amounts.collect_egp > 0 && <Text style={text}>{say('collect', { amount: number(amounts.collect_egp) })}</Text>}
  </>;

  const stage = job && courierStage(job.status);
  const place = job && stage && job[stage.place];
  const dial = dialablePhone(place?.phone);
  const ready = courierCode(code);

  return <View style={{ marginHorizontal: spacing.xl, marginVertical: spacing.md, gap: spacing.md }}>
    {job && <View testID="courier-job" style={card}>
      <Text accessibilityRole="header" style={strong}>{stage ? say(stage.title) : say('offer')}</Text>
      <Text style={muted}>{[job.reference, job.description, job.fragile && say('fragile')].filter(Boolean).join(' · ')}</Text>
      {!stage && <Text accessibilityLiveRegion="polite" style={text}>{say('teamHas')}</Text>}
      {stage && place && <>
        <Text selectable style={{ ...text, fontWeight: '700' }}>{[place.name, place.address].filter(Boolean).join(' · ')}</Text>
        {!!place.notes && <Text selectable style={text}>{place.notes}</Text>}
        <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
          {plain(say('directions'), () => { void openDirections({ point: { lat: place.lat, lng: place.lng }, label: place.address }); })}
          {dial && plain(say('call', { name: place.name }), () => { void Linking.openURL(`tel:${dial}`).catch(() => undefined); })}
        </View>
        {(stage.step === 'arrived' || stage.step === 'collect') && money(job)}
        {asking && stage.cannot ? <>
          <Text style={text}>{say('whyCannot')}</Text>
          {reasons[stage.cannot].map(reason => plain(say(reason), () => {
            const step = stage.cannot;
            if (!step) return;
            void confirmDriverAction(say('confirmTitle'), say(step === 'cannot_collect' ? 'confirmCollect' : 'confirmDeliver'), say('back'), say('confirm'))
              .then(sure => { if (sure) void take(step, { reason }); });
          }))}
          {plain(say('back'), () => setAsking(false))}
        </> : <>
          {stage.needsCode && <TextInput value={code} onChangeText={setCode} editable={!busy} keyboardType="number-pad" maxLength={5}
            accessibilityLabel={say(stage.place === 'dropoff' ? 'dropoffCode' : 'pickupCode')}
            placeholder={say(stage.place === 'dropoff' ? 'dropoffCode' : 'pickupCode')} placeholderTextColor={colors.ink3}
            style={{ minHeight: 56, borderWidth: 1, borderColor: colors.line, borderRadius: radius.lg, color: colors.ink, fontSize: font.sizes.xxl, textAlign: 'center', backgroundColor: colors.bg }} />}
          <DeliveryAction label={say(stage.step === 'collect' ? 'collectAction' : stage.step as 'arrived' | 'deliver' | 'returned')}
            busy={busy} disabled={stage.needsCode && !ready} onPress={() => void take(stage.step, { code: ready ?? undefined })} />
          {stage.cannot && plain(say(stage.cannot), () => setAsking(true))}
        </>}
      </>}
    </View>}
    {!job && offers.map(offer => <View key={offer.id} testID="courier-offer" style={card}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm }}>
        <Text accessibilityRole="header" style={strong}>{say('offer')}</Text>
        <Text style={{ ...strong, color: colors.amberText }}>{say('secondsLeft', { n: number(Math.ceil((Date.parse(offer.expires_at) - now) / 1000)) })}</Text>
      </View>
      <Text style={muted}>{[offer.to_pickup_m != null && say('toPickup', { km: number(offer.to_pickup_m / 1000) }),
        say('trip', { km: number(offer.trip_m / 1000) }), offer.fragile && say('fragile')].filter(Boolean).join(' · ')}</Text>
      {money(offer)}
      <DeliveryAction label={say('accept')} busy={busy} onPress={() => void answer(offer.id, true)} />
      {plain(say('decline'), () => void answer(offer.id, false))}
    </View>)}
    {!!work?.week.count && <Text style={muted}>{say('week', { count: number(work.week.count), amount: number(work.week.earned_egp) })}</Text>}
  </View>;
}
