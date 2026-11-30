import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Switch, Text, View } from 'react-native';
import { getItemChoices, setChoiceAvailability, type StockGroup } from '../menu';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';
import { spacing } from '../theme';

export function ChoiceStock({ itemId, itemName }: { itemId: string; itemName: string }) {
  const { t, direction } = useLocale();
  const colors = useThemeColors();
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<StockGroup[]>([]);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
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

  async function toggle(optionId: string, value: boolean) {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    try {
      await setChoiceAvailability(optionId, value);
      setGroups(previous => previous.map(group => ({
        ...group,
        modifier_options: group.modifier_options.map(choice => choice.id === optionId ? { ...choice, is_available: value } : choice),
      })));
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
        {group.modifier_options.map(o => <View key={o.id} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: spacing.sm }}>
          <Text style={{ flex: 1, color: colors.ink }}>{o.name} · {t(o.is_available ? 'menu.available' : 'menu.outOfStock')}</Text>
          <Switch value={o.is_available} disabled={saving} onValueChange={value => toggle(o.id, value)}
            accessibilityLabel={t('menu.itemAvailabilityA11y', { item: o.name, availability: t(o.is_available ? 'menu.available' : 'menu.outOfStock') })} />
        </View>)}
      </View>) : <Text style={{ color: colors.ink2 }}>{t('menu.noChoices')}</Text>)}
  </View>;
}
