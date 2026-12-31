/**
 * Restaurant KYC for the web dashboard. Mirrors apps/restaurant/src/kyc.ts:
 * same doc_type strings, same storage path convention
 * (kyc/<uid>/restaurant-<type>-<ts> — mig 075/076 + 20260724120946 policies
 * key off the uid folder and enforce the exact path shape server-side).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type KycStatus = 'pending' | 'approved' | 'rejected';

export interface KycDocument {
  id: string;
  doc_type: string;
  status: KycStatus;
  review_note: string | null;
  created_at: string;
}

export const RESTAURANT_DOC_TYPES: { key: string; label: string; hint: string }[] = [
  { key: 'commercial_reg', label: 'Commercial registration', hint: 'السجل التجاري' },
  { key: 'tax_card', label: 'Tax card', hint: 'البطاقة الضريبية' },
  { key: 'food_license', label: 'Food licence', hint: 'رخصة تشغيل / سلامة الغذاء' },
];
const PHARMACY_PAPERS = [
  { key: 'pharmacy_license', label: 'Pharmacy licence', hint: 'ترخيص الصيدلية' },
  { key: 'pharmacist_license', label: 'Responsible pharmacist’s licence', hint: 'ترخيص الصيدلي المسؤول' },
];

/** The papers this business is asked for: the usual three, or a grocery's or pharmacy's own list (migration 333). */
export function papersFor(checklist: { service?: string; required_docs?: string[] } | null): typeof RESTAURANT_DOC_TYPES {
  return checklist?.service
    ? [...RESTAURANT_DOC_TYPES, ...PHARMACY_PAPERS].filter((type) => checklist.required_docs?.includes(type.key)) : RESTAURANT_DOC_TYPES;
}

/**
 * Why a document was refused, in the reader's language. A ready-made reason is
 * saved as an Arabic line and an English line; a typed one is shown as it is.
 */
export function refusalReason(note: string | null | undefined, ar: boolean): string | null {
  const lines = (note ?? '').split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  return lines.length === 2 ? lines[ar ? 0 : 1] : lines.join(' ');
}

const MAX_KYC_FILE_BYTES = 5 * 1024 * 1024;
const KYC_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const FRIENDLY_TYPE_ERROR = 'Please upload a JPG, PNG or WebP image (max 5 MB).';

/** The owner can fix this one by choosing another photo; everything else is a failed upload. */
export class UnusablePhotoError extends Error {}

/** Long edge of a shrunk photo: small print on a licence stays readable. */
const SHRUNK_EDGE = 2400;

/**
 * Phone cameras write files past the 5 MB limit. Redraw those as a smaller
 * JPEG here, so the owner never has to find out how to compress a photo.
 */
export async function fitKycPhoto(file: File): Promise<File> {
  if (file.size <= MAX_KYC_FILE_BYTES || !file.type.startsWith('image/')) return file;
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { return file; }
  try {
    const scale = Math.min(1, SHRUNK_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const pen = canvas.getContext('2d');
    if (!pen) return file;
    // A transparent screenshot would otherwise turn black as a JPEG.
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.85));
    return blob ? new File([blob], 'document.jpg', { type: 'image/jpeg' }) : file;
  } finally {
    bitmap.close();
  }
}

export interface ResolvedKycImage {
  ext: 'jpg' | 'png' | 'webp';
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
}

/**
 * Pure resolver: validates size + derives the storage extension/contentType
 * for a KYC upload, or throws the friendly error. Kept side-effect free (no
 * Supabase client) so it's unit-testable in isolation. Mirrors
 * apps/restaurant/src/kyc.ts's validateRestaurantKycUpload — MIME first (the
 * declared file.type), filename extension as a fallback for browsers that
 * report an empty/generic type on <input type="file">.
 */
export function resolveKycImage(file: { name: string; type: string; size: number }): ResolvedKycImage {
  if (file.size > MAX_KYC_FILE_BYTES) throw new UnusablePhotoError(FRIENDLY_TYPE_ERROR);

  const normalizedMime = (file.type || '').trim().toLowerCase();
  let ext = KYC_IMAGE_TYPES[normalizedMime];
  if (!ext) {
    const nameExt = file.name.split('.').pop()?.toLowerCase();
    const candidate = nameExt === 'jpeg' ? 'jpg' : nameExt;
    if (candidate === 'jpg' || candidate === 'png' || candidate === 'webp') ext = candidate;
  }
  if (!ext) throw new UnusablePhotoError(FRIENDLY_TYPE_ERROR);

  const contentType = ext === 'jpg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/webp';
  return { ext: ext as 'jpg' | 'png' | 'webp', contentType };
}

export async function listMyKycDocuments(
  supabase: SupabaseClient,
  restaurantId: string,
): Promise<KycDocument[]> {
  const { data, error } = await supabase.rpc('my_kyc_documents', {
    p_subject_type: 'restaurant',
    p_subject_id: restaurantId,
  });
  if (error) throw new Error(error.message);
  return (data as KycDocument[]) ?? [];
}

export async function uploadKycDocument(
  supabase: SupabaseClient,
  restaurantId: string,
  docType: string,
  original: File,
  claimId?: string,
): Promise<void> {
  const file = await fitKycPhoto(original);
  const { ext, contentType } = resolveKycImage(file);

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not signed in');
  const path = `${user.id}/restaurant-${docType}-${Date.now()}.${ext}`;
  const bucket = supabase.storage.from('kyc');

  const { error: upErr } = await bucket.upload(path, file, {
    contentType,
    // KYC evidence is immutable: a replacement creates a new timestamped
    // object + pending row, never overwrites bytes an admin already reviewed.
    upsert: false,
  });
  if (upErr) throw new Error(upErr.message);

  const { error: insErr } = claimId
    ? await supabase.rpc('submit_claim_evidence', { p_claim_id: claimId, p_doc_type: docType, p_path: path })
    : await supabase.from('kyc_documents').insert({
    subject_type: 'restaurant',
    subject_id: restaurantId,
    doc_type: docType,
    storage_path: path,
  });
  if (insErr) {
    // Best-effort cleanup: the object is unindexed at this point, so
    // kyc_delete_unindexed_own permits the owner to remove it (mirrors
    // apps/restaurant/src/kyc.ts's bucket.remove([path]).catch(() => undefined)).
    await bucket.remove([path]).catch(() => undefined);
    throw new Error(insErr.message);
  }
}
