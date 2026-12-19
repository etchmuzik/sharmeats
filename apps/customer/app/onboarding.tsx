import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Image, Platform, Pressable, ScrollView, Switch, Text, useWindowDimensions, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CoastalWordmark } from '../src/components/CoastalWordmark';
import { Icon } from '../src/components/Icon';
import { IconLabel } from '../src/components/IconLabel';
import { MoodPick } from '../src/components/MoodShelf';
import { PrimaryButton } from '../src/components/PrimaryButton';
import { ALL_LOCALES, LOCALE_LABELS, useT } from '../src/i18n';
import { useDirection } from '../src/lib/direction';
import { syncLocaleToProfile } from '../src/lib/localeSync';
import { moods, type Mood } from '../src/lib/moodPreference';
import { onboardingHeroHeight, shouldStackOnboardingControls } from '../src/lib/onboardingLayout';
import { useCoastalType } from '../src/lib/useCoastalType';
import { useSession, type Locale } from '../src/store/session';
import { makeStyles, ThemedStatusBar, useThemeColors } from '../src/themeProvider';

const illustrations = {
  beach: require('../assets/coastal/seafood.png'),
  hungry: require('../assets/coastal/egyptian.png'),
  coffee: require('../assets/coastal/coffee.png'),
};

const headingProps = {
  accessible: true,
  accessibilityRole: 'header' as const,
  ...(Platform.OS === 'web' ? { tabIndex: -1 } : {}),
};

export default function Onboarding() {
  const router = useRouter();
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const session = useSession();
  const dir = useDirection();
  const colors = useThemeColors();
  const styles = useStyles();
  const face = useCoastalType();
  const insets = useSafeAreaInsets();
  const { height, width, fontScale } = useWindowDimensions();
  const stacked = shouldStackOnboardingControls(width - insets.left - insets.right, fontScale);
  const t = useT();
  const [mood, setMood] = useState<Mood | null>(null);
  const [under100, setUnder100] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const title = useRef<Text>(null);
  const scroll = useRef<ScrollView>(null);
  const editing = edit === '1' && session.isSignedIn;
  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
    const frame = requestAnimationFrame(() => {
      if (Platform.OS === 'web') {
        title.current?.focus();
        return;
      }
      const tag = findNodeHandle(title.current);
      if (tag != null) AccessibilityInfo.setAccessibilityFocus(tag);
    });
    return () => cancelAnimationFrame(frame);
  }, [mood]);

  const leave = () => {
    if (!session.isSignedIn) session.signIn('guest');
    if (editing && router.canGoBack()) router.back();
    else router.replace('/(tabs)/home');
  };
  const returningAccount = session.isSignedIn && session.phone !== 'guest';
  const browseMenus = () => {
    if (!session.isSignedIn) session.signIn('guest');
    router.replace('/(tabs)/browse');
  };
  const finish = () => {
    if (mood) session.setMoodPreference({ mood, under100 });
    leave();
  };
  const changeLanguage = (locale: Locale) => {
    session.setLocale(locale);
    void syncLocaleToProfile(locale);
    setPickerOpen(false);
  };
  const choose = (next: Mood) => {
    setUnder100(editing && session.moodPreference?.mood === next ? session.moodPreference.under100 : false);
    setPickerOpen(false);
    setMood(next);
  };
  const forward = dir.isRtl ? 'chevronBack' : 'chevronForward';
  const back = dir.isRtl ? 'chevronForward' : 'chevronBack';

  const signIn = !session.isSignedIn && (
    <Pressable accessibilityRole="button" style={styles.footerLink} testID="onboarding-signin"
      onPress={() => router.replace('/signin')}>
      <IconLabel icon="signIn" style={styles.link}>{t('onboarding.signInWithWhatsApp')}</IconLabel>
    </Pressable>
  );

  return (
    <ScrollView ref={scroll} style={styles.screen} keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.content, {
        paddingTop: insets.top + 10, paddingBottom: insets.bottom + 20,
        paddingLeft: insets.left + 16, paddingRight: insets.right + 16,
      }]}>
      <ThemedStatusBar />
      <View style={[styles.top, stacked ? { alignItems: dir.alignStart } : dir.row]}>
        <CoastalWordmark />
        <View style={[styles.tools, dir.row]}>
          <Pressable testID="onboarding-locale-picker" accessibilityRole="button" accessibilityLabel={LOCALE_LABELS[session.locale]}
            accessibilityState={{ expanded: pickerOpen }} onPress={() => setPickerOpen(open => !open)}
            style={({ pressed }) => [styles.tool, dir.row, (pressed || pickerOpen) && styles.toolSelected]}>
            <IconLabel icon="globe" style={styles.toolText}>{LOCALE_LABELS[session.locale]}</IconLabel>
          </Pressable>
          {editing && <Pressable accessibilityRole="button" onPress={leave} style={styles.tool}>
            <Text style={styles.toolText}>{t('common.cancel')}</Text>
          </Pressable>}
        </View>
      </View>
      {pickerOpen && (
        <View style={[styles.languages, dir.row]}>{ALL_LOCALES.map(locale => (
          <Pressable key={locale} accessibilityRole="radio" accessibilityLabel={LOCALE_LABELS[locale]}
            accessibilityState={{ checked: locale === session.locale }} onPress={() => changeLanguage(locale)}
            style={({ pressed }) => [styles.tool, (pressed || locale === session.locale) && styles.toolSelected]}>
            <IconLabel icon={locale === session.locale ? 'radioOn' : 'radioOff'} style={styles.toolText}>{LOCALE_LABELS[locale]}</IconLabel>
          </Pressable>
        ))}</View>
      )}
      {!mood ? (
        <>
          {!editing && (returningAccount
            ? <PrimaryButton testID="onboarding-skip" icon="home" label={t('tabs.home')} onPress={leave} />
            : <PrimaryButton testID="onboarding-browse" icon="search" label={t('onboarding.browseMenus')} onPress={browseMenus} />)}
          {signIn}
          <View style={[styles.cover, { minHeight: onboardingHeroHeight(height) }]}>
            <Image accessible={false} source={require('../assets/coastal/welcome.webp')} resizeMode="cover" style={styles.coverImage} />
            <LinearGradient pointerEvents="none" colors={['rgba(7,31,21,0.02)', 'rgba(7,31,21,0.20)', 'rgba(7,31,21,0.88)']}
              locations={[0, 0.45, 1]} style={styles.coverImage} />
            <View style={[styles.heroCaption, stacked && styles.highContrastCaption]}>
              <Text ref={title} {...headingProps} style={[styles.heroTitle, dir.text, { fontFamily: face.regular }]}>
                {t('mood.questionLead')}<Text style={{ fontFamily: face.italic }}>{t('mood.questionEnd')}</Text>
              </Text>
            </View>
          </View>
          <View style={styles.choices}>{moods.map((key, index) => (
            <Pressable key={key} testID={'onboarding-mood-' + key} accessibilityRole="button" accessibilityLabel={t('mood.' + key)}
              onPress={() => choose(key)} style={({ pressed }) => [styles.choice, dir.row, index > 0 && styles.separator, pressed && styles.pressed]}>
              <View style={styles.artTile}>
                <Image accessible={false} source={illustrations[key]} style={styles.choicePhoto} resizeMode="contain" />
              </View>
              <View style={styles.choiceBody}>
                <Text style={[styles.choiceTitle, dir.text]}>{t('mood.' + key)}</Text>
              </View>
              <Icon name={forward} size={19} color={colors.sea} />
            </Pressable>
          ))}</View>
        </>
      ) : (
        <View style={styles.preview}>
          <Pressable testID="onboarding-change-mood" accessibilityRole="button" onPress={() => setMood(null)}
            style={({ pressed }) => [styles.back, dir.row, { alignSelf: dir.alignStart }, pressed && styles.toolSelected]}>
            <IconLabel icon={back} style={styles.toolText}>{t('mood.change')}</IconLabel>
          </Pressable>
          <View style={styles.recommendation}>
            <View style={[styles.previewHeading, dir.row]}>
              <View style={styles.artTile}>
                <Image accessible={false} source={illustrations[mood]} style={styles.choicePhoto} resizeMode="contain" />
              </View>
              <Text ref={title} {...headingProps} style={[styles.display, dir.text, { fontFamily: face.regular }]}>{t('mood.' + mood)}</Text>
            </View>
            <View style={[styles.budget, stacked ? { alignItems: dir.alignStart } : dir.row]}>
              <Text accessible={false} importantForAccessibility="no" style={[styles.budgetText, dir.text]}>{t('mood.budget')}</Text>
              <Switch testID="onboarding-mood-budget" accessibilityLabel={t('mood.budget')} value={under100} onValueChange={setUnder100}
                trackColor={{ true: colors.sea, false: colors.line2 }} />
            </View>
            <MoodPick mood={mood} under100={under100} preview />
          </View>
          <PrimaryButton icon="home" testID="onboarding-get-started" label={t('mood.finish')} onPress={finish} />
          {!editing && !returningAccount && <PrimaryButton variant="ghost" icon="search" testID="onboarding-browse"
            label={t('onboarding.browseMenus')} onPress={browseMenus} />}
        </View>
      )}
      {editing && session.moodPreference && <Pressable accessibilityRole="button" style={styles.footerLink}
        testID="onboarding-standard" onPress={() => { session.setMoodPreference(null); leave(); }}><IconLabel icon="home" style={styles.link}>{t('mood.standard')}</IconLabel></Pressable>}
      {mood && signIn}
    </ScrollView>
  );
}

const useStyles = makeStyles(c => ({
  screen: { flex: 1 },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', gap: 12 },
  top: { alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 },
  tools: { maxWidth: '100%', flexWrap: 'wrap', alignItems: 'center', backgroundColor: c.surface, borderRadius: 18, borderWidth: 1, borderColor: c.line, padding: 2 },
  tool: { minHeight: 44, minWidth: 44, maxWidth: '100%', justifyContent: 'center', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 14 },
  toolSelected: { backgroundColor: c.seaSoft },
  toolText: { color: c.ink, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  link: { color: c.sea, textDecorationLine: 'underline', fontSize: 14, fontWeight: '600' },
  languages: { flexWrap: 'wrap', gap: 4, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 18, padding: 6 },
  cover: { borderRadius: 24, overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: c.inkDeep },
  coverImage: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  heroCaption: { paddingTop: 36, paddingHorizontal: 20, paddingBottom: 18 },
  highContrastCaption: { backgroundColor: 'rgba(7,31,21,0.76)' },
  heroTitle: { color: '#FFF9EA', fontSize: 45 },
  choices: { overflow: 'hidden', borderRadius: 22, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface },
  choice: { minHeight: 74, alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 9 },
  separator: { borderTopWidth: 1, borderTopColor: c.line },
  pressed: { backgroundColor: c.bgSoft },
  artTile: { width: 54, height: 54, alignItems: 'center', justifyContent: 'center', backgroundColor: c.bgSoft, borderRadius: 15 },
  choicePhoto: { width: 46, height: 46 },
  choiceBody: { flex: 1, minWidth: 0 },
  choiceTitle: { fontSize: 17, fontWeight: '600', color: c.ink },
  preview: { gap: 14 },
  back: { minHeight: 44, maxWidth: '100%', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line },
  recommendation: { gap: 15, backgroundColor: c.surface, borderWidth: 1, borderColor: c.line, borderRadius: 22, padding: 15 },
  previewHeading: { alignItems: 'center', gap: 12 },
  display: { flex: 1, minWidth: 0, fontSize: 35, color: c.ink },
  budget: { minHeight: 50, alignItems: 'center', justifyContent: 'space-between', gap: 8, backgroundColor: c.bgSoft, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 14 },
  budgetText: { flexShrink: 1, color: c.ink, fontWeight: '600', fontSize: 16 },
  footerLink: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
}));
