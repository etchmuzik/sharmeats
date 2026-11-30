const maxProofBytes = 5 * 1024 * 1024;
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;

/** Mirrors the private proof bucket's accepted MIME types and size limit. */
export function validateProofUpload(mimeType: string | null | undefined, size: number) {
  const contentType = (mimeType ?? '').trim().toLowerCase();
  if (!Object.hasOwn(extensions, contentType)) throw new Error('The photo must be a JPEG, PNG, or WebP image');
  if (!Number.isFinite(size) || size <= 0) throw new Error('The photo is empty');
  if (size > maxProofBytes) throw new Error('The photo is larger than 5 MB');
  return { contentType, extension: extensions[contentType as keyof typeof extensions] };
}
