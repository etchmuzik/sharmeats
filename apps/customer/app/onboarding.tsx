import { IconLabel } from '../src/components/IconLabel';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Image, Pressable, ScrollView, Switch, Text, useWindowDimensions, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CoastalWordmark } from '../src/components/CoastalWordmark';
import { Icon } from '../src/components/Icon';
import { MoodPick } from '../src/components/MoodShelf';
import { PrimaryButton } from '../src/components/PrimaryButton';
import { ALL_LOCALES, LOCALE_LABELS, useT } from '../src/i18n';
import { useDirection } from '../src/lib/direction';
import { syncLocaleToProfile } from '../src/lib/localeSync';
import { moods, type Mood } from '../src/lib/moodPreference';
import { onboardingHeroHeight } from '../src/lib/onboardingLayout';
import { useCoastalType } from '../src/lib/useCoastalType';
import { useSession, type Locale } from '../src/store/session';
import { makeStyles, ThemedStatusBar, useThemeColors } from '../src/themeProvider';

const illustrations = {
  beach: require('../assets/coastal/seafood.png'),
  hungry: require('../assets/coastal/egyptian.png'),
  coffee: require('../assets/coastal/coffee.png'),
};
const arabicNames: Record<Mood, string> = { beach: 'بعد البحر', hungry: 'جعان بجد', coffee: 'وقت القهوة' };

export default function Onboarding() {
  const router = useRouter();
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const session = useSession();
  const dir = useDirection();
  const colors = useThemeColors();
  const styles = useStyles();
  const face = useCoastalType();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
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
  return <ScrollView ref={scroll} style={styles.screen} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 20, paddingHorizontal: 16 }}>
    <ThemedStatusBar />
    <View style={[styles.top, dir.row]}><CoastalWordmark /><View style={[styles.tools, dir.row]}>
      <Pressable testID="onboarding-locale-picker" accessibilityRole="button" accessibilityLabel={LOCALE_LABELS[session.locale]}
        accessibilityState={{ expanded: pickerOpen }} style={[styles.tool, dir.row]} onPress={() => setPickerOpen(open => !open)}>
        <Icon name="globe" size={17} color={colors.ink} /><Text style={styles.toolText}>{LOCALE_LABELS[session.locale]}</Text>
      </Pressable>
      <Pressable testID="onboarding-skip" accessibilityRole="button" style={styles.tool} onPress={leave}>
        <IconLabel icon={dir.isRtl ? 'chevronBack' : 'chevronForward'} style={styles.link}>{t('common.skip')}</IconLabel>
      </Pressable>
    </View></View>
    {pickerOpen && <View style={[styles.languages, dir.row]}>{ALL_LOCALES.map(locale =>
      <Pressable key={locale} accessibilityRole="radio" accessibilityState={{ checked: locale === session.locale }}
        onPress={() => changeLanguage(locale)} style={styles.tool}><IconLabel icon={locale === session.locale ? 'radioOn' : 'radioOff'} style={styles.toolText}>{LOCALE_LABELS[locale]}</IconLabel></Pressable>)}</View>}
    {!mood ? <>
      <View style={[styles.cover, { minHeight: Math.max(180, Math.min(365, onboardingHeroHeight(height) - 50)) }]}>
        <Image accessible={false} source={require('../assets/coastal/welcome.webp')} resizeMode="cover" style={styles.coverImage} />
        <LinearGradient pointerEvents="none" colors={['transparent', 'rgba(7,31,21,0.05)', 'rgba(7,31,21,0.88)']} style={styles.coverImage} />
        <Text ref={title} accessible accessibilityRole="header" style={[styles.heroTitle, dir.text, { fontFamily: face.regular }]}>
          {t('mood.questionLead')}<Text style={{ fontFamily: face.italic }}>{t('mood.questionEnd')}</Text>
        </Text>
      </View>
      <View style={styles.choices}>{moods.map((key) =>
        <Pressable key={key} testID={'onboarding-mood-' + key} accessibilityRole="button" accessibilityLabel={t('mood.' + key)}
          style={[styles.choice, dir.row]} onPress={() => choose(key)}>
          <Image accessible={false} source={illustrations[key]} style={styles.choicePhoto} resizeMode="contain" />
          <View style={styles.choiceBody}><Text style={[styles.choiceTitle, dir.text]}>{t('mood.' + key)}</Text>
            {session.locale !== 'ar' && <Text style={[styles.secondary, dir.text]}>{arabicNames[key]}</Text>}</View>
          <Icon name={dir.isRtl ? 'chevronBack' : 'chevronForward'} size={18} color={colors.ink2} />
        </Pressable>)}</View>
    </> : <View style={styles.preview}>
      <Pressable testID="onboarding-change-mood" accessibilityRole="button" style={[styles.back, dir.row]} onPress={() => setMood(null)}>
        <Icon name={dir.isRtl ? 'chevronForward' : 'chevronBack'} size={17} color={colors.sea} /><Text style={styles.link}>{t('mood.change')}</Text></Pressable>
      <Text ref={title} accessibilityRole="header" style={[styles.display, dir.text, { fontFamily: face.regular }]}>{t('mood.' + mood)}</Text>
      <MoodPick mood={mood} under100={under100} preview />
      <View style={[styles.budget, dir.row]}><Text style={[styles.choiceTitle, dir.text]}>{t('mood.budget')}</Text>
        <Switch testID="onboarding-mood-budget" accessibilityLabel={t('mood.budget')} value={under100} onValueChange={setUnder100}
          trackColor={{ true: colors.sea, false: colors.line }} /></View>
      <PrimaryButton icon="home" testID="onboarding-get-started" label={t('mood.finish')} onPress={finish} />
    </View>}
    {editing && session.moodPreference && <Pressable accessibilityRole="button" style={styles.footerLink}
      testID="onboarding-standard" onPress={() => { session.setMoodPreference(null); leave(); }}><IconLabel icon="home" style={styles.link}>{t('mood.standard')}</IconLabel></Pressable>}
    {!session.isSignedIn && <Pressable accessibilityRole="button" style={styles.footerLink}
      testID="onboarding-signin" onPress={() => router.replace('/signin')}><IconLabel icon="signIn" style={styles.link}>{t('onboarding.haveAccount')}</IconLabel></Pressable>}
  </ScrollView>;
}

const useStyles = makeStyles(c => ({
  screen: { flex: 1, backgroundColor: c.bg },
  top: { alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, marginBottom: 10 },
  tools: { gap: 8, alignItems: 'center' }, tool: { minHeight: 44, justifyContent: 'center', alignItems: 'center', gap: 5, paddingHorizontal: 3 },
  toolText: { color: c.ink, fontSize: 13, fontWeight: '600' }, link: { color: c.sea, textDecorationLine: 'underline', fontSize: 14, fontWeight: '600' },
  languages: { flexWrap: 'wrap', gap: 12, borderBottomWidth: 1, borderBottomColor: c.line, paddingBottom: 5, marginBottom: 10 },
  cover: { borderRadius: 20, overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: c.sea },
  coverImage: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  heroTitle: { color: '#fff9ea', fontSize: 47, marginHorizontal: 18, marginVertical: 16, letterSpacing: -0.7 },
  choices: { marginTop: 10 }, choice: { minHeight: 72, alignItems: 'center', gap: 12, borderBottomWidth: 1, borderColor: c.line, paddingVertical: 8 },
  choicePhoto: { width: 58, height: 55, borderRadius: 11, backgroundColor: c.bgSoft },
  choiceBody: { flex: 1 }, choiceTitle: { flexShrink: 1, fontSize: 17, fontWeight: '600', color: c.ink },
  secondary: { color: c.ink2, fontSize: 13, marginTop: 3 },
  preview: { gap: 13 }, back: { minHeight: 44, alignItems: 'center', alignSelf: 'flex-start', gap: 5 },
  display: { fontSize: 39, color: c.ink }, budget: { minHeight: 53, gap: 10, alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderColor: c.line },
  footerLink: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 7 },
}));
