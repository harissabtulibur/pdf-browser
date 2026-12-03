import {
  AlertCircle,
  BookMarked,
  BookOpen,
  FileText,
  FolderTree,
  History,
  Info,
  LayoutDashboard,
  Library,
  PackageOpen,
  Search,
  Settings,
  StickyNote,
  X,
} from 'lucide-react';
import { NavSection } from '../types/library';

interface SidebarProps {
  activeNav: NavSection;
  onSelectNav: (nav: NavSection) => void;
  counts: {
    all: number;
    pdf: number;
    epub: number;
    unindexed: number;
    bookmarks: number;
    notes: number;
  };
  mobileOpen: boolean;
  onCloseMobile: () => void;
  desktopCollapsed?: boolean;
  isDesktopMode?: boolean;
}

interface NavItemConfig {
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
  count?: number;
}

export function Sidebar({
  activeNav,
  onSelectNav,
  counts,
  mobileOpen,
  onCloseMobile,
  desktopCollapsed = false,
  isDesktopMode = false,
}: SidebarProps) {
  const primaryItems: NavItemConfig[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'pencarian', label: 'Pencarian', icon: Search },
    { id: 'semua-dokumen', label: 'Semua Dokumen', icon: Library, count: counts.all },
    { id: 'folder', label: 'Folder', icon: FolderTree },
    { id: 'epub', label: 'EPUB', icon: BookOpen, count: counts.epub },
    { id: 'pdf', label: 'PDF', icon: FileText, count: counts.pdf },
    { id: 'belum-terindeks', label: 'Belum Terindeks', icon: AlertCircle, count: counts.unindexed },
  ];

  const studyItems: NavItemConfig[] = [
    { id: 'riwayat', label: 'Riwayat Membaca', icon: History },
    { id: 'bookmark', label: 'Bookmark', icon: BookMarked, count: counts.bookmarks },
    { id: 'catatan', label: 'Catatan', icon: StickyNote, count: counts.notes },
  ];

  const systemItems: NavItemConfig[] = [
    { id: 'impor', label: 'Impor Perpustakaan', icon: PackageOpen },
    { id: 'pengaturan', label: 'Pengaturan', icon: Settings },
    { id: 'tentang', label: 'Tentang Aplikasi', icon: Info },
  ];

  const renderGroup = (title: string, items: NavItemConfig[]) => (
    <div className="mb-5">
      <div className="px-3 pb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500">
        {title}
      </div>
      <ul className="space-y-0.5">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeNav === item.id;
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  onSelectNav(item.id);
                  onCloseMobile();
                }}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm transition-colors ${
                  isActive
                    ? 'bg-slate-900 font-medium text-white dark:bg-slate-100 dark:text-slate-950'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span
                    className={`ml-2 text-xs tabular-nums ${
                      isActive
                        ? 'text-slate-300 dark:text-slate-600'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/50 lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        aria-hidden={desktopCollapsed && typeof window !== 'undefined' && window.innerWidth >= 1024}
        className={`fixed inset-y-0 left-0 z-40 flex shrink-0 flex-col border-r border-slate-200 bg-white transition-[width,transform,opacity] duration-200 ease-out dark:border-slate-800 dark:bg-slate-900 lg:static lg:translate-x-0 ${
          mobileOpen ? 'w-64 translate-x-0' : 'w-64 -translate-x-full'
        } ${
          desktopCollapsed
            ? 'lg:pointer-events-none lg:w-0 lg:overflow-hidden lg:border-r-0 lg:opacity-0'
            : 'lg:w-64 lg:opacity-100'
        }`}
      >
        <div className="flex h-full w-64 shrink-0 flex-col">
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              onSelectNav('dashboard');
              onCloseMobile();
            }}
            className="text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 dark:focus-visible:outline-slate-100"
          >
            <div className="text-xs font-bold tracking-wide text-slate-900 dark:text-slate-100">
              UNIVERSAL OFFLINE LIBRARY
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              Arsip PDF &amp; EPUB · Offline
            </div>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 lg:hidden"
            aria-label="Tutup menu navigasi"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="Navigasi utama">
          {renderGroup('Perpustakaan', primaryItems)}
          {renderGroup('Aktivitas Membaca', studyItems)}
          {renderGroup('Sistem & Transfer', systemItems)}
        </nav>

        <div className="border-t border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <div className="font-medium text-slate-700 dark:text-slate-300">
            {isDesktopMode ? 'Mode Desktop Offline' : 'Mode Pratinjau Web (DEMO)'}
          </div>
          <div className="mt-0.5 leading-relaxed">
            {isDesktopMode
              ? 'Backend Python lokal & SQLite FTS5 terhubung.'
              : 'Mesin desktop Python + SQLite FTS5 tersedia pada folder proyek lokal.'}
          </div>
        </div>
        </div>
      </aside>
    </>
  );
}
