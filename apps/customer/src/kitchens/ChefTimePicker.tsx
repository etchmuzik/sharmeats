import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, Text, View } from 'react-native';
import { cairoLocalToIso, kitchens } from '../data/kitchens';
import { useDirection } from '../lib/direction';
import { useThemeColors } from '../themeProvider';
import { cairoToday, normalizedDate } from './calendar';
import { chefSlots, chefSelection, type TimeQuery, type TimeResult } from './chefTimes';
import { Action, Field, KitchenText, useKitchenStyles } from './Controls';
import { useKitchenCopy } from './copy';

export function useChefTimes(provider: string, date: string, hours: number | null, time: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<TimeResult | null>(null);
  const iso = cairoLocalToIso(date, time);
  // Choosing a suggestion reuses the current query. Only a different
  // exact minute requires adding another candidate.
  const extra = iso && !/:(00|30):00\.000Z$/.test(iso) ? iso : null;
  const query = useMemo<TimeQuery | null>(() => {
    if (!date || !hours) return null;
    const slots = chefSlots(date, extra, Date.now());
    return slots.length ? { provider, hours, slots } : null;
  }, [provider, date, hours, extra, revision]);
  function refresh() { setRevision(value => value + 1); }

  useEffect(() => {
    if (!query) return;
    let active = true;
    const { provider, hours, slots } = query;
    kitchens.chefAvailability(provider, slots.map(s => s.iso), hours).then(
      available => { if (active) setResult({ query, available }); },
      () => { if (active) setResult({ query, available: null }); },
    );
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => { active = false; listener.remove(); };
  }, [query]);

  const day = normalizedDate(date);
  return { query, refresh, pending: !!query && result?.query !== query,
    canEnter: !!hours && !!day && day >= cairoToday(),
    ...chefSelection(query, result, iso, Date.now()) };
}

export function ChefTimePicker({ times, value, onChange, busy }: {
  times: ReturnType<typeof useChefTimes>; value: string; onChange: (time: string) => void; busy: boolean;
}) {
  const { label } = useKitchenCopy();
  const colors = useThemeColors();
  const dir = useDirection();
  const s = useKitchenStyles();
  const [period, setPeriod] = useState(2);
  const { query, available, pending, selected, taken, refresh } = times;
  if (!times.canEnter) return <KitchenText kind="muted">{label('chooseDayHours')}</KitchenText>;
  const field = <Field label={label('time')} placeholder="HH:MM" value={value} editable={!busy}
    onChangeText={onChange} maxLength={5} autoCapitalize="none" autoCorrect={false} />;
  if (!query || pending || !available) return <View style={s.stack}>
    {field}
    {!query ? <KitchenText kind="muted">{label('dates')}</KitchenText> :
      pending ? <ActivityIndicator accessibilityLabel={label('time')} color={colors.ink} /> : <>
        <KitchenText kind="error">{label('loadError')}</KitchenText>
        <Action secondary icon="refresh" label={label('refresh')} onPress={refresh} disabled={busy} />
      </>}
  </View>;

  const periods = ['00–06', '06–12', '12–18', '18–24'];
  const slots = query.slots.map((slot, i) => ({ ...slot, free: available[i],
    period: Math.floor(Number(slot.time.slice(0, 2)) / 6) })).filter(slot => slot.time);
  const active = slots.some(slot => slot.period === period) ? period : slots[0]?.period;
  return <View style={s.stack}>
    {field}
    {taken && <KitchenText kind="error">{label('timeTaken')}</KitchenText>}
    {value !== '' && !selected && !taken && <KitchenText kind="muted">{label('dates')}</KitchenText>}
    <View style={[s.tabs, dir.row]}>
      {periods.map((title, i) => {
        const disabled = busy || !slots.some(slot => slot.period === i);
        return <Pressable key={title} accessibilityRole="tab" disabled={disabled}
          accessibilityState={{ selected: active === i, disabled }} onPress={() => setPeriod(i)}
          style={{ flexGrow: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center',
            borderBottomWidth: 2, borderColor: active === i ? colors.ink : colors.line, opacity: disabled ? 0.4 : 1 }}>
          <Text style={{ color: colors.ink, fontWeight: active === i ? '700' : '400' }}>{title}</Text>
        </Pressable>;
      })}
    </View>
    <View style={[s.tabs, dir.row]}>
      {slots.filter(slot => slot.period === active).map(({ time, iso, free }) => {
        const disabled = busy || !free;
        const picked = selected === iso;
        return <Pressable key={iso} accessibilityRole="button" disabled={disabled}
          accessibilityLabel={free ? time : time + ' · ' + label('taken')}
          accessibilityState={{ selected: picked, disabled }} onPress={() => onChange(time)}
          style={[s.button, !picked && s.secondary, { flexGrow: 1, flexBasis: '29%', paddingHorizontal: 4 }]}>
          <Text style={[s.buttonText, !picked && s.secondaryText,
            !free && { textDecorationLine: 'line-through', color: colors.ink2 }]}>{time}</Text>
          {!free && <Text style={{ color: colors.ink2 }}>{label('taken')}</Text>}
        </Pressable>;
      })}
    </View>
  </View>;
}
