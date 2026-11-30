import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { getBusyWindow, setBusyWindow, type BusyWindow } from '../menu';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';
import { radius, spacing } from '../theme';
import { useToast } from './Toast';

export function BusyPrep({ restaurantId, editable }: { restaurantId: string; editable: boolean }) {
  const colors = useThemeColors();
  const { t, locale } = useLocale();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [window, setWindow] = useState<BusyWindow | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(Date.now);
  const sequence = useRef(0);
  const lock = useRef(false);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const value = await getBusyWindow(restaurantId);
      if (request === sequence.current) { setWindow(value); setFailed(false); setNow(Date.now()); }
    } catch {
      if (request === sequence.current) setFailed(true);
    }
  }, [restaurantId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (AppState.currentState === 'active') void load(); }, 60_000);
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void load(); });
    return () => { sequence.current++; clearInterval(timer); sub.remove(); };
  }, [load]);

  const until = window?.busy_until ? Date.parse(window.busy_until) : 0;
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setTimeout(() => setNow(Date.now()), until - Date.now());
    return () => clearTimeout(timer);
  }, [until]);
  const active = until > now && !!window?.busy_extra_minutes;
  const buttonStyle = { minHeight: 48, justifyContent: 'center' as const, paddingHorizontal: spacing.sm };
  async function apply(extra: number, duration: number) {
    if (!editable || lock.current) return;
    lock.current = true;
    setSaving(true);
    try {
      await setBusyWindow(restaurantId, extra, duration);
    } catch {
      toast(t('menu.busyUnconfirmed'), 'error');
    } finally {
      await load();
      lock.current = false;
      setSaving(false);
    }
  }
  const status = failed ? t('menu.busyUnknown') : !window ? t('menu.busyLoading') :
    active ? t('menu.busyUntil', { minutes: window.busy_extra_minutes, time: new Date(until).toLocaleTimeString(locale, { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' }) })
      : t('menu.busyStandard');
  return <View style={{ padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.surface, borderColor: colors.line, borderWidth: 1 }}>
    <Text style={{ color: colors.ink, fontWeight: '700' }}>{t('menu.busyTitle')}</Text>
    <Text accessibilityLiveRegion="polite" style={{ color: colors.ink2 }}>{status}</Text>
    {failed ? <Pressable accessibilityRole="button" style={buttonStyle} onPress={load}><Text style={{ color: colors.accentText }}>{t('home.retry')}</Text></Pressable> :
      editable && window ? <View>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={buttonStyle} onPress={() => setOpen(!open)}>
          <Text style={{ color: colors.accentText }}>{t('menu.busyChange')}</Text>
        </Pressable>
        {open && <View>
          <Text style={{ color: colors.ink2 }}>{t('menu.busyHelp')}</Text>
          {[15, 30].map(extra => <Pressable key={extra} accessibilityRole="button" disabled={saving} style={buttonStyle} onPress={() => apply(extra, 60)}>
            <Text style={{ color: colors.accentText }}>{t('menu.busyPreset', { minutes: extra })}</Text>
          </Pressable>)}
          {active && <Pressable accessibilityRole="button" disabled={saving} style={buttonStyle} onPress={() => apply(0, 60)}>
            <Text style={{ color: colors.accentText }}>{t('menu.busyClear')}</Text>
          </Pressable>}
        </View>}
      </View> : null}
  </View>;
}
