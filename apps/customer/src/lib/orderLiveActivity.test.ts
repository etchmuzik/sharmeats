import { describe, expect, it, vi } from 'vitest';
import type { LiveActivityComponent } from 'expo-widgets';
import type { LiveDeliveryProps } from './liveDelivery';
import { orderActivity } from './orderLiveActivity.ios';

vi.mock('@expo/ui/swift-ui', () => ({ HStack: 'HStack', Image: 'Image', Text: 'Text', VStack: 'VStack' }));
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const modifier = (value: unknown) => value;
  return {
    accessibilityLabel: modifier, font: modifier, foregroundStyle: modifier, lineLimit: modifier,
    minimumScaleFactor: modifier, monospacedDigit: () => 'monospaced', padding: modifier,
  };
});
vi.mock('expo-widgets', () => ({ createLiveActivity: (_name: string, component: unknown) => component }));

// The mock factory exposes the layout for rendering with ActivityKit states.
const render = orderActivity as unknown as LiveActivityComponent<LiveDeliveryProps>;
const props: LiveDeliveryProps = {
  stage: 'في الطريق', timing: 'الوصول المتوقع · ١١:٤٠', compactTime: '١١:٤٠',
  refresh: 'افتح التطبيق لآخر تحديث', moving: true, rtl: true,
};

describe('Dynamic Island and Lock Screen', () => {
  it('shows compact local time with an accessible estimate and mirrors the Arabic banner', () => {
    const layout = render(props, { colorScheme: 'dark' });
    expect(layout.compactTrailing).toMatchObject({
      type: 'Text', props: { children: props.compactTime, modifiers: expect.arrayContaining([props.timing]) },
    });
    expect(JSON.stringify(layout.banner)).toContain('"alignment":"trailing"');
  });
  it('replaces expired data throughout, including accessibility labels', () => {
    const layout = render(props, { colorScheme: 'light', isStale: true });
    expect(layout.compactTrailing).toMatchObject({ type: 'Image', props: { systemName: 'arrow.clockwise' } });
    const output = JSON.stringify(layout);
    expect(output).toContain(props.refresh);
    expect(output).not.toContain(props.stage);
    expect(output).not.toContain(props.compactTime);
  });
  it('uses the late clock only after a fresh overdue update', () => {
    const late = { ...props, compactTime: null, timing: 'Running late' };
    expect(render(late, { colorScheme: 'dark' }).compactTrailing).toMatchObject({
      type: 'Image', props: { systemName: 'clock.badge.exclamationmark.fill' },
    });
    expect(JSON.stringify(render(late, { colorScheme: 'dark', isStale: true }))).not.toContain(late.timing);
  });
});
