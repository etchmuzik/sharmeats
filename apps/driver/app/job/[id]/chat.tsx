import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chatSync, retryableSend } from '@sharmeats/order-chat';
import { useI18n } from '../../../src/i18n-context';
import { useAuth } from '../../../src/auth';
import { list, markRead, mergeMessages, send, subscribe, type OrderMessage } from '../../../src/messages';
import { font, radius, spacing } from '../../../src/theme';
import { useThemeColors } from '../../../src/themeProvider';
import { Icon } from '../../../src/components/Icon';
import { useToast } from '../../../src/components/Toast';

/**
 * In-app chat between the driver and the other order parties (customer /
 * restaurant). Mirrors the shared `order_messages` thread. The driver's own
 * messages render as the accent "mine" bubbles on the right.
 */
export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Thread key={id} id={id} />;
}

// Never carry a draft, retry key or history into another order.
function Thread({ id }: { id: string }) {
  const colors = useThemeColors();
  const { t, direction } = useI18n();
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
  const listRef = useRef<FlatList<OrderMessage>>(null);

  // A notification can cover this mounted chat. Stop reads until it regains focus.
  useFocusEffect(useCallback(() => {
    if (!id) return;
    setLoadFailed(false);
    const sync = chatSync({
      list: () => list(id),
      markRead: () => markRead(id),
      isMine: (m: OrderMessage) => m.sender_id === myId,
      isVisible: () => AppState.currentState === 'active',
      onMessages: (rows) => {
        setMessages((prev) => mergeMessages(prev, rows));
        setLoadFailed(false);
        setLoading(false);
      },
      onFirstReadFailed: () => { setLoadFailed(true); setLoading(false); },
    });
    const unsubscribe = subscribe(id, sync.refresh);
    const wake = AppState.addEventListener('change', (state) => { if (state === 'active') sync.refresh(); });
    return () => {
      sync.stop();
      wake.remove();
      unsubscribe();
    };
  }, [id, myId, attemptKey]));

  const onSend = useCallback(async () => {
    if (!id) return;
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setDraft('');
    try {
      const row = await send(id, body, attempt.current.idFor(body));
      attempt.current.sent();
      if (row) setMessages((prev) => mergeMessages(prev, [row]));
    } catch {
      setDraft(body); // restore so the driver doesn't lose their text
      toast(t('chat.sendError'), 'error');
    } finally {
      setSending(false);
    }
  }, [id, draft, sending, toast, t]);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.bg, direction: direction.direction }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      // The native Stack header sits above this view, so the screen already
      // starts below it — no manual offset to compensate for.
      keyboardVerticalOffset={0}
    >
      {loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => m.id}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.lg,
            gap: spacing.sm,
            flexGrow: 1,
          }}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          onLayout={() => listRef.current?.scrollToEnd({ animated: false })}
          ListEmptyComponent={loadFailed ? (
            <Pressable
              onPress={() => { setLoading(true); setAttemptKey((key) => key + 1); }}
              accessibilityRole="button"
              style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
            >
              <Text style={{ color: colors.accentText, textAlign: 'center' }}>
                {t('chat.loadError')} · {t('common.retry')}
              </Text>
            </Pressable>
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: spacing.xxxl }}>
              <Icon name="chat" size={40} color={colors.ink3} accessibilityLabel={t('chat.empty')} />
              <Text style={{ color: colors.ink2, marginTop: spacing.md, textAlign: 'center' }}>
                {t('chat.empty')}
              </Text>
              <Text style={{ color: colors.ink3, marginTop: 2, textAlign: 'center', fontSize: font.sizes.sm }}>
                {t('chat.emptyHint')}
              </Text>
            </View>
          )}
          renderItem={({ item }) => <Bubble message={item} mine={myId === item.sender_id} />}
        />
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
          borderTopWidth: 1,
          borderColor: colors.line,
          backgroundColor: colors.surface,
        }}
      >
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder={t('chat.inputPlaceholder')}
          placeholderTextColor={colors.ink3}
          multiline
          accessibilityLabel={t('chat.inputPlaceholder')}
          style={{
            flex: 1,
            textAlign: direction.textAlign,
            maxHeight: 120,
            minHeight: 44,
            backgroundColor: colors.bgSoft,
            borderRadius: radius.xl,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.md,
            paddingBottom: spacing.md,
            color: colors.ink,
            fontSize: font.sizes.base,
          }}
        />
        <Pressable
          onPress={onSend}
          disabled={sending || draft.trim().length === 0}
          accessibilityRole="button"
          accessibilityLabel={t('chat.sendA11y')}
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: draft.trim().length === 0 ? colors.line : colors.accent,
          }}
        >
          {sending ? (
            <ActivityIndicator color={colors.onAccent} />
          ) : (
            <Icon name="navigate" size={18} color={colors.onAccent} />
          )}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const chatRoleKey = {
  customer: 'chat.customer', driver: 'chat.driver', merchant_staff: 'chat.restaurant',
  restaurant: 'chat.restaurant', dispatcher: 'chat.support', admin: 'chat.support',
} as const satisfies Record<OrderMessage['sender_role'], string>;

function Bubble({ message, mine }: { message: OrderMessage; mine: boolean }) {
  const colors = useThemeColors();
  const { t, locale } = useI18n();
  return (
    <View style={{ alignItems: mine ? 'flex-end' : 'flex-start' }}>
      {!mine && (
        <Text style={{ fontSize: font.sizes.xs, color: colors.ink3, marginBottom: 2, marginLeft: spacing.sm }}>
          {t(chatRoleKey[message.sender_role])}
        </Text>
      )}
      <View
        style={{
          maxWidth: '80%',
          backgroundColor: mine ? colors.accent : colors.surface,
          borderWidth: mine ? 0 : 1,
          borderColor: colors.line,
          borderRadius: radius.xl,
          borderBottomRightRadius: mine ? radius.sm : radius.xl,
          borderBottomLeftRadius: mine ? radius.xl : radius.sm,
          paddingVertical: spacing.sm,
          paddingHorizontal: spacing.md,
        }}
      >
        <Text style={{ color: mine ? colors.onAccent : colors.ink, fontSize: font.sizes.base }}>
          {message.body}
        </Text>
      </View>
      <Text style={{ fontSize: font.sizes.xs, color: colors.ink3, marginTop: 2, marginHorizontal: spacing.sm }}>
        {formatTime(message.created_at, locale)}
      </Text>
    </View>
  );
}

/** Short HH:MM local time for a message timestamp; empty on parse failure. */
function formatTime(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}
