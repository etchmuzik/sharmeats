import { IconLabel } from './IconLabel';
import { useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useMoodPick } from '../hooks/useMoodPick';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { formatEgp } from '../lib/format';
import type { Mood } from '../lib/moodPreference';
import { useSession } from '../store/session';
import { makeStyles, useThemeColors } from '../themeProvider';
import { Icon } from './Icon';

function DishPhoto({ uri, large }: { uri: string; large: boolean }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const styles = useStyles();
  const colors = useThemeColors();
  return (
    <View accessible={false} style={[large ? styles.stage : styles.thumb, styles.photoFrame]}>
      {status !== 'ready' && <Icon name="mealReady" appearance="artwork" size={large ? 86 : 24} color={colors.ink2} />}
      {Boolean(uri) && status !== 'error' && (
        <Image accessible={false} source={{ uri }} resizeMode="cover" fadeDuration={0}
          onLoad={() => setStatus('ready')} onError={() => setStatus('error')}
          style={[StyleSheet.absoluteFill, styles.photo, status !== 'ready' && styles.pendingPhoto]} />
      )}
    </View>
  );
}

export function MoodPick({ mood, under100, preview = false }: { mood: Mood; under100: boolean; preview?: boolean }) {
  const { pick, retry } = useMoodPick(mood, under100);
  const styles = useStyles();
  const colors = useThemeColors();
  const dir = useDirection();
  const t = useT();
  const locale = useSession(s => s.locale);
  const router = useRouter();
  if (pick.status === 'loading') return <View style={styles.notice}><ActivityIndicator color={colors.sea} accessibilityLabel={t('common.loading')} /></View>;
  if (pick.status !== 'ready') return <View style={styles.notice}>
    <Text style={[styles.meta, dir.text]}>{t('common.error')}</Text>
    <Pressable accessibilityRole="button" onPress={retry} style={styles.link}><IconLabel icon="refresh" style={styles.linkText}>{t('common.retry')}</IconLabel></Pressable>
  </View>;
  if (!pick.item) return <Text accessibilityLiveRegion="polite" style={[styles.notice, styles.meta, dir.text]}>{t(under100 ? 'mood.emptyBudget' : 'mood.empty')}</Text>;
  const item = pick.item;
  const photo = <DishPhoto key={`${item.id}:${item.image}`} uri={item.image} large={preview} />;
  const details = <View style={[styles.dishInfo, dir.row]}>
    <Text style={[styles.item, dir.text]}>{item.name}</Text><Text style={styles.price}>{formatEgp(item.priceEgp, locale)}</Text>
  </View>;
  const message = pick.substitute ? <Text style={[styles.meta, dir.text]}>{t('mood.swap')}</Text> : null;
  if (preview) return <View testID="mood-preview-pick" accessibilityLiveRegion="polite" style={styles.preview}>{photo}{details}{message}</View>;
  return <Pressable testID="mood-shelf-dish" accessibilityRole="button" accessibilityLabel={[item.name, formatEgp(item.priceEgp, locale)].join(', ')}
    style={[styles.dish, dir.row]} onPress={() => router.push({ pathname: '/item/[id]', params: { id: item.id } })}>
    {photo}<View style={styles.rowContent}>{details}{message}</View><Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={17} color={colors.ink2} />
  </Pressable>;
}

export function MoodShelf() {
  const preference = useSession(s => s.moodPreference);
  const router = useRouter();
  const t = useT();
  const styles = useStyles();
  const dir = useDirection();
  return <View style={preference ? styles.shelf : styles.compact}>
    <View style={[styles.actionRow, dir.row]}>
      {preference && <Text accessibilityRole="header" style={[styles.heading, dir.text]}>{t('mood.' + preference.mood)}</Text>}
      <Pressable testID="mood-edit" accessibilityRole="button" style={styles.link}
        onPress={() => router.push({ pathname: '/onboarding', params: { edit: '1' } })}>
        <IconLabel icon={preference ? 'edit' : 'recommend'} style={styles.linkText}>{t(preference ? 'mood.change' : 'mood.choose')}</IconLabel>
      </Pressable>
    </View>
    {preference && <MoodPick mood={preference.mood} under100={preference.under100} />}
  </View>;
}

const useStyles = makeStyles(c => ({
  shelf: { marginHorizontal: 16, marginVertical: 8, borderRadius: 18, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, padding: 14 },
  compact: { marginHorizontal: 16 },
  actionRow: { justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  heading: { fontSize: 19, fontWeight: '600', color: c.ink },
  link: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 2 },
  linkText: { color: c.sea, fontWeight: '700', fontSize: 14, textDecorationLine: 'underline' },
  dish: { gap: 10, alignItems: 'center', paddingTop: 4 },
  rowContent: { flex: 1, gap: 6 },
  dishInfo: { alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 7 },
  item: { flexShrink: 1, color: c.ink, fontSize: 18, fontWeight: '600' },
  price: { color: c.ink, fontSize: 15, fontWeight: '600' },
  meta: { color: c.ink2, fontSize: 14, lineHeight: 20 },
  preview: { gap: 12 },
  stage: { width: '100%', height: 213, borderRadius: 18, backgroundColor: c.bgSoft },
  thumb: { width: 58, height: 58, borderRadius: 10, backgroundColor: c.bgSoft },
  photoFrame: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  photo: { width: '100%', height: '100%' },
  pendingPhoto: { opacity: 0 },
  notice: { paddingVertical: 10 },
}));
