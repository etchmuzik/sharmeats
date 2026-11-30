import { EditorialTitle } from './CoastalType';
import { Platform, Switch, Text, View } from 'react-native';
import { font, radius, spacing } from '../theme';
import { useThemeColors } from '../themeProvider';
import { useI18n } from '../i18n-context';
import { Icon } from './Icon';

type Props = {
  online: boolean;
  verified: boolean;
  onToggle: (next: boolean) => void;
};

export function OnlineToggle({ online, verified, onToggle }: Props) {
  const colors = useThemeColors();
  const { direction, t } = useI18n();
  const align = { textAlign: direction.textAlign, writingDirection: direction.writingDirection };

  return (
    <View style={{
      marginHorizontal: spacing.xl, marginBottom: spacing.lg, padding: spacing.lg,
      backgroundColor: colors.harbor, borderRadius: radius.lg, borderCurve: 'continuous', gap: spacing.md,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <Icon name="compass" size={18} color={colors.harborMuted} />
        <Text style={[align, { flex: 1, color: colors.harborMuted, fontSize: font.sizes.base, fontWeight: '600' }]}>
          {t('home.shiftStatus')}
        </Text>
        <View style={{ direction: 'ltr', minHeight: 44, justifyContent: 'center' }}>
          <Switch
            value={online}
            onValueChange={onToggle}
            trackColor={{ true: '#478263', false: '#526657' }}
            thumbColor={colors.onHarbor}
            {...(Platform.OS === 'web' && { activeThumbColor: colors.onHarbor })}
            hitSlop={6}
            ios_backgroundColor="#526657"
            disabled={!verified}
            accessibilityLabel={t('home.receiveOffersA11y')}
            accessibilityHint={t(verified ? 'home.toggleHint' : 'home.toggleVerifyHint')}
            accessibilityState={{ checked: online, disabled: !verified }}
          />
        </View>
      </View>
      <View style={{ gap: spacing.xs }}>
        <EditorialTitle style={[align, { fontSize: 36, letterSpacing: -0.6, fontWeight: '800', color: colors.onHarbor }]}>
          {t(online ? 'home.online' : 'home.offline')}
        </EditorialTitle>
        <Text style={[align, { color: colors.harborMuted, fontSize: font.sizes.base }]}>
          {t(!verified ? 'home.verifyToReceive' : online ? 'home.receivingOffers' : 'home.goOnlineToReceive')}
        </Text>
      </View>
    </View>
  );
}
