import type { ReactNode } from 'react';
import { Alert } from 'react-native';

export function OrderAlertProvider({ children }: { children: ReactNode }) { return children; }
export function useOrderAlert() { return Alert.alert; }
