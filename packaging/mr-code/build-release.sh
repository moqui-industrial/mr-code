#!/usr/bin/env bash
# Run only in a clean, disposable checkout with dependencies installed.
set -euo pipefail
cd "$(dirname "$0")/../.."
export APP_VARIANT=production MR_CODE_APP_ID=org.moqui.mrcode MR_CODE_SCHEME=mrcode MR_CODE_APP_NAME="MR Code"
export EXPO_NO_DOTENV=1 NODE_ENV=production
export PATH="$PWD/node_modules/.bin:$PATH"
out="$PWD/release"
mkdir -p "$out"
cp LICENSE "$out/"
(cd apps/mobile && EXPO_NO_GIT_STATUS=1 pnpm exec expo prebuild --platform android --no-install)
python3 packaging/mr-code/brand.py
(cd apps/mobile && vp test run src/features/connection/pairing.test.ts)
node scripts/build-desktop-artifact.ts --platform linux --target AppImage --arch x64 --build-version 2.5.1 --output-dir "$out"
python3 packaging/mr-code/aur.py "$out"
(cd apps/mobile/android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a)
: "${MR_KEYSTORE:?Specify the Android release keystore}"
: "${MR_PASSWORD_FILE:?Specify a protected file with the signing password}"
apk="$out/MR-Code-2.5.1-arm64.apk"
apksigner sign --ks "$MR_KEYSTORE" --ks-pass "file:$MR_PASSWORD_FILE" --ks-key-alias mr-code \
  --out "$apk" apps/mobile/android/app/build/outputs/apk/release/app-release.apk
apksigner verify --print-certs "$apk"
