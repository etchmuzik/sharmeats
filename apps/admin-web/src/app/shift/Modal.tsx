import { useEffect, useRef, type ReactNode } from 'react';
import { useOpsLanguage } from '@/lib/opsLanguage';

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { arabic, label } = useOpsLanguage();
  useEffect(() => {
    const node = dialog.current!;
    const last = document.activeElement;
    node.showModal();
    return () => {
      node.close();
      if (last instanceof HTMLElement && last.isConnected) last.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="shift-modal" lang={arabic ? 'ar' : 'en'} dir={arabic ? 'rtl' : 'ltr'}
    aria-label={title} onCancel={e => { e.preventDefault(); close(); }}>
    <header><h2>{title}</h2><button type="button" onClick={close}>{label('Close','إغلاق')}</button></header>
    {children}
  </dialog>;
}

export function Pager({ page, more, go }: { page: number; more: boolean; go: (page: number) => void }) {
  const { label } = useOpsLanguage();
  if (!page && !more) return null;
  return <div className="shift-actions">
    <button type="button" disabled={!page} onClick={() => go(page-1)}>{label('Previous','السابق')}</button>
    <span>{label('Page','صفحة')} {page+1}</span>
    <button type="button" disabled={!more} onClick={() => go(page+1)}>{label('Next','التالي')}</button>
  </div>;
}
