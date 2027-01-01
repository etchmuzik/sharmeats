import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../../src/components/Icon';
import { font, radius } from '../../../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../../../src/themeProvider';
import { useT } from '../../../src/i18n';
import { trackingCopy } from '../../../src/lib/trackingCopy';
import type { Order } from '../../../src/data/types';
import { useDirection } from '../../../src/lib/direction';
import { mergeMessages } from '../../../src/lib/orderExperience';
import { chatSync, retryableSend } from '@sharmeats/order-chat';
import { tap } from '../../../src/haptics';
import { db } from '../../../src/data';
import type { MessageSenderRole, OrderMessage } from '../../../src/data/types';

// Human label for who sent a message (customer's own messages show as "You").
const roleLabelKey: Record<MessageSenderRole, string> = {
  customer: 'chat.you',
  driver: 'chat.driver',
  merchant_staff: 'chat.restaurant',
  admin: 'chat.support',
};

export default function OrderChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Thread key={id} orderId={id} />;
}

function Thread({ orderId }: { orderId: string }) {
  const colors = useThemeColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [venue, setVenue] = useState<Pick<Order, 'verticalId' | 'restaurantId'>>();
  const t = trackingCopy(useT(), venue?.verticalId, venue?.restaurantId);
  const dir = useDirection();
  const listRef = useRef<FlatList<OrderMessage>>(null);

  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const input = useRef<TextInput>(null);
  const attempt = useRef(retryableSend());

  useEffect(() => {
    let active = true;
    // Do not delay loading messages if the order lookup is unavailable.
    db.orders.get(orderId).then(order => {
      if (active && order) setVenue({ verticalId: order.verticalId, restaurantId: order.restaurantId });
    }).catch(() => {});
    return () => { active = false; };
  }, [orderId, revision]);

  const upsert = useCallback((incoming: OrderMessage) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === incoming.id)) return prev;
      return [...prev, incoming].sort((a, b) => a.createdAt - b.createdAt);
    });
  }, []);

  // A notification can cover a mounted chat with another order. Only the
  // focused screen should read the thread, including when the app wakes up.
  useFocusEffect(useCallback(() => {
    setReadFailed(false);
    const sync = chatSync({
      list: () => db.messages.list(orderId),
      markRead: () => db.messages.markRead(orderId),
      isMine: (m: OrderMessage) => m.senderRole === 'customer',
      isVisible: () => AppState.currentState === 'active',
      onMessages: rows => { setMessages(previous => mergeMessages(previous, rows)); setReadFailed(false); setLoading(false); },
      onFirstReadFailed: () => { setReadFailed(true); setLoading(false); },
    });
    // Live updates while the screen is open.
    const unsub = db.messages.subscribe(orderId, m => sync.receive([m]));
    // A phone that slept can hold a dead connection for most of a minute.
    const wake = AppState.addEventListener('change', state => { if (state === 'active') sync.refresh(); });
    return () => {
      sync.stop();
      wake.remove();
      unsub();
    };
  }, [orderId, revision]));

  useEffect(() => {
    if (messages.length > 0) {
      requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
    }
  }, [messages.length]);

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    tap();
    setSending(true);
    setSendFailed(false);
    try {
      const msg = await db.messages.send(orderId, body, attempt.current.idFor(body));
      attempt.current.sent();
      upsert(msg);
      setDraft('');
    } catch {
      setSendFailed(true);
    } finally {
      setSending(false);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <ThemedStatusBar />
      <View style={[styles.header, dir.row, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => router.back()} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('common.back')}>
          <Icon name={dir.isRtl ? 'chevronForward' : 'chevronBack'} size={26} color={colors.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{t('chat.title')}</Text>
        <View style={{ width: 26 }} />
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={insets.top + 44}>
        <Text style={[styles.context, dir.text]}>{t('chat.audience')}</Text>
        {readFailed && <Pressable style={styles.retry} accessibilityRole="button" onPress={() => { setLoading(true); setRevision(r => r + 1); }}>
          <Text style={[styles.retryText, dir.text]}>{t('chat.loadFailed')} · {t('common.retry')}</Text>
        </Pressable>}
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.accent} />
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(m) => m.id}
            contentContainerStyle={{ padding: 16, paddingBottom: 12, gap: 8 }}
            ListEmptyComponent={readFailed ? null :
              <View style={styles.emptyWrap}>
                <Text style={[styles.emptyText, dir.text]}>{t('chat.empty')}</Text>
              </View>
            }
            renderItem={({ item }) => {
              const mine = item.senderRole === 'customer';
              return (
                <View style={[styles.bubbleRow, mine ? styles.rowMine : styles.rowTheirs]}>
                  <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
                    {!mine && <Text style={styles.senderLabel}>{t(roleLabelKey[item.senderRole])}</Text>}
                    <Text style={[styles.bubbleText, mine && { color: colors.onAccent }]}>{item.body}</Text>
                  </View>
                </View>
              );
            }}
          />
        )}

        {sendFailed && <Text accessibilityRole="alert" style={[styles.context, dir.text]}>{t('chat.sendFailed')}</Text>}
        {!draft && !sending && <ScrollView horizontal keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0 }} contentContainerStyle={[styles.replies, dir.row]} showsHorizontalScrollIndicator={false}>
          {['chat.reception', 'chat.gate', 'chat.arrival'].map(key => (
            <Pressable key={key} accessibilityRole="button" style={styles.reply}
              onPress={() => { setDraft(t(key)); input.current?.focus(); }}>
              <Text style={styles.retryText}>{t(key)}</Text>
            </Pressable>
          ))}
        </ScrollView>}
        <View style={[styles.composer, dir.row, { paddingBottom: insets.bottom + 8 }]}>
          <TextInput
            ref={input}
            editable={!sending}
            style={[styles.input, dir.text]}
            value={draft}
            onChangeText={text => { setDraft(text); setSendFailed(false); }}
            placeholder={t('chat.placeholder')}
            placeholderTextColor={colors.ink3}
            multiline
            maxLength={2000}
            accessibilityLabel={t('chat.placeholder')}
          />
          <Pressable
            onPress={send}
            disabled={!draft.trim() || sending}
            accessibilityRole="button"
            accessibilityLabel={t('chat.send')}
            accessibilityState={{ disabled: !draft.trim() || sending, busy: sending }}
            style={[styles.sendBtn, { backgroundColor: draft.trim() ? colors.accent : colors.line }]}>
            {sending ? <ActivityIndicator color={colors.onAccent} /> : <Icon name="send" size={20} color={colors.onAccent} />}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  headerTitle: { fontSize: font.sizes['2xl'], fontWeight: font.weights.bold, color: colors.ink },
  context: { color: colors.ink2, paddingHorizontal: 16, paddingVertical: 8, fontSize: font.sizes.md },
  retry: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  retryText: { color: colors.accentText, fontWeight: font.weights.semibold },
  replies: { gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  reply: { backgroundColor: colors.accentSoft, borderRadius: radius.pill, minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 },
  emptyWrap: { paddingTop: 60, alignItems: 'center' },
  emptyText: { color: colors.ink3, fontSize: font.sizes.lg, textAlign: 'center', paddingHorizontal: 40 },
  bubbleRow: { flexDirection: 'row' },
  rowMine: { justifyContent: 'flex-end' },
  rowTheirs: { justifyContent: 'flex-start' },
  bubble: { maxWidth: '80%', borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10 },
  bubbleMine: { backgroundColor: colors.accent, borderBottomRightRadius: 4 },
  bubbleTheirs: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderBottomLeftRadius: 4 },
  senderLabel: { fontSize: font.sizes.xs, fontWeight: font.weights.bold, color: colors.sea, marginBottom: 2 },
  bubbleText: { fontSize: font.sizes.lg, color: colors.ink, lineHeight: 22 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    minHeight: 44,
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: font.sizes.lg,
    color: colors.ink,
  },
  sendBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
}));
