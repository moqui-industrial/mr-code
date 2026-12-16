# MR Code on Android

MR Code is a soft fork of T3 Code for mobile, desktop and server use.
You can host a session on your desktop or a server you control. The MR Moqui bridge adds support for workloads on Kubernetes nodes.

## Keep your devices in sync

Connect your phone and desktop to the same host. Both devices show the same projects and threads.
Start a task on your desktop, open the thread on your phone and continue where you left off.

With [T3 Connect](user/remote-access.md), sign in to the same account on each device to connect to your environments automatically.
For direct pairing, follow the steps below. Keep the host running and reachable from both devices.

## Choose an Android build

1. Open [MR Code releases](https://github.com/moqui/mr-code/releases). Check the release notes and the prerelease label.
2. Expand **Assets**. Download the MR Code file ending in `.apk`.
3. Install the APK and open MR Code.

The latest stable release can be older than the Android preview. Return to the releases list for preview updates.
The upstream download links in the [README](../README.md) describe T3 Code.

## Pair directly with a desktop or server

For a server, run [`t3 pair`](user/cli.md) on the host to create a one-time pairing URL or QR code.

For a desktop host, use the sharing settings.

1. Open the host desktop app. Choose **Settings → Sharing & access**.
2. Create a pairing code for the phone. Keep it private.
3. Use the code to connect from the Android client.
4. Open a known project. Check its name and thread history before sending a prompt.

## Troubleshoot a connection

- If the phone cannot reach the host, check that the server is running and reachable from the phone.
- If a one-time code has already been used, create another one on the host.
- If a project is missing, check which host you paired with. The project files live on the host.

See [MR Code build instructions and bridge configuration](../MR_CODE.md).
