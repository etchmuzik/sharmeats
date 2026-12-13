import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { getHistory, getMyDriver, type DeliveryHistoryItem } from '../src/jobs';
import { font, radius, spacing } from '../src/theme';
import { useThemeColors } from '../src/themeProvider';
import { useI18n } from '../src/i18n-context';
import { Icon } from '../src/components/Icon';

/** Past deliveries for the signed-in driver, newest first (buried feature). */
export default function HistoryScreen() {
  const colors = useThemeColors();
  const { direction, locale, t } = useI18n();
  const formatLocale = locale === 'ar' ? 'ar-EG' : 'en-EG';
  const number = new Intl.NumberFormat(formatLocale);
  const [items, setItems] = useState<DeliveryHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const driver = await getMyDriver();
      if (!driver) {
        setItems([]);
        setError(false);
        return;
      }
      setItems(await getHistory(driver.id));
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction: direction.direction }}>
      {loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      ) : error ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl }}>
          <Text style={{ color: colors.ink2, textAlign: 'center' }}>{t('history.loadError')}</Text>
          <Pressable
            onPress={() => {
              setLoading(true);
              load();
            }}
            accessibilityRole="button"
            style={{ minHeight: 44, justifyContent: 'center', marginTop: spacing.lg, backgroundColor: colors.accent, borderRadius: radius.lg, paddingVertical: spacing.md, paddingHorizontal: spacing.xl }}
          >
            <Text style={{ color: colors.onAccent, fontWeight: '700' }}>{t('common.retry')}</Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(it) => it.id}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ padding: spacing.xl, flexGrow: 1, alignSelf: 'center', width: '100%', maxWidth: 680 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await load();
                setRefreshing(false);
              }}
            />
          }
          ListEmptyComponent={
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: spacing.xxxl }}>
              <View style={{ width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accentSoft }}><Icon name="receipt" appearance="artwork" size={34} color={colors.accentDark} /></View>
              <Text style={{ color: colors.ink, fontWeight: '700', fontSize: font.sizes.xxl, marginTop: spacing.md, textAlign: 'center' }}>
                {t('history.empty')}
              </Text>
              <Text style={{ color: colors.ink3, marginTop: 2, textAlign: 'center', fontSize: font.sizes.sm }}>
                {t('history.emptyBody')}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <View
              style={{
                borderBottomWidth: 1,
                borderBottomColor: colors.line,
                paddingVertical: spacing.lg,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: spacing.md,
              }}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: font.sizes.lg, fontWeight: '700', color: colors.ink, textAlign: direction.textAlign }}>
                  {item.short_code} · {item.restaurant_name}
                </Text>
                <Text style={{ fontSize: font.sizes.sm, color: colors.ink3, marginTop: 2, textAlign: direction.textAlign }}>
                  {formatDate(item.created_at, formatLocale)}
                  {item.tip > 0 ? ` · ${t('history.tip', { amount: number.format(item.tip) })}` : ''}
                </Text>
              </View>
              <Text style={{ fontSize: font.sizes.lg, fontWeight: '800', color: colors.greenText }}>
                {number.format(item.total)} {t('common.egp')}
              </Text>
            </View>
          )}
        />
      )}
    </View>
  );
}

/** Compact "Mon 3 Jul, 14:20" style date; empty on parse failure. */
function formatDate(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
