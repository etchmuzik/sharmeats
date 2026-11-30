import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Job } from '../jobs';
import { getHandoffIssue, reportHandoffIssue, reportKind, respondToHandoffIssue, type HandoffIssue } from '../handoffIssue';
import { useI18n } from '../i18n-context';
import { useThemeColors } from '../themeProvider';
import { font, radius, spacing } from '../theme';

const copy = {
  en: {
    restaurant_closed: 'Restaurant appears closed', customer_unreachable: 'Can’t reach the customer',
    restaurantPrompt: 'Ask the restaurant to confirm that someone is available for pickup.',
    customerPrompt: 'Ask the customer to meet you or request help. Keep the order with you.',
    send: 'Send request', cancel: 'Go back', retry: 'Try again',
    awaiting_response: 'Waiting for a reply', contact_available: 'They’re available to meet',
    escalated: 'Operations is following up', resolved: 'Handoff issue resolved',
    available: 'They confirmed they’re available.', need_help: 'They requested help from operations.',
    contact_restored: 'I’ve made contact', still_blocked: 'I still need help',
    deadline: 'Automatic follow-up at', error: 'Couldn’t verify the handoff update. Check your connection and try again.',
  },
  ar: {
    restaurant_closed: 'المطعم يبدو مغلقًا', customer_unreachable: 'مش قادر أوصل للعميل',
    restaurantPrompt: 'اطلب من المطعم تأكيد وجود شخص لتسليم الطلب.',
    customerPrompt: 'اطلب من العميل مقابلتك أو طلب المساعدة. خلّي الطلب معاك.',
    send: 'إرسال الطلب', cancel: 'رجوع', retry: 'حاول مرة أخرى',
    awaiting_response: 'بانتظار الرد', contact_available: 'تم تأكيد إمكانية المقابلة',
    escalated: 'فريق العمليات يتابع المشكلة', resolved: 'تم حل مشكلة التسليم',
    available: 'الطرف الآخر أكّد إنه متاح للمقابلة.', need_help: 'الطرف الآخر طلب مساعدة فريق العمليات.',
    contact_restored: 'تمكنت من التواصل', still_blocked: 'ما زلت بحاجة للمساعدة',
    deadline: 'المتابعة التلقائية الساعة', error: 'تعذر تأكيد تحديث التسليم. تحقق من الاتصال وحاول مرة أخرى.',
  },
} as const;

export function DriverHandoffPanel({ job, profileId, stale, refreshJob }: {
  job: Job; profileId: string; stale: boolean; refreshJob: () => Promise<void>;
}) {
  const { locale, direction } = useI18n();
  const c = copy[locale];
  const colors = useThemeColors();
  const kind = reportKind(job.status);
  const [issue, setIssue] = useState<HandoffIssue | null>(null);
  const [verified, setVerified] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const sending = useRef(false);

  const read = useCallback(async () => {
    if (sending.current) return;
    const current = ++sequence.current;
    try {
      const result = await getHandoffIssue(job.id);
      if (current !== sequence.current) return;
      setIssue(result);
      setVerified(true);
      setError(false);
    } catch {
      if (current === sequence.current) { setVerified(false); setError(true); }
    }
  }, [job.id]);
  useEffect(() => {
    if (!kind || stale) return;
    void read();
    const timer = setInterval(() => void read(), 12_000);
    return () => { clearInterval(timer); ++sequence.current; };
  }, [kind, stale, job.handoffIssueId, read]);

  async function submit(action: 'report' | 'contact_restored' | 'still_blocked') {
    if (sending.current || stale || !verified || !kind) return;
    sending.current = true;
    const attempt = ++sequence.current;
    setBusy(true);
    try {
      const result = action === 'report' ? await reportHandoffIssue(profileId, job.id, kind, issue?.id ?? null)
        : issue ? await respondToHandoffIssue(issue, action) : null;
      if (attempt !== sequence.current) return;
      setIssue(result);
      setError(false);
      setConfirming(false);
      await refreshJob();
    } catch {
      if (attempt === sequence.current) { setError(true); setVerified(false); }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  if (!kind || stale) return null;
  const active = issue && issue.status !== 'resolved' ? issue : null;
  const para = { color: colors.ink2, textAlign: direction.textAlign, writingDirection: direction.writingDirection };
  function button(label: string, onPress: () => void, primary = false) {
    return <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={onPress}
      style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.md,
        backgroundColor: primary ? colors.accent : colors.bgSoft }}>
      <Text style={{ ...para, color: primary ? colors.onAccent : colors.accentText, fontWeight: '700' }}>{label}</Text>
    </Pressable>;
  }
  if (!verified && !error) return null;
  return <View style={{ marginTop: spacing.lg, padding: spacing.lg, gap: spacing.sm, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.line, borderRadius: radius.lg }}>
    {active && <>
      <Text accessibilityRole="header" style={{ ...para, color: colors.ink, fontWeight: '700', fontSize: font.sizes.lg }}>{c[active.kind]}</Text>
      <Text accessibilityLiveRegion="polite" style={para}>{c[active.status]}</Text>
      {active.response && <Text style={para}>{c[active.response]}</Text>}
      {active.status === 'awaiting_response' && <Text style={para}>{c.deadline} {new Date(active.deadline_at).toLocaleTimeString(locale, {hour: 'numeric', minute: '2-digit'})}</Text>}
    </>}
    {error ? <>
      <Text accessibilityLiveRegion="polite" style={para}>{c.error}</Text>
      {button(c.retry, () => void read())}
    </> : active ? <>
      {active.actions.includes('contact_restored') && button(c.contact_restored, () => void submit('contact_restored'), true)}
      {active.actions.includes('still_blocked') && button(c.still_blocked, () => void submit('still_blocked'))}
    </> : confirming ? <>
      <Text style={para}>{kind === 'restaurant_closed' ? c.restaurantPrompt : c.customerPrompt}</Text>
      {button(c.send, () => void submit('report'), true)}
      {button(c.cancel, () => setConfirming(false))}
    </> : button(c[kind], () => setConfirming(true))}
  </View>;
}
