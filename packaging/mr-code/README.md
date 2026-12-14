# MR Code client release

Linux and Android open the existing MR Moqui Agent Code Workbench. The server must provide all three routes.

| Route                           | Use                                                                    |
| ------------------------------- | ---------------------------------------------------------------------- |
| `/.well-known/moqui/agent-code` | Check protocol 1, the environment ID and the native engine capability. |
| `/qapps/code`                   | Load the server's sign-in page and Workbench.                          |
| `/agentws`                      | Let the Workbench read threads and dispatch commands.                  |

Use a trusted HTTPS server with the Workbench installed. Grant users `AgentCodeUse`.
The descriptor alone does not prove that the server has the screen.
Desktop also accepts HTTP on loopback for development.
Sign in on the same origin. This build blocks redirects to other origins.

Enter the server address. Select **Open Workbench**.
Use Ctrl+L on Linux or Back on Android to change servers.
The launcher remembers the server origin. The browser manages session cookies and web storage.
MR Moqui owns the application records. No local coding server starts.
The client does not import old local records or pairing credentials.

For temporary access, expand **Temporary access to an older node**.
Enter its web origin and select **Open older node**.
That action opens the node's own web client and uses its backend.
It requires a reachable web UI. It does not translate protocols or accept pairing links.
A failed Workbench connection never triggers this mode.

## Build

Install the workspace dependencies, Python 3.11+, ImageMagick, zip, JDK 17 and Android SDK 35 with build-tools 36.0.0.
Set ANDROID_HOME, MR_KEYSTORE and MR_PASSWORD_FILE. Keep signing files outside the checkout.
Use the release key with alias mr-code. Increase the Android version code for updates.
Use an empty output directory.

```sh
packaging/mr-code/build-release.sh
```

The build stages only the launcher files. It checks the desktop archive and signed APK with `verify.py`.
Use an Arch Linux host for the native package.

```sh
cd packaging/aur/mr-code-bin
makepkg --printsrcinfo > .SRCINFO
makepkg -s
```

Publish the exact files used to calculate the checksums before submitting the AUR package.
