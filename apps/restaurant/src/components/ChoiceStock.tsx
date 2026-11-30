import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, Switch, Text, View } from 'react-native';
import { getItemChoices, setChoiceAvailability, type StockGroup } from '../menu';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';
import { spacing } from '../theme';
import { RestockTimer } from './RestockTimer';

export function ChoiceStock({ itemId, itemName }: { itemId: string; itemName: string }) {
  const { t, direction } = useLocale();
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<StockGroup[]>([]);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [writeUnconfirmed, setWriteUnconfirmed] = useState(false);
  const [timerFor, setTimerFor] = useState<string | null>(null);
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

  async function toggle(optionId: string, value: boolean, minutes?: number) {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setWriteUnconfirmed(false);
    try {
      await setChoiceAvailability(optionId, value, minutes);
      setTimerFor(null);
      setVersion(v => v + 1);
    } catch {
      // A lost acknowledgement may have committed. Read the authoritative
      // options again so the actual deadline and current availability appear.
      setWriteUnconfirmed(true);
      setVersion(v => v + 1);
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
    {open && writeUnconfirmed && !loading && !error && <Text accessibilityLiveRegion="polite" style={{ color: colors.amberText }}>{t('menu.stockReadback')}</Text>}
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
          <RestockTimer name={o.name} kind="choice" restockAt={o.is_available ? null : o.restock_at}
            expanded={timerFor === o.id} disabled={saving} onExpand={() => setTimerFor(timerFor === o.id ? null : o.id)}
            onSet={minutes => void toggle(o.id, false, minutes)} />
        </View>)}
      </View>) : <Text style={{ color: colors.ink2 }}>{t('menu.noChoices')}</Text>)}
  </View>;
}
