import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AlertButton } from 'react-native';
import { usePathname } from 'expo-router';
import { useT } from '../i18n';
import { useDirection } from '../lib/direction';
import { useThemeColors } from '../themeProvider';
import { Icon } from './Icon';

type ShowAlert = (title: string, message?: string, buttons?: AlertButton[]) => void;
interface Notice { id: number; pathname: string; title: string; message?: string; buttons?: AlertButton[] }
const OrderAlertContext = createContext<ShowAlert | null>(null);

export function useOrderAlert(): ShowAlert {
  const show = useContext(OrderAlertContext);
  if (!show) throw new Error('Missing order alert provider');
  return show;
}

export function OrderAlertProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const nextId = useRef(0);
  const pathname = usePathname();
  const show = useCallback<ShowAlert>((title, message, buttons) => {
    const notice = { id: ++nextId.current, pathname, title, message, buttons };
    setNotices(queue => [...queue, notice]);
  }, [pathname]);
  useEffect(() => { setNotices(queue => queue.filter(n => n.pathname === pathname)); }, [pathname]);
  const notice = notices.find(n => n.pathname === pathname);
  return <OrderAlertContext.Provider value={show}>
    {children}
    {notice && <OrderDialog key={notice.id} notice={notice}
      close={() => setNotices(queue => queue.filter(n => n.id !== notice.id))} />}
  </OrderAlertContext.Provider>;
}

function OrderDialog({ notice, close }: { notice: Notice; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const acted = useRef(false);
  const heading = useId();
  const body = useId();
  const colors = useThemeColors();
  const { isRtl } = useDirection();
  const t = useT();
  const buttons = notice.buttons?.length ? notice.buttons : [{ text: t('common.back'), style: 'cancel' as const }];
  function choose(action?: AlertButton) {
    if (acted.current) return;
    acted.current = true;
    close();
    action?.onPress?.();
  }
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, []);
  return <dialog ref={ref} dir={isRtl ? 'rtl' : 'ltr'} role="alertdialog" aria-labelledby={heading}
    aria-describedby={notice.message ? body : undefined}
    onCancel={event => { event.preventDefault(); choose(buttons.find(b => b.style === 'cancel')); }}
    style={{ width: 'min(26rem, 85vw)', maxHeight: '80vh', boxSizing: 'border-box', overflow: 'auto',
      background: colors.surface, color: colors.ink, padding: 20, borderRadius: 16,
      border: '1px solid ' + colors.line, fontFamily: 'system-ui, sans-serif' }}>
    <h2 id={heading} style={{ margin: 0, fontSize: '1.25rem' }}>{notice.title}</h2>
    {notice.message && <p id={body} style={{ whiteSpace: 'pre-line', lineHeight: 1.5 }}>{notice.message}</p>}
    <div style={{ display: 'grid', gap: 8, marginTop: 16 }}>
      {buttons.map((button, index) => {
        const color = button.style === 'destructive' ? colors.red : colors.ink;
        const forward = isRtl ? 'chevronBack' : 'chevronForward';
        const icon = button.style === 'destructive' ? 'warning' : button.style === 'cancel' ? 'close' : forward;
        return (
          <button key={index} autoFocus={button.style === 'cancel'} onClick={() => choose(button)}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, font: 'inherit',
              fontWeight: 600, minHeight: 44, border: '1px solid ' + colors.line, borderRadius: 12,
              color, background: colors.bg, cursor: 'pointer' }}>
            <span aria-hidden="true"><Icon name={icon} size={18} color={color} /></span>
            {button.text}
          </button>
        );
      })}
    </div>
  </dialog>;
}
