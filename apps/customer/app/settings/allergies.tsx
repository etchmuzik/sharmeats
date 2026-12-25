import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../../src/components/BackButton';
import { PrimaryButton } from '../../src/components/PrimaryButton';
import { AllergyChipRow } from '../../src/components/AllergyChipRow';
import { font, radius, shadow } from '../../src/theme';
import { ThemedStatusBar, makeStyles } from '../../src/themeProvider';
import { useT } from '../../src/i18n';
import type { AllergyKey } from '../../src/data/types';
import { useProfileEditor } from '../../src/hooks/useProfileEditor';
import { useDirection } from '../../src/lib/direction';
import { useSession } from '../../src/store/session';

export default function AllergiesSettings() {
  return <Editor key={useSession(s => s.favoriteIdentityVersion)} />;
}

function Editor() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const dir = useDirection();
  const t = useT();
  const { profile, retry, save, saveFailed, saving } = useProfileEditor();
  const [choices, setChoices] = useState<AllergyKey[]>();
  const selected = choices ?? profile?.allergyProfile ?? [];

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.head, dir.row, { paddingTop: insets.top + 12 }]}>
        <BackButton />
        <Text style={styles.title}>{t('allergy.title')}</Text>
        <View style={{ width: 38 }} />
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: 20,
          paddingBottom: 140 + insets.bottom,
          gap: 18,
        }}>
        <View style={styles.card}>
          <Text style={[styles.cardTitle, dir.text]}>{t('allergy.title')}</Text>
          {profile === undefined ? (
            <Text style={[styles.cardSub, dir.text]}>{t('common.loading')}</Text>
          ) : !profile ? (
            <>
              <Text accessibilityRole="alert" style={[styles.cardSub, dir.text]}>{t('common.error')}</Text>
              <PrimaryButton icon="refresh" label={t('common.retry')} onPress={retry} />
            </>
          ) : (
            <>
              <Text style={[styles.cardSub, dir.text]}>{t('allergy.subtitle')}</Text>
              <View style={{ marginTop: 16 }}>
                <AllergyChipRow selected={selected} onChange={next => { if (!saving) setChoices(next); }} />
              </View>
              {!selected.length && <Text style={[styles.empty, dir.text]}>{t('allergy.empty')}</Text>}
              {saveFailed && <Text accessibilityRole="alert" style={[styles.cardSub, dir.text]}>{t('profile.notificationsSaveFailed')}</Text>}
            </>
          )}
        </View>
      </ScrollView>

      <View style={[styles.bottom, { paddingBottom: 24 + insets.bottom }]}>
        <PrimaryButton icon="check" label={t('allergy.save')} disabled={!profile} loading={saving}
          onPress={() => save({ allergyProfile: selected })} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  head: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: font.sizes['5xl'],
    fontWeight: font.weights.extrabold,
    letterSpacing: -0.4,
    color: colors.ink,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 16,
    ...shadow.soft,
  },
  cardTitle: {
    fontSize: font.sizes['2xl'],
    fontWeight: font.weights.bold,
    color: colors.ink,
  },
  cardSub: {
    fontSize: font.sizes.lg,
    color: colors.ink2,
    marginTop: 6,
    lineHeight: 22,
  },
  empty: {
    marginTop: 14,
    color: colors.ink3,
    fontSize: font.sizes.md,
    fontStyle: 'italic',
  },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
}));
