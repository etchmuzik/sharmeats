import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Icon } from '../components/Icon';
import { courier } from '../data/courier';
import { useDirection } from '../lib/direction';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { useCourierCopy } from './copy';

const RECHECK_MS = 5 * 60_000;

/** The way into "Send a parcel". The server decides whether it exists: while
 * courier is off, and on servers without it, this draws nothing. */
export function CourierLink() {
  const { label } = useCourierCopy();
  const router = useRouter();
  const dir = useDirection();
  const s = useStyles();
  const colors = useThemeColors();
  const [answer, setAnswer] = useState({ offered: false, at: 0 });
  useFocusEffect(useCallback(() => {
    if (Date.now() - answer.at < RECHECK_MS) return;
    let active = true;
    void courier.options().then(options => {
      if (active) setAnswer({ offered: options.available || !!options.sign_in, at: Date.now() });
    });
    return () => { active = false; };
  }, [answer.at]));
  if (!answer.offered) return null;
  return <Pressable testID="courier-open" accessibilityRole="button" accessibilityLabel={label('title')}
    accessibilityHint={label('hint')} onPress={() => router.push('/courier')}
    style={({ pressed }) => [s.card, dir.row, pressed && { opacity: 0.72 }]}>
    <Icon name="scooter" size={34} appearance="artwork" />
    <View style={{ flex: 1 }}>
      <Text style={[s.label, dir.text]}>{label('title')}</Text>
      <Text style={[s.hint, dir.text]}>{label('hint')}</Text>
    </View>
    <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={18} color={colors.ink2} />
  </Pressable>;
}

const useStyles = makeStyles(colors => ({
  card: {
    alignItems: 'center', gap: 12, marginHorizontal: 20, marginTop: 14, padding: 13,
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.lg, backgroundColor: colors.surface,
  },
  label: { fontSize: font.sizes.lg, color: colors.ink, fontWeight: font.weights.bold },
  hint: { fontSize: font.sizes.sm, color: colors.ink2 },
}));
