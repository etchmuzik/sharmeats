import { EditorialTitle } from '../src/components/CoastalType';
import { useEffect, useReducer, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createDemoShift, demoShiftReducer, getDemoShiftView } from '../src/demoShift';
import { DeliveryAction } from '../src/components/DeliveryAction';
import { DeliveryOverview } from '../src/components/DeliveryOverview';
import { EarningsGrid } from '../src/components/EarningsGrid';
import { Icon } from '../src/components/Icon';
import { OfferCard } from '../src/components/OfferCard';
import { OnlineToggle } from '../src/components/OnlineToggle';
import { useI18n } from '../src/i18n-context';
import { font, spacing } from '../src/theme';
import { useThemeColors } from '../src/themeProvider';

export default function DemoShiftScreen() {
  const [shift, dispatch] = useReducer(demoShiftReducer, undefined, createDemoShift);
  const [lastDelivery, setLastDelivery] = useState('');
  const scroll = useRef<ScrollView>(null);
  const router = useRouter();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const { locale, direction, t } = useI18n();
  const { online, offer, job, earnings, finished } = getDemoShiftView(shift, locale);
  const align = { writingDirection: direction.writingDirection, textAlign: direction.textAlign };

  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [job?.id, finished]);

  function exitDemo() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  function deliver() {
    if (!job) return;
    setLastDelivery(job.short_code);
    dispatch({ type: 'deliver', jobId: job.id, now: Date.now() });
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction: direction.direction }}>
      <Stack.Screen options={{
        title: t('demo.title'), headerBackVisible: false,
        headerRight: () => (
          <Pressable accessibilityRole="button" accessibilityLabel={t('demo.exit')} onPress={exitDemo} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm }}>
            <Text style={{ fontWeight: '700', color: colors.onHarbor }}>{t('demo.exit')}</Text>
          </Pressable>
        ),
      }} />
      <ScrollView ref={scroll} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ width: '100%', maxWidth: 680, alignSelf: 'center', paddingTop: spacing.md, paddingBottom: insets.bottom + spacing.xxxl }}>
        <View style={{ marginHorizontal: spacing.xl, marginBottom: spacing.lg, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Icon name="compass" color={colors.accentDark} />
          <Text style={[align, { color: colors.ink2, fontSize: font.sizes.base, flex: 1 }]}>{t('demo.notice')}</Text>
        </View>
        {job ? (
          <View style={{ paddingHorizontal: spacing.xl }}>
            <DeliveryOverview job={job} />
          </View>
        ) : (
          <>
            {lastDelivery !== '' && (
              <Text accessibilityLiveRegion="polite" style={[align, { marginHorizontal: spacing.xl, marginBottom: spacing.md, color: colors.greenText, fontWeight: '700' }]}>
                {t('demo.delivered', { code: lastDelivery })}
              </Text>
            )}
            {!finished && (
              <OnlineToggle online={online} verified onToggle={(next) => dispatch({ type: 'setOnline', online: next, now: Date.now() })} />
            )}
            <View style={{ paddingHorizontal: spacing.xl }}>
              <EditorialTitle accessibilityRole="header" style={[align, { color: colors.ink, fontSize: font.sizes.xxl, fontWeight: '700', marginBottom: spacing.md }]}>
                {t(finished ? 'demo.finished' : 'home.deliveryOffers')}
              </EditorialTitle>
              {offer && (
                <OfferCard
                  key={offer.id}
                  offer={offer}
                  onAccept={() => { setLastDelivery(''); dispatch({ type: 'accept', jobId: offer.order_id, now: Date.now() }); }}
                  onDecline={() => dispatch({ type: 'decline', jobId: offer.order_id, now: Date.now() })}
                  onExpire={() => dispatch({ type: 'expire', jobId: offer.order_id, now: Date.now() })}
                />
              )}
              {!offer && !finished && <Text style={[align, { color: colors.ink2 }]}>{t('home.offlineEmptyBody')}</Text>}
              {finished && (
                <DeliveryAction label={t('demo.again')} onPress={() => { setLastDelivery(''); dispatch({ type: 'reset' }); }} />
              )}
            </View>
            <EarningsGrid earnings={earnings} />
          </>
        )}
      </ScrollView>
      {job && (
        <View style={{ backgroundColor: colors.surface, padding: spacing.xl, paddingBottom: insets.bottom + spacing.md, borderTopColor: colors.line, borderTopWidth: 1 }}>
          {job.status === 'ready' && <DeliveryAction label={t('job.pickedUpAction')} onPress={() => dispatch({ type: 'pickup', jobId: job.id, now: Date.now() })} />}
          {job.status === 'picked_up' && <DeliveryAction label={t('job.startDelivery')} onPress={() => dispatch({ type: 'depart', jobId: job.id, now: Date.now() })} />}
          {job.status === 'out_for_delivery' && (
            <DeliveryAction label={job.payment_method === 'cash_on_delivery' ? t('demo.cashDelivery', { amount: job.total_egp }) : t('job.completeDelivery')} onPress={deliver} />
          )}
        </View>
      )}
    </View>
  );
}
