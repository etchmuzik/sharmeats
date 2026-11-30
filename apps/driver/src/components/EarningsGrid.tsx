import { EditorialTitle } from './CoastalType';
import { Text, View } from 'react-native';
import type { EarningsSummary } from '../jobs';
import { font, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { useI18n } from '../i18n-context';

export function EarningsGrid({ earnings }: { earnings: EarningsSummary }) {
  const colors = useThemeColors();
  const { direction, locale, t } = useI18n();
  const number = new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-EG');
  const currency = (amount: number) => `${number.format(amount)} ${t('common.egp')}`;
  const align = { textAlign: direction.textAlign, writingDirection: direction.writingDirection };
  const details = [
    { label: t('earnings.deliveries'), value: number.format(earnings.todayCount) },
    { label: t('earnings.tips'), value: currency(earnings.todayTips) },
    { label: t(earnings.codOwed != null && earnings.codOwed !== 0 ? 'earnings.cashToSettle' : 'earnings.codOwed'), value: earnings.codOwed === null ? t('earnings.unverified') : currency(earnings.codOwed), warn: earnings.codOwed !== 0 },
  ];

  return (
    <View style={{ marginHorizontal: spacing.xl, marginTop: spacing.xxl, gap: spacing.md }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.sm }}>
        <EditorialTitle accessibilityRole="header" style={[align, { fontSize: 28, fontWeight: '700', color: colors.ink }]}>
          {t('earnings.today')}
        </EditorialTitle>
        <Text selectable style={[align, { fontSize: font.sizes.xxl, fontWeight: '800', fontVariant: ['tabular-nums'], color: colors.accentDark }]}>
          {currency(earnings.todayTotal)}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingVertical: spacing.md, columnGap: spacing.md, rowGap: spacing.lg, borderColor: colors.line, borderTopWidth: 1, borderBottomWidth: 1 }}>
        {details.map(({ label, value, warn }) => (
          <View key={label} style={{ minWidth: 80, flexBasis: '24%', flexGrow: 1, gap: spacing.xs }}>
            <Text style={[align, { color: colors.ink2, fontSize: font.sizes.sm }]}>{label}</Text>
            <Text selectable style={[align, { color: warn ? colors.amberText : colors.ink, fontSize: font.sizes.lg, fontWeight: '700', fontVariant: ['tabular-nums'] }]}>{value}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
