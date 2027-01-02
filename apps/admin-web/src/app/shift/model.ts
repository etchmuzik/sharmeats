export type Topic = 'order' | 'restaurant' | 'rider' | 'support' | 'shift';
export type Subject = { kind: Topic; id: string | null; title: string };
export type SearchHit = Subject & { id: string; subtitle: string | null; state: string | null; placed_at: string | null };
export type Lane = 'urgent' | 'delayed' | 'alerts' | 'support' | 'approvals';
export type Ticket = { id: string; code: string; title: string; since_time: string | null };
export type LaneData = { count: number; oldest: string | null; items?: Ticket[] };
export type Summary = { checked_at: string } & Partial<Record<Lane, LaneData>>;
export type Staff = { id: string; name: string; admin: boolean };
export type Followup = {
  id: string; revision: number; kind: Topic; subject_id: string | null; label: string;
  next_step: string; due_at: string; owner_id: string; can_edit: boolean; overdue: boolean;
};
export type Board = { total: number; overdue: number; items: Followup[]; staff: Staff[] };

export function destination(subject: Subject, admin: boolean) {
  const id = encodeURIComponent(subject.id ?? '');
  if (subject.kind === 'order') return '/#order-' + id;
  if (subject.kind === 'rider') return admin ? '/riders/?driver=' + id : '/#driver-' + id;
  if (!admin) return null;
  if (subject.kind === 'restaurant') return '/menu/?restaurant=' + id;
  return null;
}
export const terminal = (stage: string | null) => !!stage && ['delivered','cancelled','rejected'].includes(stage);

export function stamp(value: string, ar: boolean) {
  return new Date(value).toLocaleString(ar ? 'ar-EG' : 'en-GB', {
    timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

// A datetime-local input uses the operator's device clock. Always show the
// corresponding Cairo instant beside it before submitting the ISO timestamp.
export function localInput(date: Date) {
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}

export function validSummary(value: unknown, admin: boolean): value is Summary {
  const data = value as Summary;
  const keys: Lane[] = ['urgent','delayed','alerts'];
  if (admin) keys.push('support','approvals');
  return !!data && Number.isFinite(Date.parse(data.checked_at)) && keys.every(key => {
    const lane = data[key];
    return !!lane && Number.isInteger(lane.count) && lane.count >= 0 &&
      (key === 'support' || key === 'approvals' || Array.isArray(lane.items));
  });
}

export function isBoard(value: unknown): value is Board {
  const board = value as Board;
  return !!board && Number.isInteger(board.total) && Number.isInteger(board.overdue)
    && Array.isArray(board.items) && Array.isArray(board.staff);
}
