import { createContext, useCallback, useContext, useRef } from 'react';
import { Platform, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { scrollTabs, type TabScrollState } from './tabScrollState';

export const TabsScrollContext = createContext<(compact: boolean) => void>(() => {});
export const TabsClearanceContext = createContext(108);
export const useTabsClearance = () => useContext(TabsClearanceContext);

/** Only a focused tab's vertical feed can adjust the bar. Report changes at
 * direction thresholds, never a render per scroll event. */
export function useTabsScroll(paused = false) {
  const report = useContext(TabsScrollContext);
  const state = useRef<TabScrollState | null>(null);
  const listening = useRef(false);
  useFocusEffect(useCallback(() => {
    // After search or navigation the list may already be partway down.
    // Only subsequent movement tells us which way the customer is scrolling.
    state.current = null;
    listening.current = !paused;
    report(false);
    return () => { listening.current = false; report(false); };
  }, [paused, report]));

  const onScroll = useCallback(({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!listening.current) return;
    const before = state.current;
    state.current = scrollTabs(before, e.contentOffset.y, e.contentSize.height - e.layoutMeasurement.height);
    if (before && before.compact !== state.current.compact) report(state.current.compact);
  }, [report]);
  return Platform.OS === 'ios' ? onScroll : undefined;
}
