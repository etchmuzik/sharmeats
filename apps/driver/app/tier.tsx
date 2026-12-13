import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useI18n } from '../src/i18n-context';
import { type DriverTierResult, loadMyTier } from '../src/loyalty';
import { font, radius, spacing } from '../src/theme';
import { Icon } from '../src/components/Icon';
import { useThemeColors } from '../src/themeProvider';

type TierState = { status: 'loading' } | DriverTierResult;

// Rolling-90-day delivery thresholds seeded in migration 042.
const NEXT_TIER = {
  bronze: { name: 'silver', threshold: 60 },
  silver: { name: 'gold', threshold: 200 },
  gold: null,
} as const;

export default function Tier() {
  const colors = useThemeColors();
  const { direction, locale, t } = useI18n();
  const [state, setState] = useState<TierState>({ status: 'loading' });
  const [revision, setRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useFocusEffect(useCallback(() => {
    let active = true;
    async function load() {
      const result = await loadMyTier();
      if (active) {
        setState(result);
        setRefreshing(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [revision]));

  const reload = () => {
    setRefreshing(true);
    setRevision(value => value + 1);
  };

  if (state.status === 'loading') {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  const region = locale === 'ar' ? 'ar-EG' : 'en-EG';
  const number = new Intl.NumberFormat(region);
  const tier = state.status === 'loaded' ? state.tier : null;
  const nextTier = tier ? NEXT_TIER[tier.tier] : null;
  const textAlign = direction.textAlign;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.bg, direction: direction.direction }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingTop: spacing.lg, paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxl }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={reload} />}
    >
      {tier ? (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <Icon name="trophy" size={40} appearance="artwork" />
            <Text accessibilityRole="header" style={{ flex: 1, fontSize: font.sizes.xxl, fontWeight: '800', color: colors.ink, textAlign }}>
              {t('tier.heading', { tier: t(`tier.${tier.tier}`) })}
            </Text>
          </View>
          <Text style={{ color: colors.ink2, marginTop: spacing.xs, textAlign }}>
            {nextTier ? t('tier.next', {
              tier: t(`tier.${nextTier.name}`),
              count: number.format(Math.max(0, nextTier.threshold - tier.deliveriesRolling90d)),
            }) : t('tier.top')}
          </Text>
          <View style={{ flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg }}>
            <Stat label={t('tier.deliveries')} value={number.format(tier.deliveriesRolling90d)} />
            <Stat label={t('tier.bonus')} value={`+${number.format(tier.bonusPerDeliveryEgp)} ${t('common.egp')}`} />
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.md, marginTop: spacing.md }}>
            <Stat label={t('tier.firstLook')} value={tier.firstLookSeconds ? t('tier.early', { count: number.format(tier.firstLookSeconds) }) : t('tier.notYet')} />
            <Stat label={t('tier.rate')} value={new Intl.NumberFormat(region, { style: 'percent' }).format(tier.acceptanceRateSnapshot / 100)} />
          </View>
        </>
      ) : (
        <View style={{ gap: spacing.md }}>
          <Text accessibilityRole={state.status === 'error' ? 'alert' : undefined} style={{ color: colors.ink, textAlign }}>
            {t(state.status === 'error' ? 'tier.loadError' : 'tier.empty')}
          </Text>
          {state.status === 'error' && (
            <Pressable accessibilityRole="button" onPress={reload} disabled={refreshing} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={{ color: colors.accentDark, fontWeight: '700', textAlign }}>{t('common.retry')}</Text>
            </Pressable>
          )}
        </View>
      )}
    </ScrollView>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  const colors = useThemeColors();
  const { direction } = useI18n();
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} style={{ flex: 1, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: radius.lg, padding: spacing.md }}>
      <Text style={{ fontSize: font.sizes.lg, fontWeight: '800', color: colors.ink, textAlign: direction.textAlign }}>{value}</Text>
      <Text style={{ fontSize: font.sizes.xs, color: colors.ink2, textAlign: direction.textAlign }}>{label}</Text>
    </View>
  );
}
