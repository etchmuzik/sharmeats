import { expect, it } from 'vitest';
import { label, waitingFor } from './caseLabels';

it('describes the wait coarsely in both languages', () => {
  const now = Date.parse('2027-01-10T12:00:00Z');
  expect(waitingFor('2027-01-10T11:35:00Z', false, now)).toBe('25 min');
  expect(waitingFor('2027-01-10T08:40:00Z', false, now)).toBe('3 h 20 min');
  expect(waitingFor('2027-01-08T12:00:00Z', false, now)).toBe('2 d');
  expect(waitingFor('2027-01-10T12:00:30Z', false, now)).toBe('0 min');
  expect(waitingFor('2027-01-10T11:35:00Z', true, now)).toBe('25 دقيقة');
  expect(label('waiting', false)).toBe('Waiting for a reply');
});
