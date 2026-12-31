import { expect, it } from 'vitest';
import { groupApplicants, reasonIn, REJECT_REASONS, savedReason, MIN_REASON, thinMenuWarning, type DocumentRow } from './documentReview';

let n = 0;
const doc = (over: Partial<DocumentRow>): DocumentRow => ({
  id: `d${n++}`, subject_type: 'restaurant', subject_id: 'r1', doc_type: 'tax_card', storage_path: 'p', status: 'pending',
  review_note: null, created_at: '2026-12-30T10:00:00Z', ...over,
});

it('shows only the newest photo of each document, whatever order they arrive in', () => {
  const older = doc({ created_at: '2026-12-30T10:00:00Z' });
  const retake = doc({ created_at: '2026-12-30T10:00:20Z', status: 'approved' });
  for (const rows of [[older, retake], [retake, older]]) {
    const [applicant] = groupApplicants(rows);
    expect(applicant.documents).toEqual([retake]);
    expect(applicant.waiting).toBe(0);
    expect(applicant.missing).toEqual(['commercial_reg', 'food_license']);
    expect(applicant.allApproved).toBe(false);
  }
});

it('keeps people apart, puts the longest wait first and never mixes rider and restaurant papers', () => {
  const rows = [
    ...['commercial_reg', 'tax_card', 'food_license'].map(doc_type => doc({ doc_type, status: 'approved' })),
    doc({ subject_type: 'driver', subject_id: 'd1', doc_type: 'national_id', created_at: '2026-12-30T09:00:00Z' }),
    doc({ subject_type: 'driver', subject_id: 'd1', doc_type: 'tax_card' }),
  ];
  const groups = groupApplicants(rows);
  expect(groups.map(g => g.key)).toEqual(['driver:d1', 'restaurant:r1']);
  expect(groups[0].documents).toHaveLength(1);
  expect(groups[0].waiting).toBe(1);
  expect(groups[1].allApproved).toBe(true);
});

it('gives each reader the reason in their own language and keeps a typed reason whole', () => {
  for (const reason of REJECT_REASONS) {
    const saved = savedReason(reason);
    expect(reasonIn(saved, true)).toBe(reason.ar);
    expect(reasonIn(saved, false)).toBe(reason.en);
    expect(saved.length).toBeGreaterThanOrEqual(MIN_REASON);
    expect(saved.length).toBeLessThanOrEqual(500);
  }
  expect(reasonIn('Call us first', true)).toBe('Call us first');
  expect(reasonIn(null, false)).toBe('');
});

it('points out a menu that looks like a test', () => {
  expect(thinMenuWarning(1)).toContain('Only 1 dish has a price');
  expect(thinMenuWarning(5)).toBeNull();
});

it('shows a pharmacy licence for review without asking restaurants for one', () => {
  const papers = ['commercial_reg', 'tax_card', 'food_license'].map(doc_type => doc({ doc_type, status: 'approved' }));
  expect(groupApplicants(papers)[0]).toMatchObject({ missing: [], allApproved: true });
  const [shop] = groupApplicants([doc({ doc_type: 'pharmacy_license' })]);
  expect(shop.documents.map(d => d.doc_type)).toEqual(['pharmacy_license']);
  expect(shop.waiting).toBe(1);
  expect(shop.missing).toEqual(['commercial_reg', 'tax_card', 'food_license']);
});
