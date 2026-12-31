/**
 * Which documents a reviewer still has to look at, grouped by the person or
 * restaurant they belong to. The database decides what counts; this only picks
 * what to show, so the reviewer never works on a photo that was already replaced.
 */
export type SubjectType = 'driver' | 'restaurant';

export interface DocumentRow {
  id: string;
  subject_type: SubjectType;
  subject_id: string;
  doc_type: string;
  storage_path: string;
  status: 'pending' | 'approved' | 'rejected';
  review_note: string | null;
  created_at: string;
}

export const REQUIRED_DOCUMENTS: Record<SubjectType, readonly string[]> = {
  driver: ['national_id', 'driving_license', 'vehicle_reg'],
  restaurant: ['commercial_reg', 'tax_card', 'food_license'],
};
/** Shown for review when a shop sends one, but never counted as missing here. */
const OPTIONAL_DOCUMENTS: Record<SubjectType, readonly string[]> = { driver: [], restaurant: ['pharmacy_license', 'pharmacist_license'] };

export interface Applicant {
  key: string;
  type: SubjectType;
  id: string;
  /** The newest photo of each required document, in a fixed order. */
  documents: DocumentRow[];
  missing: string[];
  waiting: number;
  allApproved: boolean;
  /** When the oldest photo still waiting for review came in, or the newest photo of all. */
  since: string;
}

const newer = (a: DocumentRow, b: DocumentRow) =>
  a.created_at === b.created_at ? a.id > b.id : a.created_at > b.created_at;

export function groupApplicants(rows: readonly DocumentRow[]): Applicant[] {
  const latest = new Map<string, Map<string, DocumentRow>>();
  for (const row of rows) {
    if (![...(REQUIRED_DOCUMENTS[row.subject_type] ?? []), ...(OPTIONAL_DOCUMENTS[row.subject_type] ?? [])].includes(row.doc_type)) continue;
    const key = `${row.subject_type}:${row.subject_id}`;
    const types = latest.get(key) ?? new Map<string, DocumentRow>();
    const seen = types.get(row.doc_type);
    if (!seen || newer(row, seen)) types.set(row.doc_type, row);
    latest.set(key, types);
  }
  return [...latest].map(([key, types]) => {
    const first = [...types.values()][0];
    const required = REQUIRED_DOCUMENTS[first.subject_type];
    const documents = [...required, ...OPTIONAL_DOCUMENTS[first.subject_type]].flatMap(type => types.get(type) ?? []);
    const pending = documents.filter(d => d.status === 'pending').map(d => d.created_at).sort();
    return {
      key, type: first.subject_type, id: first.subject_id, documents,
      missing: required.filter(type => !types.has(type)),
      waiting: pending.length,
      allApproved: required.every(type => types.has(type)) && documents.every(d => d.status === 'approved'),
      since: pending[0] ?? documents.map(d => d.created_at).sort().at(-1)!,
    };
  }).sort((a, b) => a.since.localeCompare(b.since) || a.key.localeCompare(b.key));
}

/**
 * Reasons an applicant can act on. Saved with Arabic on the first line and
 * English on the second: the apps show both, and the restaurant site and the
 * ready-made WhatsApp messages show the reader's own language.
 */
export const REJECT_REASONS: readonly { label: string; en: string; ar: string }[] = [
  { label: 'Not clear', en: 'The photo is not clear. Take it again in good light', ar: 'الصورة مش واضحة. صوّرها تاني في نور كويس' },
  { label: 'Part is cut off', en: 'Part of the document is missing. Show all four corners', ar: 'جزء من المستند مش باين. خلّي الأركان الأربعة ظاهرة' },
  { label: 'Wrong document', en: 'This is a different document. Please send the right one', ar: 'ده مستند تاني. من فضلك ابعت المستند المطلوب' },
  { label: 'Expired', en: 'This document has expired. Please send the renewed one', ar: 'المستند منتهي. من فضلك ابعت النسخة المجدّدة' },
  { label: 'Name does not match', en: 'The name on it is different from your application. Check it and send it again', ar: 'الاسم اللي عليه مختلف عن الاسم في طلبك. راجعه وابعته تاني' },
];

export const savedReason = (reason: { en: string; ar: string }) => `${reason.ar}\n${reason.en}`;

/** The part of a saved reason in one language, or the whole of a typed one. */
export function reasonIn(note: string | null | undefined, ar: boolean): string {
  const lines = (note ?? '').split('\n').map(line => line.trim()).filter(Boolean);
  return lines.length === 2 ? lines[ar ? 0 : 1] : lines.join(' ');
}

/** The database refuses anything shorter, so nobody is told only "no". */
export const MIN_REASON = 6;

/** Worth a second look before customers see it; approval stays possible. */
export function thinMenuWarning(pricedItems: number): string | null {
  if (pricedItems >= 5) return null;
  return `Only ${pricedItems} ${pricedItems === 1 ? 'dish has' : 'dishes have'} a price. Customers will see the menu exactly like that.`;
}
