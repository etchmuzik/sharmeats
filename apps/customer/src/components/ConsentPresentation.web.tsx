import { useEffect, useRef, type ReactNode } from 'react';

export function ConsentPresentation({ visible, label, children }: { visible: boolean; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!visible) return;
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, [visible]);
  if (!visible) return null;
  return (
    <dialog ref={ref} aria-label={label} onCancel={event => event.preventDefault()}
      style={{ position: 'fixed', inset: 0, margin: 0, padding: 0, border: 0, width: '100%',
        height: '100dvh', maxWidth: 'none', maxHeight: 'none', background: 'transparent' }}>
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>{children}</div>
    </dialog>
  );
}
