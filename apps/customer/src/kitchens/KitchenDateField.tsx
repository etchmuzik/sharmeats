import { useMemo, useState } from 'react';
import { useT } from '../i18n';
import { Keyboard, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { useDirection } from '../lib/direction';
import { useSession } from '../store/session';
import { useThemeColors } from '../themeProvider';
import { Icon } from '../components/Icon';
import { Field, KitchenText, useKitchenStyles } from './Controls';
import { cairoToday, calendarColumns, normalizedDate, shiftMonth, weeksForMonth } from './calendar';

export function KitchenDateField({ label, value, onChangeText, editable = true, minimum }: {
  label: string; value: string; onChangeText: (next: string) => void; editable?: boolean; minimum?: string;
}) {
  const language = useSession(s => s.locale);
  const locale = language === 'ar' ? 'ar-EG' : language;
  const { fontScale } = useWindowDimensions();
  const [gridWidth, setGridWidth] = useState(240);
  const columns = calendarColumns(gridWidth, fontScale);
  const t = useT();
  const dir = useDirection();
  const colors = useThemeColors();
  const styles = useKitchenStyles();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState('');
  const today = cairoToday();
  const givenMin = normalizedDate(minimum ?? '');
  const min = givenMin && givenMin > today ? givenMin : today;
  const selected = normalizedDate(value);
  const current = month >= min.slice(0, 7) ? month : min.slice(0, 7);
  const formats = useMemo(() => {
    const options = { timeZone: 'UTC', calendar: 'gregory' };
    return {
      month: new Intl.DateTimeFormat(locale, { ...options, month: 'long', year: 'numeric' }),
      weekday: new Intl.DateTimeFormat(locale, { ...options, weekday: 'short' }),
      day: new Intl.DateTimeFormat(locale, { ...options, day: 'numeric' }),
      full: new Intl.DateTimeFormat(locale, { ...options, dateStyle: 'full' }),
    };
  }, [locale]);

  function toggle() {
    if (!open) {
      Keyboard.dismiss();
      setMonth(selected && selected >= min ? selected.slice(0, 7) : min.slice(0, 7));
    }
    setOpen(!open);
  }

  function pick(day: string) {
    if (!editable || day < min || day < cairoToday()) return;
    onChangeText(day);
    setOpen(false);
  }

  function step(delta: number, name: string, disabled: boolean) {
    return <Pressable accessibilityRole="button" accessibilityLabel={name} disabled={disabled || !editable}
      accessibilityState={{ disabled: disabled || !editable }} onPress={() => setMonth(shiftMonth(current, delta))}
      style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center', opacity: disabled ? 0.35 : 1 }}>
      <Icon name={(delta < 0) !== dir.isRtl ? 'chevronBack' : 'chevronForward'} size={23} color={colors.ink} />
    </Pressable>;
  }

  return <View style={styles.field}>
    <Field label={label} value={value} placeholder="YYYY-MM-DD" autoCapitalize="none" autoCorrect={false}
      onChangeText={onChangeText} maxLength={10} editable={editable} />
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open, disabled: !editable }}
      accessibilityLabel={`${open ? t('kitchens.calendar.close') : t('kitchens.calendar.choose')} · ${label}`} disabled={!editable} onPress={toggle}
      style={[dir.row, { minHeight: 44, gap: 7, alignItems: 'center', alignSelf: dir.alignStart }]}>
      <Icon name={open ? 'close' : 'calendar'} size={19} color={colors.ink} />
      <Text style={{ flexShrink: 1, color: colors.ink, textDecorationLine: 'underline' }}>{open ? t('kitchens.calendar.close') : t('kitchens.calendar.choose')}</Text>
    </Pressable>
    {open && <View style={[styles.card, { paddingHorizontal: 4, gap: 6 }]}>
      <View onLayout={event => setGridWidth(event.nativeEvent.layout.width)}
        style={[dir.row, { alignItems: 'center', justifyContent: 'space-between' }]}>
        {step(-1, t('kitchens.calendar.previous'), current <= min.slice(0, 7))}
        <View accessibilityLiveRegion="polite" style={{ flex: 1, alignItems: 'center' }}>
          <KitchenText>{formats.month.format(new Date(`${current}-01T12:00:00Z`))}</KitchenText>
        </View>
        {step(1, t('kitchens.calendar.next'), current >= '9999-12')}
      </View>
      {columns === 7 && <View style={dir.row} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {Array.from({ length: 7 }, (_, i) => <Text key={i} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ flex: 1, fontSize: 12, textAlign: 'center', color: colors.ink2 }}>
          {formats.weekday.format(new Date(Date.UTC(2025, 0, 4 + i, 12)))}
        </Text>)}
      </View>}
      {weeksForMonth(current, columns).map((week, row) => <View key={row} style={dir.row}>
        {week.map((day, column) => {
          if (!day) return <View key={column} style={{ flex: 1 }} />;
          const date = new Date(`${day}T12:00:00Z`);
          const disabled = !editable || day < min;
          const isSelected = day === selected;
          return <Pressable key={column} disabled={disabled} accessibilityRole="button"
            accessibilityState={{ selected: isSelected, disabled }} onPress={() => pick(day)}
            accessibilityLabel={formats.full.format(date) + (day === today ? ` · ${t('kitchens.calendar.today')}` : '')}
            style={{ flex: 1, minHeight: columns === 7 ? 44 : 54, justifyContent: 'center', alignItems: 'center',
              backgroundColor: isSelected ? colors.ink : 'transparent', borderRadius: 8 }}>
            {columns !== 7 && <Text style={{ color: isSelected ? colors.onInk : colors.ink2,
              textAlign: 'center', fontSize: 12, opacity: disabled ? 0.4 : 1 }}>{formats.weekday.format(date)}</Text>}
            <Text style={{ color: isSelected ? colors.onInk : colors.ink, opacity: disabled ? 0.4 : 1,
              textDecorationLine: day === today ? 'underline' : 'none' }}>{formats.day.format(date)}</Text>
          </Pressable>;
        })}
      </View>)}
    </View>}
  </View>;
}
