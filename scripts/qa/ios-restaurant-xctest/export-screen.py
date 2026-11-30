"""Publish the one explicitly named, post-sign-in PNG from each XCTest result."""
import json
from pathlib import Path
import shutil
import sys

source, name, output = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
if name not in {"signed-in-kitchen", "restored-cold-order"}:
    raise SystemExit("Unexpected screenshot name")
manifest = json.loads((source / "manifest.json").read_text())
allowed = [
    item["exportedFileName"]
    for test in manifest
    for item in test["attachments"]
    if item["suggestedHumanReadableName"].startswith(name)
]
if len(allowed) != 1 or Path(allowed[0]).name != allowed[0]:
    raise SystemExit("Expected one named XCTest screenshot")
image = source / allowed[0]
if not image.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"):
    raise SystemExit("Expected an XCTest PNG")
shutil.copyfile(image, output / f"{name}.png")
