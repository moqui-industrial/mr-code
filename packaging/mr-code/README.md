# MR Code release

MR Code is an unofficial fork of T3 Code. It is independent of T3 Tools, Inc.

Use a disposable source checkout. The branding script edits build inputs in place.
Install the workspace dependencies and the native Android and Linux build dependencies.
Use Python 3.11 or later and ImageMagick.

Add Android SDK build-tools to PATH. Set MR_KEYSTORE and MR_PASSWORD_FILE to protected files outside the checkout.
Use the same key with alias mr-code for updates. Increase the version code for each release.

```sh
packaging/mr-code/build-release.sh
```

Distribute only the signed APK from the release directory. Verify its signing certificate.
Use an Arch Linux host to build the native package.

```sh
python3 packaging/mr-code/aur.py release
cd packaging/aur/mr-code-bin
makepkg --printsrcinfo > .SRCINFO
makepkg -s
```

Publish the exact files used to calculate the checksums before submitting the AUR package.
