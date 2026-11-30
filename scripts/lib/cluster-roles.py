"""Capture password-free pg_dumpall globals and rehearse them on a fresh local cluster."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

MARKER = b"-- Sharm Eats roles v1 "
# No password field is selected. The attributes also provide a semantic check
# after replay, independent of pg_dumpall's ordering and random restrict key.
CATALOG = """
SELECT json_build_object(
  'bootstrap', (SELECT rolname FROM pg_roles WHERE oid = 10),
  'roles', (SELECT json_object_agg(rolname, json_build_array(
      rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin,
      rolreplication, rolbypassrls, rolconnlimit, extract(epoch FROM rolvaliduntil)::text,
      ARRAY(SELECT cfg FROM unnest(rolconfig) cfg ORDER BY cfg COLLATE "C")))
    FROM pg_roles WHERE rolname !~ '^pg_'),
  'memberships', ARRAY(SELECT json_build_array(r.rolname, u.rolname, g.rolname,
      m.admin_option, to_jsonb(m)->'inherit_option', to_jsonb(m)->'set_option')
    FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
    JOIN pg_roles u ON u.oid=m.member JOIN pg_roles g ON g.oid=m.grantor
    WHERE r.rolname !~ '^pg_' OR u.rolname !~ '^pg_'
    ORDER BY r.rolname COLLATE "C", u.rolname COLLATE "C", g.rolname COLLATE "C"),
  'database_settings', ARRAY(SELECT json_build_array(r.rolname, cfg)
    FROM pg_db_role_setting s JOIN pg_roles r ON r.oid=s.setrole,
         unnest(s.setconfig) cfg
    WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())
    ORDER BY r.rolname COLLATE "C", cfg COLLATE "C")
)
"""


def psql(database, sql):
    result = subprocess.run(
        ["psql", "-XqAtw", "-v", "ON_ERROR_STOP=1", "-d", database],
        input=sql, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    if result.returncode:
        # Diagnostics can quote role SQL or sensitive settings.
        raise ValueError("PostgreSQL rejected the role catalog read or recovery transaction")
    return result.stdout.strip()


def catalog(database):
    return json.loads(psql(database, ("BEGIN READ ONLY;\n" + CATALOG + ";\nCOMMIT;").encode()))


def quoted_role(role):
    return ('"' + role.replace('"', '""') + '"').encode()


def create_statement(role):
    return b"CREATE ROLE " + quoted_role(role) + b";\n"


def capture(database, path):
    inventory = catalog(database)
    result = subprocess.run([
        "pg_dumpall", "--roles-only", "--no-role-passwords", "--no-password",
        "--quote-all-identifiers", "--database", database,
    ], stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={**os.environ, "LC_ALL": "C"})
    if result.returncode or result.stderr.strip():
        raise ValueError("pg_dumpall failed or warned during password-free role capture")
    raw = result.stdout
    roles = inventory["roles"]
    if (not roles or not inventory["bootstrap"] or b"-- PostgreSQL database cluster dump complete" not in raw
            or any(raw.count(create_statement(role)) != 1 or
                   raw.count(b"ALTER ROLE " + quoted_role(role) + b" WITH ") != 1 for role in roles)
            or len(re.findall(rb"^CREATE ROLE ", raw, re.M)) != len(roles)
            or len(re.findall(rb"^GRANT ", raw, re.M)) != len(inventory["memberships"])
            or len(re.findall(rb'^ALTER ROLE "(?:[^"]|"")*" SET ', raw, re.M)) !=
                sum(len(attrs[-1]) for attrs in roles.values())):
        raise ValueError("pg_dumpall role definitions, settings or memberships are incomplete")
    # pg_dumpall --roles-only omits per-database settings. Keep the source
    # database's settings with its snapshot so they can target the scratch DB.
    encoded = base64.b64encode(json.dumps(inventory, ensure_ascii=True).encode())
    data = MARKER + encoded + b"\n" + raw
    with path.open("xb") as archive:
        os.fchmod(archive.fileno(), 0o600)
        archive.write(data)
    print(hashlib.sha256(data).hexdigest())


def read_archive(path, digest):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("roles.sql does not match the backup manifest")
    header, raw = data.split(b"\n", 1)
    if not header.startswith(MARKER):
        raise ValueError("roles.sql lacks the password-free role inventory")
    return json.loads(base64.b64decode(header[len(MARKER):], validate=True)), raw


# db_count is zero before createdb and one (the connected scratch database)
# inside the subsequent transaction. Check both the actual server and identity.
FRESH = """
SELECT current_user = (SELECT rolname FROM pg_roles WHERE oid=10)
  AND current_user = pg_catalog.convert_from(pg_catalog.decode('%s','base64'),'UTF8')
  AND (SELECT count(*) FROM pg_roles WHERE rolname !~ '^pg_') = 1
  AND (SELECT count(*) FROM pg_database
       WHERE datname NOT IN ('template0','template1','postgres')) = %d
  AND (inet_server_addr() IS NULL OR inet_server_addr() <<= inet '127.0.0.0/8'
       OR inet_server_addr() = inet '::1')
"""


def fresh_check(inventory, database_count):
    bootstrap = base64.b64encode(inventory["bootstrap"].encode()).decode()
    return (FRESH % (bootstrap, database_count)).encode()


def require_fresh(inventory):
    if psql("postgres", fresh_check(inventory, 0)) != b"t":
        raise ValueError("full role recovery needs a fresh local initdb cluster with its sole bootstrap "
                         "user matching the source; use the default drill for a provisioned cluster")


def restore(database, inventory, raw):
    # On a pristine cluster just the initdb owner's CREATE already happened.
    # Keep its ALTER, grants and global settings. pg_dumpall quotes all names.
    bootstrap = create_statement(inventory["bootstrap"])
    if raw.count(bootstrap) != 1:
        raise ValueError("could not identify exactly one bootstrap role definition")
    if database in ("template0", "template1", "postgres"):
        raise ValueError("role recovery must target the newly created scratch database")
    sql = (b"BEGIN;\n" + fresh_check(inventory, 1) +
           b" AS fresh \\gset\n\\if :fresh\n" + raw.replace(bootstrap, b"", 1) +
           b"\n\\else\nROLLBACK;\nSELECT 1/0;\n\\endif\n")
    # FROM CURRENT preserves list-valued settings such as search_path. Restore
    # the session setting after each ALTER so the next statement uses its old value.
    for role, config in inventory["database_settings"]:
        key, value = config.split("=", 1)
        item = base64.b64encode(json.dumps([role, key, value]).encode()).decode()
        sql += ("""
DO $restore$
DECLARE cfg jsonb := pg_catalog.convert_from(pg_catalog.decode('%s','base64'),'UTF8')::jsonb;
        prior text;
BEGIN
  prior := pg_catalog.current_setting(cfg->>1,true);
  PERFORM pg_catalog.set_config(cfg->>1,cfg->>2,true);
  EXECUTE pg_catalog.format('ALTER ROLE %%I IN DATABASE %%I SET %%I FROM CURRENT',
                            cfg->>0,pg_catalog.current_database(),cfg->>1);
  PERFORM pg_catalog.set_config(cfg->>1,prior,true);
END $restore$;
""" % item).encode()
    # Validate before COMMIT so a difference rolls back every cluster grant.
    expected = base64.b64encode(json.dumps(inventory).encode())
    sql += (b"SELECT (" + CATALOG.encode() + b")::jsonb = "
            b"convert_from(decode('" + expected + b"','base64'),'UTF8')::jsonb AS roles_match \\gset\n"
            b"\\if :roles_match\nCOMMIT;\n\\else\nROLLBACK;\nSELECT 1/0;\n\\endif\n")
    psql(database, sql)


def main():
    mode, filename, *args = sys.argv[1:]
    path = Path(filename)
    if mode == "capture":
        capture(args[0], path)
        return
    inventory, raw = read_archive(path, args[0])
    if mode == "bootstrap":
        print(inventory["bootstrap"])
    elif mode == "preflight":
        require_fresh(inventory)
    elif mode == "restore":
        restore(args[1], inventory, raw)
    elif mode == "baseline":
        target = catalog(args[1])
        match = target == inventory
        print("captured role attributes, settings and memberships match"
              if match else "existing cluster role state differs from snapshot; preserved for database-only drill")
    elif mode != "check":
        raise ValueError("unknown role operation")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"ERROR: cluster roles: {error}")
