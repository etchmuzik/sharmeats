import { Text, View } from 'react-native';
import { translateForLocale, useT } from '../i18n';
import { useSession } from '../store/session';
import { makeStyles } from '../themeProvider';
import type { Address } from '../data/types';
import { font } from '../theme';
import { meetingPointKey } from '../lib/checkoutDetails';

/** A visitor can show the meeting point to an Arabic-speaking driver or hotel desk. */
export function CheckoutMeetingPoint({ address }: { address: Address }) {
  const styles = useStyles();
  const locale = useSession(s => s.locale);
  const t = useT();
  const point = meetingPointKey(address);
  if (!point) return null;
  const secondLanguage = locale === 'ar' ? 'en' : 'ar';
  return (
    <View style={[styles.wrap, locale === 'ar' && { flexDirection: 'row-reverse' }]}>
      <Text style={[styles.point, locale === 'ar' ? styles.ar : styles.ltr]}>{t(point)}</Text>
      <Text accessibilityLanguage={secondLanguage}
        style={[styles.point, secondLanguage === 'ar' ? styles.ar : styles.ltr]}>
        {translateForLocale(secondLanguage, point)}
      </Text>
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  wrap: { flexDirection: 'row', gap: 10, flexWrap: 'wrap', marginTop: 4, justifyContent: 'space-between' },
  point: { fontSize: font.sizes.md, fontWeight: font.weights.semibold, color: colors.sea, flexShrink: 1 },
  ar: { textAlign: 'right', writingDirection: 'rtl' },
  ltr: { textAlign: 'left', writingDirection: 'ltr' },
}));
