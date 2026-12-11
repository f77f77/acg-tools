import { app, BrowserWindow, net, protocol } from "electron";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isDev = !app.isPackaged;
const appScheme = "champions";
const appHost = "bundle";

if (!isDev) {
  protocol.registerSchemesAsPrivileged([
    { scheme: appScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

function servePackagedRenderer() {
  const dist = path.join(app.getAppPath(), "dist");
  protocol.handle(appScheme, async (request) => {
    const url = new URL(request.url);
    if (url.host !== appHost) return new Response(null, { status: 404 });
    if (request.method !== "GET") return new Response(null, { status: 405 });

    let resource: string;
    try {
      resource = decodeURIComponent(url.pathname.slice(1)) || "index.html";
    } catch {
      return new Response(null, { status: 400 });
    }
    if (resource.includes("\\") || resource.includes(":") || resource.includes("\0")) {
      return new Response(null, { status: 400 });
    }
    const file = path.resolve(dist, resource);
    const relative = path.relative(dist, file);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return new Response(null, { status: 404 });
    }
    try {
      return await net.fetch(pathToFileURL(file).href);
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 700,
    backgroundColor: "#0b0d12",
    title: "Pokémon Champions 對戰助手",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (isDev) {
    win.loadURL("http://localhost:5173");
    win.webContents.openDevTools({ mode: "detach" });
  } else {
    win.loadURL(`${appScheme}://${appHost}/`);
  }
}

app.whenReady().then(() => {
  if (!isDev) servePackagedRenderer();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
