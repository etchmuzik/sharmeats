import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESTAURANT_DOC_TYPES, UnusablePhotoError, fitKycPhoto, papersFor, refusalReason, resolveKycImage } from './kyc';

const FRIENDLY_ERROR = /JPG, PNG or WebP/i;
const file = (name: string, type: string, size = 1024) => ({ name, type, size });

describe('resolveKycImage', () => {
  it('resolves .jpeg (lowercase name) by MIME to jpg/image-jpeg', () => {
    expect(resolveKycImage(file('doc.jpeg', 'image/jpeg')))
      .toEqual({ ext: 'jpg', contentType: 'image/jpeg' });
  });

  it('resolves .JPG (uppercase name) by MIME to jpg/image-jpeg', () => {
    expect(resolveKycImage(file('DOC.JPG', 'image/jpeg')))
      .toEqual({ ext: 'jpg', contentType: 'image/jpeg' });
  });

  it('resolves .png to png/image-png', () => {
    expect(resolveKycImage(file('doc.png', 'image/png')))
      .toEqual({ ext: 'png', contentType: 'image/png' });
  });

  it('resolves .webp to webp/image-webp', () => {
    expect(resolveKycImage(file('doc.webp', 'image/webp')))
      .toEqual({ ext: 'webp', contentType: 'image/webp' });
  });

  it('falls back to filename extension when MIME is generic (application/octet-stream)', () => {
    expect(resolveKycImage(file('doc.png', 'application/octet-stream')))
      .toEqual({ ext: 'png', contentType: 'image/png' });
  });

  it('rejects a .pdf with the friendly error', () => {
    expect(() => resolveKycImage(file('doc.pdf', 'application/pdf'))).toThrow(FRIENDLY_ERROR);
  });

  it('rejects a .heic with the friendly error', () => {
    expect(() => resolveKycImage(file('doc.heic', 'image/heic'))).toThrow(FRIENDLY_ERROR);
  });

  it('rejects an extensionless file with empty MIME type', () => {
    expect(() => resolveKycImage(file('doc', ''))).toThrow(FRIENDLY_ERROR);
  });

  it('rejects a file over 5 MiB', () => {
    const oversized = file('doc.jpg', 'image/jpeg', 5 * 1024 * 1024 + 1);
    expect(() => resolveKycImage(oversized)).toThrow(FRIENDLY_ERROR);
  });

  it('accepts a file exactly at the 5 MiB boundary', () => {
    const atLimit = file('doc.jpg', 'image/jpeg', 5 * 1024 * 1024);
    expect(resolveKycImage(atLimit)).toEqual({ ext: 'jpg', contentType: 'image/jpeg' });
  });
});

describe('fitKycPhoto', () => {
  const photo = (size: number, type = 'image/jpeg') => {
    const made = new File(['x'], 'IMG_1.jpg', { type });
    Object.defineProperty(made, 'size', { value: size });
    return made;
  };
  const big = 9 * 1024 * 1024;
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('leaves a photo that already fits, and a file that is no photo, untouched', async () => {
    const draw = vi.fn();
    vi.stubGlobal('createImageBitmap', draw);
    const small = photo(1024), pdf = photo(big, 'application/pdf');
    expect(await fitKycPhoto(small)).toBe(small);
    expect(await fitKycPhoto(pdf)).toBe(pdf);
    expect(draw).not.toHaveBeenCalled();
  });

  it('shrinks a large phone photo and keeps its shape', async () => {
    const close = vi.fn(), drawImage = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(new Blob(['small'], { type: 'image/jpeg' })));
    const fitted = await fitKycPhoto(photo(big));
    expect(fitted).toMatchObject({ name: 'document.jpg', type: 'image/jpeg', size: 5 });
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2400, 1800);
    expect(close).toHaveBeenCalled();
  });

  it('still explains a large file the browser cannot open', async () => {
    vi.stubGlobal('createImageBitmap', async () => { throw new Error('undecodable'); });
    const broken = await fitKycPhoto(photo(big));
    expect(() => resolveKycImage(broken)).toThrow(UnusablePhotoError);
  });
});

describe('KYC storage path shape', () => {
  const PATH_RE = /^[^/]+\/restaurant-(commercial_reg|tax_card|food_license)-[0-9]+\.(jpg|png|webp)$/;

  it('matches the storage/DB-enforced path regex for a sample docType', () => {
    const uid = 'a1b2c3d4-0000-4000-8000-000000000000';
    const { ext } = resolveKycImage(file('doc.png', 'image/png'));
    const path = `${uid}/restaurant-tax_card-${1690000000000}.${ext}`;
    expect(path).toMatch(PATH_RE);
  });

  it('matches for each restaurant doc type and each resolved extension', () => {
    const uid = 'fixture-uid';
    const docTypes = ['commercial_reg', 'tax_card', 'food_license'] as const;
    const samples = [
      file('a.jpg', 'image/jpeg'),
      file('b.png', 'image/png'),
      file('c.webp', 'image/webp'),
    ];
    for (const docType of docTypes) {
      for (const f of samples) {
        const { ext } = resolveKycImage(f);
        const path = `${uid}/restaurant-${docType}-${Date.now()}.${ext}`;
        expect(path).toMatch(PATH_RE);
      }
    }
  });
});

it('shows a refusal in the reader’s language, and a typed one as it was written', () => {
  expect(refusalReason('الصورة مش واضحة\nThe photo is not clear', true)).toBe('الصورة مش واضحة');
  expect(refusalReason('الصورة مش واضحة\nThe photo is not clear', false)).toBe('The photo is not clear');
  expect(refusalReason('Call us first', true)).toBe('Call us first');
  expect(refusalReason(' ', true)).toBeNull();
});

describe('papersFor', () => {
  it('keeps the three papers for a restaurant, whatever else the database says', () => {
    expect(papersFor(null)).toBe(RESTAURANT_DOC_TYPES);
    expect(papersFor({ required_docs: [] })).toBe(RESTAURANT_DOC_TYPES);
  });

  it('asks a grocery or pharmacy only for the papers its service needs', () => {
    expect(papersFor({ service: 'pharmacy', required_docs: ['pharmacy_license', 'tax_card'] }).map((type) => type.key)).toEqual(['tax_card', 'pharmacy_license']);
    expect(papersFor({ service: 'grocery', required_docs: [] })).toEqual([]);
    expect(papersFor({ service: 'pharmacy' })).toEqual([]);
  });
});
