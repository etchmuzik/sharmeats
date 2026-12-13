import type { TextInput } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowseSearch } from './BrowseSearch';

const ui = vi.hoisted(() => ({
  width: 390, fontScale: 1, rtl: false, reduceMotion: true,
  dismiss: vi.fn(), tap: vi.fn(), timing: vi.fn((value: number) => value),
}));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: boolean | null) => [initial === null ? 54 : ui.reduceMotion, vi.fn()],
  useEffect: (run: () => void) => { run(); },
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' }, Keyboard: { dismiss: ui.dismiss }, StyleSheet: { absoluteFill: {}, create: (styles: object) => styles },
  Text: 'Text', View: 'View', TextInput: 'Input', Pressable: 'Pressable', useWindowDimensions: () => ui,
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' }, Easing: { out: (value: unknown) => value, cubic: 0 },
  useSharedValue: (value: number) => ({ value }), useAnimatedStyle: (read: () => object) => read(),
  withTiming: ui.timing,
}));
vi.mock('../themeProvider', () => ({
  makeStyles: (factory: (colors: object) => object) => () => factory({}), useThemeColors: () => ({}),
}));
vi.mock('../lib/useCoastalType', () => ({ useCoastalType: () => ({}) }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({ isRtl: ui.rtl, row: {}, text: {} }) }));
vi.mock('../i18n', () => ({ useT: () => (key: string) => key === 'common.cancel' ? (ui.rtl ? 'إلغاء' : 'Cancel') : key }));
vi.mock('../haptics', () => ({ tap: ui.tap }));
vi.mock('./Icon', () => ({ Icon: 'Icon' }));
vi.mock('./GlassSurface', () => ({ GlassSurface: 'GlassSurface' }));
vi.mock('./PressableScale', () => ({ subscribeToReduceMotion: vi.fn() }));

function search(focused = true) {
  const ref = { focus: vi.fn(), blur: vi.fn() };
  const events = { onFocusChange: vi.fn(), onChange: vi.fn(), onSubmit: vi.fn() };
  const element = BrowseSearch({
    inputRef: { current: ref as unknown as TextInput }, focused, value: 'pizza', ...events,
  });
  const [title, field, prompts] = element.props.children;
  const [material, leading, input, clear, trailing] = field.props.children;
  return { ...events, ref, title, field, prompts, material, leading, input, clear, trailing };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(ui, { fontScale: 1, rtl: false, reduceMotion: true });
});

describe('iOS browse search', () => {
  it('measures the heading outside the collapsing view and reserves no space for absent prompts', () => {
    const { title, prompts } = search(false);
    const heading = title.type(title.props);
    expect(heading.props.style).toContainEqual(expect.objectContaining({ height: 54, opacity: 1 }));
    expect(heading.props.children.props.style).toMatchObject({ position: 'absolute', left: 0, right: 0 });
    expect(prompts.type(prompts.props)).toBeNull();
  });

  it('expands without motion and cancels editing without clearing or saving a query', () => {
    const s = search();
    expect(s.field.props.style).toContainEqual({ minHeight: 56, marginHorizontal: -12 });
    expect(s.title.props.hidden && s.prompts.props.hidden).toBe(true);
    expect(s.material.props.pointerEvents).toBe('none');
    expect(s.material.props.children.props.role).toBe('toolbar');
    expect(ui.timing).not.toHaveBeenCalled();
    expect(s.trailing.props.accessibilityLabel).toBe('Cancel');
    s.trailing.props.onPress();
    expect(s.onFocusChange).toHaveBeenCalledWith(false);
    expect(s.ref.blur).toHaveBeenCalledOnce();
    expect(ui.dismiss).toHaveBeenCalledOnce();
    expect(s.onChange).not.toHaveBeenCalled();
    expect(s.onSubmit).not.toHaveBeenCalled();
  });

  it('keeps submission and clearing separate, returning focus after clear', () => {
    const s = search(false);
    expect(s.title.props.hidden).toBe(false);
    s.input.props.onFocus();
    expect(s.onFocusChange).toHaveBeenCalledWith(true);
    s.input.props.onSubmitEditing();
    expect(s.onSubmit).toHaveBeenCalledWith('pizza');
    s.clear.props.onPress();
    expect(s.onChange).toHaveBeenCalledWith('');
    expect(s.ref.focus).toHaveBeenCalledOnce();
    expect(s.onSubmit).toHaveBeenCalledOnce();
  });

  it('mirrors the compact cancel control for Arabic and supports the VoiceOver escape gesture', () => {
    Object.assign(ui, { fontScale: 1.8, rtl: true, reduceMotion: false });
    const s = search();
    expect(ui.timing).toHaveBeenCalledWith(1, expect.objectContaining({ duration: 210 }));
    expect(s.leading.props.accessibilityLabel).toBe('إلغاء');
    expect(s.leading.props.children.props.name).toBe('chevronForward');
    expect(s.trailing).toBe(false);
    s.input.props.onAccessibilityEscape();
    expect(ui.dismiss).toHaveBeenCalledOnce();
  });
});
