import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { useLocale } from '../locale';
import { parseRestockMinutes } from '../menu';
import { spacing } from '../theme';
import { useThemeColors } from '../themeProvider';

interface Props {
  name: string;
  kind: 'dish' | 'choice';
  restockAt: string | null;
  expanded: boolean;
  disabled: boolean;
  onExpand: () => void;
  onSet: (minutes?: number) => void;
}

export function RestockTimer({ name, kind, restockAt, expanded, disabled, onExpand, onSet }: Props) {
  const { locale, direction, t } = useLocale();
  const colors = useThemeColors();
  const [input, setInput] = useState('30');
  const minutes = parseRestockMinutes(input);
  const action = { justifyContent: 'center' as const, minHeight: 44 };
  return <View style={{ gap: spacing.xs, direction }}>
    {restockAt && <Text style={{ color: colors.ink2, writingDirection: direction }} accessibilityLiveRegion="polite">
      {t('menu.choiceRestocks', { time: new Date(restockAt).toLocaleString(locale, {
        timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short',
      }) })}
    </Text>}
    <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ expanded, disabled }}
      accessibilityLabel={t('menu.choiceTimerFor', { item: name })} style={action}
      onPress={() => { setInput('30'); onExpand(); }}>
      <Text style={{ color: colors.accentText }}>{t('menu.choiceTimer')}</Text>
    </Pressable>
    {expanded && <View style={{ gap: spacing.xs }}>
      <Text style={{ color: colors.ink }}>{t('menu.choiceDuration')}</Text>
      <TextInput accessibilityLabel={t('menu.choiceDuration')} keyboardType="number-pad" value={input}
        editable={!disabled} onChangeText={setInput} style={{ minHeight: 44, paddingHorizontal: spacing.sm,
          borderWidth: 1, borderColor: colors.line, color: colors.ink, writingDirection: direction }} />
      {minutes === null && <Text style={{ color: colors.redText }}>{t('menu.timerRange')}</Text>}
      <Pressable accessibilityRole="button" style={action} disabled={disabled || minutes === null}
        accessibilityState={{ disabled: disabled || minutes === null }} onPress={() => { if (minutes !== null) onSet(minutes); }}>
        <Text style={{ color: disabled || minutes === null ? colors.ink3 : colors.accentText }}>{t('menu.choiceSetTimer')}</Text>
      </Pressable>
      {restockAt && <Pressable accessibilityRole="button" style={action} disabled={disabled}
        accessibilityState={{ disabled }} onPress={() => onSet()}>
        <Text style={{ color: colors.accentText }}>{t(kind === 'dish' ? 'menu.dishKeepSoldOut' : 'menu.choiceKeepSoldOut')}</Text>
      </Pressable>}
    </View>}
  </View>;
}
