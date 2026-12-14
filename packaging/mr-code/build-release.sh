#!/usr/bin/env bash
# Package the server's Workbench. Never bundle a second backend.
set -euo pipefail
cd "$(dirname "$0")/../.."
src="$PWD/packaging/mr-code"
out="${MR_OUTPUT:-$PWD/release}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out" "$tmp"/{desktop,assets,res/drawable-nodpi,classes}
cp LICENSE "$out/"
node --test "$src/client/connect.test.cjs"
cp "$src/client/"{connect.js,index.html} "$tmp/assets/"
magick "$src/icon.png" -resize 512x512 "$tmp/assets/icon.png"
cp "$tmp/assets/"* "$tmp/desktop/"
cp "$src/client/"{main.cjs,package.json} "$tmp/desktop/"
electron="$PWD/apps/desktop/node_modules/electron"
builder="$PWD/apps/desktop/node_modules/.bin/electron-builder"
(cd "$tmp/desktop" && "$builder" --linux AppImage --x64 --publish never \
  -c.electronVersion="$(cat "$electron/dist/version")" -c.electronDist="$electron/dist" -c.directories.output="$out")
python3 "$src/aur.py" "$out"
: "${MR_KEYSTORE:?Set the release keystore}" "${MR_PASSWORD_FILE:?Set the release password file}"
sdk="$ANDROID_HOME/platforms/android-35/android.jar"
export PATH="$ANDROID_HOME/build-tools/36.0.0:$PATH"
apk="$out/MR-Code-2.6.0.apk"
magick "$src/icon.png" -resize 192x192 "$tmp/res/drawable-nodpi/icon.png"
cd "$tmp"
javac --release 8 -classpath "$sdk" -d classes "$src/client/MainActivity.java"
d8 --lib "$sdk" --min-api 26 classes/org/moqui/mrcode/*.class
aapt package -f -M "$src/client/AndroidManifest.xml" -S res -A assets -I "$sdk" -F raw.apk
zip -q raw.apk classes.dex
zipalign -f 4 raw.apk aligned.apk
apksigner sign --ks "$MR_KEYSTORE" --ks-pass "file:$MR_PASSWORD_FILE" --ks-key-alias mr-code --out "$apk" aligned.apk
apksigner verify --print-certs "$apk"
python3 "$src/verify.py" "$out"
