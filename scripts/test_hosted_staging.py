"""Local-only checks. No Supabase account, token, network or external database."""
import contextlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import hosted_staging as runner


class StagingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        # Copy names only. Old SQL must never be read or replayed.
        for old in runner.DEFAULT_DIR.glob("*.sql"):
            prefix = old.name.split("_")[0]
            if len(prefix) == 14 or int(prefix) <= 301:
                (self.root / old.name).touch()
        self.files = ["302_first.sql", "303_second.sql"]
        for name in self.files:
            (self.root / name).write_text("select 1;")
        self.base, self.new = runner.sources(self.root)
        self.ledger = [[name, None] for name in self.base]

    def test_exceptions_and_both_268_names_are_pinned(self):
        self.assertEqual(len(self.base), 300)
        self.assertFalse(runner.OMITTED.intersection(self.base))
        self.assertEqual([x for x in self.base if x.startswith("268_")],
                         ["268_cash_adjustments_admin_only.sql", "268_customer_ai_support.sql"])
        (self.root / next(iter(runner.OMITTED))).unlink()
        with self.assertRaises(ValueError):
            runner.sources(self.root)

    def test_replay_skips_only_matching_records(self):
        rows = list(self.ledger)
        for i, name in enumerate(self.files):
            rows.append([name, self.new[name][0]])
            self.assertEqual(runner.pending(self.base, self.new, rows, self.files), self.files[i + 1:])
        for wrong in [None, "0" * 64]:
            with self.assertRaises(ValueError):
                runner.pending(self.base, self.new, rows[:-1] + [[self.files[-1], wrong]], self.files)

    def test_ledger_drift_and_order(self):
        for extra in [self.ledger[:1], [["302_unknown.sql", None]], [[self.files[1], self.new[self.files[1]][0]]]]:
            with self.assertRaises(ValueError):
                runner.pending(self.base, self.new, self.ledger + extra, self.files)
        with self.assertRaises(ValueError):
            runner.pending(self.base, self.new, self.ledger[1:], self.files)
        for requested in [[], [self.files[1]], self.files[::-1], self.files * 2,
                          ["../302_first.sql"], ["268_customer_ai_support.sql"]]:
            with self.assertRaises(ValueError):
                runner.pending(self.base, self.new, self.ledger, requested)

    def test_duplicate_prefix_gap_and_symlink(self):
        for name in ["302_another.sql", "305_gap.sql", "304_bad-name.sql"]:
            path = self.root / name
            path.touch()
            with self.assertRaises(ValueError):
                runner.sources(self.root)
            path.unlink()
        (self.root / "304_link.sql").symlink_to(self.root / self.files[0])
        with self.assertRaises(ValueError):
            runner.sources(self.root)

    def test_applied_file_missing_or_renumbered(self):
        self.ledger.append([self.files[0], self.new[self.files[0]][0]])
        for names in [[], ["302_second.sql"], ["302_renamed.sql", "303_first.sql"]]:
            files = {name: self.new[self.files[0]] for name in names}
            with self.assertRaises(ValueError):
                runner.pending(self.base, files, self.ledger, names)

    def test_target_guards_run_before_cli(self):
        temp = self.root / "supabase/.temp"
        temp.mkdir(parents=True)
        fields = {"project-ref": runner.REF, "linked-project.json": json.dumps({"ref": runner.REF}),
                  "pooler-url": f"postgresql://postgres.{runner.REF}@test.pooler.supabase.com:5432/postgres"}
        for name, value in fields.items():
            (temp / name).write_text(value)
        runner.check_link(self.root)
        with patch.object(runner.subprocess, "run") as cli:
            for name, value in fields.items():
                (temp / name).write_text(value.replace(runner.REF, "other"))
                with self.assertRaises(ValueError):
                    runner.query(self.root, runner.READ)
                (temp / name).write_text(value)
            cli.assert_not_called()

    def test_plan_rehearse_and_mutated_apply(self):
        args = ["runner", "--linked-dir", str(self.root), "--migrations-dir", str(self.root),
                "--files", *self.files]
        report = {"preserved_tables": 3, "preserved_rows": 5, "ledger_count": 302}
        with contextlib.redirect_stdout(io.StringIO()) as output, patch.object(runner, "query") as query:
            query.return_value = {"ledger": self.ledger}
            with patch.object(sys, "argv", args):
                runner.main()
            query.assert_called_once_with(self.root.resolve(), runner.READ)
            self.assertTrue(runner.READ.startswith("begin read only;"))
            query.side_effect = [{"ledger": self.ledger}, report]
            with patch.object(sys, "argv", args + ["--rehearse"]):
                runner.main()
            token = output.getvalue().split()[-1]
            self.assertTrue(query.call_args.args[1].endswith("rollback;"))
            query.side_effect = [{"ledger": self.ledger}, report]
            with patch.object(sys, "argv", args + ["--apply", token]):
                runner.main()
            self.assertTrue(query.call_args.args[1].endswith("commit;"))
            (self.root / self.files[0]).write_text("select 2;")
            query.side_effect = [{"ledger": self.ledger}]
            with patch.object(sys, "argv", args + ["--apply", token]), self.assertRaises(ValueError):
                runner.main()

    def test_sql_boundaries(self):
        for delimiter in ["$runner$", "$payload$", "\x00"]:
            self.new[self.files[0]] = ("0" * 64, delimiter)
            with self.assertRaises(ValueError):
                runner.transaction(self.new, self.ledger, self.files)


@unittest.skipUnless(hasattr(os, "geteuid") and os.geteuid() != 0 and
                     all(shutil.which(tool) for tool in ("initdb", "pg_ctl", "psql")),
                     "Optional local PostgreSQL requires initdb, pg_ctl and psql as non-root")
class TransactionTests(unittest.TestCase):
    def test_atomicity_and_preservation(self):
        # Private Unix socket only, with no inherited Postgres connection settings.
        env = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
        env["LC_ALL"] = "C"

        def run(*args, sql=None, check=True):
            return subprocess.run(args, input=sql, text=True, env=env, check=check,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        with tempfile.TemporaryDirectory(dir="/tmp") as root:
            data = str(Path(root) / "data")
            run("initdb", "-D", data, "-U", "postgres", "-A", "trust", "--no-sync", "-E", "UTF8")
            run("pg_ctl", "-D", data, "-l", root + "/postgres.log",
                "-o", f"-c listen_addresses='' -k {root} -F", "-w", "start")
            try:
                psql = ["psql", "-h", root, "-U", "postgres", "-d", "postgres", "-XAtq", "-v", "ON_ERROR_STOP=1"]
                run(*psql, sql=f"""
                  create schema private; create schema qa_bootstrap;
                  create table public.platform_settings(key text,value jsonb);
                  insert into public.platform_settings values
                    ('functions_base_url','"https://{runner.REF}.supabase.co/functions/v1"');
                  create table public.restaurant_claims(id int);
                  create table private.support_ai_jobs(id int);
                  create table qa_bootstrap.applied(filename text primary key);
                  insert into qa_bootstrap.applied values ('301_before.sql');
                  create table public.content(id int); insert into public.content values (7),(7);
                """)
                name = "302_sample.sql"

                def transaction(body):
                    files = {name: (runner.digest(body.encode()), body)}
                    return runner.transaction(files, [["301_before.sql", None]], [name])

                valid = transaction("alter table public.content add column note text; update public.content set note='test';")
                run(*psql, sql=valid + " rollback;")
                for body in ["delete from public.content;", "update public.content set id=5;",
                             "commit;", "delete from qa_bootstrap.applied;"]:
                    self.assertNotEqual(run(*psql, sql=transaction(body) + " commit;", check=False).returncode, 0)
                self.assertEqual(run(*psql, sql="select count(*) from qa_bootstrap.applied;").stdout.strip(), "1")
                run(*psql, sql=valid + " commit;")
                self.assertEqual(run(*psql, sql="select sum(id) from public.content where note='test';").stdout.strip(), "14")
                self.assertEqual(run(*psql, sql="select count(source_sha256) from qa_bootstrap.applied;").stdout.strip(), "1")
                self.assertNotEqual(run(*psql, sql=valid + " commit;", check=False).returncode, 0)
                run(*psql, sql="delete from public.platform_settings;")
                self.assertNotEqual(run(*psql, sql=runner.READ, check=False).returncode, 0)
            finally:
                run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop")


if __name__ == "__main__":
    unittest.main()
