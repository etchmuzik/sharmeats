#!/usr/bin/env python3
"""Plan or rehearse an explicit forward migration list for hosted Sharm Eats staging."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

REF = "pyrncwbdavitwbmnnfds"
DEFAULT_DIR = Path(__file__).resolve().parents[1] / "supabase/migrations"
# SHA-256 of the 300 sorted ledger filenames through 301, separated by LF.
BASELINE = "b8d6ec76425174b7ea06680c53ebe8cd262dbcae802dd98dc2d1c624965991c4"
OMITTED = {
    "121_payment_integrity.sql",
    "20260815044226_enforce_admin_mfa_authority.sql",
    "204_backfill_app_review_demo_financials.sql",
    "209_platform_settings_secret_keys_lockdown.sql",
}
STAGING_ONLY = "268_customer_ai_support.sql"
NAME = re.compile(r"([0-9]{3}|[0-9]{14})_[a-z0-9_]+\.sql")
LEDGER = """(select jsonb_agg(jsonb_build_array(a.filename, to_jsonb(a)->>'source_sha256')
             order by a.filename collate "C") from qa_bootstrap.applied a)"""
GUARD = f"""
do $target$
begin
  if to_regclass('private.support_ai_jobs') is null
     or to_regclass('public.restaurant_claims') is null
     or not exists (select from public.platform_settings where key='functions_base_url'
       and rtrim(value #>> '{{}}','/') in ('https://{REF}.supabase.co',
                                           'https://{REF}.supabase.co/functions/v1')) then
    raise exception 'Unexpected staging database';
  end if;
end $target$;
"""
READ = f"begin read only; {GUARD} select {LEDGER} as ledger; commit;"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_link(directory):
    metadata = directory / "supabase/.temp"
    require((metadata / "project-ref").read_text().strip() == REF, "Wrong linked project")
    project = json.loads((metadata / "linked-project.json").read_text())
    require(isinstance(project, dict) and project.get("ref") == REF, "Wrong linked metadata")
    url = urlsplit((metadata / "pooler-url").read_text().strip())
    require(url.scheme == "postgresql" and url.username == f"postgres.{REF}"
            and (url.hostname or "").endswith(".pooler.supabase.com") and url.port == 5432,
            "Wrong linked pooler")


def query(directory, sql):
    check_link(directory)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".sql", dir=directory) as f:
        f.write(sql)
        f.flush()
        result = subprocess.run(
            ["supabase", "db", "query", "--linked", "-f", Path(f.name).name, "--output", "json"],
            cwd=directory, capture_output=True, text=True, timeout=240, check=False)
    # Never echo a connection string, row content or raw SQL on failure.
    require(result.returncode == 0, "Staging query failed. Inspect staging and re-plan before retrying.")
    payload = json.loads(result.stdout)
    rows = payload.get("rows") if isinstance(payload, dict) else None
    require(isinstance(rows, list) and len(rows) == 1 and isinstance(rows[0], dict),
            "Unexpected Supabase CLI result")
    return rows[0]


def sources(directory):
    """Read only post-baseline SQL. Historical migrations can never enter a transaction."""
    old, new = set(), {}
    for path in sorted(directory.glob("*.sql")):
        match = NAME.fullmatch(path.name)
        require(match and path.is_file() and not path.is_symlink(), f"Invalid migration file {path.name}")
        prefix = match[1]
        if len(prefix) == 14 or int(prefix) <= 301:
            old.add(path.name)
            continue
        require(int(prefix) == 302 + len(new), f"Duplicate or missing migration number at {path.name}")
        data = path.read_bytes()
        require(data.strip(), f"Empty migration {path.name}")
        new[path.name] = (digest(data), data.decode("utf-8"))
    require(OMITTED <= old and STAGING_ONLY not in old, "Historical exceptions changed")
    baseline = sorted((old - OMITTED) | {STAGING_ONLY})
    require(digest("\n".join(baseline).encode()) == BASELINE, "Unexpected historical filenames")
    return baseline, new


def pending(baseline, new, ledger, requested):
    require(isinstance(ledger, list) and all(isinstance(row, list) and len(row) == 2
            and isinstance(row[0], str) for row in ledger), "Malformed staging ledger")
    actual = dict(ledger)
    require(len(actual) == len(ledger), "Duplicate ledger filename")
    require(all(name in actual and actual[name] is None for name in baseline),
            "Historical staging ledger drift")
    applied = sorted(actual.keys() - set(baseline))
    require(applied == list(new)[:len(applied)], "Unknown, missing or renumbered staged migration")
    for name in applied:
        require(actual[name] == new[name][0], f"Applied file changed or checksum absent: {name}")
    require(requested and all(name in new for name in requested),
            "List only exact post-301 filenames from the migrations directory")
    require(requested == sorted(set(requested)), "List files once in ascending order")
    todo = [name for name in requested if name not in actual]
    require(todo == list(new)[len(applied):len(applied) + len(todo)], "Cannot skip a pending migration")
    return todo


# Snapshot only the original columns. Adding a column with a default or
# backfilling it is allowed. No original row or original field may change.
SNAPSHOT = """
create temp table preserved(rel regclass, cols text, n bigint, fingerprint text) on commit drop;
create or replace function pg_temp.fingerprint(rel regclass, cols text, out n bigint, out fingerprint text)
returns record language plpgsql as $hash$
begin
  execute format('select count(*), md5(string_agg(h, '''' order by h))
    from (select md5(to_jsonb(t)::text) as h from (select %s from %s) t) hashes',
    cols, rel) into n, fingerprint;
end $hash$;
insert into preserved
select c.oid, fields.cols, f.n, f.fingerprint
from pg_class c join pg_namespace s on s.oid=c.relnamespace
cross join lateral (
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) as cols
  from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
) fields
cross join lateral pg_temp.fingerprint(c.oid, fields.cols) f
where s.nspname in ('public','private','auth','storage') and c.relkind in ('r','p')
  and c.relname <> 'spatial_ref_sys';
"""
VERIFY = """
do $verify$
declare prior record; current_row record;
begin
  for prior in select * from preserved loop
    select * into current_row from pg_temp.fingerprint(prior.rel,prior.cols);
    if (prior.n, prior.fingerprint) is distinct from (current_row.n, current_row.fingerprint) then
      raise exception 'Unexpected staging content change in %',prior.rel;
    end if;
  end loop;
end $verify$;
"""


def expect_ledger(rows):
    # Only fixed historical and validated local filenames/checksums reach here.
    expected = json.dumps(sorted(rows), separators=(",", ":"))
    return f"""do $ledger$ begin
    if {LEDGER} is distinct from '{expected}'::jsonb then
      raise exception 'Staging ledger drift';
    end if;
    end $ledger$;"""


def transaction(new, ledger, todo):
    parts = ["""begin;
set local lock_timeout='3s';
set local statement_timeout='90s';
set local row_security=off;
lock table qa_bootstrap.applied in share row exclusive mode;""",
             GUARD, expect_ledger(ledger), SNAPSHOT,
             "alter table qa_bootstrap.applied add column if not exists source_sha256 text;"]
    after = ledger.copy()
    for name in todo:
        checksum, sql = new[name]
        require(not any(tag in sql for tag in ("$runner$", "$payload$", "\x00")),
                f"Reserved delimiter in {name}")
        # SPI disallows transaction control inside EXECUTE, including embedded
        # COMMIT/ROLLBACK. The migration body never becomes a top-level command.
        parts.append(f"""do $runner$ begin
          execute $payload$
{sql}
$payload$;
        end $runner$;
        insert into qa_bootstrap.applied(filename,source_sha256) values ('{name}','{checksum}');""")
        after.append([name, checksum])
    parts.extend([VERIFY, GUARD, expect_ledger(after),
                  """select count(*) as preserved_tables, sum(n)::bigint as preserved_rows,
                     (select count(*) from qa_bootstrap.applied) as ledger_count from preserved;"""])
    return "\n".join(parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--linked-dir", required=True, type=Path, help="CLI project linked to hosted staging")
    parser.add_argument("--migrations-dir", type=Path, default=DEFAULT_DIR)
    parser.add_argument("--files", required=True, nargs="+", help="Ordered migration basenames, starting at 302 or next pending")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--rehearse", action="store_true", help="Execute with rollback and print review token")
    mode.add_argument("--apply", metavar="TOKEN", help="Commit the exact rehearsed transaction")
    args = parser.parse_args()
    baseline, new = sources(args.migrations_dir)
    linked = args.linked_dir.resolve()
    ledger = query(linked, READ).get("ledger")
    todo = pending(baseline, new, ledger, args.files)
    print(f"Hosted staging {REF} | {len(ledger)} recorded")
    for name in args.files:
        print("PENDING" if name in todo else "SKIP", name, new[name][0])
    if not todo:
        print("Already applied. Checksums match.")
        return
    sql = transaction(new, ledger, todo)
    token = digest(sql.encode())
    if not args.rehearse and args.apply is None:
        print("Read-only plan. Review the files, then use --rehearse.")
        return
    if args.apply is not None:
        require(args.apply == token, "Plan changed. Review and rehearse again.")
    report = query(linked, sql + ("\nrollback;" if args.rehearse else "\ncommit;"))
    require(report.get("ledger_count") == len(ledger) + len(todo)
            and isinstance(report.get("preserved_tables"), int) and report["preserved_tables"] > 0
            and isinstance(report.get("preserved_rows"), int), "Unexpected result. Re-plan to check the ledger.")
    print("ROLLED BACK" if args.rehearse else "APPLIED",
          f"{len(todo)} migrations, {report['preserved_tables']} tables, {report['preserved_rows']} rows preserved")
    if args.rehearse:
        print(f"To commit this plan, replace --rehearse with --apply {token}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        sys.exit(f"Stopped: {error}")
