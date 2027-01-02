import { useEffect, useState, type FormEvent } from 'react';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { OrderHistory } from '../OrderHistory';
import { destination, isBoard, localInput, stamp, type Board, type Followup, type Staff, type Subject } from './model';
import { Pager } from './Modal';

type Draft = { subject: Subject; task?: Followup };
type Props = {
  admin: boolean; actor: string; initial?: Subject; close: () => void; find: () => void;
  changed: () => void; pending: (busy: boolean) => void;
};
export function Handover({ admin, actor, initial, find, close, changed, pending }: Props) {
  const { arabic, label: t } = useOpsLanguage();
  const [draft, setDraft] = useState<Draft | null>(() => initial ? { subject: initial } : null);
  const [page, setPage] = useState(0);
  const [mine, setMine] = useState(false);
  const [revision, refresh] = useState(0);
  const [notice, setNotice] = useState('');
  const key = [page,mine,revision].join(':');
  const [snapshot,setSnapshot] = useState<{ key: string; board: Board | null }>();
  const board = snapshot?.key === key ? snapshot.board : undefined;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const limit = setTimeout(() => controller.abort(), 12000);
    void (async () => {
      try {
        const { data, error } = await createSupabaseBrowserClient().rpc('ops_handover', {
          p_mine: mine, p_page: page,
        }).abortSignal(controller.signal);
        if (active) setSnapshot({ key, board: !error && isBoard(data) ? data : null });
      } catch { if (active) setSnapshot({ key, board: null }); }
      finally { clearTimeout(limit); }
    })();
    return () => { active = false; clearTimeout(limit); controller.abort(); };
  }, [page,mine,key]);
  if (board === undefined) return <p role="status">{t('Checking open follow-ups…','جارٍ تحميل المتابعات…')}</p>;
  if (!board) return <p role="alert">{t('Follow-ups unavailable.','تعذّر تحميل المتابعات.')} <button onClick={() => refresh(n=>n+1)}>{t('Retry','أعد المحاولة')}</button></p>;
  const reset = () => { setDraft(null); setPage(0); setMine(false); refresh(n=>n+1); };
  if (draft) return <Editor draft={draft} actor={actor} staff={board.staff} pending={pending} discard={reset}
    saved={closed => {
      setNotice(closed ? t('Follow-up completed. The original record is unchanged.', 'اكتملت المتابعة دون تغيير السجل الأصلي.')
        : t('Follow-up saved for the next shift.', 'تم حفظ المتابعة للوردية التالية.'));
      reset(); changed();
    }} />;
  return <>
    {notice && <p role="status">{notice}</p>}
    <div className="shift-actions">
      <button aria-pressed={!mine} onClick={()=>{ setPage(0); setMine(false); }}>{t('Team','الفريق')}</button>
      <button aria-pressed={mine} onClick={()=>{ setPage(0); setMine(true); }}>{t('Mine','لي')}</button>
      <button onClick={()=>refresh(n=>n+1)}>{t('Refresh','تحديث')}</button>
      <button onClick={find}>{t('Find a record','البحث عن سجل')}</button>
      {admin && <button onClick={()=>setDraft({ subject:{ kind:'shift',id:null,title:t('Shift note','مهمة الوردية') } })}>{t('New shift task','مهمة جديدة')}</button>}
    </div>
    <p>{t('Open','مفتوح')} {board.total} · {t('Overdue','متأخر')} {board.overdue} · {t('Cairo time','بتوقيت القاهرة')}</p>
    {!board.total && <p>{t('No open follow-ups. Find a record to assign its next step.', 'لا توجد متابعات مفتوحة. ابحث عن سجل لتكليف زميل بمراجعته.')}</p>}
    {board.items.map(task=>{
      const subject = { id: task.subject_id, kind: task.kind, title: task.label };
      const url = task.kind==='support' && admin ? '/support/?task='+encodeURIComponent(task.id) : destination(subject,admin);
      const owner = board.staff.find(member=>member.id===task.owner_id);
      return <article key={task.id}>
        <small className={task.overdue ? 'shift-late' : ''}>{task.overdue && t('Overdue · ','متأخر · ')}{stamp(task.due_at,arabic)} · <bdi>{owner?.name ?? t('Reassignment needed','يلزم تغيير المسؤول')}</bdi></small>
        <h3><bdi>{task.label}</bdi></h3><p dir="auto">{task.next_step}</p>
        <div className="shift-actions">
          {url && <a href={url} onClick={close}>{t('Open record','فتح السجل')}</a>}
          {task.can_edit && <button onClick={()=>setDraft({ subject, task })}>{t('Edit or complete','تعديل أو إكمال')}</button>}
        </div>
        {task.kind==='order' && task.subject_id && <OrderHistory code={task.label} id={task.subject_id} />}
      </article>;
    })}
    <Pager page={page} more={board.total>(page+1)*12} go={setPage} />
  </>;
}

function Editor({ draft: { subject, task }, actor, staff, discard, saved, pending }: {
  draft: Draft; actor: string; staff: Staff[]; discard: () => void;
  saved: (closed: boolean) => void; pending: (busy: boolean) => void;
}) {
  const { arabic, label: t } = useOpsLanguage();
  const choices = staff.filter(person => person.admin || ['order','rider'].includes(subject.kind));
  const [id] = useState(() => task?.id ?? crypto.randomUUID());
  const [owner,setOwner] = useState(task?.owner_id ?? actor);
  const [step,setStep] = useState(task?.next_step ?? '');
  const [when,setWhen] = useState(() => localInput(new Date(task?.due_at ?? Date.now()+30*60000)));
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const validDate = Number.isFinite(Date.parse(when));
  async function save(close: boolean) {
    if (busy) return;
    if (close && !window.confirm(t('Complete this follow-up only?','إكمال هذه المتابعة فقط؟'))) return;
    if (!close && (!validDate || Date.parse(when)<=Date.now() || step.trim().length<3 || !choices.some(c=>c.id===owner))) {
      setError(t('Choose a current owner, a future time and a next step.', 'اختر مسؤولًا ووقتًا لاحقًا وخطوة تالية.')); return;
    }
    setError(''); setBusy(true); pending(true);
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('save_ops_handover', {
        p_id:id, p_revision:task?.revision ?? 0, p_kind:subject.kind, p_subject_id:subject.id,
        p_owner_id:owner, p_due_at:close ? task!.due_at : new Date(when).toISOString(),
        p_next_step:step.trim(), p_close:close,
      }).abortSignal(AbortSignal.timeout(15000));
      if (error?.code==='23505' || error?.message?.includes('TASK_CHANGED')) {
        setError(t('This record already has a follow-up or a teammate changed it. Return to the list to see the latest version.',
          'توجد متابعة لهذا السجل أو عدّلها زميل. ارجع إلى القائمة للتحديث.')); return;
      }
      if (error || typeof data!=='number') throw new Error('No receipt');
      saved(close);
    } catch { setError(t('No confirmation. Check the team list before creating another task.', 'لم يصل التأكيد. راجع قائمة الفريق قبل إنشاء مهمة جديدة.')); }
    finally { setBusy(false); pending(false); }
  }
  return <form onSubmit={(e: FormEvent)=>{e.preventDefault();void save(false);}}>
    <h3><bdi>{subject.title}</bdi></h3>
    <label>{t('Owner','المسؤول')}
      <select required value={choices.some(c=>c.id===owner)?owner:''} onChange={e=>setOwner(e.target.value)}>
        <option value="">{t('Select a teammate','اختر زميلاً')}</option>
        {choices.map(c=><option key={c.id} value={c.id}>{c.name} · {c.id.slice(-5)}{c.id===actor?t(' (me)',' (أنا)'):''}</option>)}
      </select></label>
    <label>{t('Follow up at · device time','موعد المتابعة · توقيت جهازك')}
      <input required type="datetime-local" value={when} onChange={e=>setWhen(e.target.value)} />
      {validDate && <small>{t('Cairo','القاهرة')} · {stamp(new Date(when).toISOString(),arabic)}</small>}
    </label>
    <label>{t('Next action','الخطوة التالية')}
      <textarea required minLength={3} maxLength={160} dir="auto" value={step} onChange={e=>setStep(e.target.value)}/>
      <small>{t('Use the linked record. Leave out contact, payment and identity details.', 'استخدم السجل المرتبط وتجنّب كتابة بيانات التواصل أو الدفع أو الهوية.')}</small>
    </label>
    {error && <p role="alert">{error}</p>}
    <div className="shift-actions">
      <button className="shift-primary" disabled={busy}>{t('Save follow-up','حفظ المتابعة')}</button>
      <button type="button" disabled={busy} onClick={discard}>{t('Back to list','العودة للقائمة')}</button>
      {task && <button type="button" disabled={busy} onClick={()=>void save(true)}>{t('Complete task','إكمال المهمة')}</button>}
    </div>
  </form>;
}
