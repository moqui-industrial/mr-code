"""Apply the release identity to a disposable copy of the source tree."""

import re
import subprocess as sp
from pathlib import Path

mark = "M0 56V0H11L26 24L41 0H52V56H40V22L26 44L12 22V56ZM60 56V0H82Q102 0 102 18Q102 31 91 35L105 56H89L73 29H81Q90 29 90 19Q90 11 81 11H72V56Z"


def patch(f, a, b):
    p = Path(f)
    s = p.read_text()
    assert a in s, (f, a)
    p.write_text(s.replace(a, b))


# Keep API symbols, account routing and workflow globals compatible.
def labels(text):
    text = re.sub(r"\bT3\s+Code\b", "MR Code", text)
    text = re.sub(r"\bT3\s+Connect\b", "Remote Connect", text)
    for old, new in [
        ("T3 team", "upstream maintainers"),
        ("T3 Chat", "linked chat service"),
        ("T3 Account", "Remote account"),
        ("T3 account", "remote account"),
        ("T3 home", "MR Code home"),
        ("T3 desktop", "MR Code desktop"),
        ("T3 thread", "MR Code thread"),
        ("T3 server", "MR Code server"),
        ("T3 Server", "MR Code server"),
        ("T3 tool", "MR Code tool"),
        ("T3 could", "MR Code could"),
        ("Open T3", "Open MR Code"),
        ("in T3", "in MR Code"),
        ('app: "T3"', 'app: "MR Code"'),
        ('text: "T3"', 'text: "MR"'),
        ('aria-label="T3"', 'aria-label="MR"'),
        (">T3</", ">MR</"),
    ]:
        text = text.replace(old, new)
    return text


for root in [
    "apps/mobile/src",
    "apps/web/src",
    "apps/desktop/src",
    "packages/shared/src",
    "apps/mobile/app",
]:
    for p in Path(root).rglob("*"):
        if p.suffix not in (".ts", ".tsx", ".json", ".html") or ".test." in p.name:
            continue
        s = p.read_text()
        t = (
            labels(s)
            .replace("t3code://", "mrcode://")
            .replace('"t3code:"', '"mrcode:"')
            .replace('"t3code"', '"mrcode"')
            .replace("com.t3tools.T3Code", "org.moqui.mrcode")
            .replace("com.t3tools.t3code", "org.moqui.mrcode")
        )
        if p.name == "T3Wordmark.tsx":
            t = (
                re.sub(r' d="M[^"]+"', ' d="' + mark + '"', t)
                .replace("15.5309 37 94.3941 56.96", "0 0 105 56")
                .replace("94.3941 / 56.96", "105 / 56")
                .replace('Label="T3"', 'Label="MR"')
            )
        if s != t:
            p.write_text(t)
patch("apps/desktop/src/app/DesktopUserData.ts", "t3code-v2", "mr-code")
patch(
    "apps/desktop/src/boot.ts",
    'require("./compileCache.cjs");',
    """process.env.T3CODE_HOME = process.env.MR_CODE_HOME || require("node:path").join(require("node:os").homedir(), ".mr-code");
process.env.T3CODE_DISABLE_AUTO_UPDATE = "1";
require("./compileCache.cjs");""",
)
f = "scripts/build-desktop-artifact.ts"
for a, b in [
    ("T3 Code", "MR Code"),
    ("T3-Code-", "MR-Code-"),
    ("com.t3tools.T3Code", "org.moqui.mrcode"),
    ("T3 Tools <hello@t3.codes>", "MR Code <noreply@github.com>"),
    ('"t3code"', '"mr-code"'),
    ('["mr-code", "t3code-dev"]', '["mrcode"]'),
    (
        "const publishConfig = yield* resolveGitHubPublishConfig(updateChannel);",
        "const publishConfig = null;",
    ),
]:
    patch(f, a, b)
patch("apps/desktop/package.json", "T3 Code", "MR Code")
if Path("apps/web/index.html").is_file():
    p = Path("apps/web/index.html")
    p.write_text(p.read_text().replace("T3 Code", "MR Code"))


assets = Path("packaging/mr-code")
mask = (assets / "mask.svg").read_text()
Path("assets/prod/logo.svg").write_text(mask)
Path("apps/mobile/assets/widget/T3Mark.svg").write_text(mask)
activity = Path(
    "apps/mobile/modules/t3-agent-notifications/android/src/main/res/drawable/agent_activity_mark.xml"
)
path_data = re.search(r' d="([^"]+)"', mask).group(1)
activity.write_text(f'''<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="100" android:viewportHeight="100">
    <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd" android:pathData="{path_data}"/>
</vector>
''')


def icon(p, mono=False, adaptive=False):
    w = int(sp.check_output(["magick", "identify", "-format", "%w", p]))
    size = round(w * (0.69 if mono else 0.76)) if adaptive else w
    src = assets / ("mask.svg" if mono else "icon.png")
    sp.run(
        [
            "magick",
            "-background",
            "none",
            src,
            "-resize",
            str(size),
            "-gravity",
            "center",
            "-extent",
            f"{w}x{w}",
            "-strip",
            p,
        ],
        check=True,
    )


for p in Path("assets/prod").glob("*.png"):
    icon(p)
res = Path("apps/mobile/android/app/src/main/res")
for p in [*res.glob("mipmap-*/*.*"), *res.glob("drawable-*/notification_icon.png")]:
    if p.suffix in (".png", ".webp"):
        icon(
            p,
            "monochrome" in p.name or "notification" in p.name,
            "foreground" in p.name or "monochrome" in p.name,
        )
for p in [
    *res.glob("values*/*.xml"),
    *Path("apps/mobile/modules").glob("*/android/src/main/**/*.kt"),
]:
    s = p.read_text()
    if "T3 Code" in s:
        p.write_text(s.replace("T3 Code", "MR Code"))
patch(
    res.parent / "AndroidManifest.xml",
    'updates.ENABLED" android:value="true',
    'updates.ENABLED" android:value="false',
)
patch("apps/mobile/android/app/build.gradle", "versionCode 1", "versionCode 3")
patch(
    "apps/mobile/android/app/build.gradle", 'versionName "2.5.0"', 'versionName "2.5.1"'
)
f = Path("scripts/build-desktop-artifact.ts")
f.write_text(
    f.read_text()
    .replace('author: "T3 Tools"', 'author: "MR Code contributors"')
    .replace(
        'homepage: "https://t3.codes"', 'homepage: "https://github.com/moqui/mr-code"'
    )
    .replace(
        "MR Code is an open-source desktop app for coding agents.",
        "MR Code is an independent app for coding agents.",
    )
)
p = Path("apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml")
p.write_text("""<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>org.moqui.mrcode</id>
  <metadata_license>CC0-1.0</metadata_license>
  <project_license>MIT</project_license>
  <name>MR Code</name>
  <summary>Desktop GUI for coding agents</summary>
  <developer id="org.moqui"><name>MR Code contributors</name></developer>
  <description><p>MR Code is an independent app for coding agents.</p></description>
  <launchable type="desktop-id">mr-code.desktop</launchable>
  <url type="homepage">https://github.com/moqui/mr-code</url>
</component>
""")
for d in ["packages/contracts/src", "packages/client-runtime/src", "apps/server/src"]:
    for p in Path(d).rglob("*.ts"):
        if ".test." in p.name:
            continue
        s = p.read_text()
        t = labels(s).replace("t3code://", "mrcode://")
        if t != s:
            p.write_text(t)
for p in [
    "packages/shared/src/remote.ts",
    "packages/shared/src/promptLinks.ts",
    "apps/mobile/src/lib/appLinking.ts",
]:
    patch(p, "/^t3code(", "/^(?:mrcode|t3code)(")
patch("apps/web/public/manifest.webmanifest", "T3 Code", "MR Code")
patch("apps/desktop/package.json", "MR Code (Beta)", "MR Code")
patch(
    "scripts/build-desktop-artifact.ts",
    'target === "AppImage" ? [target, "deb"] : [target]',
    "[target]",
)
p = res.parent / "AndroidManifest.xml"
p.write_text(
    re.sub(
        r'<intent-filter android:autoVerify="true" data-generated="true">.*?</intent-filter>',
        "",
        p.read_text(),
        flags=re.DOTALL,
    ).replace("exp+t3-code", "exp+mr-code")
)
sp.run(
    [
        "magick",
        "assets/prod/black-universal-1024.png",
        "-define",
        "icon:auto-resize=256,64,48,32,16",
        "assets/prod/t3-black-web-favicon.ico",
    ],
    check=True,
)
# Use the pinned package's prebuilt Node-API module on Linux x64.
p = Path("scripts/linux-after-pack.ts")
p.write_text(
    p.read_text().replace(
        "  await prepareServerCompileCache(context);",
        """  await NodeFSP.copyFile(
    NodePath.resolve(import.meta.dirname, "../apps/server/node_modules/node-pty/prebuilds/linux-x64/pty.node"),
    NodePath.join(context.appOutDir, "resources/app.asar.unpacked/node_modules/node-pty/build/Release/pty.node"),
  );
  await prepareServerCompileCache(context);""",
    )
)
# User-visible strings outside the primary label resources.
for root in [
    "apps/mobile/src",
    "apps/web/src",
    "apps/desktop/src",
    "packages/client-runtime/src",
    "packages/contracts/src",
    "packages/shared/src",
]:
    for p in Path(root).rglob("*"):
        if p.suffix not in (".ts", ".tsx", ".json") or ".test." in p.name:
            continue
        s = p.read_text()
        t = s.replace(
            "pingdotgg/t3code/blob/main/", "moqui/mr-code/blob/master/"
        ).replace("pingdotgg/t3code", "moqui/mr-code")
        if p.suffix == ".json" and "translations" in p.parts:
            t = re.sub(r"\bT3\b", "MR Code", t)
        t = re.sub(
            r"\bT3 (?=process|system|operations|stops|project file|environments?|adds|sends|does)",
            "MR Code ",
            t,
        )
        t = t.replace("T3's pull request", "MR Code's pull request").replace(
            '"t3code", "T3", "blue"', '"mr-code", "MR", "blue"'
        )
        if t != s:
            p.write_text(t)
for p in Path("packages").glob("*/src/**/*.ts"):
    if ".test." not in p.name:
        s = p.read_text()
        t = s.replace("T3 Code", "MR Code").replace("T3 Connect", "Remote Connect")
        if s != t:
            p.write_text(t)
p = Path("apps/mobile/app.config.ts")
p.write_text(p.read_text().replace("T3 Code", "MR Code"))
patch("packages/shared/src/speechCopy.ts", "T3 requests", "MR Code requests")
patch("apps/web/src/components/mcp/mcpApps.ts", "T3%20Code", "MR%20Code")
patch(
    "apps/mobile/src/features/settings/appearance/components/AppearancePreviews.tsx",
    ">t3code <",
    ">mr-code <",
)

# Accept older hosts' QR codes without registering their OS protocol handler.
patch(
    "apps/mobile/src/features/connection/pairing.ts",
    'if (url.protocol === "mrcode:") {',
    'if (url.protocol === "mrcode:" || url.protocol === "t3code:") {',
)
