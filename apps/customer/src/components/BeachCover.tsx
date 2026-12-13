import { ImageBackground, Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useT } from '../i18n';
import { useCoastalType } from '../lib/useCoastalType';
import { useDirection } from '../lib/direction';
import { Icon } from './Icon';

export function BeachCover() {
  const t = useT();
  const router = useRouter();
  const dir = useDirection();
  const face = useCoastalType();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t('coast.collectionLabel')}
      onPress={() => router.push('/after-the-beach')} style={styles.cover}>
      <ImageBackground source={require('../../assets/coastal/beach.webp')} imageStyle={{ width: '100%', height: '100%' }} resizeMode="cover" style={styles.frame}>
        <LinearGradient pointerEvents="none" colors={['rgba(14,35,25,.80)', 'rgba(14,35,25,.32)', 'transparent']}
          locations={[0, 0.57, 1]} start={{ x: dir.isRtl ? 1 : 0, y: 0.5 }} end={{ x: dir.isRtl ? 0 : 1, y: 0.5 }}
          style={StyleSheet.absoluteFill} />
        <View style={{ alignItems: dir.alignStart }}>
          <Text style={[styles.title, dir.text, { fontFamily: face.regular }]}>{t('coast.titleStart')}</Text>
          <Text style={[styles.title, dir.text, { fontFamily: face.italic }]}>{t('coast.titleEnd')}</Text>
        </View>
        <View style={[styles.action, dir.row, {alignSelf: dir.alignStart}]}>
          <Text style={styles.actionLabel}>{t('coast.pickLunch')}</Text>
          <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={16} color="#213d2b" />
        </View>
      </ImageBackground>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  cover: { marginHorizontal: 16, marginTop: 18, overflow: 'hidden', borderRadius: 16, backgroundColor: '#233e31' },
  frame: { minHeight: 148, justifyContent: 'space-between', padding: 14, gap: 8 },
  title: { color: '#fff9e9', fontSize: 32, lineHeight: 35, includeFontPadding: false },
  action: { alignItems: 'center', paddingHorizontal: 14, paddingVertical: 8, minHeight: 42, gap: 8, borderRadius: 22, backgroundColor: '#f8f5ea' },
  actionLabel: { color: '#213d2b', fontWeight: '700', fontSize: 14 },
});
