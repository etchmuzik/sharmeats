'use client';

import { useRef, type ReactNode } from 'react';

export default function GuideMenu({ label, children, code }: {
  label: string;
  children: ReactNode;
  code?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <div className={code ? 'sg-language' : 'sg-small-menu'}>
      <button type="button" aria-label={label} aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        {code && <span>{code}</span>}
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d={code ? 'm6 9 6 6 6-6' : 'M3 8h18M3 16h18'}/>
        </svg>
      </button>
      <dialog ref={dialog} aria-label={label} onClick={event => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}>
        <div className="sg-panel">
          <div className="sg-panel-head">
            <span>{label}</span>
            <form method="dialog">
              <button type="submit" aria-label={label + ' ×'}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M5 5l14 14M5 19 19 5"/>
                </svg>
              </button>
            </form>
          </div>
          {children}
        </div>
      </dialog>
    </div>
  );
}
