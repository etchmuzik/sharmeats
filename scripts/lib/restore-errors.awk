# Read a psql restore log. template0 already contains the public schema.
/^(psql:.*)?(ERROR|FATAL|PANIC):/ {
  if (phase == "schema" && /ERROR: +schema "public" already exists$/) next
  errors++
}
END { print errors + 0 }
