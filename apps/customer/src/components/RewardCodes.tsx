import { useCallback, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { db } from '../data';
import { useSession } from '../store/session';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { formatEgp } from '../lib/format';
import { rewardLabel, type RewardCode } from '../lib/rewardCodes';
import { makeStyles } from '../themeProvider';
import { radius, font } from '../theme';
import { IconLabel } from './IconLabel';

/** Scope transient UI to the active local session. Only the server determines ownership. */
export function useWalletOwner() {
  const signedIn = useSession(s => s.isSignedIn);
  const phone = useSession(s => s.phone);
  const id = useSession(s => s.favoriteItemsOwner?.id);
  return useMemo(() => ({
    current: () => {
      const session = useSession.getState();
      return session.isSignedIn === signedIn && session.phone === phone && session.favoriteItemsOwner?.id === id;
    },
  }), [signedIn, phone, id]);
}

type Props = {
  onApply?: (code: string) => void;
  disabled?: boolean;
};

export function RewardCodes({ onApply, disabled }: Props) {
  const t = useT();
  const dir = useDirection();
  const styles = useStyles();
  const locale = useSession(s => s.locale);
  const owner = useWalletOwner();
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<{ owner: typeof owner; codes: RewardCode[]; failed?: boolean } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  useFocusEffect(useCallback(() => {
    let active = true;
    setData(null);
    setCopied(null);
    setCopyError(false);
    db.rewards.listCodes().then(codes => {
      if (active && owner.current()) setData({ owner, codes: codes ?? [] });
    }).catch(() => {
      if (active && owner.current()) setData({ owner, codes: [], failed: true });
    });
    return () => { active = false; };
  }, [owner, revision]));

  async function copy(code: string) {
    if (!owner.current()) return;
    setCopied(null);
    try {
      const written = await Clipboard.setStringAsync(code);
      if (owner.current()) {
        setCopyError(!written);
        if (written) setCopied(code);
      }
    } catch {
      if (owner.current()) setCopyError(true);
    }
  }

  if (!data || data.owner !== owner || (!data.codes.length && (!data.failed || onApply))) return null;
  return (
    <View style={styles.wrap}>
      <Text accessibilityRole="header" style={[styles.title, dir.text]}>{t('wallet.issued')}</Text>
      {data.failed && <Pressable accessibilityRole="button" onPress={() => setRevision(n => n + 1)} style={styles.btn}>
        <IconLabel icon="refresh" style={styles.label}>{t('common.retry')}</IconLabel>
      </Pressable>}
      {data.codes.map(({ code, valueEgp }) => {
        const value = formatEgp(valueEgp, locale);
        const label = onApply ? t('wallet.apply', { value }) : t(copied === code ? 'wallet.copied' : 'wallet.copy');
        return (
          <View key={code} style={[styles.row, dir.row]}>
            <View style={styles.info}>
              <Text style={[styles.title, dir.text]}>{value}</Text>
              <Text selectable={!onApply} style={[styles.code, dir.text]}>{onApply ? rewardLabel(code) : code}</Text>
            </View>
            <Pressable accessibilityRole="button" disabled={disabled} accessibilityLabel={label + ' · ' + rewardLabel(code)}
              onPress={() => { if (owner.current()) onApply ? onApply(code) : void copy(code); }}
              style={[styles.btn, disabled && { opacity: 0.5 }]}>
              <IconLabel icon={onApply || copied === code ? 'check' : 'copy'} style={styles.label}>{label}</IconLabel>
            </Pressable>
          </View>
        );
      })}
      {copyError && <Text accessibilityRole="alert" style={[styles.code, dir.text]}>{t('common.error')}</Text>}
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  wrap: { marginTop: 14, gap: 8 },
  title: { color: colors.ink, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  row: { alignItems: 'center', gap: 10, backgroundColor: colors.bgSoft, borderRadius: radius.lg, padding: 12, flexWrap: 'wrap' },
  info: { flex: 1, minWidth: 116, gap: 4 },
  code: { color: colors.ink2, fontSize: font.sizes.sm },
  btn: { backgroundColor: colors.surface, minHeight: 44, borderRadius: radius.md, padding: 10, justifyContent: 'center', maxWidth: '100%' },
  label: { color: colors.sea, fontWeight: font.weights.bold, fontSize: font.sizes.md },
}));
