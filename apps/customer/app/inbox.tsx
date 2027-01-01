import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, type IconName } from '../src/components/Icon';
import { IconLabel } from '../src/components/IconLabel';
import { BackButton } from '../src/components/BackButton';
import { EmptyState } from '../src/components/EmptyState';
import { font, radius } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT } from '../src/i18n';
import { trackingCopy } from '../src/lib/trackingCopy';
import { useDirection } from '../src/lib/direction';
import { formatInboxAge } from '../src/lib/format';
import { useSession } from '../src/store/session';
import { db } from '../src/data';
import { tap } from '../src/haptics';
import { useInboxOwner, useInboxRefresh } from '../src/hooks/useInboxBadge';
import { useOrderUpdates } from '../src/hooks/useOrderUpdates';
import { cairoTime } from '../src/lib/openHours';
import { meetingPointKey } from '../src/lib/orderAttention';
import { INBOX_PAGE_SIZE, inboxCopyKeys, inboxRoute, isInboxRowTappable, isUnread } from '../src/lib/inbox';
import type { InboxMessage } from '../src/data/types';

const eventIcons: Partial<Record<string, IconName>> = {
  cart_reminder: 'cart',
  order_ready: 'mealReady',
  order_picked_up: 'deliveryRoute',
  order_out_for_delivery: 'deliveryRoute',
};

const categoryIcons: Partial<Record<string, IconName>> = {
  'inbox.labelOrder': 'orderReceipt',
  'inbox.labelMessage': 'chat',
  'inbox.labelPayment': 'currency',
  'inbox.labelReward': 'gift',
};

export default function Inbox() {
  const owner = useInboxOwner();
  const hydrated = useSession(s => s.hydrated);
  if (!hydrated) return null;
  if (owner === null) return <Redirect href="/(tabs)/home" />;
  return <InboxContent key={owner} />;
}

function InboxContent() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const styles = useStyles();
  const t = useT();
  const dir = useDirection();
  const locale = useSession(s => s.locale);

  const active = useOrderUpdates('inbox');
  const [items, setItems] = useState<InboxMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exhausted, setExhausted] = useState(false);
  const [failure, setFailure] = useState<'load' | 'more' | 'read' | null>(null);
  const request = useRef(0);

  const load = useCallback(async (cursor?: { queuedAt: string; id: string }) => {
    const version = ++request.current;
    setFailure(null);
    if (cursor) setLoadingMore(true);
    else setLoading(true);
    try {
      const page = await db.user.notificationInbox(cursor);
      if (version !== request.current) return;
      setItems(prev => cursor ? [...prev, ...page] : page);
      setExhausted(page.length < INBOX_PAGE_SIZE);
    } catch {
      if (version === request.current) setFailure(cursor ? 'more' : 'load');
    } finally {
      if (version === request.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);
  useInboxRefresh(load);

  const loadMore = () => {
    const last = items[items.length - 1];
    if (last && !loading && !loadingMore && !exhausted) void load({ queuedAt: last.queuedAt, id: last.id });
  };

  const onPressRow = (m: InboxMessage) => {
    const route = inboxRoute(m);
    // Keep the customer moving even when the read receipt fails. Do not
    // erase the unread dot on a failed write or count a tap as a reply.
    if (isUnread(m)) {
      void db.user.markNotificationRead(m.id).then(() => {
        setItems(prev => prev.map(x => x.id === m.id ? { ...x, readAt: new Date().toISOString() } : x));
        setFailure(prev => prev === 'read' ? null : prev);
      }).catch(() => setFailure('read'));
    }
    if (route) {
      tap();
      router.push(route);
    }
  };

  const retry = (label: string, onPress: () => void) => (
    <Pressable onPress={onPress} style={styles.more} accessibilityRole="button">
      <Text accessibilityRole="alert" style={[styles.body, dir.text]}>{label}</Text>
      <IconLabel icon="refresh" style={styles.moreText}>{t('common.retry')}</IconLabel>
    </Pressable>
  );

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.header, { paddingTop: insets.top + 12 }, dir.row]}>
        <BackButton />
        <Text style={[styles.title, dir.text]}>{t('inbox.title')}</Text>
        <Pressable style={styles.settings} accessibilityRole="button" accessibilityLabel={t('journey.preferences')}
          onPress={() => router.push('/settings')}>
          <Icon name="settings" size={22} color={colors.ink} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ flexGrow: 1, padding: 16, paddingBottom: insets.bottom + 32 }}>
        {active.failed && retry(t('inbox.currentError'), active.reload)}
        {active.updates.length > 0 && (
          <>
            <Text accessibilityRole="header" style={[styles.section, dir.text]}>{t('orders.titleActive')}</Text>
            {active.updates.map(({ order, reply }) => {
              const point = order.status === 'out_for_delivery' ? meetingPointKey(order.addressSnapshot) : null;
              return (
                <Pressable key={order.id} style={[styles.current, dir.row]} accessibilityRole="button"
                  onPress={() => { tap(); router.push(`/order/${order.id}`); }}>
                  <Icon name={reply ? 'bell' : 'deliveryRoute'} size={26} color={colors.onInk} appearance="symbol" />
                  <View style={{ flex: 1 }}>
                    <Text accessibilityLiveRegion="polite" style={[styles.headline, dir.text]}>
                      {trackingCopy(t, order.verticalId, order.restaurantId)(reply
                        ? reply.kind === 'driver' ? 'inbox.driverReply' : 'inbox.kitchenReply'
                        : `status.${order.status}`)}
                    </Text>
                    <Text style={[styles.detail, dir.text]}>{order.restaurantName} · {order.shortCode}</Text>
                    {point && <Text style={[styles.detail, dir.text]}>{t(point)}</Text>}
                    {reply?.deadline && <Text style={[styles.detail, dir.text]}>
                      {t('contact.deadline', { time: cairoTime(reply.deadline, locale) })}
                    </Text>}
                  </View>
                  <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={18} color={colors.onInk} />
                </Pressable>
              );
            })}
          </>
        )}
        {items.length > 0 && <Text accessibilityRole="header" style={[styles.section, dir.text]}>{t('inbox.history')}</Text>}
        {failure === 'load' && retry(t('inbox.loadError'), () => void load())}
        {failure === 'read' && <Text accessibilityRole="alert" style={[styles.body, dir.text]}>{t('inbox.readError')}</Text>}
        {(loading || active.loading) && <ActivityIndicator style={styles.more} color={colors.accent} />}
        {!loading && !active.loading && !failure && !active.failed && !items.length && !active.updates.length && (
          <EmptyState icon="bell" title={t('inbox.empty')} body={t('inbox.emptyDesc')} />
        )}
        {items.map((m) => {
          const copy = inboxCopyKeys(m);
          const title = m.event === 'campaign' && m.customTitle ? m.customTitle
            : copy.detailKey ? `${t(copy.titleKey)} · ${t(copy.detailKey)}` : t(copy.titleKey);
          const tappable = isInboxRowTappable(m);
          const unread = isUnread(m);
          return (
            <Pressable
              key={m.id}
              onPress={() => onPressRow(m)}
              // A row that navigates nowhere must not LOOK tappable — the spec's
              // "expired order actions degrade safely". It still marks read.
              style={[styles.row, unread && styles.rowUnread]}
              accessibilityRole={tappable ? 'button' : 'text'}
              accessibilityLabel={[title, copy.literalBody, unread && t('inbox.unread')].filter(Boolean).join(', ')}>
              <View style={[styles.rowTop, dir.row]}>
                <Icon name={eventIcons[m.event] ?? categoryIcons[copy.titleKey] ?? 'bell'} size={21} color={colors.ink2} />
                {unread ? <View style={styles.dot} /> : null}
                <Text style={[styles.label, dir.text]}>{title}</Text>
                <Text style={[styles.when, dir.text]}>{formatInboxAge(m.queuedAt, locale)}</Text>
              </View>
              {copy.literalBody ? (
                <Text style={[styles.body, dir.text]} numberOfLines={3}>
                  {copy.literalBody}
                </Text>
              ) : null}
            </Pressable>
          );
        })}

        {failure === 'more' ? retry(t('inbox.loadError'), loadMore) : !exhausted && !loading && items.length > 0 && failure !== 'load' ? (
          <Pressable
            style={styles.more}
            onPress={loadMore}
            disabled={loadingMore}
            accessibilityRole="button">
            {loadingMore ? (
              <ActivityIndicator color={colors.ink3} />
            ) : (
              <IconLabel icon="chevronDown" style={styles.moreText}>{t('inbox.loadMore')}</IconLabel>
            )}
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  header: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.surface,
  },
  title: { flex: 1, fontSize: font.sizes['3xl'], fontWeight: font.weights.bold, color: colors.ink },
  settings: { height: 44, width: 44, alignItems: 'center', justifyContent: 'center' },
  section: { color: colors.ink2, fontSize: font.sizes.md, fontWeight: font.weights.bold, marginBottom: 10, marginTop: 6 },
  current: { backgroundColor: colors.ink, borderRadius: radius.lg, padding: 16, gap: 12, alignItems: 'center', marginBottom: 12 },
  headline: { color: colors.onInk, fontSize: font.sizes.xl, fontWeight: font.weights.bold },
  detail: { color: colors.onInkMuted, marginTop: 4, fontSize: font.sizes.md },
  row: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 14,
    marginBottom: 10,
  },
  // Unread is carried by BOTH a dot and a tint, not colour alone — colour-only
  // state is invisible to a colourblind reader.
  rowUnread: { backgroundColor: colors.accentSoft },
  rowTop: { alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  label: { flex: 1, fontSize: font.sizes.lg, fontWeight: font.weights.semibold, color: colors.ink },
  when: { fontSize: font.sizes.md, color: colors.ink3 },
  body: { marginTop: 6, fontSize: font.sizes.md, color: colors.ink2, lineHeight: 19 },
  more: { paddingVertical: 14, alignItems: 'center' },
  moreText: { color: colors.ink3, fontSize: font.sizes.lg },
}));
