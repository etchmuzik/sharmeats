import type { ReactNode } from 'react';
import { Modal } from 'react-native';

export function ConsentPresentation({ visible, children }: { visible: boolean; label: string; children: ReactNode }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={() => {}}>
      {children}
    </Modal>
  );
}
