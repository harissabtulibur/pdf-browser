import { app } from 'electron';
import fs from 'fs';
import path from 'path';

export interface LibraryDatabaseProfile {
  id: string;
  name: string;
  dbPath: string;
  createdAt: string;
  lastOpenedAt: string;
}

export interface LibraryDatabaseProfileItem extends LibraryDatabaseProfile {
  fileName: string;
  sizeBytes: number;
  isDefault: boolean;
}

export interface LibraryDatabaseProfileList {
  activeId: string;
  profiles: LibraryDatabaseProfileItem[];
}

interface ProfilesStoreFile {
  activeId: string;
  profiles: LibraryDatabaseProfile[];
}

function getProfilesStorePath(): string {
  return path.join(app.getPath('userData'), 'library_profiles.json');
}

export function resolveAndMigrateDefaultDbPath(): string {
  const userDataPath = app.getPath('userData');
  fs.mkdirSync(userDataPath, { recursive: true });
  const primaryDbPath = path.join(userDataPath, 'library.db');

  if (!fs.existsSync(primaryDbPath)) {
    const candidates: string[] = [];
    const devLegacyPath = path.join(
      app.getPath('appData'),
      'universal-offline-library-desktop',
      'library.db',
    );
    if (devLegacyPath !== primaryDbPath) {
      candidates.push(devLegacyPath);
    }
    if (app.isPackaged) {
      candidates.push(path.join(path.dirname(app.getPath('exe')), 'library.db'));
    }

    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const stat = fs.statSync(candidate);
        if (!stat.isFile() || stat.size < 4096) continue;
        fs.copyFileSync(candidate, primaryDbPath);
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(candidate + suffix)) {
            try {
              fs.copyFileSync(candidate + suffix, primaryDbPath + suffix);
            } catch {
              // Non-fatal if sidecar cannot be copied
            }
          }
        }
        break;
      } catch {
        // Ignore unreadable legacy/portable candidate
      }
    }
  }

  return primaryDbPath;
}

function safeFileSizeWithWal(dbPath: string): number {
  let total = 0;
  for (const suffix of ['', '-wal']) {
    try {
      const target = dbPath + suffix;
      if (fs.existsSync(target)) {
        const st = fs.statSync(target);
        if (st.isFile()) total += st.size;
      }
    } catch {
      // Ignore stat error
    }
  }
  return total;
}

function loadStore(): ProfilesStoreFile {
  const defaultDbPath = resolveAndMigrateDefaultDbPath();
  const storePath = getProfilesStorePath();
  const now = new Date().toISOString();

  const defaultEntry: LibraryDatabaseProfile = {
    id: 'default',
    name: 'Database Utama',
    dbPath: defaultDbPath,
    createdAt: now,
    lastOpenedAt: now,
  };

  try {
    if (fs.existsSync(storePath)) {
      const raw = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as Partial<ProfilesStoreFile>;
      const loaded = Array.isArray(raw.profiles) ? raw.profiles : [];
      const seenIds = new Set<string>();
      const validProfiles: LibraryDatabaseProfile[] = [];

      for (const item of loaded) {
        if (
          !item ||
          typeof item.id !== 'string' ||
          typeof item.name !== 'string' ||
          typeof item.dbPath !== 'string' ||
          !item.id.trim() ||
          !item.dbPath.trim()
        ) {
          continue;
        }
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        validProfiles.push({
          id: item.id,
          name: item.name.trim() || 'Database',
          dbPath: item.id === 'default' ? defaultDbPath : path.resolve(item.dbPath),
          createdAt: typeof item.createdAt === 'string' && item.createdAt ? item.createdAt : now,
          lastOpenedAt:
            typeof item.lastOpenedAt === 'string' && item.lastOpenedAt ? item.lastOpenedAt : now,
        });
      }

      if (!seenIds.has('default')) {
        validProfiles.unshift(defaultEntry);
      }

      const activeId =
        typeof raw.activeId === 'string' && validProfiles.some((p) => p.id === raw.activeId)
          ? raw.activeId
          : 'default';

      return { activeId, profiles: validProfiles };
    }
  } catch {
    // Fall back to fresh default store if JSON is corrupted
  }

  const initial: ProfilesStoreFile = { activeId: 'default', profiles: [defaultEntry] };
  saveStore(initial);
  return initial;
}

function saveStore(store: ProfilesStoreFile): void {
  const storePath = getProfilesStorePath();
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2), 'utf-8');
}

function toProfileList(store: ProfilesStoreFile): LibraryDatabaseProfileList {
  return {
    activeId: store.activeId,
    profiles: store.profiles.map((p) => ({
      ...p,
      fileName: path.basename(p.dbPath),
      sizeBytes: safeFileSizeWithWal(p.dbPath),
      isDefault: p.id === 'default',
    })),
  };
}

export function resolveInitialDatabaseProfile(): LibraryDatabaseProfile {
  const store = loadStore();
  const active = store.profiles.find((p) => p.id === store.activeId) ?? store.profiles[0];
  fs.mkdirSync(path.dirname(active.dbPath), { recursive: true });
  return active;
}

export function getActiveDatabaseProfile(): LibraryDatabaseProfile {
  const store = loadStore();
  return store.profiles.find((p) => p.id === store.activeId) ?? store.profiles[0];
}

export function listDatabaseProfiles(): LibraryDatabaseProfileList {
  return toProfileList(loadStore());
}

export function createAndActivateDatabaseProfile(rawName?: string): {
  activeProfile: LibraryDatabaseProfile;
  list: LibraryDatabaseProfileList;
} {
  const store = loadStore();
  const userDataPath = app.getPath('userData');
  const dbDir = path.join(userDataPath, 'databases');
  fs.mkdirSync(dbDir, { recursive: true });

  const trimmedName = (rawName ?? '').trim();
  const nextNumber = store.profiles.length + 1;
  const friendlyName = trimmedName || `Database ${nextNumber}`;

  const slug = friendlyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  const baseSlug = slug || `database_${nextNumber}`;
  const stamp = Date.now().toString(36);
  const id = `db_${stamp}`;
  let candidatePath = path.join(dbDir, `${baseSlug}_${stamp}.db`);
  let counter = 1;
  while (fs.existsSync(candidatePath)) {
    candidatePath = path.join(dbDir, `${baseSlug}_${stamp}_${counter}.db`);
    counter += 1;
  }

  const now = new Date().toISOString();
  const created: LibraryDatabaseProfile = {
    id,
    name: friendlyName,
    dbPath: candidatePath,
    createdAt: now,
    lastOpenedAt: now,
  };
  store.profiles.push(created);
  store.activeId = created.id;
  saveStore(store);

  return { activeProfile: created, list: toProfileList(store) };
}

export function switchActiveDatabaseProfile(profileId: string): {
  activeProfile: LibraryDatabaseProfile;
  list: LibraryDatabaseProfileList;
} {
  const store = loadStore();
  const target = store.profiles.find((p) => p.id === profileId);
  if (!target) {
    throw new Error(`Profil database "${profileId}" tidak ditemukan.`);
  }
  target.lastOpenedAt = new Date().toISOString();
  store.activeId = target.id;
  fs.mkdirSync(path.dirname(target.dbPath), { recursive: true });
  saveStore(store);
  return { activeProfile: target, list: toProfileList(store) };
}

export function renameDatabaseProfile(
  profileId: string,
  newName: string,
): LibraryDatabaseProfileList {
  const cleanName = newName.trim();
  if (!cleanName) {
    throw new Error('Nama database tidak boleh kosong.');
  }
  const store = loadStore();
  const target = store.profiles.find((p) => p.id === profileId);
  if (!target) {
    throw new Error(`Profil database "${profileId}" tidak ditemukan.`);
  }
  target.name = cleanName;
  saveStore(store);
  return toProfileList(store);
}

export function deleteDatabaseProfile(profileId: string): {
  activeChanged: boolean;
  activeProfile: LibraryDatabaseProfile;
  list: LibraryDatabaseProfileList;
} {
  if (profileId === 'default') {
    throw new Error('Database Utama tidak dapat dihapus.');
  }
  const store = loadStore();
  const idx = store.profiles.findIndex((p) => p.id === profileId);
  if (idx < 0) {
    throw new Error(`Profil database "${profileId}" tidak ditemukan.`);
  }
  const [removed] = store.profiles.splice(idx, 1);
  const activeChanged = store.activeId === removed.id;
  if (activeChanged) {
    store.activeId = 'default';
  }
  saveStore(store);

  for (const suffix of ['', '-wal', '-shm']) {
    try {
      const target = removed.dbPath + suffix;
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    } catch {
      // Non-fatal if file is already removed
    }
  }

  const activeProfile =
    store.profiles.find((p) => p.id === store.activeId) ?? store.profiles[0];
  return { activeChanged, activeProfile, list: toProfileList(store) };
}
