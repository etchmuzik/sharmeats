import { Icon, type IconName } from '../components/Icon';
import type { ReactNode, Ref } from 'react';
import { Pressable, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useDirection } from '../lib/direction';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';

export function KitchenText({ children, kind = 'body' }: {
  children: ReactNode;
  kind?: 'body' | 'heading' | 'muted' | 'error' | 'title' | 'notice';
}) {
  const s = useKitchenStyles();
  const dir = useDirection();
  return <Text accessibilityRole={kind === 'heading' || kind === 'title' ? 'header' : undefined}
    accessibilityLiveRegion={kind === 'error' || kind === 'notice' ? 'polite' : undefined}
    style={[s.body, kind !== 'notice' && s[kind], dir.text]}>{children}</Text>;
}

export function Action({ label, context, onPress, disabled, secondary, selected, icon }: {
  label: string;
  context?: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
  selected?: boolean;
  icon: IconName;
}) {
  const s = useKitchenStyles();
  const dir = useDirection();
  return <Pressable onPress={onPress} disabled={disabled}
    accessibilityRole={selected === undefined ? 'button' : 'tab'}
    accessibilityLabel={context ? label + ' · ' + context : label}
    accessibilityState={{ disabled: !!disabled, selected }} aria-selected={selected}
    style={({ pressed }) => [s.button, dir.row, secondary && !selected && s.secondary, (pressed || disabled) && s.dim]}>
    <Icon name={icon} size={19} color={secondary && !selected ? s.secondaryText.color : s.buttonText.color} />
    <Text style={[s.buttonText, secondary && !selected && s.secondaryText]}>{label}</Text>
  </Pressable>;
}

export function Field({ label, inputRef, error, ...props }: TextInputProps & {
  label: string; inputRef?: Ref<TextInput>; error?: string;
}) {
  const s = useKitchenStyles();
  const dir = useDirection();
  const colors = useThemeColors();
  return <View style={s.field}>
    <Text style={[s.fieldLabel, dir.text]}>{label}</Text>
    <TextInput {...props} ref={inputRef} accessibilityLabel={label} accessibilityHint={error ?? props.accessibilityHint}
      placeholderTextColor={colors.ink3}
      style={[s.input, props.multiline && s.multiline, dir.text, error ? { borderColor: colors.red } : null, props.style]} />
    {!!error && <KitchenText kind="error">{error}</KitchenText>}
  </View>;
}

export const useKitchenStyles = makeStyles((c) => ({
  page: { flex: 1 },
  content: { paddingHorizontal: 18, paddingTop: 12, gap: 14 },
  header: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  headerText: { flex: 1 },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stack: { gap: 12 },
  card: { gap: 12, padding: 16, borderRadius: radius.xl, backgroundColor: c.surface,
    borderWidth: 1, borderColor: c.line },
  field: { gap: 5 },
  input: { color: c.ink, backgroundColor: c.bg, borderColor: c.line2, borderWidth: 1,
    paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, borderRadius: radius.sm,
    fontSize: font.sizes.lg },
  multiline: { minHeight: 72, textAlignVertical: 'top' },
  fieldLabel: { color: c.ink, fontSize: font.sizes.md, fontWeight: font.weights.semibold },
  body: { color: c.ink, fontSize: font.sizes.base },
  muted: { color: c.ink2, fontSize: font.sizes.md },
  heading: { fontSize: font.sizes['3xl'], fontWeight: font.weights.bold },
  error: { color: c.red, fontWeight: font.weights.semibold },
  title: { fontSize: font.sizes['6xl'], fontWeight: font.weights.extrabold },
  button: { gap: 7, backgroundColor: c.ink, borderWidth: 1, borderColor: c.ink,
    borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 11, minHeight: 44,
    alignItems: 'center', justifyContent: 'center' },
  buttonText: { flexShrink: 1, color: c.onInk, textAlign: 'center', fontWeight: font.weights.semibold, fontSize: font.sizes.base },
  secondary: { backgroundColor: c.surface, borderColor: c.line2 },
  secondaryText: { color: c.ink },
  dim: { opacity: 0.55 },
}));
