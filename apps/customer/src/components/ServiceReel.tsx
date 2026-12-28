import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { track } from '../lib/analytics';
import { ActivityIndicator, AppState, Platform, Pressable, Text, View } from 'react-native';
import { useEvent } from 'expo';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { reelLanguage, serviceActions, type HomeService } from '../lib/homeServices';
import { previewTabs, reelAt, reelDestination, type ReelChannel } from '../lib/serviceReels';
import { useSession } from '../store/session';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { Icon } from './Icon';

export function PlayGlyph({ paused = true }: { paused?: boolean }) {
  const styles = useStyles();
  return paused ? <View style={styles.triangle} /> : <View style={styles.bars} />;
}

interface Props {
  initial: ReelChannel;
  label: (service: HomeService) => string;
  onClose: () => void;
  // Only Home can open another service. A vertical's player stays on that page.
  services?: HomeService[];
  onOpen?: (service: HomeService) => void;
}

export function ServiceReel({ initial, services, label, onOpen, onClose }: Props) {
  const t = useT();
  const styles = useStyles();
  const dir = useDirection();
  const insets = useSafeAreaInsets();
  const defaultLanguage = useSession(s => reelLanguage(s.locale));
  const [language, setLanguage] = useState(defaultLanguage);
  const [channel, setChannel] = useState(initial);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(true);
  const recorded = useRef(new Set<string>());
  const { id, position, count, source } = reelAt(channel, index);
  const key = id + '-' + language;
  const destination = reelDestination(channel, services ?? []);
  const showTabs = services && previewTabs.some(tab => tab === channel);
  const title = (tab: ReelChannel) => tab === 'tour' ? t('services.tour') : label(tab);
  const otherLanguage = language === 'ar' ? 'en' : 'ar';
  const step = (offset: number) => setIndex(i => (i + offset + count) % count);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') setPaused(true);
    });
    return () => subscription.remove();
  }, []);

  function recordPlay() {
    if (recorded.current.has(key)) return;
    recorded.current.add(key);
    track('service_reel_played', {
      service: channel, entry_point: services ? 'shelf' : 'vertical', reel_language: language,
    });
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 4, paddingBottom: insets.bottom + 10 }]}
      accessibilityViewIsModal onAccessibilityEscape={onClose}>
      <Clip key={key} source={source()[language]} loop={count === 1}
        title={showTabs ? 'Sharm Eats' : title(channel)}
        muted={muted} paused={paused} onMute={() => setMuted(!muted)} onPause={setPaused}
        onClose={onClose} onPlay={recordPlay} onEnd={() => step(1)}
        language={otherLanguage} onLanguage={() => setLanguage(otherLanguage)} />
      {count > 1 && (
        <View style={[styles.pager, dir.row]}>
          <Pressable testID="service-reel-prev" style={styles.control} onPress={() => step(-1)}
            accessibilityRole="button" accessibilityLabel={t('services.previous')}>
            <Icon name={dir.isRtl ? 'chevronForward' : 'chevronBack'} color="#FFFFFF" size={21} />
          </Pressable>
          <Text accessibilityLiveRegion="polite" style={styles.caption}>
            {t('services.position', { current: position + 1, total: count })}
          </Text>
          <Pressable testID="service-reel-next" style={styles.control} onPress={() => step(1)}
            accessibilityRole="button" accessibilityLabel={t('services.next')}>
            <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} color="#FFFFFF" size={21} />
          </Pressable>
        </View>
      )}
      {showTabs && (
        <View style={[styles.tabs, dir.row]}>
          {previewTabs.map(tab => (
            <Pressable key={tab} testID={'service-reel-tab-' + tab} accessibilityRole="tab"
              accessibilityState={{ selected: channel === tab }}
              onPress={() => { if (tab !== channel) { setIndex(0); setChannel(tab); } }}
              style={[styles.tab, channel === tab && styles.selected]}>
              <Text style={[styles.tabLabel, channel === tab && styles.selectedLabel]}>{title(tab)}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {destination && onOpen ? (
        <Pressable testID="service-reel-open" accessibilityRole="button" onPress={() => onOpen(destination)}
          style={({ pressed }) => [styles.action, dir.row, pressed && { opacity: 0.82 }]}>
          <Text style={styles.actionText}>{t(serviceActions[destination])}</Text>
          <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} color="#1D3327" size={20} />
        </Pressable>
      ) : services && channel === 'pharmacy' ? (
        <Text style={styles.preview}>{t('services.previewOnly')}</Text>
      ) : null}
    </View>
  );
}

interface ClipProps {
  source: number;
  title: string;
  loop: boolean;
  muted: boolean;
  paused: boolean;
  language: 'en' | 'ar';
  onLanguage: () => void;
  onPause: (paused: boolean) => void;
  onMute: () => void;
  onPlay: () => void;
  onEnd: () => void;
  onClose: () => void;
}

// Keep one decoder mounted. Changing clip or language releases the previous
// player, while play and sound preferences belong to the enclosing modal.
function Clip({ source, title, loop, muted, paused, language, onLanguage,
  onPause, onMute, onPlay, onEnd, onClose }: ClipProps) {
  const styles = useStyles();
  const colors = useThemeColors();
  const dir = useDirection();
  const t = useT();
  const player = useVideoPlayer(source, video => {
    video.muted = muted;
    video.loop = loop;
    video.audioMixingMode = 'mixWithOthers';
  });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const canStart = Platform.OS !== 'web' || status === 'readyToPlay';

  useLayoutEffect(() => () => player.pause(), [player]);
  useEffect(() => { player.muted = muted; }, [player, muted]);
  useEffect(() => {
    if (paused) player.pause();
    // Expo's web player discards play()'s promise. A decode failure before
    // canplay would otherwise leave an unhandled rejection on the page.
    else if (canStart) player.play();
  }, [player, paused, canStart]);
  useEffect(() => {
    if (loop || paused) return;
    const listener = player.addListener('playToEnd', onEnd);
    return () => listener.remove();
  }, [player, loop, paused, onEnd]);
  useEffect(() => { if (isPlaying) onPlay(); }, [isPlaying, onPlay]);

  return (
    <>
      <View style={[styles.header, dir.row]}>
        <Pressable testID="service-reel-close" style={styles.control} onPress={onClose}
          accessibilityRole="button" accessibilityLabel={t('services.close')}>
          <Icon name="close" color={colors.white} size={24} />
        </Pressable>
        <Text accessibilityRole="header" style={[styles.title, dir.text]}>{title}</Text>
        <Pressable testID="service-reel-language" style={styles.language} onPress={onLanguage}
          accessibilityRole="button" accessibilityLabel={t('services.language', { language: language === 'en' ? 'English' : 'العربية' })}>
          <Text style={styles.tabLabel}>{language === 'en' ? 'EN' : 'عربي'}</Text>
        </Pressable>
        <Pressable testID="service-reel-pause" style={styles.control} disabled={status === 'error'}
          onPress={() => { if (!paused && !isPlaying) player.play(); else onPause(!paused); }}
          accessibilityRole="button" accessibilityLabel={t(isPlaying ? 'services.pause' : 'services.play')}>
          <PlayGlyph paused={!isPlaying} />
        </Pressable>
        <Pressable testID="service-reel-mute" style={styles.control} onPress={onMute}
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
    </>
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
  language: { minWidth: 48, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  pager: { alignSelf: 'center', alignItems: 'center', gap: 16, marginTop: 6 },
  caption: { fontSize: font.sizes.base, color: colors.white, fontWeight: font.weights.bold },
  tabs: { alignSelf: 'center', width: '96%', maxWidth: 480, gap: 4, marginTop: 8 },
  tab: { minHeight: 44, flex: 1, alignItems: 'center', justifyContent: 'center', padding: 4, borderRadius: radius.lg },
  tabLabel: { fontWeight: font.weights.bold, color: colors.white, fontSize: font.sizes.md, textAlign: 'center' },
  selected: { backgroundColor: '#C4DFAB' },
  selectedLabel: { color: '#1D3327' },
  preview: { marginTop: 12, marginHorizontal: 18, textAlign: 'center', color: colors.white, fontSize: font.sizes.md },
  stage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  video: { width: '100%', height: '100%' },
  loading: { position: 'absolute' },
  error: { fontSize: font.sizes.lg, color: colors.white },
  action: { gap: 10, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', width: '90%', maxWidth: 450,
    marginTop: 10, backgroundColor: '#FFC64E', borderRadius: radius.pill, minHeight: 52, paddingVertical: 10, paddingHorizontal: 20 },
  actionText: { fontSize: font.sizes.lg, fontWeight: font.weights.bold, color: '#1D3327', textAlign: 'center', flexShrink: 1 },
}));
