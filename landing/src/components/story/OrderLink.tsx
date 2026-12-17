'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';

type Device = 'ios' | 'android' | 'desktop';

export default function OrderLink({ iphone, android, order, text, children }: {
  iphone: string;
  android: boolean;
  order: string;
  text: string;
  children?: ReactNode;
}) {
  // Render a working order page link on the server, then choose the device.
  const [device, setDevice] = useState<Device>();
  useEffect(() => {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
    setDevice(ios ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'desktop');
  }, []);

  const className = children ? 'order pill' : 'app-link';
  const label = <>{text} {children}</>;
  // The iOS destination is an Apache redirect outside the Next.js router.
  if (device === 'ios') return <a className={className} href={iphone}>{label}</a>;

  return <Link className={className} href={device === 'android' && android ? order + '#android' : order}
    onClick={event => {
      if (device !== 'desktop' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const panel = document.querySelector<HTMLDialogElement>('#story #download');
      if (!panel) return;
      event.preventDefault();
      event.currentTarget.closest('dialog')?.close();
      panel.showModal();
    }}>{label}</Link>;
}
