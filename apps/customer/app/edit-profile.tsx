import { useState } from 'react';
import { ActivityIndicator, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackButton } from '../src/components/BackButton';
import { PrimaryButton } from '../src/components/PrimaryButton';
import { font, radius } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT } from '../src/i18n';
import { useDirection } from '../src/lib/direction';
import { useProfileEditor } from '../src/hooks/useProfileEditor';
import { contactChanges } from '../src/lib/profileChanges';
import { useSession } from '../src/store/session';

// Edit the customer's display name + email. Both are supported by the user repo
// update() but had no UI (audit gap). Keeps onboarding light: name is optional
// at signup, editable here anytime.
export default function EditProfileScreen() {
  return <Editor key={useSession(s => s.favoriteIdentityVersion)} />;
}

function Editor() {
  const colors = useThemeColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const t = useT();
  const dir = useDirection();

  const { profile, save, saving, saveFailed, retry } = useProfileEditor();
  const [name, setName] = useState<string>();
  const [email, setEmail] = useState<string>();
  const displayName = name ?? profile?.displayName ?? '';
  const address = email ?? profile?.email ?? '';

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <BackButton />
        <Text style={styles.headerTitle}>{t('profile.editProfile')}</Text>
        <View style={{ width: 40 }} />
      </View>

      {profile === undefined ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : !profile ? (
        <View style={styles.center}>
          <Text accessibilityRole="alert" style={[styles.label, dir.text]}>{t('common.error')}</Text>
          <PrimaryButton icon="refresh" label={t('common.retry')} onPress={retry} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 20, gap: 18 }}>
          <View>
            <Text style={[styles.label, dir.text]}>{t('profile.editName')}</Text>
            <TextInput
              value={displayName}
              editable={!saving}
              onChangeText={setName}
              placeholder={t('profile.editName')}
              placeholderTextColor={colors.ink3}
              style={[styles.input, dir.text]}
              maxLength={80}
              accessibilityLabel={t('profile.editName')}
            />
          </View>
          <View>
            <Text style={[styles.label, dir.text]}>{t('profile.email')}</Text>
            <TextInput
              value={address}
              editable={!saving}
              onChangeText={setEmail}
              placeholder={t('profile.emailPlaceholder')}
              placeholderTextColor={colors.ink3}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              style={[styles.input, dir.text]}
              maxLength={120}
              accessibilityLabel={t('profile.email')}
            />
          </View>
          {saveFailed && <Text accessibilityRole="alert" style={[styles.label, dir.text]}>{t('profile.notificationsSaveFailed')}</Text>}
          <PrimaryButton icon="check" label={t('profile.editNameSave')} loading={saving}
            onPress={() => save(contactChanges(profile, displayName, address))} />
        </ScrollView>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  headerTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  label: { fontSize: font.sizes.base, color: colors.ink2, fontWeight: font.weights.semibold, marginBottom: 8 },
  input: {
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: font.sizes.lg,
    color: colors.ink,
  },
}));
