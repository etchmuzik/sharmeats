import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, Switch, Text, TextInput, View } from 'react-native';
import { getItemChoices, setChoiceAvailability, type StockGroup } from '../menu';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';
import { spacing } from '../theme';

export function ChoiceStock({ itemId, itemName }: { itemId: string; itemName: string }) {
  const { t, direction, locale } = useLocale();
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<StockGroup[]>([]);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [timerFor, setTimerFor] = useState<string | null>(null);
  const [minutes, setMinutes] = useState('30');
  const duration = Number(minutes.replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660)));
  const validDuration = Number.isSafeInteger(duration) && duration > 0 && Number.isFinite(new Date(Date.now() + duration * 60_000).getTime());
  const actionStyle = { justifyContent: 'center' as const, minHeight: 44 };
  const lock = useRef(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(false);
    getItemChoices(itemId)
      .then(rows => { if (active) setGroups(rows); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [itemId, open, version]);

  useEffect(() => {
    if (!open || saving || loading || error) return;
    const refresh = () => setVersion(v => v + 1);
    const deadlines = groups.flatMap(g => g.modifier_options)
      .flatMap(o => !o.is_available && o.restock_at ? [Date.parse(o.restock_at)] : []);
    const timer = deadlines.length ? setTimeout(refresh, Math.max(5_000, Math.min(2_000_000_000, Math.min(...deadlines) - Date.now() + 100))) : undefined;
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [groups, open, saving, loading, error]);

  async function toggle(optionId: string, value: boolean, restockAt?: string) {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    try {
      await setChoiceAvailability(optionId, value, restockAt);
      setTimerFor(null);
      setVersion(v => v + 1);
    } catch {
      setError(true);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  return <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, gap: spacing.sm, direction }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
      accessibilityLabel={t('menu.choicesFor', { item: itemName })} onPress={() => setOpen(!open)}
      style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: colors.accentText, fontWeight: '700' }}>{t('menu.choices')}</Text>
    </Pressable>
    {open && (loading ? <ActivityIndicator color={colors.accent} /> :
      error ? <Pressable accessibilityRole="button" onPress={() => setVersion(v => v + 1)} style={{ minHeight: 44 }}>
        <Text style={{ color: colors.redText }}>{t('menu.choiceRetry')}</Text>
      </Pressable> :
      groups.length ? groups.map(group => <View key={group.id}>
        <Text style={{ color: colors.ink, fontWeight: '700' }}>{group.name}</Text>
        {group.modifier_options.map(o => <View key={o.id}>
          <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: spacing.sm }}>
            <Text style={{ flex: 1, color: colors.ink }}>{o.name} · {t(o.is_available ? 'menu.available' : 'menu.outOfStock')}</Text>
            <Switch value={o.is_available} disabled={saving} onValueChange={value => toggle(o.id, value)}
              accessibilityLabel={t('menu.itemAvailabilityA11y', { item: o.name, availability: t(o.is_available ? 'menu.available' : 'menu.outOfStock') })} />
          </View>
          {!o.is_available && o.restock_at && <Text style={{ color: colors.ink2 }}>{t('menu.choiceRestocks', { time: new Date(o.restock_at).toLocaleString(locale, { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }) })}</Text>}
          <Pressable accessibilityRole="button" style={actionStyle} disabled={saving} accessibilityState={{ expanded: timerFor === o.id }}
            accessibilityLabel={t('menu.choiceTimerFor', { item: o.name })} onPress={() => { setMinutes('30'); setTimerFor(timerFor === o.id ? null : o.id); }}>
            <Text style={{ color: colors.accentText }}>{t('menu.choiceTimer')}</Text>
          </Pressable>
          {timerFor === o.id && <View style={{ gap: spacing.xs }}>
            <Text style={{ color: colors.ink }}>{t('menu.choiceDuration')}</Text>
            <TextInput accessibilityLabel={t('menu.choiceDuration')} keyboardType="number-pad" value={minutes} onChangeText={setMinutes}
              style={{ minHeight: 44, paddingHorizontal: spacing.sm, borderWidth: 1, borderColor: colors.line, color: colors.ink }} />
            <Pressable accessibilityRole="button" style={actionStyle} disabled={saving || !validDuration}
              accessibilityState={{ disabled: saving || !validDuration }} onPress={() => toggle(o.id, false, new Date(Date.now() + duration * 60_000).toISOString())}>
              <Text style={{ color: validDuration ? colors.accentText : colors.ink3 }}>{t('menu.choiceSetTimer')}</Text>
            </Pressable>
            {!o.is_available && o.restock_at && <Pressable accessibilityRole="button" style={actionStyle} disabled={saving} onPress={() => toggle(o.id, false)}>
              <Text style={{ color: colors.accentText }}>{t('menu.choiceKeepSoldOut')}</Text>
            </Pressable>}
          </View>}
        </View>)}
      </View>) : <Text style={{ color: colors.ink2 }}>{t('menu.noChoices')}</Text>)}
  </View>;
}
