import { ChristmasBadge } from '../../src/components/ChristmasBadge';
import { useChristmas } from '../../src/lib/useChristmas';
import { useTabsClearance, useTabsScroll } from '../../src/navigation/TabsScroll';
import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { RewardCodes, useWalletOwner } from '../../src/components/RewardCodes';
import { useOrderAlert } from '../../src/components/OrderAlert';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconLabel } from '../../src/components/IconLabel';
import { Icon, type IconName } from '../../src/components/Icon';
import { font, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../src/themeProvider';
import { useT } from '../../src/i18n';
import { useDirection } from '../../src/lib/direction';
import { tap, success } from '../../src/haptics';
import { db } from '../../src/data';
import { formatEgp } from '../../src/lib/format';
import { starterFloorPct } from '../../src/lib/rewards';
import type { RewardsHistoryEntry, RewardsStatus } from '../../src/data/types';
import { useSession } from '../../src/store/session';

type ViewState =
  | { kind: 'loading' }
  | { kind: 'loaded'; status: RewardsStatus; history: RewardsHistoryEntry[]; creditEgp: number }
  | { kind: 'error' };

// Rolling-12mo point thresholds for tier progression, mirrored from
// platform_settings (migration 042): loyalty_customer_silver_threshold=500,
// loyalty_customer_gold_threshold=2000.
const TIER_NEXT: Record<RewardsStatus['tier'], { next: RewardsStatus['tier'] | null; threshold: number }> = {
  bronze: { next: 'silver', threshold: 500 },
  silver: { next: 'gold', threshold: 2000 },
  gold: { next: null, threshold: 0 },
};

// RewardsHistoryEntry.reason is a typed union, not display text — map each
// enum value to its i18n key.
const REASON_KEY: Record<RewardsHistoryEntry['reason'], string> = {
  order_earn: 'rewards.reasonEarn',
  redeem: 'rewards.reasonRedeem',
  clawback: 'rewards.reasonClawback',
  tier_bonus: 'rewards.reasonBonus',
};

const REDEEM_POINTS = 100;

export default function RewardsTab() {
  const colors = useThemeColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const onTabsScroll = useTabsScroll();
  const clearance = useTabsClearance();
  const t = useT();
  const christmas = useChristmas();
  const dir = useDirection();
  const locale = useSession((s) => s.locale);
  const showAlert = useOrderAlert();
  const owner = useWalletOwner();
  const [read, setRead] = useState<{ owner: typeof owner; value: ViewState } | null>(null);
  const state: ViewState = read?.owner === owner ? read.value : { kind: 'loading' };
  const [redeeming, setRedeeming] = useState(false);
  const pending = useRef(false);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const token = ++generation.current;
    setRead(null);
    try {
      const [status, history, creditEgp] = await Promise.all([
        db.rewards.getStatus(), db.rewards.listHistory(20), db.rewards.getCreditBalanceEgp(),
      ]);
      if (token === generation.current && owner.current()) {
        setRead({ owner, value: { kind: 'loaded', status, history, creditEgp } });
      }
    } catch {
      if (token === generation.current && owner.current()) setRead({ owner, value: { kind: 'error' } });
    }
  }, [owner]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { generation.current++; };
  }, [load]));

  const redeem = async (kind: 'points' | 'credit', amount: number) => {
    if (state.kind !== 'loaded' || pending.current || amount <= 0 || !owner.current()) return;
    const token = generation.current;
    const active = () => token === generation.current && owner.current();
    const credit = kind === 'credit';
    pending.current = true;
    tap();
    setRedeeming(true);
    try {
      const code = await (credit ? db.rewards.redeemCredit(amount) : db.rewards.redeem(amount));
      if (!active()) return;
      success();
      // Also offer Copy on the receipt, including servers predating the list RPC.
      showAlert(t(credit ? 'wallet.title' : 'rewards.title'),
        t(credit ? 'wallet.redeemSuccess' : 'rewards.redeemSuccess', { code }), [
          { text: t('common.back'), style: 'cancel' },
          { text: t('wallet.copy'), onPress: () => {
            if (owner.current()) void Clipboard.setStringAsync(code)
              .then(written => { if (owner.current()) showAlert(t(written ? 'wallet.copied' : 'common.error')); })
              .catch(() => { if (owner.current()) showAlert(t('common.error')); });
          } },
        ]);
    } catch {
      if (active()) showAlert(t(credit ? 'wallet.title' : 'rewards.title'), t('wallet.redeemError'));
    } finally {
      // A timeout can conceal a successful redemption. Re-read before retrying.
      if (active()) await load();
      pending.current = false;
      setRedeeming(false);
    }
  };

  if (state.kind === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  if (state.kind === 'error') {
    return (
      <View style={[styles.center, { padding: 24 }]}>
        <Text style={{ color: colors.ink2, fontSize: font.sizes.lg }}>{t('rewards.title')}</Text>
        <Pressable
          onPress={() => void load()}
          style={{ marginTop: 12 }}
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}>
          <IconLabel icon="refresh" style={{ color: colors.accent, fontWeight: font.weights.bold }}>{t('common.retry')}</IconLabel>
        </Pressable>
      </View>
    );
  }

  const { status, history, creditEgp } = state;
  const nextInfo = TIER_NEXT[status.tier];
  const pointsToNext = nextInfo.next ? Math.max(0, nextInfo.threshold - status.pointsRolling12mo) : 0;
  const canRedeem = status.pointsBalance >= REDEEM_POINTS;
  const hasCredit = creditEgp > 0;
  // [App v2] Tier progress fill: current rolling-12mo points as a % of the next
  // threshold, clamped 0–100. Guarded division (threshold > 0 whenever next).
  const tierPct = nextInfo.next
    ? Math.min(100, Math.max(0, Math.round((status.pointsRolling12mo / nextInfo.threshold) * 100)))
    : 100;
  // Visual-only: never render an empty bar for new users. The TRUE value
  // (tierPct) is still what the accessibility value and labels report below.
  const displayTierPct = starterFloorPct(tierPct);

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <ScrollView
        style={{ marginTop: insets.top }}
        onScroll={onTabsScroll} scrollEventThrottle={32}
        contentContainerStyle={{
          paddingTop: 14,
          paddingBottom: Math.max(120 + insets.bottom, clearance),
          paddingHorizontal: 20,
        }}>
        <Text style={[styles.title, dir.text]}>{t('rewards.title')}</Text>

        <View style={styles.walletCard}>
          <View style={[styles.balanceHead, dir.row]}>
            <View style={styles.walletCircle}>
              <Icon name="creditBalance" size={38} appearance="artwork" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.walletBalance}>{t('wallet.balance', { amount: formatEgp(creditEgp, locale) })}</Text>
              <Text style={[styles.walletSub, dir.text]}>{t('wallet.subtitle')}</Text>
            </View>
          </View>
          {hasCredit ? (
            <Pressable
              disabled={redeeming}
              onPress={() =>
                showAlert(
                  t('wallet.title'),
                  t('wallet.redeemConfirm', { amount: formatEgp(creditEgp, locale) }),
                  [
                    { text: t('common.cancel'), style: 'cancel' },
                    { text: t('wallet.redeemButton'), onPress: () => void redeem('credit', creditEgp) },
                  ],
                )
              }
              accessibilityRole="button"
              accessibilityLabel={t('wallet.redeemButton')}
              style={styles.walletBtn}>
              {redeeming ? (
                <ActivityIndicator color={colors.onAccent} />
              ) : (
                <IconLabel icon="creditBalance" style={styles.walletBtnText}>{t('wallet.redeemButton')}</IconLabel>
              )}
            </Pressable>
          ) : (
            <Text style={[styles.walletEmpty, dir.text]}>{t('wallet.empty')}</Text>
          )}
        </View>

        <RewardCodes />

        <View style={styles.balanceCard}>
          <View style={[styles.balanceHead, dir.row]}>
            {christmas ? <ChristmasBadge name="gift" /> : (
              <View style={styles.giftCircle}>
                <Icon name="gift" size={42} appearance="artwork" />
              </View>
            )}
            <View style={{ flex: 1 }}>
              {christmas && (
                <Text style={[dir.text, { fontSize: 14, fontWeight: '600', color: colors.green, marginBottom: 3 }]}>
                  {t('christmas.greeting')}
                </Text>
              )}
              <Text style={[styles.balancePoints, dir.text]}>{t('rewards.pointsBalance', { points: status.pointsBalance })}</Text>
              <Text style={[styles.tierLabel, dir.text]}>
                {t('rewards.tier', { tier: t(`rewards.tier${capitalize(status.tier)}`) })}
              </Text>
            </View>
          </View>
          {nextInfo.next ? (
            <View style={styles.tierProgress}>
              <View style={[styles.tierRow, dir.row]}>
                <Text style={[styles.tierRowStart, dir.text]} numberOfLines={1}>
                  {status.pointsRolling12mo === 0
                    ? t('rewards.starterHint')
                    : `${t('rewards.tier', { tier: t(`rewards.tier${capitalize(status.tier)}`) })} · ${status.pointsRolling12mo}`}
                </Text>
                <Text style={[styles.tierRowEnd, dir.text]}>
                  {t(`rewards.tier${capitalize(nextInfo.next)}`)} · {nextInfo.threshold}
                </Text>
              </View>
              <View
                style={[styles.tierBar, { alignItems: dir.alignStart }]}
                accessibilityRole="progressbar"
                accessibilityLabel={t('rewards.progressToNext', {
                  points: pointsToNext,
                  tier: t(`rewards.tier${capitalize(nextInfo.next)}`),
                })}
                accessibilityValue={{ min: 0, max: 100, now: tierPct }}>
                <View style={[styles.tierFill, { width: `${displayTierPct}%` }]} />
              </View>
            </View>
          ) : (
            <Text style={[styles.progressText, dir.text]}>
              {t(`rewards.tier${capitalize(status.tier)}`)}
            </Text>
          )}
        </View>

        <View style={styles.perksCard}>
          <PerkRow icon="scooter" text={t('rewards.perksFreeDelivery')} dir={dir} />
          <PerkRow icon="star" text={t('rewards.perksMultiplier', { mult: tierMultiplier(status.tier) })} dir={dir} />
          <PerkRow icon="chat" text={t('rewards.perksPriority')} dir={dir} last />
        </View>

        <Pressable
          disabled={redeeming || !canRedeem}
          onPress={() => showAlert(t('rewards.title'), t('rewards.redeemConfirm', { points: REDEEM_POINTS }), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('rewards.redeemButton'), onPress: () => void redeem('points', REDEEM_POINTS) },
          ])}
          accessibilityRole="button"
          accessibilityLabel={t('rewards.redeemButton')}
          style={[styles.redeemBtn, { backgroundColor: canRedeem ? colors.accent : colors.line }]}>
          {redeeming ? (
            <ActivityIndicator color={colors.onAccent} />
          ) : (
            <IconLabel icon="gift" style={styles.redeemBtnText}>{t('rewards.redeemButton')}</IconLabel>
          )}
        </Pressable>

        <Text style={[styles.historyTitle, dir.text]}>{t('rewards.historyTitle')}</Text>
        {history.length === 0 ? (
          <Text style={[styles.historyEmpty, dir.text]}>{t('rewards.historyEmpty')}</Text>
        ) : (
          <View style={styles.historyCard}>
            {history.map((h, i) => (
              <View
                key={h.id}
                style={[
                  styles.historyRow,
                  dir.row,
                  i < history.length - 1 && { borderBottomWidth: 1, borderBottomColor: colors.line },
                ]}>
                <Text style={[styles.historyReason, dir.text]}>{t(REASON_KEY[h.reason])}</Text>
                <Text style={[styles.historyDelta, { color: h.deltaPoints >= 0 ? colors.green : colors.ink3 }]}>
                  {h.deltaPoints >= 0 ? '+' : ''}
                  {h.deltaPoints}
                </Text>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function PerkRow({ icon, text, dir, last }: { icon: IconName; text: string; dir: ReturnType<typeof useDirection>; last?: boolean }) {
  const colors = useThemeColors();
  const styles = useStyles();
  return (
    <View style={[styles.perkRow, dir.row, !last && { borderBottomWidth: 1, borderBottomColor: colors.line }]}>
      <Icon name={icon} size={28} appearance="artwork" />
      <Text style={[styles.perkText, dir.text]}>{text}</Text>
    </View>
  );
}

// Mirrors platform_settings seed values from supabase/migrations/042_loyalty_ledger.sql
// (loyalty_tier_multiplier_silver=125, loyalty_tier_multiplier_gold=150, stored as
// hundredths) — update both places together if the DB config ever changes.
function tierMultiplier(tier: RewardsStatus['tier']): number {
  if (tier === 'gold') return 1.5;
  if (tier === 'silver') return 1.25;
  return 1;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const useStyles = makeStyles((colors) => ({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: font.sizes['7xl'], fontWeight: font.weights.extrabold, color: colors.ink, letterSpacing: -0.4 },
  balanceCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: 18,
    marginTop: 16,
    borderWidth: 1,
    borderColor: colors.line,
    ...shadow.soft,
  },
  balanceHead: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  giftCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.seaSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  walletCard: {
    // [App v2] Dark wallet card (#131313) — the design's ".wcard". White-overlay
    // circle / button / subtitle (rgba(255,255,255,…)) all read on this surface.
    backgroundColor: colors.inkDeep,
    borderRadius: radius.xxxl,
    padding: 22,
    marginTop: 16,
    ...shadow.card,
  },
  walletCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  walletBalance: { fontSize: font.sizes['10xl'], fontWeight: font.weights.extrabold, color: colors.onAccent, letterSpacing: -0.5 },
  walletSub: { fontSize: font.sizes.sm, color: 'rgba(255,255,255,0.9)', marginTop: 2 },
  walletEmpty: { fontSize: font.sizes.sm, color: 'rgba(255,255,255,0.9)', marginTop: 12 },
  walletBtn: {
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderRadius: radius.lg,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 14,
  },
  walletBtnText: { color: colors.onAccent, fontWeight: font.weights.bold, fontSize: font.sizes.lg },
  balancePoints: { fontSize: font.sizes['8xl'], fontWeight: font.weights.extrabold, color: colors.accent },
  tierLabel: { fontSize: font.sizes.lg, color: colors.ink2, marginTop: 2, fontWeight: font.weights.semibold },
  progressText: { fontSize: font.sizes.base, color: colors.ink3, marginTop: 12 },
  // [App v2] tier progress bar
  tierProgress: { marginTop: 12 },
  tierRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  tierRowStart: { flexShrink: 1, fontSize: font.sizes.md, fontWeight: font.weights.extrabold, color: colors.ink },
  tierRowEnd: { fontSize: font.sizes.md, fontWeight: font.weights.extrabold, color: colors.ink3 },
  tierBar: { height: 8, borderRadius: 4, backgroundColor: colors.bgSoft, overflow: 'hidden', marginTop: 12 },
  tierFill: { height: '100%', borderRadius: 4, backgroundColor: colors.accent },
  perksCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    marginTop: 14,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
    ...shadow.soft,
  },
  perkRow: { alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  perkText: { flex: 1, fontSize: font.sizes.lg, color: colors.ink },
  redeemBtn: { borderRadius: radius.lg, paddingVertical: 15, alignItems: 'center', marginTop: 18, ...shadow.card },
  redeemBtnText: { color: colors.onAccent, fontWeight: font.weights.bold, fontSize: font.sizes.xl },
  historyTitle: {
    fontSize: font.sizes['5xl'],
    fontWeight: font.weights.bold,
    color: colors.ink,
    marginTop: 28,
    marginBottom: 8,
  },
  historyEmpty: { color: colors.ink3, fontSize: font.sizes.lg },
  historyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
    ...shadow.soft,
  },
  historyRow: { justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12 },
  historyReason: { color: colors.ink2, fontSize: font.sizes.lg },
  historyDelta: { fontWeight: font.weights.bold, fontSize: font.sizes.lg },
}));
