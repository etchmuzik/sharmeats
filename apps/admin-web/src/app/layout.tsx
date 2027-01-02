import type { Metadata, Viewport } from 'next';
import './globals.css';
import './shift/shift.css';
import { ToastProvider } from './Toast';
import { SentryInit } from './SentryInit';
import { OpsShell } from './OpsShell';

export const metadata: Metadata = {
  title: 'Sharm Eats — Ops',
  description: 'Dispatch board and live operations for Sharm Eats.',
};

export const viewport: Viewport = {
  themeColor: '#203d30',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SentryInit />
        <ToastProvider>
          <OpsShell>{children}</OpsShell>
        </ToastProvider>
      </body>
    </html>
  );
}
