#!/usr/bin/env bash
set -euo pipefail

# Postgres 18.4 on macOS aborts startup ("postmaster became multithreaded
# during startup") when LC_ALL is unset or invalid in the calling shell.
export LC_ALL=C

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
postgres_bin_dir="$(pg_config --bindir)"
test_work_dir="$(mktemp -d "${TMPDIR:-/tmp}/sharmeats-db-tests.XXXXXX")"
test_data_dir="${test_work_dir}/data"
test_socket_dir="${test_work_dir}/socket"
test_db_port="$((55000 + RANDOM % 5000))"

mkdir -p "${test_socket_dir}"

cleanup() {
  if [[ -f "${test_data_dir}/postmaster.pid" ]]; then
    "${postgres_bin_dir}/pg_ctl" \
      -D "${test_data_dir}" \
      -m immediate \
      -w stop >/dev/null
  fi

  case "${test_work_dir}" in
    "${TMPDIR:-/tmp}"/sharmeats-db-tests.*)
      rm -rf -- "${test_work_dir}"
      ;;
    *)
      echo "Refusing to remove unexpected test directory: ${test_work_dir}" >&2
      ;;
  esac
}
trap cleanup EXIT

"${postgres_bin_dir}/initdb" \
  -D "${test_data_dir}" \
  --auth=trust \
  --no-sync \
  --encoding=UTF8 \
  --no-locale >/dev/null

"${postgres_bin_dir}/pg_ctl" \
  -D "${test_data_dir}" \
  -o "-F -p ${test_db_port} -k ${test_socket_dir}" \
  -w start >/dev/null

test_files=(
  "supabase/tests/120_runtime_and_kyc_integrity_fixes.test.sql"
  "supabase/tests/121_payment_integrity.test.sql"
  "supabase/tests/122_referral_reward_crypto_fix.test.sql"
  "supabase/tests/20260724120946_kyc_upload_hardening.test.sql"
  "supabase/tests/124_signup_role_hint_lockdown.test.sql"
  "supabase/tests/126_cloud_kitchen_foundation.test.sql"
  "supabase/tests/127_129_service_area.test.sql"
  "supabase/tests/130_133_ops_finance.test.sql"
  "supabase/tests/144_admin_test_ops_alert.test.sql"
  "supabase/tests/194_proof_of_delivery.test.sql"
  "supabase/tests/195_order_share_links.test.sql"
  "supabase/tests/202_audit_fixes.test.sql"
  "supabase/tests/203_audit_p2_fixes.test.sql"
  "supabase/tests/204_app_review_demo_financials.test.sql"
  "supabase/tests/205_promo_release_and_remainder.test.sql"
  "supabase/tests/216_realtime_driver_location_authorization.test.sql"
  "supabase/tests/230_dispatch_offer_confirmation.test.sql"
  "supabase/tests/231_order_operations_exceptions.test.sql"
  "supabase/tests/232_order_support_reports.test.sql"
  "supabase/tests/236_operator_support_inbox.test.sql"
  "supabase/tests/220_restrict_restaurant_commission_read.test.sql"
  "supabase/tests/304_blocked_kitchen_workspace.test.sql"
  "supabase/tests/221_server_payment_gate.test.sql"
  "supabase/tests/222_featured_merchandising_and_trigger_acl.test.sql"
  "supabase/tests/225_role_checks_fail_closed.test.sql"
  "supabase/tests/229_order_customization_and_checkout.test.sql"
  "supabase/tests/233_timed_modifier_stock.test.sql"
  "supabase/tests/235_order_item_recovery.test.sql"
  "supabase/tests/237_order_modifier_quantities.test.sql"
  "supabase/tests/238_customer_support_conversations.test.sql"
  "supabase/tests/305_chef_availability.test.sql"
  "supabase/tests/240_order_handoff_interruptions.test.sql"
  "supabase/tests/241_repeatable_order_notifications.test.sql"
  "supabase/tests/242_scoped_mobile_push.test.sql"
  "supabase/tests/243_driver_proof_receipts.test.sql"
  "supabase/tests/244_missing_delivery_photo_reviews.test.sql"
  "supabase/tests/245_verified_card_refund_updates.test.sql"
  "supabase/tests/246_order_chat_notification_identity.test.sql"
  "supabase/tests/247_restaurant_service_hours.test.sql"
  "supabase/tests/248_timed_menu_item_stock.test.sql"
  "supabase/tests/249_kitchen_progress_recovery.test.sql"
  "supabase/tests/250_scheduled_dispatch_window.test.sql"
  "supabase/tests/251_dispatch_offer_receipts.test.sql"
  "supabase/tests/252_order_kitchen_plan.test.sql"
  "supabase/tests/307_chef_hours_fixture.test.sql"
  "supabase/tests/308_chef_catalog_hours.test.sql"
  "supabase/tests/253_address_aware_delivery_slots.test.sql"
  "supabase/tests/254_evidenced_restaurant_scorecards.test.sql"
  "supabase/tests/255_dispatch_receipt_admin_assurance.test.sql"
  "supabase/tests/256_scorecard_mfa_rollout.test.sql"
  "supabase/tests/257_order_item_line_identity.test.sql"
  "supabase/tests/258_reviewed_item_recovery.test.sql"
  "supabase/tests/259_item_hold_dispatch_recovery.test.sql"
  "supabase/tests/260_cart_kitchen_alerts.test.sql"
  "supabase/tests/303_kitchen_limits_fixture.test.sql"
  "supabase/tests/261_order_credit_ceiling.test.sql"
  "supabase/tests/262_cash_entry_receipts.test.sql"
  "supabase/tests/263_settlement_period_exclusivity.test.sql"
  "supabase/tests/264_delivery_operations.test.sql"
  "supabase/tests/265_delivery_cash_flow.test.sql"
  "supabase/tests/266_driver_offer_notification_fallbacks.test.sql"
  "supabase/tests/20260815044226_enforce_admin_mfa_authority.test.sql"
  "supabase/tests/20260815044230_push_retry_state_machine.test.sql"
  "supabase/tests/20260815044234_enforce_order_modifier_invariants.test.sql"
  "supabase/tests/20260815044240_explicit_data_api_grants.test.sql"
  "supabase/tests/20260815050843_restrict_customer_account_deletion.test.sql"
  "supabase/tests/267_menyo_integration.test.sql"
  "supabase/tests/268_cash_adjustments_admin_only.test.sql"
  "supabase/tests/269_driver_settlement_exclusivity.test.sql"
  "supabase/tests/270_menyo_sync_respects_sold_out.test.sql"
  "supabase/tests/273_restaurant_claims.test.sql"
  "supabase/tests/274_kitchen_unaccepted_nudge.test.sql"
  "supabase/tests/275_claim_search_no_guests.test.sql"
  "supabase/tests/276_277_customer_rewards_and_meal_groups.test.sql"
  "supabase/tests/278_kitchen_escalation.test.sql"
  "supabase/tests/279_driver_offer_retry.test.sql"
  "supabase/tests/280_action_notifications.test.sql"
  "supabase/tests/302_kitchen_booking_fixture.test.sql"
  "supabase/tests/281_targeted_campaigns.test.sql"
  "supabase/tests/282_notification_outcomes.test.sql"
  "supabase/tests/283_promotion_settlement.test.sql"
  "supabase/tests/288_sponsored_placements.test.sql"
  "supabase/tests/285_notification_self_test.test.sql"
  "supabase/tests/286_kitchen_nudge_survives_sync_errors.test.sql"
  "supabase/tests/287_claim_recheck_and_audit_view.test.sql"
  "supabase/tests/295_partner_verification.test.sql"
  "supabase/tests/297_custody_settlements.test.sql"
  "supabase/tests/298_written_founding_terms.test.sql"
  "supabase/tests/299_on_the_spot_onboarding.test.sql"
  "supabase/tests/306_prescription_checkout.test.sql"
  "supabase/tests/310_rider_application_portal.test.sql"
  "supabase/tests/311_team_alerts.test.sql"
  "supabase/tests/316_restaurant_location_step.test.sql"
  "supabase/tests/317_easier_restaurant_signup.test.sql"
  "supabase/tests/313_support_waiting_inbox.test.sql"
  "supabase/tests/314_support_assistant.test.sql"
  "supabase/tests/315_telegram_full_feed.test.sql"
  "supabase/tests/320_error_watch.test.sql"
  "supabase/tests/321_document_review.test.sql"
  "supabase/tests/322_edit_delete_drivers.test.sql"
  "supabase/tests/324_edit_delete_restaurants.test.sql"
  "supabase/tests/325_cook_chef_lock.test.sql"
  "supabase/tests/326_partner_inquiries.test.sql"
  "supabase/tests/327_restaurant_menu_files.test.sql"
  "supabase/tests/328_login_links.test.sql"
  "supabase/tests/329_restaurant_papers_optional.test.sql"
  "supabase/tests/330_order_chat_sync.test.sql"
  "supabase/tests/336_confirm_read_menu.test.sql"
  "supabase/tests/338_owned_storefronts.test.sql"
  "supabase/tests/340_store_pickup_payee.test.sql"
  "supabase/tests/341_independent_purchases.test.sql"
  "supabase/tests/343_menu_guides.test.sql"
  "supabase/tests/344_store_catalogues.test.sql"
  "supabase/tests/348_admin_credit_receipts.test.sql"
  "supabase/tests/349_guard_ops_decisions.test.sql"
  "supabase/tests/350_partner_queue_pages.test.sql"
  "supabase/tests/351_partner_review_pages.test.sql"
  "supabase/tests/352_dispatch_purchase_status.test.sql"
  "supabase/tests/353_ops_workspace.test.sql"
)

# Guard against silent orphaning.
#
# Ten test files sat in supabase/tests/ for months without ever being listed
# here, so their assertions had never run once. They were not forgotten work —
# they are a DIFFERENT artifact: manual verification scripts that expect the
# migration to be applied already (they name it only in a comment, as a
# BEGIN/\i/ROLLBACK recipe for a human) and that assume a full production schema.
# They cannot run against this harness's empty database.
#
# The distinction that matters is whether a file loads its own migration with a
# real `\ir ../migrations/...` line. If it does, it is self-contained and there is
# no reason for it not to run here — so refuse to pass until it is listed.
# See supabase/tests/README.md.
missing_from_list=()
while IFS= read -r candidate; do
  grep -qE '^\\ir +\.\./migrations/' "${candidate}" || continue
  rel="supabase/tests/$(basename "${candidate}")"
  found=0
  for listed in "${test_files[@]}"; do
    [[ "${listed}" == "${rel}" ]] && { found=1; break; }
  done
  [[ ${found} -eq 1 ]] || missing_from_list+=("${rel}")
done < <(find "${project_root}/supabase/tests" -name '*.test.sql' | sort)

if [[ ${#missing_from_list[@]} -gt 0 ]]; then
  echo "ERROR: self-contained test file(s) are not in test_files, so they never run:" >&2
  printf '  %s\n' "${missing_from_list[@]}" >&2
  echo "Add them to test_files in $(basename "${BASH_SOURCE[0]}"), or explain in supabase/tests/README.md why not." >&2
  exit 1
fi

for test_file in "${test_files[@]}"
do
  test_database="test_$(basename "${test_file}" .test.sql | tr -c '[:alnum:]' '_')"
  "${postgres_bin_dir}/createdb" \
    -h "${test_socket_dir}" \
    -p "${test_db_port}" \
    "${test_database}"
  "${postgres_bin_dir}/psql" \
    -X \
    -v ON_ERROR_STOP=1 \
    -h "${test_socket_dir}" \
    -p "${test_db_port}" \
    -d "${test_database}" \
    -f "${project_root}/${test_file}"
  # Each fixture starts from an empty database. Release its space before
  # allocating the next one, including PostGIS catalogs for the fleet tests.
  "${postgres_bin_dir}/dropdb" -h "${test_socket_dir}" -p "${test_db_port}" "${test_database}"
done

staff_role_database="test_136_merchant_staff_role_enforcement"
"${postgres_bin_dir}/createdb" \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  "${staff_role_database}"
"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${staff_role_database}" \
  -f "${project_root}/supabase/tests/136_staff_role_fixture.sql"
"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${staff_role_database}" \
  -f "${project_root}/supabase/migrations/136_merchant_staff_role_enforcement.sql"
"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${staff_role_database}" \
  -c "alter table public.menu_items add column promo_price_egp int;"

staff_role_output="$(
  "${postgres_bin_dir}/psql" \
    -X \
    -v ON_ERROR_STOP=1 \
    -h "${test_socket_dir}" \
    -p "${test_db_port}" \
    -d "${staff_role_database}" \
    -f "${project_root}/supabase/tests/136_staff_role_assertions.sql"
)"
printf '%s\n' "${staff_role_output}"

if grep -Fq "*** FAIL ***" <<<"${staff_role_output}"; then
  echo "Migration 136 staff-role assertions failed." >&2
  exit 1
fi

staff_role_passes="$(grep -c '^PASS ' <<<"${staff_role_output}")"
if [[ "${staff_role_passes}" -ne 40 ]]; then
  echo "Expected 40 migration 136 PASS lines, got ${staff_role_passes}." >&2
  exit 1
fi

"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${staff_role_database}" \
  -f "${project_root}/supabase/migrations/20260730162500_atomic_merchant_menu_import.sql"
"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${staff_role_database}" \
  -f "${project_root}/supabase/tests/20260730162500_merchant_menu_import.test.sql"

p07_database="test_20260730162600_p07_governance"
"${postgres_bin_dir}/createdb" \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  "${p07_database}"

"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${p07_database}" \
  -f "${project_root}/supabase/tests/20260730162600_p07_governance_fixture.sql"
"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${p07_database}" \
  -f "${project_root}/supabase/migrations/20260730162600_p07_governance_hardening.sql"
"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${p07_database}" \
  -f "${project_root}/supabase/tests/20260730162600_p07_governance_hardening.test.sql"

p07_test_user="$(id -un)"
p07_dblink_dsn="dbname=${p07_database} user=${p07_test_user} host=${test_socket_dir} port=${test_db_port}"
"${postgres_bin_dir}/psql" \
  -X \
  -v ON_ERROR_STOP=1 \
  -v "dblink_dsn=${p07_dblink_dsn}" \
  -h "${test_socket_dir}" \
  -p "${test_db_port}" \
  -d "${p07_database}" \
  -f "${project_root}/supabase/tests/20260730162600_p07_governance_concurrency.test.sql"

echo "Security migration tests passed."
