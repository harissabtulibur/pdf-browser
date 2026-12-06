import { app, BrowserWindow, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import {
  getActiveDatabaseProfile,
  resolveInitialDatabaseProfile,
} from './dbProfiles';
import {
  authorizeExternalReaderFile,
  ExternalReaderFileDescriptor,
  registerIpcHandlers,
  startPythonBackend,
  stopPythonBackend,
} from './ipc/bridge';

let mainWindow: BrowserWindow | null = null;
let pendingExternalFile: ExternalReaderFileDescriptor | null = null;
let quitInProgress = false;

function resolveAndMigrateInitialDbPath(): string {
  return resolveInitialDatabaseProfile().dbPath;
}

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
  const dbPath = getActiveDatabaseProfile().dbPath;
  startPythonBackend(dbPath);
  registerIpcHandlers(() => mainWindow, dbPath);

  const iconCandidates = [
    path.join(__dirname, '../renderer/dist/icon.png'),
    path.join(__dirname, '../../installer/icon.png'),
    path.join(__dirname, '../renderer/dist/favicon.svg'),
  ];
  const resolvedIcon = iconCandidates.find((p) => fs.existsSync(p));

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: 'UNIVERSAL OFFLINE LIBRARY',
    ...(resolvedIcon ? { icon: resolvedIcon } : {}),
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
    const initialDbPath = resolveAndMigrateInitialDbPath();
    registerIpcHandlers(() => mainWindow, initialDbPath);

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

  app.on('before-quit', (event) => {
    if (quitInProgress) return;
    event.preventDefault();
    quitInProgress = true;
    void stopPythonBackend().finally(() => {
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    } else {
      void stopPythonBackend();
    }
  });
}
