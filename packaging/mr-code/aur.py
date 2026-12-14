"""Generate the Arch package from the two published release assets."""

import hashlib
import sys
from pathlib import Path

assets = Path(sys.argv[1])
(image,) = assets.glob("MR-Code-*-x86_64.AppImage")
version = image.name.removeprefix("MR-Code-").removesuffix("-x86_64.AppImage")


def checksum(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


aur = Path(__file__).resolve().parents[1] / "aur"
template = (aur / "t3code-bin/PKGBUILD").read_text()
deps = template[template.index("depends=(") : template.index("optdepends=")]
body = template[template.index("prepare()") :]
body = body.replace("t3code-bin", "mr-code-bin").replace("t3code", "mr-code")
body = body.replace("T3 Code", "MR Code").replace(
    "com.t3tools.T3Code", "org.moqui.mrcode"
)
body = body.replace("x-scheme-handler/mr-code", "x-scheme-handler/mrcode")
body = body.replace('  ln -s mr-code "$pkgdir/usr/bin/t3-code-desktop"\n', "")
body = body.replace("Desktop control surface for local coding agents", "MR Moqui Agent Code client")
body = body.replace("MimeType=x-scheme-handler/mrcode;\n", "").replace("Exec=mr-code %U", "Exec=mr-code")
out = aur / "mr-code-bin"
out.mkdir(exist_ok=True)
(out / "PKGBUILD").write_text(f"""pkgname=mr-code-bin
pkgver={version}
pkgrel=1
pkgdesc='MR Moqui Agent Code client'
arch=('x86_64')
url='https://github.com/moqui/mr-code'
license=('MIT')
{deps}provides=("mr-code=$pkgver")
conflicts=('mr-code')
options=('!debug' '!strip')
_appimage="MR-Code-${{pkgver}}-x86_64.AppImage"
_release="$url/releases/download/v$pkgver"
source=("${{pkgname}}-${{pkgver}}-LICENSE::$_release/LICENSE" "$_release/$_appimage")
noextract=("$_appimage")
sha256sums=('{checksum(assets / "LICENSE")}'
            '{checksum(image)}')

{body}""")
