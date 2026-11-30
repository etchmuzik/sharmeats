# A supplemental archive can own a trigger function referenced by the primary
# dump. Replay the primary dump's triggers after both sets of functions exist.
/^-- Name: .*; Type: / { trigger = ($0 ~ /; Type: TRIGGER; Schema: /) }
/^-- PostgreSQL database dump complete/ { trigger = 0 }
/^\\(un)?restrict / { print; print > deferred; next }
trigger { print > deferred; next }
{ print }
