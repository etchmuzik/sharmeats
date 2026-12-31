import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../../../src/auth';
import { useToast } from '../../../src/components/Toast';
import { Icon } from '../../../src/components/Icon';
import {
  listMessages,
  markThreadRead,
  mergeMessages,
  sendMessage,
  subscribeMessages,
  type MessageRole,
  type OrderMessage,
} from '../../../src/messages';
import { chatSync, retryableSend } from '@sharmeats/order-chat';
import { font, radius, spacing } from '../../../src/theme';
import { useThemeColors } from '../../../src/themeProvider';
import { useLocale } from '../../../src/locale';

const chatRoleKey = {
  customer: 'chat.customer', driver: 'chat.driver', merchant_staff: 'chat.restaurant',
  restaurant: 'chat.restaurant', dispatcher: 'chat.support', admin: 'chat.support',
} as const satisfies Record<MessageRole, string>;

/**
 * In-app order chat for the kitchen. The restaurant staffer's own messages are
 * the "mine" (violet, right-aligned) bubbles; customer/driver messages sit left.
 * Live via Realtime; the thread is marked read on open and on each new inbound.
 */
export default function Chat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Thread key={id} id={id} />;
}

// Never carry a draft, retry key or history into another order.
function Thread({ id }: { id: string }) {
  const colors = useThemeColors();
  const { t, locale, direction, isRtl } = useLocale();
  const insets = useSafeAreaInsets();
  const { session } = useAuth();
  const { toast } = useToast();
  const myId = session?.user?.id ?? null;

  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attemptKey, setAttemptKey] = useState(0);
  const attempt = useRef(retryableSend());
  const scrollRef = useRef<ScrollView | null>(null);

  const scrollToEnd = useCallback(() => {
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
  }, []);

  // A notification can cover this mounted chat. Stop reads until it regains focus.
  useFocusEffect(useCallback(() => {
    if (!id) return;
    setLoadFailed(false);
    const sync = chatSync({
      list: () => listMessages(id),
      markRead: () => markThreadRead(id),
      isMine: (m: OrderMessage) => m.sender_id === myId,
      isVisible: () => AppState.currentState === 'active',
      onMessages: (rows) => {
        setMessages((prev) => mergeMessages(prev, rows));
        setLoadFailed(false);
        setLoading(false);
      },
      onFirstReadFailed: () => { setLoadFailed(true); setLoading(false); },
    });
    const unsub = subscribeMessages(id, (row) => sync.receive([row]), sync.refresh);
    const wake = AppState.addEventListener('change', (state) => { if (state === 'active') sync.refresh(); });
    return () => {
      sync.stop();
      wake.remove();
      unsub();
    };
  }, [id, myId, attemptKey]));

  const send = useCallback(async () => {
    const body = draft.trim();
    if (!id || !body || sending) return;
    setSending(true);
    setDraft('');
    try {
      const row = await sendMessage(id, body, attempt.current.idFor(body));
      attempt.current.sent();
      setMessages((prev) => mergeMessages(prev, [row]));
    } catch {
      setDraft(body); // restore so the staffer can retry
      toast(t('chat.sendError'), 'error');
    } finally {
      setSending(false);
    }
  }, [id, draft, sending, toast, t]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, direction }}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        // The native Stack header sits above this view, so the screen already
        // starts below it — no manual offset to compensate for.
        keyboardVerticalOffset={0}
      >
        {loading ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : (
          <ScrollView
            ref={scrollRef}
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
            onContentSizeChange={scrollToEnd}
            keyboardShouldPersistTaps="handled"
          >
            {loadFailed ? (
              <Pressable
                onPress={() => { setLoading(true); setAttemptKey((key) => key + 1); }}
                accessibilityRole="button"
                style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: font.sizes.base, color: colors.accentText, textAlign: 'center' }}>
                  {t('chat.loadError')} · {t('home.retry')}
                </Text>
              </Pressable>
            ) : messages.length === 0 ? (
              <View style={{ alignItems: 'center', paddingVertical: spacing.xxxl * 2, gap: spacing.sm }}>
                <Icon name="chat" size={36} color={colors.ink3} accessibilityLabel={t('chat.empty')} />
                <Text style={{ fontSize: font.sizes.base, color: colors.ink2 }}>{t('chat.empty')}</Text>
                <Text style={{ fontSize: font.sizes.sm, color: colors.ink3, textAlign: 'center' }}>
                  {t('chat.emptyHint')}
                </Text>
              </View>
            ) : (
              messages.map((m) => {
                const mine = m.sender_id === myId;
                return (
                  <View
                    key={m.id}
                    style={{ alignItems: mine ? 'flex-end' : 'flex-start', maxWidth: '100%' }}
                  >
                    {!mine ? (
                      <Text style={{ fontSize: font.sizes.xs, color: colors.ink3, marginBottom: 2, marginLeft: spacing.sm }}>
                        {t(chatRoleKey[m.sender_role])}
                      </Text>
                    ) : null}
                    <View
                      style={{
                        maxWidth: '82%',
                        backgroundColor: mine ? colors.accent : colors.surface,
                        borderWidth: mine ? 0 : 1,
                        borderColor: colors.line,
                        borderRadius: radius.xl,
                        paddingHorizontal: spacing.md,
                        paddingVertical: spacing.sm,
                      }}
                    >
                      <Text style={{ fontSize: font.sizes.base, color: mine ? colors.onAccent : colors.ink }}>
                        {m.body}
                      </Text>
                    </View>
                    <Text style={{ fontSize: font.sizes.xs, color: colors.ink3, marginTop: 2, marginHorizontal: spacing.sm }}>
                      {new Date(m.created_at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
                    </Text>
                  </View>
                );
              })
            )}
          </ScrollView>
        )}

        {/* Composer */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-end',
            gap: spacing.sm,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.sm,
            paddingBottom: insets.bottom + spacing.sm,
            backgroundColor: colors.surface,
            borderTopWidth: 1,
            borderTopColor: colors.line,
          }}
        >
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder={t('chat.inputPlaceholder')}
            accessibilityLabel={t('chat.inputPlaceholder')}
            placeholderTextColor={colors.ink3}
            multiline
            style={{
              flex: 1,
              textAlign: isRtl ? 'right' : 'left',
              maxHeight: 120,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.xl,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
              backgroundColor: colors.bg,
              color: colors.ink,
              fontSize: font.sizes.base,
            }}
          />
          <Pressable
            onPress={send}
            disabled={sending || !draft.trim()}
            accessibilityRole="button"
            accessibilityLabel={t('chat.sendA11y')}
            style={{
              width: 44,
              height: 44,
              borderRadius: radius.pill,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: draft.trim() ? colors.accent : colors.line,
            }}
          >
            {sending ? (
              <ActivityIndicator color={colors.onAccent} />
            ) : (
              <Icon name="send" size={20} color={colors.onAccent} accessibilityLabel={t('chat.send')} />
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}
