const { app, BrowserWindow, Menu } = require("electron");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const destination = require("./connect.js");

app.setPath("userData", join(app.getPath("appData"), "mr-code-client"));
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1200,
    height: 820,
    title: "MR Code",
    backgroundColor: "#0c100e",
    icon: join(__dirname, "icon.png"),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const contents = win.webContents;
  const home = pathToFileURL(join(__dirname, "index.html")).href;
  let origin;
  const open = () => {
    ++attempt;
    origin = undefined;
    win.loadURL(home);
  };
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  let attempt = 0;
  contents.on("will-navigate", async (event, address) => {
    const url = new URL(address);
    if (origin) {
      if (url.origin !== origin) event.preventDefault();
      return;
    }
    event.preventDefault();
    const legacy = url.pathname === "/";
    if (contents.getURL() !== home || destination(address, legacy) !== address) return;
    const current = ++attempt;
    if (!legacy) {
      try {
        const response = await fetch(url.origin + "/.well-known/moqui/agent-code", {
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error();
        const descriptor = await response.json();
        if (
          descriptor.protocol !== 1 ||
          !descriptor.environmentId ||
          descriptor.capabilities?.moquiNativeEngine !== true
        )
          throw new Error();
      } catch {
        if (!win.isDestroyed() && current === attempt) {
          require("electron").dialog.showErrorBox(
            "Cannot connect",
            "Check the server address and make sure MR Moqui Agent Code is enabled.",
          );
        }
        return;
      }
    }
    if (win.isDestroyed() || current !== attempt) return;
    origin = url.origin;
    win.loadURL(address).catch(() => {}); // did-fail-load reports the error.
  });
  contents.on("will-redirect", (event, address) => {
    if (new URL(address).origin !== origin) event.preventDefault();
  });
  contents.on("did-fail-load", (_, code, reason, address, main) => {
    if (main && code !== -3 && address !== home) {
      open();
      require("electron").dialog.showErrorBox("Cannot open server", reason);
    }
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "MR Code",
        submenu: [
          { label: "Change server", accelerator: "Ctrl+L", click: open },
          { role: "reload" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
    ]),
  );
  open();
});
app.on("window-all-closed", () => app.quit());
