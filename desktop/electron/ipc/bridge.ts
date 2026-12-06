import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  createAndActivateDatabaseProfile,
  deleteDatabaseProfile,
  getActiveDatabaseProfile,
  listDatabaseProfiles,
  renameDatabaseProfile,
  switchActiveDatabaseProfile,
} from '../dbProfiles';

let pythonProc: ChildProcessWithoutNullStreams | null = null;
let stdoutBuffer = '';
let recentStderr = '';
let activeDbPath: string | null = null;
let isShuttingDown = false;
let ipcHandlersRegistered = false;
let currentWindowGetter: () => BrowserWindow | null = () => null;
let requestCounter = 0;
const pendingRequests = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
>();

// Strict allowlist of user-selected folder roots, files, and save destinations
const authorizedRoots = new Set<string>();
const authorizedFiles = new Set<string>();
const authorizedSaveFiles = new Set<string>();

const ALLOWED_ACTIONS = new Set([
  'ping',
  'scan_folder',
  'get_documents',
  'get_document_details',
  'start_indexing',
  'pause_indexing',
  'resume_indexing',
  'cancel_indexing',
  'retry_failed',
  'get_indexing_progress',
  'get_unindexed_documents',
  'get_library_statistics',
  'get_ocr_capabilities',
  'get_ocr_settings',
  'update_ocr_settings',
  'start_ocr',
  'pause_ocr',
  'resume_ocr',
  'cancel_ocr',
  'retry_ocr',
  'reindex_document',
  'get_document_errors',
  'mark_needs_review',
  'get_validation_report',
  'export_unindexed_csv',
  'search',
  'search_multi_db',
  'get_search_facets',
  'get_search_history',
  'record_search_history',
  'delete_search_history_item',
  'clear_search_history',
  'relocate_document',
  'export_library',
  'start_export_async',
  'get_export_progress',
  'cancel_export',
  'validate_import',
  'execute_import',
  'start_import_async',
  'get_import_progress',
  'cancel_import',
  'rebuild_fts_index',
  'reset_database',
  'optimize_database',
  'get_pdf_file_info',
  'read_pdf_byte_range',
  'get_pdf_page_text',
  'search_within_pdf',
  'get_epub_metadata_and_toc',
  'get_epub_chapter_content',
  'get_epub_resource',
  'search_within_epub',
  'list_bookmarks',
  'add_bookmark',
  'delete_bookmark',
  'list_notes',
  'add_note',
  'update_note',
  'delete_note',
  'get_reading_history',
  'upsert_reading_history',
  'get_last_opened_document',
  'get_reader_settings',
  'save_reader_settings',
  'reset_document_reader_settings',
  'resolve_document_real_path',
  'get_direct_pdf_file_info',
  'read_direct_pdf_byte_range',
  'search_direct_pdf_text',
  'get_direct_epub_metadata_and_toc',
  'get_direct_epub_chapter_content',
  'get_direct_epub_resource',
  'search_direct_epub_text',
]);

function isWithinAuthorizedRoot(candidatePath: string): boolean {
  try {
    const resolved = fs.realpathSync(path.resolve(candidatePath));
    if (authorizedFiles.has(resolved)) {
      return true;
    }
    for (const root of authorizedRoots) {
      if (resolved === root || resolved.startsWith(root + path.sep)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function isAuthorizedSaveTarget(candidatePath: string): boolean {
  try {
    const resolved = path.resolve(candidatePath);
    if (authorizedSaveFiles.has(resolved)) {
      return true;
    }
    const parentResolved = fs.realpathSync(path.dirname(resolved));
    for (const root of authorizedRoots) {
      if (parentResolved === root || parentResolved.startsWith(root + path.sep)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function resolveResourcesDir(): string {
  if (process.env.NODE_ENV === 'development') {
    return path.resolve(__dirname, '../../../resources');
  }
  return (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? '';
}

function getBackendCommand(): { command: string; args: string[] } {
  if (process.env.NODE_ENV === 'development') {
    return {
      command: 'python',
      args: [path.resolve(__dirname, '../../../backend/main.py')],
    };
  }
  const resourcesDir = resolveResourcesDir();
  return {
    command: path.join(resourcesDir, 'backend', 'uol-backend.exe'),
    args: [],
  };
}

export function startPythonBackend(dbPath: string): void {
  activeDbPath = dbPath;
  isShuttingDown = false;
  if (pythonProc && !pythonProc.killed && pythonProc.stdin.writable) return;
  stdoutBuffer = '';
  recentStderr = '';

  const { command, args } = getBackendCommand();
  const resourcesDir = resolveResourcesDir();
  const ocrDir = path.join(resourcesDir, 'ocr');
  const tessdataDir = path.join(ocrDir, 'tessdata');
  const spawned = spawn(command, [...args, '--db', dbPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      UOL_RESOURCES_DIR: resourcesDir,
      UOL_OCR_DIR: ocrDir,
      UOL_TESSDATA_DIR: tessdataDir,
      TESSDATA_PREFIX: tessdataDir,
    },
  });
  pythonProc = spawned;

  spawned.stdout.on('data', (chunk: Buffer) => {
    stdoutBuffer += chunk.toString('utf-8');
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as { requestId?: number };
        if (typeof parsed.requestId === 'number' && pendingRequests.has(parsed.requestId)) {
          const entry = pendingRequests.get(parsed.requestId)!;
          pendingRequests.delete(parsed.requestId);
          entry.resolve(parsed);
        }
      } catch {
        // Ignore non-JSON diagnostic lines
      }
    }
  });

  spawned.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8');
    recentStderr = (recentStderr + text).slice(-1600);
  });

  spawned.on('error', (err: Error) => {
    recentStderr = (recentStderr + `\nSpawn error: ${err.message}`).slice(-1600);
  });

  spawned.on('exit', (code, signal) => {
    if (pythonProc === spawned) {
      pythonProc = null;
    }
    stdoutBuffer = '';
    const detail = recentStderr.trim();
    const exitMessage = detail
      ? `Proses backend Python berhenti (code=${String(code)}, signal=${String(signal)}): ${detail.slice(-400)}`
      : `Proses backend Python berhenti secara tidak terduga (code=${String(code)}).`;
    for (const [, pending] of pendingRequests) {
      pending.reject(new Error(exitMessage));
    }
    pendingRequests.clear();
  });
}

export function stopPythonBackend(): Promise<void> {
  isShuttingDown = true;
  const proc = pythonProc;
  pythonProc = null;
  if (!proc) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const forceTimer = setTimeout(() => {
      try {
        if (!proc.killed) {
          proc.kill();
        }
      } catch {
        // Ignore kill error on already-exited child
      }
      finish();
    }, 1500);

    proc.once('exit', () => {
      clearTimeout(forceTimer);
      finish();
    });

    try {
      if (proc.stdin.writable) {
        proc.stdin.write(JSON.stringify({ action: 'shutdown', requestId: -1 }) + '\n');
        proc.stdin.end();
      } else {
        proc.kill();
      }
    } catch {
      try {
        proc.kill();
      } catch {
        clearTimeout(forceTimer);
        finish();
      }
    }
  });
}

function invokePython(payload: Record<string, unknown>): Promise<unknown> {
  if ((!pythonProc || !pythonProc.stdin.writable) && !isShuttingDown && activeDbPath) {
    startPythonBackend(activeDbPath);
  }
  if (!pythonProc || !pythonProc.stdin.writable) {
    const detail = recentStderr.trim();
    return Promise.reject(
      new Error(
        detail
          ? `Backend Python lokal tidak aktif: ${detail.slice(-300)}`
          : 'Backend Python lokal tidak aktif.',
      ),
    );
  }
  const action = payload.action;
  if (typeof action !== 'string' || !ALLOWED_ACTIONS.has(action)) {
    return Promise.reject(new Error(`Aksi IPC ditolak: ${String(action)}`));
  }

  for (const pathKey of [
    'folder_path',
    'source_documents_root',
    'export_target_dir',
    'target_documents_dir',
    'package_dir',
    'package_path',
    'new_file_path',
    'file_path',
  ]) {
    const val = payload[pathKey];
    if (val !== undefined && val !== null && val !== '') {
      if (typeof val !== 'string' || !isWithinAuthorizedRoot(val)) {
        return Promise.reject(
          new Error('Akses folder atau berkas ditolak: pilih terlebih dahulu melalui dialog sistem.'),
        );
      }
    }
  }

  const zipTarget = payload.zip_file_path;
  if (zipTarget !== undefined && zipTarget !== null && zipTarget !== '') {
    if (typeof zipTarget !== 'string' || !isAuthorizedSaveTarget(zipTarget)) {
      return Promise.reject(
        new Error('Lokasi berkas ZIP tujuan ditolak: pilih terlebih dahulu melalui dialog sistem.'),
      );
    }
  }

  const outgoingPayload: Record<string, unknown> = { ...payload };
  if (action === 'search_multi_db') {
    const profileList = listDatabaseProfiles();
    outgoingPayload.profiles = profileList.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      db_path: p.dbPath,
      is_active: p.id === profileList.activeId,
    }));
  }

  const requestId = ++requestCounter;
  return new Promise((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    try {
      pythonProc!.stdin.write(JSON.stringify({ ...outgoingPayload, requestId }) + '\n');
    } catch (err) {
      pendingRequests.delete(requestId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function getDialogParentWindow(): BrowserWindow | undefined {
  const win = currentWindowGetter() ?? BrowserWindow.getFocusedWindow();
  return win && !win.isDestroyed() ? win : undefined;
}

async function switchBackendDatabase(targetDbPath: string): Promise<void> {
  await stopPythonBackend();
  authorizedRoots.clear();
  authorizedFiles.clear();
  activeDbPath = targetDbPath;
  startPythonBackend(targetDbPath);
  await invokePython({ action: 'ping' });
}

export function registerIpcHandlers(
  getMainWindow: () => BrowserWindow | null,
  dbPath: string,
): void {
  currentWindowGetter = getMainWindow;
  activeDbPath = dbPath;
  if (ipcHandlersRegistered) {
    return;
  }
  ipcHandlersRegistered = true;

  ipcMain.handle('app:getRuntimeInfo', async () => {
    const activeProfile = getActiveDatabaseProfile();
    return {
      appVersion: app.getVersion(),
      userDataPath: app.getPath('userData'),
      dbPath: activeDbPath ?? activeProfile.dbPath,
      activeProfileId: activeProfile.id,
      activeProfileName: activeProfile.name,
    };
  });

  ipcMain.handle('db:listProfiles', async () => {
    return listDatabaseProfiles();
  });

  ipcMain.handle('db:createAndSwitch', async (_event, customName?: unknown) => {
    const nameStr = typeof customName === 'string' ? customName : undefined;
    const prevProfile = getActiveDatabaseProfile();
    await stopPythonBackend();
    try {
      const created = createAndActivateDatabaseProfile(nameStr);
      await switchBackendDatabase(created.activeProfile.dbPath);
      return {
        ...created.list,
        activeProfile: created.activeProfile,
      };
    } catch (err) {
      // Restore backend on previous DB if creation or startup fails
      startPythonBackend(prevProfile.dbPath);
      throw err;
    }
  });

  ipcMain.handle('db:switchProfile', async (_event, profileId: unknown) => {
    if (typeof profileId !== 'string' || !profileId.trim()) {
      throw new Error('ID profil database tidak valid.');
    }
    const prevProfile = getActiveDatabaseProfile();
    if (prevProfile.id === profileId.trim() && activeDbPath === prevProfile.dbPath) {
      return {
        ...listDatabaseProfiles(),
        activeProfile: prevProfile,
      };
    }
    await stopPythonBackend();
    try {
      const switched = switchActiveDatabaseProfile(profileId.trim());
      await switchBackendDatabase(switched.activeProfile.dbPath);
      return {
        ...switched.list,
        activeProfile: switched.activeProfile,
      };
    } catch (err) {
      switchActiveDatabaseProfile(prevProfile.id);
      startPythonBackend(prevProfile.dbPath);
      throw err;
    }
  });

  ipcMain.handle('db:renameProfile', async (_event, params: unknown) => {
    const rec =
      params && typeof params === 'object' && !Array.isArray(params)
        ? (params as { profileId?: unknown; name?: unknown })
        : {};
    if (typeof rec.profileId !== 'string' || typeof rec.name !== 'string') {
      throw new Error('Parameter ubah nama database tidak valid.');
    }
    return renameDatabaseProfile(rec.profileId, rec.name);
  });

  ipcMain.handle('db:deleteProfile', async (_event, profileId: unknown) => {
    if (typeof profileId !== 'string' || !profileId.trim()) {
      throw new Error('ID profil database tidak valid.');
    }
    const cleanId = profileId.trim();
    const currentActive = getActiveDatabaseProfile();
    const wasActive = currentActive.id === cleanId;
    if (wasActive) {
      await stopPythonBackend();
    }
    const result = deleteDatabaseProfile(cleanId);
    if (wasActive || result.activeChanged) {
      await switchBackendDatabase(result.activeProfile.dbPath);
    }
    return {
      ...result.list,
      activeProfile: result.activeProfile,
      activeChanged: result.activeChanged,
    };
  });

  ipcMain.handle('db:searchMulti', async (_event, queryPayload: unknown) => {
    const cleanPayload =
      queryPayload && typeof queryPayload === 'object' && !Array.isArray(queryPayload)
        ? (queryPayload as Record<string, unknown>)
        : {};
    return invokePython({
      ...cleanPayload,
      action: 'search_multi_db',
    });
  });

  ipcMain.handle('dialog:selectFolder', async (_event, customTitle?: unknown) => {
    const title =
      typeof customTitle === 'string' && customTitle.trim()
        ? customTitle.trim().slice(0, 120)
        : 'Pilih Folder Koleksi Dokumen';
    const parent = getDialogParentWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
      title,
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = fs.realpathSync(path.resolve(result.filePaths[0]));
    authorizedRoots.add(chosen);
    return chosen;
  });

  ipcMain.handle('dialog:selectDocumentFile', async () => {
    const parent = getDialogParentWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      title: 'Pilih Lokasi Berkas Pengganti',
      filters: [{ name: 'Dokumen PDF & EPUB', extensions: ['pdf', 'epub'] }],
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = fs.realpathSync(path.resolve(result.filePaths[0]));
    authorizedFiles.add(chosen);
    return chosen;
  });

  ipcMain.handle('dialog:selectExportZipPath', async (_event, exportFormat?: unknown) => {
    const fmt = String(exportFormat ?? '').toLowerCase();
    const isUolBackup = fmt === 'uolbackup';
    const isSqliteDb = fmt === 'sqlite_db';
    const parent = getDialogParentWindow();
    const opts: Electron.SaveDialogOptions = {
      title: isSqliteDb
        ? 'Simpan File Database Langsung (.db) untuk Android'
        : isUolBackup
          ? 'Simpan Paket Backup Perpustakaan (.uolbackup)'
          : 'Simpan Paket Ekspor ZIP Perpustakaan',
      defaultPath: isSqliteDb
        ? 'UniversalOfflineLibrary_Android.db'
        : isUolBackup
          ? 'UniversalOfflineLibrary_Backup.uolbackup'
          : 'UniversalOfflineLibrary_Export.zip',
      filters: isSqliteDb
        ? [{ name: 'Database SQLite UOL (.db)', extensions: ['db'] }]
        : isUolBackup
          ? [{ name: 'Paket Backup UOL (.uolbackup)', extensions: ['uolbackup'] }]
          : [{ name: 'Arsip ZIP Perpustakaan', extensions: ['zip'] }],
    };
    const result = parent
      ? await dialog.showSaveDialog(parent, opts)
      : await dialog.showSaveDialog(opts);
    if (result.canceled || !result.filePath) {
      return null;
    }
    const resolved = path.resolve(result.filePath);
    authorizedSaveFiles.add(resolved);
    return resolved;
  });

  ipcMain.handle('dialog:selectImportZipFile', async () => {
    const parent = getDialogParentWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      title: 'Pilih Paket Perpustakaan (.uolbackup / .zip)',
      filters: [{ name: 'Paket Perpustakaan UOL', extensions: ['uolbackup', 'zip'] }],
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = fs.realpathSync(path.resolve(result.filePaths[0]));
    authorizedFiles.add(chosen);
    return chosen;
  });

  ipcMain.handle('backend:invoke', async (_event: unknown, payload: unknown) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Argumen IPC harus berupa objek.');
    }
    return invokePython(payload as Record<string, unknown>);
  });

  ipcMain.handle('dialog:openReaderFile', async () => {
    const parent = getDialogParentWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      title: 'Buka Berkas PDF atau EPUB dengan Reader',
      filters: [{ name: 'Dokumen PDF & EPUB', extensions: ['pdf', 'epub'] }],
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, opts)
      : await dialog.showOpenDialog(opts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return authorizeExternalReaderFile(result.filePaths[0]);
  });

  ipcMain.handle('shell:openWithDefaultReader', async (_event, params: unknown) => {
    const realPath = await resolveTargetRealPath(params);
    const errMsg = await shell.openPath(realPath);
    if (errMsg) {
      throw new Error(`Gagal membuka berkas dengan aplikasi pembaca bawaan sistem: ${errMsg}`);
    }
    return { ok: true, filePath: realPath };
  });

  ipcMain.handle('shell:openWithSystemPicker', async (_event, params: unknown) => {
    const realPath = await resolveTargetRealPath(params);
    if (process.platform === 'win32') {
      const child = spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', realPath], {
        shell: false,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      return { ok: true, filePath: realPath };
    }
    const errMsg = await shell.openPath(realPath);
    if (errMsg) {
      throw new Error(`Gagal membuka pemilih aplikasi pembaca: ${errMsg}`);
    }
    return { ok: true, filePath: realPath };
  });

  ipcMain.handle('shell:revealInFolder', async (_event, params: unknown) => {
    const realPath = await resolveTargetRealPath(params);
    shell.showItemInFolder(realPath);
    return { ok: true, filePath: realPath };
  });

  ipcMain.handle('shell:openPdfAtPage', async (_event, params: unknown) => {
    const rec =
      params && typeof params === 'object' && !Array.isArray(params)
        ? (params as { pageNumber?: unknown })
        : {};
    const targetPage = Math.max(1, Math.floor(Number(rec.pageNumber ?? 1) || 1));

    let realPath: string;
    try {
      realPath = await resolveTargetRealPath(params);
    } catch (err) {
      return {
        ok: false,
        launched: false,
        pageNavigationSupported: false,
        noExternalViewer: false,
        viewerName: '',
        targetPage,
        filePath: null,
        message: err instanceof Error ? err.message : 'Gagal menemukan berkas PDF asli.',
      };
    }

    if (path.extname(realPath).toLowerCase() !== '.pdf') {
      return {
        ok: false,
        launched: false,
        pageNavigationSupported: false,
        noExternalViewer: false,
        viewerName: '',
        targetPage,
        filePath: realPath,
        message: 'Pembukaan halaman eksternal hanya berlaku untuk berkas PDF.',
      };
    }

    if (process.platform === 'win32') {
      const candidates: Array<{ name: string; exe: string; args: string[] }> = [
        {
          name: 'SumatraPDF',
          exe: path.join(process.env.LOCALAPPDATA || '', 'SumatraPDF', 'SumatraPDF.exe'),
          args: ['-page', String(targetPage), realPath],
        },
        {
          name: 'SumatraPDF',
          exe: path.join(process.env.ProgramFiles || 'C:\\Program Files', 'SumatraPDF', 'SumatraPDF.exe'),
          args: ['-page', String(targetPage), realPath],
        },
        {
          name: 'SumatraPDF',
          exe: path.join(
            process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
            'SumatraPDF',
            'SumatraPDF.exe',
          ),
          args: ['-page', String(targetPage), realPath],
        },
        {
          name: 'Adobe Acrobat',
          exe: path.join(
            process.env.ProgramFiles || 'C:\\Program Files',
            'Adobe',
            'Acrobat DC',
            'Acrobat',
            'Acrobat.exe',
          ),
          args: ['/A', `page=${targetPage}`, realPath],
        },
        {
          name: 'Adobe Acrobat Reader',
          exe: path.join(
            process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
            'Adobe',
            'Acrobat Reader DC',
            'Reader',
            'AcroRd32.exe',
          ),
          args: ['/A', `page=${targetPage}`, realPath],
        },
        {
          name: 'Adobe Acrobat Reader',
          exe: path.join(
            process.env.ProgramFiles || 'C:\\Program Files',
            'Adobe',
            'Acrobat Reader DC',
            'Reader',
            'AcroRd32.exe',
          ),
          args: ['/A', `page=${targetPage}`, realPath],
        },
        {
          name: 'Foxit PDF Reader',
          exe: path.join(
            process.env.ProgramFiles || 'C:\\Program Files',
            'Foxit Software',
            'Foxit PDF Reader',
            'FoxitPDFReader.exe',
          ),
          args: ['/A', `page=${targetPage}`, realPath],
        },
        {
          name: 'Foxit PDF Reader',
          exe: path.join(
            process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
            'Foxit Software',
            'Foxit PDF Reader',
            'FoxitPDFReader.exe',
          ),
          args: ['/A', `page=${targetPage}`, realPath],
        },
        {
          name: 'Foxit Reader',
          exe: path.join(
            process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
            'Foxit Software',
            'Foxit Reader',
            'FoxitReader.exe',
          ),
          args: ['/A', `page=${targetPage}`, realPath],
        },
      ];

      for (const viewer of candidates) {
        if (viewer.exe && fs.existsSync(viewer.exe)) {
          try {
            const child = spawn(viewer.exe, viewer.args, {
              shell: false,
              detached: true,
              stdio: 'ignore',
            });
            child.unref();
            return {
              ok: true,
              launched: true,
              pageNavigationSupported: true,
              noExternalViewer: false,
              viewerName: viewer.name,
              targetPage,
              filePath: realPath,
              message: `PDF asli dibuka melalui ${viewer.name} langsung ke Halaman ${targetPage}.`,
            };
          } catch {
            // Fall through to next candidate or OS default
          }
        }
      }
    }

    const errMsg = await shell.openPath(realPath);
    if (errMsg) {
      return {
        ok: false,
        launched: false,
        pageNavigationSupported: false,
        noExternalViewer: true,
        viewerName: 'Tidak Ditemukan',
        targetPage,
        filePath: realPath,
        message: `Tidak ada aplikasi pembaca PDF eksternal yang tersedia atau terasosiasi (${errMsg}). Halaman tujuan: Halaman ${targetPage}.`,
      };
    }

    return {
      ok: true,
      launched: true,
      pageNavigationSupported: false,
      noExternalViewer: false,
      viewerName: 'Aplikasi PDF Bawaan Sistem',
      targetPage,
      filePath: realPath,
      message: `PDF asli dibuka menggunakan aplikasi bawaan sistem, namun aplikasi tersebut tidak mendukung parameter navigasi halaman otomatis. Silakan arahkan ke Halaman ${targetPage} secara manual atau gunakan Pembaca PDF Internal.`,
    };
  });
}

export interface ExternalReaderFileDescriptor {
  filePath: string;
  fileName: string;
  format: 'PDF' | 'EPUB';
  sizeBytes: number;
}

export function authorizeExternalReaderFile(candidatePath: string): ExternalReaderFileDescriptor | null {
  try {
    const absCandidate = path.resolve(candidatePath);
    if (fs.lstatSync(absCandidate).isSymbolicLink()) {
      return null;
    }
    const resolved = fs.realpathSync(absCandidate);
    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return null;
    }
    const ext = path.extname(resolved).toLowerCase();
    if (ext !== '.pdf' && ext !== '.epub') {
      return null;
    }
    authorizedFiles.add(resolved);
    return {
      filePath: resolved,
      fileName: path.basename(resolved),
      format: ext === '.pdf' ? 'PDF' : 'EPUB',
      sizeBytes: stat.size,
    };
  } catch {
    return null;
  }
}

async function resolveTargetRealPath(params: unknown): Promise<string> {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('Parameter lokasi dokumen tidak valid.');
  }
  const rec = params as { documentId?: unknown; filePath?: unknown };

  if (typeof rec.filePath === 'string' && rec.filePath.trim()) {
    const candidate = rec.filePath.trim();
    if (!isWithinAuthorizedRoot(candidate)) {
      throw new Error('Akses berkas ditolak: pilih berkas terlebih dahulu melalui dialog sistem.');
    }
    const resolved = fs.realpathSync(path.resolve(candidate));
    const ext = path.extname(resolved).toLowerCase();
    if ((ext !== '.pdf' && ext !== '.epub') || !fs.existsSync(resolved)) {
      throw new Error('Berkas PDF/EPUB asli tidak ditemukan pada lokasi tersebut.');
    }
    return resolved;
  }

  if (rec.documentId !== undefined && rec.documentId !== null) {
    const docIdNum = Number(rec.documentId);
    if (!Number.isFinite(docIdNum) || docIdNum <= 0) {
      throw new Error('ID dokumen tidak valid.');
    }
    const rpcRes = (await invokePython({
      action: 'resolve_document_real_path',
      document_id: docIdNum,
    })) as {
      ok?: boolean;
      error?: string;
      data?: { absolute_path?: string | null; file_exists_on_disk?: boolean; error?: string | null };
    };
    if (!rpcRes?.ok) {
      throw new Error(rpcRes?.error || 'Gagal memverifikasi path asli dokumen.');
    }
    const absPath = rpcRes.data?.absolute_path;
    if (!absPath || !rpcRes.data?.file_exists_on_disk) {
      throw new Error(rpcRes.data?.error || 'Berkas asli tidak ditemukan di disk.');
    }
    const resolved = fs.realpathSync(path.resolve(absPath));
    const ext = path.extname(resolved).toLowerCase();
    if (ext !== '.pdf' && ext !== '.epub') {
      throw new Error('Hanya berkas PDF dan EPUB yang dapat dibuka.');
    }
    return resolved;
  }

  throw new Error('Parameter documentId atau filePath wajib disediakan.');
}
