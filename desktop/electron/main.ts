import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'path';
import {
  authorizeExternalReaderFile,
  ExternalReaderFileDescriptor,
  registerIpcHandlers,
  startPythonBackend,
  stopPythonBackend,
} from './ipc/bridge';

let mainWindow: BrowserWindow | null = null;
let pendingExternalFile: ExternalReaderFileDescriptor | null = null;

function extractDocumentArg(argv: string[]): string | null {
  for (const rawArg of argv) {
    if (!rawArg || rawArg.startsWith('-')) continue;
    const low = rawArg.toLowerCase();
    if (low.endsWith('.pdf') || low.endsWith('.epub')) {
      return rawArg;
    }
  }
  return null;
}

function handleExternalOpenPath(candidatePath: string | null): void {
  if (!candidatePath) return;
  const descriptor = authorizeExternalReaderFile(candidatePath);
  if (!descriptor) return;
  pendingExternalFile = descriptor;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    mainWindow.webContents.send('reader:open-external-file', descriptor);
  }
}

const initialArgPath = extractDocumentArg(process.argv.slice(1));
if (initialArgPath) {
  const desc = authorizeExternalReaderFile(initialArgPath);
  if (desc) {
    pendingExternalFile = desc;
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: 'UNIVERSAL OFFLINE LIBRARY',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  // Block external popups and unexpected top-level navigations for offline security
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devOrigin = process.env.VITE_DEV_SERVER_URL;
    if (devOrigin && targetUrl.startsWith(devOrigin)) {
      return;
    }
    if (targetUrl.startsWith('file://')) {
      return;
    }
    event.preventDefault();
  });

  const userDataPath = app.getPath('userData');
  const dbPath = path.join(userDataPath, 'library.db');
  startPythonBackend(dbPath);
  registerIpcHandlers(mainWindow, dbPath);

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/dist/index.html'));
  }

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingExternalFile && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('reader:open-external-file', pendingExternalFile);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const nextFile = extractDocumentArg(argv.slice(1));
    if (nextFile) {
      handleExternalOpenPath(nextFile);
    } else if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    handleExternalOpenPath(filePath);
  });

  app.whenReady().then(() => {
    ipcMain.handle('app:consumePendingExternalFile', async () => {
      const current = pendingExternalFile;
      pendingExternalFile = null;
      return current;
    });

    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    stopPythonBackend();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
