import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrimaryButton } from './PrimaryButton';

const state = vi.hoisted(() => ({ os: 'ios', press: vi.fn() }));

vi.mock('react-native', () => ({
  Platform: { get OS() { return state.os; } },
  ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', Text: 'Text', View: 'View',
}));
vi.mock('../themeProvider', () => ({
  makeStyles: (factory: (colors: object) => object) => () => factory({ accent: 'solid' }),
  useThemeColors: () => ({ white: '#FFFDFA', onAccent: 'accentText' }),
}));
vi.mock('./Icon', () => ({ Icon: 'Icon' }));
vi.mock('../haptics', () => ({ press: state.press }));
vi.mock('./GlassSurface', () => ({ GlassActionDock: 'GlassActionDock' }));
vi.mock('../lib/direction', () => ({ useDirection: () => ({
  row: { flexDirection: 'row-reverse' }, text: { textAlign: 'right' },
}) }));

const props = { testID: 'item-add-to-cart', label: 'ضيف للسلة', icon: 'cart' as const, onPress: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  state.os = 'ios';
});

describe('floating order actions', () => {
  it('delegates one accessible target and one haptic to the iOS dock', () => {
    const button = PrimaryButton({ ...props, variant: 'floating' });
    expect(button.type).toBe('GlassActionDock');
    expect(button.props).toMatchObject({
      testID: props.testID, accessibilityLabel: props.label, haptic: 'press',
      accessibilityState: { disabled: false, busy: false },
    });
    const row = button.props.children;
    expect(row.type).toBe('View');
    expect(row.props.style).toContainEqual({ flexDirection: 'row-reverse' });
    const [icon, text] = row.props.children.props.children;
    expect(icon.props.color).toBe('#FFFDFA');
    expect(text.props.style).toContainEqual({ color: '#FFFDFA' });
    expect(text.props.children).toBe(props.label);
    button.props.onPress();
    expect(props.onPress).toHaveBeenCalledOnce();
    expect(state.press).not.toHaveBeenCalled();
  });

  it.each(['web', 'android'])('retains solid primary controls on %s', os => {
    state.os = os;
    const button = PrimaryButton({ ...props, variant: 'floating' });
    expect(button.type).toBe('Pressable');
    expect(button.props.style({ pressed: false })).toContainEqual({ backgroundColor: 'solid' });
    button.props.onPress();
    expect(props.onPress).toHaveBeenCalledOnce();
    expect(state.press).toHaveBeenCalledOnce();
  });

  it.each([true, false])('retains the solid disabled state while loading=%s', loading => {
    const button = PrimaryButton({ ...props, variant: 'floating', disabled: !loading, loading });
    expect(button.type).toBe('Pressable');
    expect(button.props).toMatchObject({ disabled: true, accessibilityState: { disabled: true, busy: loading } });
    const style = Object.assign({}, ...button.props.style({ pressed: false }).filter(Boolean));
    expect(style).toMatchObject({ minHeight: 56 });
    expect(style.opacity).toBeUndefined();
    if (loading) expect(button.props.children.props.children[0].type).toBe('ActivityIndicator');
  });

  it.each(['primary', 'secondary', 'ghost'] as const)('keeps %s opt-out controls solid on iOS', variant => {
    expect(PrimaryButton({ ...props, variant }).type).toBe('Pressable');
  });
});
