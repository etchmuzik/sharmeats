import { Alert, Platform } from 'react-native';

/** Wait for the driver's choice before recording a physical or cash handoff. */
export function confirmDriverAction(title: string, body: string, cancel: string, proceed: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(typeof window !== 'undefined' && typeof window.confirm === 'function'
      && window.confirm([title, body].join('\n\n')));
  }
  return new Promise(resolve => Alert.alert(title, body, [
    { text: cancel, style: 'cancel', onPress: () => resolve(false) },
    { text: proceed, onPress: () => resolve(true) },
  ], { cancelable: true, onDismiss: () => resolve(false) }));
}
