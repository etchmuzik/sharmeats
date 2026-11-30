\set ON_ERROR_STOP on
-- Exercise AAL1, live AAL2, revoked-factor AAL2 and merchant authority when
-- the new reporting function is present before the optional global rollout.
\set scorecard_precedes_mfa on
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
