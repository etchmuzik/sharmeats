import { useCallback, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  confirmHandoffResponse,
  type ContactAnswer,
  getHandoffContact,
  type HandoffContact,
} from '../data/handoffContact';
import type { Address } from '../data/types';
import { useT } from '../i18n';
import { trackingCopy } from '../lib/trackingCopy';
import type { VerticalId } from '../data/types';
import { useDirection } from '../lib/direction';
import { useSession } from '../store/session';
import { font, radius } from '../theme';
import { IconLabel } from './IconLabel';
import { makeStyles } from '../themeProvider';

export function HandoffContactCard({ orderId, address, verticalId, restaurantId }: { orderId: string; address: Address; verticalId?: VerticalId; restaurantId?: string }) {
  const t = trackingCopy(useT(), verticalId, restaurantId);
  const dir = useDirection();
  const locale = useSession((s) => s.locale);
  const styles = useStyles();
  const [request, setRequest] = useState<HandoffContact | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = useRef(false);
  const writing = useRef(false);
  const reading = useRef<number | null>(null);
  const version = useRef(0);

  const refresh = useCallback(async () => {
    if (
      !shown.current || writing.current || reading.current !== null || AppState.currentState === 'background'
    ) return;
    const sequence = ++version.current;
    reading.current = sequence;
    try {
      const value = await getHandoffContact(orderId);
      if (shown.current && sequence === version.current) {
        setRequest(value);
        setUncertain(false);
      }
    } catch {
      if (shown.current && sequence === version.current) setUncertain(true);
    } finally {
      if (reading.current === sequence) reading.current = null;
    }
  }, [orderId]);

  useFocusEffect(useCallback(() => {
    shown.current = true;
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 15_000);
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      shown.current = false;
      reading.current = null;
      ++version.current;
      clearInterval(timer);
      foreground.remove();
    };
  }, [refresh]));

  async function answer(action: ContactAnswer) {
    if (!request || !request.actions.includes(action) || uncertain || writing.current) return;
    writing.current = true;
    setBusy(true);
    const sequence = ++version.current;
    try {
      const { current, confirmed } = await confirmHandoffResponse(request, action);
      if (shown.current && sequence === version.current) {
        setRequest(current);
        setUncertain(!confirmed && current?.id === request.id && current.status !== 'resolved');
      }
    } catch {
      if (shown.current && sequence === version.current) setUncertain(true);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  if (!request && !uncertain) return null;
  const time = request &&
    new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' }).format(
      new Date(request.deadline_at),
    );
  return (
    <View testID='order-handoff-contact' style={styles.card}>
      {request?.kind === 'restaurant_closed' && (
        <>
          <Text accessibilityRole='header' style={[styles.title, dir.text]}>{t('contact.pickupTitle')}</Text>
          <Text style={[styles.body, dir.text]}>{t('contact.pickupDelay')}</Text>
        </>
      )}
      {request?.kind === 'customer_unreachable' && (
        <>
          <Text accessibilityRole='header' style={[styles.title, dir.text]}>
            {t(
              request.status === 'resolved'
                ? 'contact.resolved'
                : request.status === 'contact_available'
                ? 'contact.availableSent'
                : 'contact.title',
            )}
          </Text>
          {request.status === 'awaiting_response' && (
            <>
              <Text style={[styles.body, dir.text]}>
                {t(
                  address.kind === 'hotel'
                    ? 'contact.hotel'
                    : address.kind === 'street'
                    ? 'contact.street'
                    : 'contact.other',
                )}
              </Text>
              <Text style={[styles.body, dir.text]}>{t('contact.deadline', { time: time ?? '' })}</Text>
            </>
          )}
          {request.status === 'contact_available' && (
            <Text style={[styles.body, dir.text]}>{t('contact.reconnectBy', { time: time ?? '' })}</Text>
          )}
          {request.response && request.status !== 'contact_available' && (
            <Text accessibilityLiveRegion='polite' style={[styles.body, dir.text]}>
              {t(request.response === 'available' ? 'contact.availableSent' : 'contact.helpSent')}
            </Text>
          )}
          {request.status === 'escalated' && (
            <Text accessibilityLiveRegion='polite' style={[styles.body, dir.text]}>
              {t('contact.escalated')}
            </Text>
          )}
        </>
      )}
      {uncertain && (
        <>
          <Text accessibilityRole='alert' style={[styles.body, dir.text]}>{t('contact.reconnect')}</Text>
          <Pressable
            accessibilityRole='button'
            style={styles.secondary}
            onPress={() => {
              void refresh();
            }}
          >
            <IconLabel icon="refresh" style={styles.secondaryText}>{t('common.retry')}</IconLabel>
          </Pressable>
        </>
      )}
      {!uncertain &&
        request?.actions.map((action) => (
          <Pressable
            key={action}
            accessibilityRole='button'
            accessibilityLabel={t(action === 'available' ? 'contact.available' : 'contact.help')}
            accessibilityState={{ busy, disabled: busy }}
            disabled={busy}
            onPress={() => {
              void answer(action);
            }}
            style={action === 'available' ? styles.primary : styles.secondary}
          >
            <IconLabel icon={action === 'available' ? 'check' : 'help'} style={action === 'available' ? styles.primaryText : styles.secondaryText}>
              {t(action === 'available' ? 'contact.available' : 'contact.help')}
            </IconLabel>
          </Pressable>
        ))}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  card: { marginBottom: 16, padding: 16, gap: 10, backgroundColor: c.seaSoft, borderRadius: radius.lg },
  title: { color: c.ink, fontSize: font.sizes.xl, fontWeight: font.weights.bold },
  body: { color: c.ink, fontSize: font.sizes.lg },
  primary: {
    backgroundColor: c.ink,
    borderRadius: radius.lg,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 9,
  },
  secondary: {
    borderWidth: 1,
    borderColor: c.ink,
    borderRadius: radius.lg,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 9,
  },
  primaryText: { color: c.onInk, fontWeight: font.weights.bold },
  secondaryText: { color: c.ink, fontWeight: font.weights.bold },
}));
