import { Icon } from '../src/components/Icon';
import { useEffect } from 'react';
import { View, Text, ActivityIndicator } from 'react-native';
import { useRouter } from 'expo-router';
import { useSession } from '../src/store/session';
import { font } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';

export default function Splash() {
  const colors = useThemeColors();
  const styles = useStyles();
  const router = useRouter();
  const hydrated = useSession((s) => s.hydrated);
  const isSignedIn = useSession((s) => s.isSignedIn);

  useEffect(() => {
    if (!hydrated) return;
    const t = setTimeout(() => {
      if (isSignedIn) router.replace('/(tabs)/home');
      else router.replace('/onboarding');
    }, 350);
    return () => clearTimeout(t);
  }, [hydrated, isSignedIn, router]);

  return (
    <View style={styles.wrap}>
      <ThemedStatusBar />
      <View style={styles.mark}>
        <Icon name="cart" size={76} />
      </View>
      <Text style={styles.brand}>Sharm Eats</Text>
      <View style={{ marginTop: 28 }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: { flex: 1, backgroundColor: colors.sand, alignItems: 'center', justifyContent: 'center' },
  mark: {
    width: 80,
    height: 80,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  brand: { fontSize: font.sizes['8xl'], color: colors.ink, fontWeight: font.weights.bold, letterSpacing: -0.5 },
}));
