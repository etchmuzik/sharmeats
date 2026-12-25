import { useEffect, useLayoutEffect, useRef } from 'react';
import { track } from '../lib/analytics';
import { ActivityIndicator, AppState, Pressable, Text, View } from 'react-native';
import { useEvent } from 'expo';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { reelLanguage, serviceActions, type ReelService } from '../lib/homeServices';
import { useSession } from '../store/session';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { Icon } from './Icon';

const clips = {
  food: { en: require('../../assets/services/food-en.mp4'), ar: require('../../assets/services/food-ar.mp4') },
  grocery: { en: require('../../assets/services/grocery-en.mp4'), ar: require('../../assets/services/grocery-ar.mp4') },
  meals: { en: require('../../assets/services/meals-en.mp4'), ar: require('../../assets/services/meals-ar.mp4') },
  chef: { en: require('../../assets/services/chef-en.mp4'), ar: require('../../assets/services/chef-ar.mp4') },
};

export function PlayGlyph({ paused = true }: { paused?: boolean }) {
  const styles = useStyles();
  return paused ? <View style={styles.triangle} /> : <View style={styles.bars} />;
}

interface Props {
  service: ReelService;
  label: string;
  onOpen: () => void;
  onClose: () => void;
}

// Only mounted after a deliberate play tap. The title and action stay
// available even if a platform cannot decode the clip.
export function ServiceReel({ service, label, onOpen, onClose }: Props) {
  const styles = useStyles();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const dir = useDirection();
  const t = useT();
  const language = useSession(s => reelLanguage(s.locale));
  const player = useVideoPlayer(clips[service][language], video => {
    video.muted = true;
    video.loop = true;
    video.audioMixingMode = 'mixWithOthers';
  });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { muted } = useEvent(player, 'mutedChange', { muted: player.muted });
  const { status } = useEvent(player, 'statusChange', { status: player.status });

  const recorded = useRef(false);
  useEffect(() => {
    if (isPlaying && !recorded.current) {
      recorded.current = true;
      track('service_reel_played', { service, entry_point: 'shelf' });
    }
  }, [isPlaying, service]);

  // Pause before the view detaches and useVideoPlayer releases the native player.
  useLayoutEffect(() => () => player.pause(), [player]);
  useEffect(() => {
    player.play();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') player.pause();
    });
    return () => subscription.remove();
  }, [player]);

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 4, paddingBottom: insets.bottom + 10 }]}
      accessibilityViewIsModal onAccessibilityEscape={onClose}>
      <View style={[styles.header, dir.row]}>
        <Pressable testID="service-reel-close" style={styles.control} onPress={onClose}
          accessibilityRole="button" accessibilityLabel={t('services.close')}>
          <Icon name="close" color={colors.white} size={24} />
        </Pressable>
        <Text accessibilityRole="header" style={[styles.title, dir.text]}>{label}</Text>
        <Pressable testID="service-reel-pause" style={styles.control} onPress={() => isPlaying ? player.pause() : player.play()}
          accessibilityRole="button" accessibilityLabel={t(isPlaying ? 'services.pause' : 'services.play')}>
          <PlayGlyph paused={!isPlaying} />
        </Pressable>
        <Pressable testID="service-reel-mute" style={styles.control} onPress={() => { player.muted = !player.muted; }}
          accessibilityRole="button" accessibilityLabel={t(muted ? 'services.unmute' : 'services.mute')}>
          <Icon name={muted ? 'mute' : 'sound'} color={colors.white} size={23} />
        </Pressable>
      </View>
      <View style={styles.stage}>
        {status === 'error' ? (
          <Text accessibilityRole="alert" style={styles.error}>{t('services.unavailable')}</Text>
        ) : (
          <>
            <VideoView style={styles.video} player={player} nativeControls={false} contentFit="contain" playsInline />
            {status === 'loading' && <ActivityIndicator style={styles.loading} color={colors.white} />}
          </>
        )}
      </View>
      <Pressable testID="service-reel-open" accessibilityRole="button" onPress={onOpen}
        style={({ pressed }) => [styles.action, dir.row, pressed && { opacity: 0.82 }]}>
        <Text style={styles.actionText}>{t(serviceActions[service])}</Text>
        <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} color="#1D3327" size={20} />
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles(colors => ({
  screen: { flex: 1, backgroundColor: '#0D1E16' },
  header: { alignItems: 'center', paddingHorizontal: 10, gap: 6, paddingBottom: 6 },
  title: { flex: 1, color: colors.white, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
  control: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.inkDeep, alignItems: 'center', justifyContent: 'center' },
  triangle: { marginLeft: 2, borderLeftWidth: 11, borderLeftColor: colors.white,
    borderTopWidth: 7, borderBottomWidth: 7, borderTopColor: 'transparent', borderBottomColor: 'transparent' },
  bars: { width: 14, height: 16, borderLeftWidth: 5, borderRightWidth: 5, borderColor: colors.white },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  video: { width: '100%', height: '100%' },
  loading: { position: 'absolute' },
  error: { fontSize: font.sizes.lg, color: colors.white },
  action: { gap: 10, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', width: '90%', maxWidth: 450,
    marginTop: 10, backgroundColor: '#FFC64E', borderRadius: radius.pill, minHeight: 52, paddingVertical: 10, paddingHorizontal: 20 },
  actionText: { fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: '#1D3327', textAlign: 'center', flexShrink: 1 },
}));
