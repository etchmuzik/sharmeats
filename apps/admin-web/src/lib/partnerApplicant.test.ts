import { expect, it } from 'vitest';
import { applicantLine, approvalQuestion, checkAdvice, type PartnerApplicant } from './partnerApplicant';

const who: PartnerApplicant = {
  name: 'Mona Owner', role: 'owner', email: 'mona@example.invalid', mobile: null, phone: '01000000000',
  payout_holder: 'Someone Else', checked_in_person: false, same_name: [],
};

it('puts the person, their number and where the money goes in one line', () => {
  expect(applicantLine(who)).toBe('Mona Owner · owner · 01000000000 · mona@example.invalid · money goes to Someone Else');
  expect(applicantLine({ ...who, name: null, email: null, phone: null, payout_holder: null })).toBe('No name given · owner · no phone');
  expect(applicantLine({ ...who, mobile: '01000000000' })).toContain('· 01000000000 ·');
});

it('points at a number the applicant did not type', () => {
  expect(checkAdvice(who)).toContain('Find the restaurant’s number yourself');
  expect(checkAdvice({ ...who, same_name: [{ name: 'Fixture Grill', phone: null }, { name: 'Fixture Grill', phone: '069 3600000' }] })).toContain('069 3600000');
  expect(checkAdvice({ ...who, checked_in_person: true })).toContain('You recorded a check');
});

it('asks before approving with the same facts, and never hides that they could not be read', () => {
  expect(approvalQuestion('Fixture Grill', who)).toMatch(/Approve Fixture Grill\?[\s\S]*Mona Owner[\s\S]*visible and closed/);
  expect(approvalQuestion('Fixture Grill', null)).toContain('Could not load who is asking');
});
