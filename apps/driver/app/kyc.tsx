import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { DRIVER_DOC_TYPES, KycFileTooLargeError, listMyKycDocuments, uploadKycDocument, type KycDocument } from '../src/kyc';
import { font, radius, spacing, type Palette } from '../src/theme';
import { useThemeColors } from '../src/themeProvider';
import { useI18n } from '../src/i18n-context';
import type { TranslationKey } from '../src/i18n';

/**
 * Takes the palette rather than baking it in at import time. These are TEXT
 * colors on a card, so they use the *Text variants — the fill values sit under
 * the 4.5:1 small-text floor (see theme.ts).
 */
function statusColor(status: KycDocument['status'], colors: Palette): string {
  return {
    approved: colors.greenText,
    rejected: colors.redText,
    pending: colors.amberText,
  }[status];
}
// Same quality as delivery photos: it keeps a full phone photo of a card readable and well under the
// 5 MB limit. Compatible makes iPhones hand over JPEG instead of HEIC.
const PHOTO_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  quality: 0.6,
  preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
};
const DOC_LABELS: Record<string, TranslationKey> = {
  national_id: 'kyc.nationalId',
  driving_license: 'kyc.licence',
  vehicle_reg: 'kyc.vehicle',
};

/**
 * Driver KYC: upload national ID, driving licence, and vehicle registration.
 * Files go to the private 'kyc' bucket (path-scoped RLS, mig 076); rows are
 * recorded in kyc_documents. Admins review in admin-web. A rejected doc clears
 * the driver's verified flag until re-uploaded and re-approved.
 */
export default function DriverKyc() {
  const colors = useThemeColors();
  const { t, direction } = useI18n();
  const insets = useSafeAreaInsets();
  const [docs, setDocs] = useState<KycDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDocs(await listMyKycDocuments());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Latest document per type (a re-upload supersedes an older one).
  const latestFor = (type: string) =>
    docs
      .filter((d) => d.doc_type === type)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;

  const pickAndUpload = async (docType: string, source: 'camera' | 'gallery') => {
    let result: ImagePicker.ImagePickerResult;
    try {
      const perm = source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(t('kyc.permission'), t(source === 'camera' ? 'kyc.cameraPermissionBody' : 'kyc.permissionBody'), [
          { text: t('kyc.notNow'), style: 'cancel' },
          { text: t('kyc.openSettings'), onPress: () => { void Linking.openSettings(); } },
        ]);
        return;
      }
      result = source === 'camera'
        ? await ImagePicker.launchCameraAsync(PHOTO_OPTIONS)
        : await ImagePicker.launchImageLibraryAsync(PHOTO_OPTIONS);
    } catch {
      Alert.alert(t('kyc.failed'), t(source === 'camera' ? 'kyc.cameraFailed' : 'kyc.retry'));
      return;
    }
    if (result.canceled || !result.assets?.[0]?.uri) return;
    setUploading(docType);
    try {
      const asset = result.assets[0];
      await uploadKycDocument(
        docType,
        asset.uri,
        Date.now(),
        asset.mimeType,
        asset.fileSize,
      );
      await load();
    } catch (e) {
      Alert.alert(t('kyc.failed'), e instanceof KycFileTooLargeError ? t('kyc.tooLarge') : e instanceof Error && direction.direction === 'ltr' ? e.message : t('kyc.retry'));
    } finally {
      setUploading(null);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction: direction.direction }}>
      {loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      ) : loadFailed ? (
        <View style={{ padding: spacing.xl, gap: spacing.md }}>
          <Text accessibilityRole="alert" style={{ color: colors.ink }}>{t('kyc.loadFailed')}</Text>
          <Pressable accessibilityRole="button" onPress={load}>
            <Text style={{ color: colors.accentText }}>{t('kyc.retryButton')}</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ padding: spacing.xl, gap: spacing.lg, paddingBottom: insets.bottom + 40 }}
        >
          <Text style={{ color: colors.ink2, fontSize: font.sizes.base, lineHeight: 20, textAlign: direction.textAlign }}>
            {t('kyc.intro')}
          </Text>

          {DRIVER_DOC_TYPES.map(({ key, label }) => {
            const doc = latestFor(key);
            const isUploading = uploading === key;
            return (
              <View
                key={key}
                style={{
                  backgroundColor: colors.surface,
                  borderRadius: radius.xl,
                  borderWidth: 1,
                  borderColor: colors.line,
                  padding: spacing.lg,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: font.sizes.base, fontWeight: '700', color: colors.ink }}>{DOC_LABELS[key] ? t(DOC_LABELS[key]) : label}</Text>
                  {doc && (
                    <Text style={{ fontSize: font.sizes.sm, fontWeight: '700', color: statusColor(doc.status, colors) }}>
                      {t(`kyc.${doc.status}`)}
                    </Text>
                  )}
                </View>
                {doc?.review_note && doc.status === 'rejected' && (
                  <Text style={{ marginTop: 4, fontSize: font.sizes.sm, color: colors.redText }}>{doc.review_note}</Text>
                )}
                <Pressable
                  onPress={() => pickAndUpload(key, 'camera')}
                  disabled={uploading !== null}
                  accessibilityRole="button"
                  style={{
                    marginTop: spacing.md,
                    backgroundColor: doc?.status === 'approved' ? colors.bgSoft : colors.accent,
                    borderRadius: radius.lg,
                    paddingVertical: spacing.md,
                    alignItems: 'center',
                  }}
                >
                  {isUploading ? (
                    <ActivityIndicator color={colors.onAccent} />
                  ) : (
                    <Text
                      style={{
                        color: doc?.status === 'approved' ? colors.ink2 : colors.onAccent,
                        fontWeight: '700',
                        fontSize: font.sizes.base,
                      }}
                    >
                      {doc ? t('kyc.retake') : t('kyc.takePhoto')}
                    </Text>
                  )}
                </Pressable>
                <Pressable
                  onPress={() => pickAndUpload(key, 'gallery')}
                  disabled={uploading !== null}
                  accessibilityRole="button"
                  style={{ minHeight: 44, marginTop: spacing.sm, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Text style={{ color: colors.accentText, fontWeight: '700', fontSize: font.sizes.base }}>{t('kyc.fromGallery')}</Text>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}
