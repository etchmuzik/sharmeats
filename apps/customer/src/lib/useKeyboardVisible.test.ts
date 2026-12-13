import { beforeEach, expect, it, vi } from 'vitest';
import { useKeyboardVisible } from './useKeyboardVisible';

const ui = vi.hoisted(() => ({
  os: 'ios', visible: false, change: vi.fn(), cleanup: undefined as (() => void) | undefined,
  listeners: new Map<string, () => void>(),
}));

vi.mock('react', () => ({
  useState: (initial: () => boolean) => [initial(), ui.change],
  useEffect: (subscribe: () => (() => void) | undefined) => { ui.cleanup = subscribe(); },
}));
vi.mock('react-native', () => ({
  Platform: { get OS() { return ui.os; } },
  Keyboard: {
    isVisible: () => ui.visible,
    addListener(name: string, listener: () => void) {
      ui.listeners.set(name, listener);
      return { remove: () => ui.listeners.delete(name) };
    },
  },
}));

beforeEach(() => {
  ui.listeners.clear();
  ui.change.mockClear();
  ui.visible = false;
});

it.each([['ios', 'keyboardWillShow'], ['android', 'keyboardDidShow']])(
  'moves the dock into the form on %s and restores it after dismissal', (os, show) => {
    ui.os = os;
    expect(useKeyboardVisible()).toBe(false);
    ui.listeners.get(show)?.();
    ui.listeners.get('keyboardDidHide')?.();
    expect(ui.change.mock.calls).toEqual([[true], [false]]);
    ui.cleanup?.();
    expect(ui.listeners.size).toBe(0);
  },
);

it('handles a previously open native keyboard and leaves the web layout alone', () => {
  ui.visible = true;
  ui.os = 'ios';
  expect(useKeyboardVisible()).toBe(true);
  ui.cleanup?.();
  ui.os = 'web';
  expect(useKeyboardVisible()).toBe(false);
  expect(ui.listeners.size).toBe(0);
});
