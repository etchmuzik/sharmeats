import { ImageBackground, Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useT } from '../i18n';
import { useCoastalType } from '../lib/useCoastalType';
import { useDirection } from '../lib/direction';
import { useChristmas } from '../lib/useChristmas';
import { useSession } from '../store/session';
import { Icon } from './Icon';

export function BeachCover() {
  const t = useT();
  const router = useRouter();
  const dir = useDirection();
  const face = useCoastalType();
  const christmas = useChristmas();
  const locale = useSession(s => s.locale);
  const title = christmas && (locale === 'ru' || locale === 'ar') ? styles.systemTitle : christmas && styles.holidayTitle;
  const action = t(christmas ? 'christmas.explore' : 'coast.pickLunch');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={christmas ? [t('christmas.title'), action].join('. ') : t('coast.collectionLabel')}
      onPress={() => router.push('/after-the-beach')} style={styles.cover}>
      <ImageBackground
        source={christmas ? require('../../assets/coastal/christmas-by-the-sea.webp') : require('../../assets/coastal/beach.webp')}
        imageStyle={[styles.fullImage, christmas && dir.isRtl && styles.mirror]}
        resizeMode="cover" style={[styles.frame, christmas && styles.holidayFrame]}>
        <LinearGradient pointerEvents="none" colors={christmas ? ['rgba(6,29,20,.61)', 'rgba(6,29,20,.19)', 'transparent'] : ['rgba(14,35,25,.80)', 'rgba(14,35,25,.32)', 'transparent']}
          locations={[0, 0.57, 1]} start={{ x: dir.isRtl ? 1 : 0, y: 0.5 }} end={{ x: dir.isRtl ? 0 : 1, y: 0.5 }}
          style={StyleSheet.absoluteFill} />
        <View style={{ alignItems: dir.alignStart }}>
          <Text style={[styles.title, title, dir.text, { fontFamily: face.regular }]}>{t(christmas ? 'christmas.titleStart' : 'coast.titleStart')}</Text>
          <Text style={[styles.title, title, dir.text, { fontFamily: face.italic }]}>{t(christmas ? 'christmas.titleEnd' : 'coast.titleEnd')}</Text>
        </View>
        <View style={[styles.action, dir.row, {alignSelf: dir.alignStart}]}>
          <Text style={styles.actionLabel}>{action}</Text>
          <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={16} color="#213d2b" />
        </View>
      </ImageBackground>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  cover: { marginHorizontal: 16, marginTop: 10, overflow: 'hidden', borderRadius: 16, backgroundColor: '#233e31' },
  frame: { minHeight: 234, justifyContent: 'space-between', padding: 18, gap: 18 },
  holidayFrame: { minHeight: 174, padding: 17, gap: 12 },
  fullImage: { width: '100%', height: '100%' },
  mirror: { transform: [{ scaleX: -1 }] },
  holidayTitle: { fontSize: 38, lineHeight: 40 },
  systemTitle: { fontSize: 27, lineHeight: 37, fontWeight: '600' },
  title: { color: '#fff9e9', fontSize: 49, lineHeight: 53, includeFontPadding: false },
  action: { alignItems: 'center', paddingHorizontal: 14, paddingVertical: 8, minHeight: 42, gap: 8, borderRadius: 22, backgroundColor: '#f8f5ea' },
  actionLabel: { flexShrink: 1, color: '#213d2b', fontWeight: '700', fontSize: 14 },
});
