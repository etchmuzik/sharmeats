"""Point an installed Sharm Eats launch agent at this checkout without loading it."""

import os
import plistlib
import stat
import sys
import tempfile
from pathlib import Path

scripts = Path(__file__).resolve().parent
agent = Path(sys.argv[1]).expanduser()
with agent.open("rb") as source:
    settings = plistlib.load(source)

programs = {
    "com.sharmeats.backup": "backup-prod.sh",
    "com.sharmeats.storage-backup": "backup-storage.sh",
}
program = scripts / programs[settings["Label"]]
if not program.is_file() or not os.access(program, os.X_OK):
    raise SystemExit(f"Backup program is missing or cannot be executed: {program}")

settings["ProgramArguments"][0] = str(program)
settings["WorkingDirectory"] = str(scripts.parent)
with tempfile.NamedTemporaryFile(dir=agent.parent, delete=False) as temporary:
    staged = Path(temporary.name)
    try:
        plistlib.dump(settings, temporary, sort_keys=False)
        temporary.flush()
        os.fchmod(temporary.fileno(), stat.S_IMODE(agent.stat().st_mode))
        os.replace(staged, agent)
    finally:
        staged.unlink(missing_ok=True)
