"""Check the distribution boundary against the two packaged clients."""

import json
import struct
import sys
import zipfile
from pathlib import Path

out = Path(sys.argv[1])
src = Path(__file__).parent / "client"
with (out / "linux-unpacked/resources/app.asar").open("rb") as archive:
    _, header_size, _, length = struct.unpack("<IIII", archive.read(16))
    files = json.loads(archive.read(length))["files"]
    if set(files) != {"connect.js", "index.html", "icon.png", "main.cjs", "package.json"}:
        raise SystemExit(f"Unexpected desktop payload: {list(files)}")
    for name in ("connect.js", "index.html", "main.cjs"):
        archive.seek(8 + header_size + int(files[name]["offset"]))
        if archive.read(files[name]["size"]) != (src / name).read_bytes():
            raise SystemExit(f"Unexpected desktop source: {name}")

(apk,) = out.glob("MR-Code-*.apk")
with zipfile.ZipFile(apk) as archive:
    assets = {s for s in archive.namelist() if s.startswith(("assets/", "lib/"))}
    if assets != {"assets/index.html", "assets/connect.js", "assets/icon.png"}:
        raise SystemExit(f"Unexpected mobile payload: {assets}")
    for name in ("connect.js", "index.html"):
        if archive.read("assets/" + name) != (src / name).read_bytes():
            raise SystemExit(f"Unexpected mobile source: {name}")
    for token in (b"statev2.sqlite", b"server-owner.sqlite", b"android/database/sqlite"):
        if token in archive.read("classes.dex"):
            raise SystemExit(f"Unexpected mobile database dependency: {token!r}")
print("Verified the packaged desktop and Android client files.")
