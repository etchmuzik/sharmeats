import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { getSupabase } from '../supabase';
import { useLocale } from '../locale';
import { useThemeColors } from '../themeProvider';
import { spacing } from '../theme';

type Issue = {id: string; kind: string; status: string; response: string | null; deadline_at: string; actions: string[]};

export function HandoffRequest({orderId, issueId}: {orderId: string; issueId: string}) {
  const {locale, direction} = useLocale();
  const colors = useThemeColors();
  const text = (en: string, ar: string) => locale === 'ar' ? ar : en;
  const [issue, setIssue] = useState<Issue | null>();
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const writing = useRef(false);
  useEffect(() => {
    let active = true;
    async function read() {
      if (writing.current) return;
      const request = ++generation.current;
      try {
        const {data,error} = await getSupabase().rpc('get_order_handoff_issue', {p_order_id: orderId});
        if (error) throw error;
        if (active && request === generation.current) {
          setIssue(data?.id === issueId && data.kind === 'restaurant_closed' ? data : null);
          setFailed(false);
        }
      } catch { if (active && request === generation.current) setFailed(true); }
    }
    void read();
    const timer = setInterval(read,15_000);
    return () => { active = false; clearInterval(timer); };
  }, [orderId,issueId,refresh]);

  async function respond(action: 'available' | 'need_help') {
    if (writing.current || !issue?.actions.includes(action)) return;
    writing.current = true;
    generation.current++;
    setSaving(true);
    try {
      const {data,error} = await getSupabase().rpc('respond_order_handoff_issue',{p_issue_id:issueId,p_action:action});
      if (error || data?.id !== issueId) throw error ?? new Error('Missing handoff receipt');
      setIssue(data);
      setFailed(false);
    } catch { setFailed(true); }
    finally { writing.current = false; setSaving(false); }
  }
  function button(label: string, press: () => void) {
    return <Pressable accessibilityRole="button" disabled={saving} accessibilityState={{disabled:saving}} onPress={press}
      style={{minHeight:44,justifyContent:'center',paddingHorizontal:spacing.sm, backgroundColor:colors.accentSoft}}>
      <Text style={{color:colors.accentText,fontWeight:'700'}}>{label}</Text>
    </Pressable>;
  }
  if (issue === null || issue?.status === 'resolved') return null;
  return <View style={{gap:spacing.xs,borderColor:colors.line,borderWidth:1,padding:spacing.sm,direction}}>
    <Text style={{color:colors.ink,fontWeight:'700'}}>{text('Driver needs pickup confirmation','السائق يحتاج تأكيد الاستلام')}</Text>
    {failed ? button(text('Could not confirm. Tap to refresh.','تعذر التأكيد. اضغط للتحديث.'),()=>setRefresh(v=>v+1)) :
      !issue ? <ActivityIndicator color={colors.accent}/> : <>
        <Text accessibilityLiveRegion="polite" style={{color:colors.ink}}>{issue.status==='escalated' ? text('Dispatch is following up.','فريق التوزيع يتابع الطلب.') :
          issue.response==='available' ? text('Driver notified. They will confirm when contact is restored.','تم إبلاغ السائق. سيؤكد عند التواصل معكم.') :
          text('The driver reported the kitchen closed. Confirm whether staff can meet them.','أبلغ السائق أن المطبخ مغلق. أكّد إن كان بالإمكان مقابلته.')}</Text>
        {issue.actions.includes('available') && <>
          <Text style={{color:colors.ink2}}>{text('Reply by','موعد الرد')} {new Date(issue.deadline_at).toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',timeZone:'Africa/Cairo'})} {text('(Cairo)','(القاهرة)')}</Text>
          {button(text('Staff can meet the driver','يمكننا مقابلة السائق'),()=>respond('available'))}
          {button(text('Request dispatch help','طلب مساعدة التوزيع'),()=>respond('need_help'))}
        </>}
      </>}
  </View>;
}
