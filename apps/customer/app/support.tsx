import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../src/components/Icon';
import { font, radius } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT } from '../src/i18n';
import { useDirection } from '../src/lib/direction';
import { isOrderSupportReason, submitOrderReport } from '../src/lib/orderSupport';
import { tap } from '../src/haptics';
import { db } from '../src/data';
import type { OrderMessage } from '../src/data/types';

// Live support chat with the Sharm Eats team. Mirrors the order chat screen.
export default function SupportScreen() {
  const colors = useThemeColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const t = useT();
  const dir = useDirection();
  const { orderId, orderCode, caseId, reason } = useLocalSearchParams<{
    orderId?: string; orderCode?: string; caseId?: string; reason?: string;
  }>();
  const caseContext = typeof orderId === 'string' && typeof caseId === 'string' && isOrderSupportReason(reason)
    ? { orderId, caseId, reason } : null;
  const listRef = useRef<FlatList<OrderMessage>>(null);

  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const locked = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [historyError, setHistoryError] = useState(false);
  const [sendError, setSendError] = useState<'sendError' | 'caseClosed' | null>(null);

  const upsert = useCallback((m: OrderMessage) => {
    setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m].sort((a, b) => a.createdAt - b.createdAt)));
  }, []);

  useEffect(() => {
    let active = true;
    setHistoryError(false);
    let unsub: (() => void) | undefined;
    (async () => {
      try {
        const userId = await db.auth.currentUserId();
        if (!userId) throw new Error('AUTH_REQUIRED');
        if (!active) return;
        unsub = db.support.subscribe(userId, (m) => {
          if (!active) return;
          upsert(m);
          if (m.senderRole !== 'customer') void db.support.markRead().catch(() => { if (active) setHistoryError(true); });
        });
        const history = await db.support.list(userId);
        if (active) {
          setMessages(previous => [...new Map([...history, ...previous].map(m => [m.id, m])).values()].sort((a, b) => a.createdAt - b.createdAt));
          await db.support.markRead();
        }
      } catch {
        if (active) setHistoryError(true);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
      unsub?.();
    };
  }, [upsert, attempt]);

  useEffect(() => {
    if (messages.length > 0) requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
  }, [messages.length]);

  const send = async () => {
    const body = draft.trim();
    if (!body || locked.current) return;
    locked.current = true;
    tap();
    setSending(true);
    setSendError(null);
    try {
      if (caseContext) {
        const receipt = await submitOrderReport(await db.auth.currentUserId(), { ...caseContext, body }, db.support.postOrderReport);
        upsert(receipt.message);
      } else {
        upsert(await db.support.send(body));
      }
      setDraft('');
    } catch (error) {
      const message = error && typeof error === 'object' && 'message' in error ? error.message : '';
      setSendError(message === 'CASE_UNAVAILABLE' ? 'caseClosed' : 'sendError');
    } finally {
      locked.current = false;
      setSending(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ThemedStatusBar />
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => router.back()} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('common.back')}>
          <Icon name="chevronBack" size={26} color={colors.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{t('support.title')}</Text>
        <View style={{ width: 26 }} />
      </View>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.top + 44}>
        {caseContext && <Text style={[styles.context, dir.text]}>{t('orderHelp.title', { code: orderCode ?? '' })} · {t('orderHelp.' + caseContext.reason)}</Text>}
        {historyError && <View style={styles.feedback}>
          <Text accessibilityRole="alert" style={[styles.introText, dir.text]}>{t('orderHelp.loadError')}</Text>
          <Pressable accessibilityRole="button" style={styles.retry} onPress={() => setAttempt(n => n + 1)}>
            <Text style={styles.retryText}>{t('common.retry')}</Text>
          </Pressable>
        </View>}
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
            ListHeaderComponent={
              <View style={styles.introCard}>
                <Text style={[styles.introText, dir.text]}>{t('support.intro')}</Text>
              </View>
            }
            renderItem={({ item }) => {
              const mine = item.senderRole === 'customer';
              return (
                <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
                  <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
                    {!mine && <Text style={styles.senderLabel}>{t('support.team')}</Text>}
                    <Text style={[styles.bubbleText, mine && { color: colors.onAccent }]}>{item.body}</Text>
                  </View>
                </View>
              );
            }}
          />
        )}

        {sendError && <View style={styles.feedback}>
          <Text accessibilityRole="alert" style={[styles.introText, dir.text]}>{t('orderHelp.' + sendError)}</Text>
          {sendError === 'caseClosed' && caseContext && <Pressable accessibilityRole="button" style={styles.retry}
            onPress={() => router.replace({ pathname: '/help', params: { orderId: caseContext.orderId } })}>
            <Text style={styles.retryText}>{t('orderHelp.report')}</Text>
          </Pressable>}
        </View>}
        <View style={[styles.composer, dir.row, { paddingBottom: insets.bottom + 8 }]}>
          <TextInput
            style={[styles.input, dir.text]}
            value={draft}
            onChangeText={setDraft}
            placeholder={t('support.placeholder')}
            placeholderTextColor={colors.ink3}
            multiline
            editable={!sending}
            maxLength={caseContext ? 1800 : 2000}
            accessibilityLabel={t('support.placeholder')}
          />
          <Pressable
            onPress={send}
            disabled={!draft.trim() || sending}
            accessibilityRole="button"
            accessibilityLabel={t('chat.send')}
            style={[styles.sendBtn, { backgroundColor: draft.trim() ? colors.accent : colors.line }]}>
            {sending ? <ActivityIndicator color={colors.onAccent} /> : <Icon name="send" size={20} color={colors.onAccent} />}
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  context: { backgroundColor: colors.seaSoft, color: colors.ink, fontSize: font.sizes.lg, padding: 12 },
  feedback: { backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 4 },
  retry: { minHeight: 44, justifyContent: 'center' },
  retryText: { color: colors.sea, fontSize: font.sizes.lg, fontWeight: font.weights.bold },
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
  introCard: { backgroundColor: colors.seaSoft, borderRadius: radius.lg, padding: 14, marginBottom: 4 },
  introText: { color: colors.ink2, fontSize: font.sizes.base, lineHeight: 20 },
  row: { flexDirection: 'row' },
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
