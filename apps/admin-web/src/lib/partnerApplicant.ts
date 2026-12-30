/**
 * Who is asking to join as a restaurant (migration 329). With no business
 * papers, a call to the restaurant is what shows that an owner is real, so the
 * approver sees the applicant's own details beside a number they didn't choose.
 */
export interface PartnerApplicant {
  name?: string | null;
  role?: 'owner' | 'manager';
  /** Absent for a login made at the counter, where the address is only a code. */
  email?: string | null;
  mobile: string | null;
  /** The restaurant's number as the applicant typed it. */
  phone: string | null;
  payout_holder: string | null;
  /** The team already met this owner and recorded how they checked. */
  checked_in_person: boolean;
  /** Other listings with the same name; their numbers came from elsewhere. */
  same_name: { name: string; phone: string | null }[];
}

const known = (parts: (string | null | undefined | false)[]) => parts.filter((part): part is string => !!part);

export function applicantLine(a: PartnerApplicant): string {
  const numbers = [...new Set(known([a.mobile, a.phone]))];
  return known([a.name ?? 'No name given', a.role, numbers.join(' / ') || 'no phone', a.email,
    a.payout_holder && `money goes to ${a.payout_holder}`]).join(' · ');
}

/** What to do before pressing Approve, in one or two sentences. */
export function checkAdvice(a: PartnerApplicant): string {
  if (a.checked_in_person) return 'You recorded a check of this owner when you signed them up.';
  const other = a.same_name.find(listing => listing.phone);
  return other
    ? `Another listing called ${other.name} has the number ${other.phone}. Call it and ask if this person runs the restaurant.`
    : 'Find the restaurant’s number yourself, for example on Google Maps. Call it and ask if this person runs the restaurant.';
}

export function approvalQuestion(restaurant: string, a: PartnerApplicant | null): string {
  return `Approve ${restaurant}?\n\n${a
    ? `Asking: ${applicantLine(a)}\n${checkAdvice(a)}`
    : 'Could not load who is asking. Check that before you approve.'
  }\n\nIt will be visible and closed until the kitchen opens.`;
}
