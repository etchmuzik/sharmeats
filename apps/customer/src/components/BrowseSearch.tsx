import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import {
  Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useT } from '../i18n';
import { tap } from '../haptics';
import { useDirection } from '../lib/direction';
import { useCoastalType } from '../lib/useCoastalType';
import { font, radius } from '../theme';
import { makeStyles, useThemeColors } from '../themeProvider';
import { GlassSurface } from './GlassSurface';
import { Icon } from './Icon';
import { subscribeToReduceMotion } from './PressableScale';

type Props = {
  inputRef: RefObject<TextInput | null>;
  focused: boolean;
  value: string;
  onFocusChange: (focused: boolean) => void;
  onChange: (query: string) => void;
  onSubmit: (query: string) => void;
  children?: ReactNode;
};

const ios = Platform.OS === 'ios';

// Measure the real heading and prompt heights, including wrapped translations.
// Keep the input mounted when the title disappears or the glass material changes.
function SearchFold({ children, progress, hidden }: {
  children: ReactNode; progress: SharedValue<number>; hidden: boolean;
}) {
  // Measure outside the folding parent's height constraints. Otherwise a
  // zero-height field can overwrite the heading's natural height on iOS.
  const [height, setHeight] = useState<number | null>(null);
  const fold = useAnimatedStyle(() => ({
    height: height === null ? 'auto' as const : height * (1 - progress.value),
    opacity: 1 - progress.value,
    transform: [{ translateY: -4 * progress.value }],
  }));
  if (!ios) return hidden ? null : <>{children}</>;
  if (!children) return null;
  return (
    <Animated.View
      pointerEvents={hidden ? 'none' : 'auto'}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      style={[{ overflow: 'hidden' }, fold]}>
      <View style={height === null ? undefined : stylesForFold.measure}
        onLayout={e => setHeight(e.nativeEvent.layout.height)}>
        {children}
      </View>
    </Animated.View>
  );
}

const stylesForFold = StyleSheet.create({
  measure: { position: 'absolute', top: 0, left: 0, right: 0 },
});

export function BrowseSearch({ inputRef, focused, value, onFocusChange, onChange, onSubmit, children }: Props) {
  const styles = useStyles();
  const colors = useThemeColors();
  const dir = useDirection();
  const face = useCoastalType();
  const t = useT();
  const { width, fontScale } = useWindowDimensions();
  const cancel = t('common.cancel');
  const editing = ios && focused;
  // Long labels and Dynamic Type get a mirrored chevron with the same name,
  // preserving a full-size text field and 44-point touch targets.
  const compact = width < 360 || fontScale > 1.1 || cancel.length > 6;
  const [reduceMotion, setReduceMotion] = useState(true);
  const progress = useSharedValue(editing ? 1 : 0);
  useEffect(() => {
    if (ios) return subscribeToReduceMotion(setReduceMotion);
  }, []);
  useEffect(() => {
    const end = editing ? 1 : 0;
    progress.value = reduceMotion ? end : withTiming(end, {
      duration: 210, easing: Easing.out(Easing.cubic),
    });
  }, [editing, progress, reduceMotion]);
  const expansion = useAnimatedStyle(() => ({
    marginHorizontal: -12 * progress.value,
    minHeight: 50 + 6 * progress.value,
  }));

  const close = () => {
    tap();
    inputRef.current?.blur();
    Keyboard.dismiss();
    onFocusChange(false);
  };
  const showClear = value.length > 0;
  return (
    <>
      <SearchFold progress={progress} hidden={editing}>
        <Text accessibilityRole="header" style={[styles.title, dir.text, { fontFamily: face.regular }]}>
          {t('coast.searchTitle')}
        </Text>
      </SearchFold>
      <Animated.View style={[styles.field, dir.row, ios ? expansion : styles.solid,
        !ios && focused && styles.focusRing]}>
        {ios && (
          <View style={StyleSheet.absoluteFill} pointerEvents="none" accessible={false}>
            <GlassSurface role="toolbar" style={[styles.material, editing && styles.focusRing]}>
              {null}
            </GlassSurface>
          </View>
        )}
        {editing && compact ? (
          <Pressable testID="browse-search-cancel" accessibilityRole="button" accessibilityLabel={cancel}
            onPress={close} style={styles.target}>
            <Icon name={dir.isRtl ? 'chevronForward' : 'chevronBack'} size={20} color={colors.sea} />
          </Pressable>
        ) : editing ? null : (
          <View style={styles.target} pointerEvents="none">
            <Icon name="search" size={19} color={colors.ink2} />
          </View>
        )}
        <TextInput
          ref={inputRef}
          testID="browse-search-input"
          value={value}
          onFocus={() => onFocusChange(true)}
          onBlur={() => onFocusChange(false)}
          onChangeText={onChange}
          placeholder={t('home.searchHint')}
          placeholderTextColor={colors.ink2}
          selectionColor={colors.sea}
          style={[styles.input, dir.text,
            editing && !compact && (dir.isRtl ? { paddingRight: 14 } : { paddingLeft: 14 }),
            !showClear && (!editing || compact) && (dir.isRtl ? { paddingLeft: 12 } : { paddingRight: 12 })]}
          accessibilityLabel={t('home.searchHint')}
          onAccessibilityEscape={close}
          returnKeyType="search"
          onSubmitEditing={() => onSubmit(value)}
        />
        {showClear && (
          <Pressable
            testID="browse-search-clear"
            accessibilityRole="button"
            accessibilityLabel={t('browse.clearSearch')}
            onPress={() => { tap(); onChange(''); inputRef.current?.focus(); }}
            style={styles.target}>
            <Icon name="close" size={17} color={colors.ink2} />
          </Pressable>
        )}
        {editing && !compact && (
          <Pressable testID="browse-search-cancel" accessibilityRole="button" accessibilityLabel={cancel}
            onPress={close} style={[styles.target, styles.cancel]}>
            <Text style={[styles.cancelText, dir.text]}>{cancel}</Text>
          </Pressable>
        )}
      </Animated.View>
      <SearchFold progress={progress} hidden={focused}>{children}</SearchFold>
    </>
  );
}

const useStyles = makeStyles(colors => ({
  title: { fontWeight: '400', fontSize: 36, letterSpacing: -0.8, color: colors.ink, paddingBottom: 14 },
  field: { alignItems: 'center', minHeight: 48 },
  material: { flex: 1, alignSelf: 'stretch', borderRadius: 28 },
  focusRing: { borderColor: colors.sea, borderWidth: 1.5 },
  solid: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  target: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  cancel: { paddingHorizontal: 12 },
  cancelText: { fontSize: font.sizes.md, fontWeight: font.weights.bold, color: colors.sea },
  input: { flex: 1, minWidth: 0, minHeight: 44, fontSize: font.sizes.lg, color: colors.ink, paddingVertical: 8 },
}));
