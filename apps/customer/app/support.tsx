import { useCallback, useEffect, useRef, useState } from 'react';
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
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrderSupportThreads } from '../src/components/OrderSupportThreads';
import { IconLabel } from '../src/components/IconLabel';
import { Icon } from '../src/components/Icon';
import { font, radius } from '../src/theme';
import { ThemedStatusBar, makeStyles, useThemeColors } from '../src/themeProvider';
import { useT } from '../src/i18n';
import { useDirection } from '../src/lib/direction';
import { submitOrderReport, type OrderSupportCase } from '../src/lib/orderSupport';
import { tap } from '../src/haptics';
import { db } from '../src/data';
import type { OrderMessage } from '../src/data/types';

// Live support chat with the Sharm Eats team. Mirrors the order chat screen.
export default function SupportScreen() {
  const { caseId } = useLocalSearchParams<{ caseId?: string }>();
  return typeof caseId === 'string' && caseId
    ? <CaseLoader key={caseId} caseId={caseId} />
    : <Conversation key="general" entry={null} />;
}

function CaseLoader({ caseId }: { caseId: string }) {
  const [entry, setEntry] = useState<OrderSupportCase | null>(null);
  const [state, setState] = useState<'loading'|'ready'|'missing'|'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const t = useT();
  const router = useRouter();
  const styles = useStyles();
  useFocusEffect(useCallback(() => {
    let active = true;
    let sequence = 0;
    async function load() {
      if (AppState.currentState === 'background') return;
      const request = ++sequence;
      try {
        const uid = await db.auth.currentUserId();
        if (!uid) throw new Error('AUTH_REQUIRED');
        const [row] = await db.support.cases(uid, { caseId });
        if (active && request === sequence) { setEntry(row ?? null); setState(row ? 'ready' : 'missing'); }
      } catch {
        if (active && request === sequence) setState(previous => previous === 'ready' ? previous : 'error');
      }
    }
    void load();
    const timer = setInterval(() => { void load(); }, 20_000);
    const foreground = AppState.addEventListener('change', value => { if (value === 'active') void load(); });
    return () => { active = false; clearInterval(timer); foreground.remove(); };
  }, [caseId, attempt]));
  if (state === 'ready' && entry) return <Conversation key={caseId} entry={entry} />;
  return <View style={styles.center}>
    {state === 'loading' ? <ActivityIndicator /> : <>
      <Text accessibilityRole="alert" style={styles.introText}>{t(state === 'error' ? 'orderHelp.loadError' : 'order.notFoundBody')}</Text>
      {state === 'error' && <Pressable style={styles.retry} accessibilityRole="button" onPress={() => setAttempt(n=>n+1)}>
        <IconLabel icon="refresh" style={styles.retryText}>{t('common.retry')}</IconLabel></Pressable>}
      <Pressable style={styles.retry} accessibilityRole="button" onPress={() => router.replace('/support')}>
        <IconLabel icon="chat" style={styles.retryText}>{t('support.title')}</IconLabel></Pressable>
    </>}
  </View>;
}

function Conversation({ entry }: { entry: OrderSupportCase | null }) {
  const colors = useThemeColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const t = useT();
  const dir = useDirection();
  const caseId = entry?.id ?? null;
  const closed = entry !== null && (!entry.reason || entry.status === 'resolved' || entry.status === 'closed');
  const caseContext = entry?.reason && { orderId: entry.orderId, caseId: entry.id, reason: entry.reason };
  const [historyPage, setHistoryPage] = useState(0);
  const [hasOlder, setHasOlder] = useState(false);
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

  useFocusEffect(useCallback(() => {
    let active = true;
    let foreground: ReturnType<typeof AppState.addEventListener> | undefined;
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let version = 0;
    async function start() {
      const userId = await db.auth.currentUserId();
      if (!userId) throw new Error('AUTH_REQUIRED');
      if (!active) return;
      const refresh = async () => {
        if (!active || AppState.currentState === 'background') return;
        const request = ++version;
        try {
          const rows = await db.support.list(userId, caseId, historyPage * 100);
          if (!active || request !== version) return;
          setMessages(rows);
          setHasOlder(rows.length === 100);
          const unread = rows.filter(m => m.senderRole !== 'customer' && !m.readAt).map(m => m.id);
          await db.support.markRead(caseId, unread);
          if (active && request === version) setHistoryError(false);
        } catch { if (active && request === version) setHistoryError(true); }
        finally { if (active && request === version) setLoading(false); }
      };
      unsubscribe = db.support.subscribe(userId, () => { void refresh(); });
      timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 20_000);
      foreground = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
      await refresh();
    }
    setLoading(true);
    void start().catch(() => { if (active) { setLoading(false); setHistoryError(true); } });
    return () => { active = false; unsubscribe?.(); clearInterval(timer); foreground?.remove(); };
  }, [caseId, historyPage, attempt]));

  useEffect(() => {
    if (messages.length > 0) requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
  }, [messages.length]);

  const send = async () => {
    const body = draft.trim();
    if (!body || locked.current || closed) return;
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
      setHistoryPage(0);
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
      <View style={[styles.header, dir.row, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => {
          if (router.canGoBack()) router.back();
          else if (entry) router.replace({ pathname: '/order/[id]', params: { id: entry.orderId } });
          else router.replace('/(tabs)/profile');
        }} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('common.back')}>
          <Icon name={dir.isRtl ? 'chevronForward' : 'chevronBack'} size={26} color={colors.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{t('support.title')}</Text>
        <View style={{ width: 26 }} />
      </View>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.top + 44}>
        {entry && <Text style={[styles.context, dir.text]}>{t('orderHelp.title', { code: entry.orderCode })} · {t('orderHelp.' + (entry.reason ?? 'other'))}</Text>}
        {historyError && <View style={styles.feedback}>
          <Text accessibilityRole="alert" style={[styles.introText, dir.text]}>{t('orderHelp.loadError')}</Text>
          <Pressable accessibilityRole="button" style={styles.retry} onPress={() => setAttempt(n => n + 1)}>
            <IconLabel icon="refresh" style={styles.retryText}>{t('common.retry')}</IconLabel>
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
                {!caseId && <OrderSupportThreads />}
                {hasOlder && <Pressable style={styles.retry} accessibilityRole="button" onPress={() => setHistoryPage(p => p + 1)}>
                  <IconLabel icon="history" style={styles.retryText}>{t('inbox.loadMore')}</IconLabel>
                </Pressable>}
                {historyPage > 0 && <Pressable style={styles.retry} accessibilityRole="button" onPress={() => setHistoryPage(0)}>
                  <IconLabel icon={dir.isRtl ? 'chevronForward' : 'chevronBack'} style={styles.retryText}>{t('common.back')}</IconLabel>
                </Pressable>}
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

        {(sendError || closed) && <View style={styles.feedback}>
          <Text accessibilityRole="alert" style={[styles.introText, dir.text]}>{t('orderHelp.' + (closed ? 'caseClosed' : sendError))}</Text>
          {(closed || sendError === 'caseClosed') && entry && <Pressable accessibilityRole="button" style={styles.retry}
            onPress={() => router.replace({ pathname: '/help', params: { orderId: entry.orderId } })}>
            <IconLabel icon="edit" style={styles.retryText}>{t('orderHelp.report')}</IconLabel>
          </Pressable>}
        </View>}
        {!closed && <View style={[styles.composer, dir.row, { paddingBottom: insets.bottom + 8 }]}>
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
            accessibilityState={{ disabled: !draft.trim() || sending, busy: sending }}
            style={[styles.sendBtn, { backgroundColor: draft.trim() ? colors.accent : colors.line }]}>
            {sending ? <ActivityIndicator color={colors.onAccent} /> : <Icon name="send" size={20} color={colors.onAccent} />}
          </Pressable>
        </View>}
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
