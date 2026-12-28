import { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Icon } from '../components/Icon';
import { chefHoursApi } from '../data/kitchens';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import {
  hoursDraft, MAX_OVERRIDES, MAX_WINDOWS, parseHours, type DraftWindow, type HoursDraft,
} from './chefHours';
import { Action, Field, KitchenText, useKitchenStyles } from './Controls';
import { KitchenDateField } from './KitchenDateField';
import { useProviderLanguage } from './providerControls';
import type { ProviderLabel } from './providerCopy';

function DayHours({ windows, change, disabled }: {
  windows: DraftWindow[]; change: (windows: DraftWindow[]) => void; disabled: boolean;
}) {
  const { word } = useProviderLanguage();
  const s = useKitchenStyles();
  const dir = useDirection();
  return <View style={s.stack}>
    {windows.map((window, i) => <View key={i} style={[dir.row, { gap: 8, alignItems: 'flex-end' }]}>
      {(['start', 'end'] as const).map(key => <View key={key} style={{ flex: 1 }}>
        <Field label={word(key === 'start' ? 'hoursStart' : 'hoursEnd')} placeholder="HH:mm"
          editable={!disabled} autoCorrect={false} maxLength={5} selectTextOnFocus
          style={{ writingDirection: 'ltr', textAlign: 'center' }} value={window[key]}
          onChangeText={text => change(windows.map((w, j) => i === j ? { ...w, [key]: text } : w))} />
      </View>)}
      <Pressable accessibilityRole="button" disabled={disabled}
        accessibilityLabel={word('hoursRemove') + ' ' + (i + 1)}
        style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
        onPress={() => change(windows.filter((_, j) => i !== j))}>
        <Icon name="trash" color={s.error.color} size={21} />
      </Pressable>
    </View>)}
    {windows.length < MAX_WINDOWS && <Action icon="add" label={word('hoursAdd')} secondary disabled={disabled}
      onPress={() => change([...windows, windows.length ? { start: '', end: '' } : { start: '09:00', end: '17:00' }])} />}
  </View>;
}

export function ChefHoursEditor({ disabled }: { disabled: boolean }) {
  const { word, locale } = useProviderLanguage();
  const t = useT();
  const s = useKitchenStyles();
  const dir = useDirection();
  const [draft, setDraft] = useState<HoursDraft | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [error, setError] = useState<ProviderLabel | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const stale = error === 'hoursChanged' || (draft !== null && error === 'hoursLoadError');
  const blocked = disabled || busy || stale;
  const weekdays = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
    // Egyptian calendars begin on Saturday. Preserve the API's Sunday-based indices.
    return [6, 0, 1, 2, 3, 4, 5].map(i => ({ i, name: formatter.format(Date.UTC(2025, 0, 5 + i)) }));
  }, [locale]);

  async function load() {
    if (locked.current || disabled) return;
    locked.current = true;
    setBusy(true);
    setSaved(false);
    try {
      setDraft(hoursDraft(await chefHoursApi.read()));
      setExpanded(null);
      setError(null);
    } catch {
      setError('hoursLoadError');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (!draft || locked.current || blocked) return;
    const parsed = parseHours(draft);
    if (!parsed.ok) {
      setExpanded(parsed.row);
      setError(parsed.error);
      return;
    }
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      await chefHoursApi.save(parsed.value);
      setDraft(null);
      setSaved(true);
    } catch (e) {
      const message = (e as { message?: string })?.message;
      setError(message === 'CHEF_HOURS_CHANGED' ? 'hoursChanged' :
        message === 'INVALID_CHEF_HOURS' ? 'hoursInvalid' : 'hoursSaveError');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  if (!draft) return <View style={s.field}>
    <Action icon="clock" secondary label={word('hoursTitle')} disabled={busy || disabled} onPress={load} />
    {busy ? <ActivityIndicator color={s.body.color} /> : error ? <KitchenText kind="error">{word(error)}</KitchenText> :
      <KitchenText kind="muted">{word(saved ? 'hoursSaved' : 'hoursHint')}</KitchenText>}
  </View>;

  const current = draft;
  const { weekly, overrides } = current;
  function update(next: HoursDraft) {
    setDraft(next);
    setError(null);
  }

  function row(i: number, label: string, windows: DraftWindow[]) {
    const open = expanded === i;
    const index = i - 7;
    const override = overrides[index];
    const summary = windows.length ? windows.map(w => w.start + '–' + w.end).join(', ') : word('hoursOff');
    return <View key={i} style={s.field}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open, disabled: blocked }}
        disabled={blocked} onPress={() => setExpanded(open ? null : i)}
        style={[dir.row, { minHeight: 44, gap: 8, alignItems: 'center' }]}>
        <Text style={[s.fieldLabel, dir.text, { flex: 1 }]}>{label}</Text>
        <Text style={[s.muted, { flexShrink: 1, maxWidth: '52%', writingDirection: 'ltr' }]}>{summary}</Text>
        <Icon name={open ? 'chevronDown' : dir.isRtl ? 'chevronBack' : 'chevronForward'} color={s.body.color} size={18} />
      </Pressable>
      {open && <>
        {override && <KitchenDateField label={word('date')} value={override.date} editable={!blocked}
          onChangeText={date => update({ ...current, overrides: overrides.map((o, j) => index === j ? { ...o, date } : o) })} />}
        <DayHours windows={windows} disabled={blocked} change={next => update(override ?
          { ...current, overrides: overrides.map((o, j) => index === j ? { ...o, windows: next } : o) } :
          { ...current, weekly: weekly.map((w, j) => i === j ? next : w) })} />
        {override && <Action icon="trash" secondary disabled={blocked} label={word('hoursRemoveDate')}
          onPress={() => {
            update({ ...current, overrides: overrides.filter((_, j) => index !== j) });
            setExpanded(null);
          }} />}
      </>}
    </View>;
  }

  return <View style={s.card}>
    <KitchenText kind="heading">{word('hoursTitle')}</KitchenText>
    <KitchenText>{word('hoursHelp')}</KitchenText>
    <View style={s.field}>{weekdays.map(({ i, name }) => row(i, name, weekly[i]))}</View>
    <KitchenText kind="heading">{word('hoursDates')}</KitchenText>
    <KitchenText>{word('hoursDatesHelp')}</KitchenText>
    {overrides.map((o, i) => row(i + 7, o.date || word('date'), o.windows))}
    {overrides.length < MAX_OVERRIDES && <Action icon="calendar" secondary disabled={blocked} label={word('hoursAddDate')}
      onPress={() => {
        setExpanded(7 + overrides.length);
        update({ ...draft, overrides: [...overrides, { date: '', windows: [] }] });
      }} />}
    {busy && <ActivityIndicator color={s.body.color} />}
    {stale && <KitchenText kind="error">{word('hoursChanged')}</KitchenText>}
    {error && error !== 'hoursChanged' && <KitchenText kind="error">{word(error)}</KitchenText>}
    {stale ? <Action icon="refresh" label={word('refresh')} onPress={load} disabled={disabled || busy} /> :
      <Action icon="check" label={error === 'hoursSaveError' ? word('retry') : t('common.save')} onPress={save} disabled={blocked} />}
    <Action icon="close" secondary label={t('common.cancel')} disabled={busy}
      onPress={() => { setDraft(null); setError(null); }} />
  </View>;
}
