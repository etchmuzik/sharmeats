import { HStack, Image, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, foregroundStyle, lineLimit, minimumScaleFactor, monospacedDigit, padding } from '@expo/ui/swift-ui/modifiers';
import { createLiveActivity, type LiveActivityEnvironment } from 'expo-widgets';
import type { LiveDeliveryProps } from './liveDelivery';

// The Expo widget runtime evaluates this function in isolation. Its only
// inputs are localized presentation strings, flags and ActivityKit state.
function OrderLayout(props: LiveDeliveryProps, environment: LiveActivityEnvironment) {
  'widget';
  const stale = environment.isStale === true || props.compactTime === undefined;
  const color = environment.colorScheme === 'dark' ? '#BCE8BC' : '#235839';
  const late = !stale && props.compactTime === null;
  const symbol = stale ? 'arrow.clockwise' : late ? 'clock.badge.exclamationmark.fill' : props.moving ? 'bicycle' : 'fork.knife';
  const title = stale ? props.refresh : props.stage;
  const accent = late ? '#FFCB80' : '#BCE8BC';
  const brand = <Text modifiers={[font({ size: 13, weight: 'bold' }), foregroundStyle(color)]}>Sharm Eats</Text>;
  const island = <Image systemName={symbol} color={accent} size={16}
    modifiers={[accessibilityLabel(stale ? props.refresh : late ? props.timing : props.stage)]} />;
  return {
    banner: (
      <HStack spacing={12} modifiers={[padding({ all: 15 })]}>
        <Image systemName={symbol} color={color} size={25} />
        <VStack alignment={props.rtl ? 'trailing' : 'leading'} spacing={3}>
          {brand}
          <Text modifiers={[font({ size: 20, weight: 'bold' }), lineLimit(2)]}>{title}</Text>
          {!stale && <Text modifiers={[font({ size: 15 }), lineLimit(2)]}>{props.timing}</Text>}
        </VStack>
      </HStack>
    ),
    compactLeading: stale || late ? <Image systemName="fork.knife" color="#BCE8BC" size={16}
      modifiers={[accessibilityLabel('Sharm Eats')]} /> : island,
    compactTrailing: stale || late || !props.compactTime ? island : (
      <Text modifiers={[font({ size: 14, weight: 'bold' }), monospacedDigit(), lineLimit(1),
        minimumScaleFactor(0.8), accessibilityLabel(props.timing)]}>{props.compactTime}</Text>
    ),
    minimal: island,
    expandedLeading: island,
    expandedCenter: <Text modifiers={[font({ size: 17, weight: 'bold' }), lineLimit(2)]}>{title}</Text>,
    expandedBottom: <Text modifiers={[foregroundStyle(accent), lineLimit(2)]}>{stale ? 'Sharm Eats' : props.timing}</Text>,
  };
}

export const orderActivity = createLiveActivity<LiveDeliveryProps>('SharmEatsOrder', OrderLayout);
