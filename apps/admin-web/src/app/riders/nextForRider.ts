import { readyForApproval, RIDER_DOCUMENTS, type RiderReadiness } from '@/lib/adminAccounts';
import { signInProblem, type LoginStatus } from '@/lib/loginLinks';

export interface RiderState {
  is_active: boolean;
  is_verified: boolean;
  last_ping_at: string | null;
  readiness?: RiderReadiness;
  login?: LoginStatus;
}

/** The one thing that has to happen next, and who has to do it. */
export function nextForRider(r: RiderState): string {
  if (!r.is_active) return 'Switched off.';
  const problem = signInProblem(r.login);
  if (problem) return problem;
  const documents = r.readiness?.documents ?? {};
  const theirs = (Object.keys(RIDER_DOCUMENTS) as Array<keyof typeof RIDER_DOCUMENTS>).filter(key => !documents[key] || documents[key] === 'rejected');
  // Papers can follow later, or someone saw them by hand. Partners shows which.
  const early = readyForApproval(r.readiness) && !r.readiness?.documents_ok;
  if (early) return r.is_verified ? 'Can work. We have not checked photos of their papers, see Partners.' : 'Waiting for you: press Approve.';
  if (theirs.length) return `Before their first delivery they still send: ${theirs.map(key => RIDER_DOCUMENTS[key]).join(', ')}.`;
  if (!readyForApproval(r.readiness)) return 'Waiting for you: check their documents.';
  if (!r.is_verified) return 'Waiting for you: press Approve.';
  return r.last_ping_at ? 'Ready to work.' : 'Approved. They have not gone online yet.';
}
