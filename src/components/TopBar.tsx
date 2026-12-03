import { FileUp, FolderPlus, Menu, Monitor, Moon, Search, Sun } from 'lucide-react';
import { FormEvent, useRef } from 'react';
import { NavSection, ThemeMode } from '../types/library';

interface TopBarProps {
  activeNav: NavSection;
  quickQuery: string;
  onQuickQueryChange: (q: string) => void;
  onQuickSearchSubmit: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenMobileMenu: () => void;
  sidebarCollapsed?: boolean;
  onFilesSelected: (files: FileList) => void;
  isDesktopMode?: boolean;
  onSelectDesktopFolder?: () => void;
  onOpenDirectFile?: (files?: FileList) => void;
}

const NAV_TITLES: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  pencarian: 'Pencarian Dokumen',
  'semua-dokumen': 'Semua Dokumen',
  folder: 'Struktur Folder',
  epub: 'Koleksi EPUB',
  pdf: 'Koleksi PDF',
  'belum-terindeks': 'Belum Terindeks',
  riwayat: 'Riwayat Membaca',
  bookmark: 'Bookmark',
  catatan: 'Catatan Pribadi',
  impor: 'Impor Perpustakaan',
  pengaturan: 'Pengaturan',
  tentang: 'Tentang Aplikasi',
};

export function TopBar({
  activeNav,
  quickQuery,
  onQuickQueryChange,
  onQuickSearchSubmit,
  theme,
  onToggleTheme,
  onOpenMobileMenu,
  sidebarCollapsed = false,
  onFilesSelected,
  isDesktopMode = false,
  onSelectDesktopFolder,
  onOpenDirectFile,
}: TopBarProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const directFileInputRef = useRef<HTMLInputElement>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onQuickSearchSubmit();
  };

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900 sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="rounded-md p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          aria-label="Tampilkan atau sembunyikan menu navigasi"
          aria-expanded={!sidebarCollapsed}
          title="Tampilkan / sembunyikan menu navigasi"
        >
          <Menu className="h-5 w-5" />
        </button>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            UNIVERSAL OFFLINE LIBRARY
            <span className="mx-2 font-normal text-slate-400">/</span>
            <span className="font-medium text-slate-600 dark:text-slate-300">
              {NAV_TITLES[activeNav]}
            </span>
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="hidden max-w-md flex-1 md:flex">
        <div className="relative w-full">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            inputMode="search"
            value={quickQuery}
            onChange={(e) => onQuickQueryChange(e.target.value)}
            placeholder="Cari di sini"
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none focus:placeholder:text-transparent dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-slate-500 dark:focus:bg-slate-900"
          />
        </div>
      </form>

      <div className="flex shrink-0 items-center gap-2">
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          accept=".pdf,.epub"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onFilesSelected(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <input
          ref={directFileInputRef}
          type="file"
          accept=".pdf,.epub"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0 && onOpenDirectFile) {
              onOpenDirectFile(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <button
          type="button"
          onClick={onToggleTheme}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-200 px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          title={
            theme === 'light'
              ? 'Tema Terang (klik untuk Mode Gelap)'
              : theme === 'dark'
                ? 'Tema Gelap (klik untuk Ikuti Sistem)'
                : 'Tema Ikuti Sistem (klik untuk Mode Terang)'
          }
          aria-label="Ubah tema terang, gelap, atau sistem"
        >
          {theme === 'dark' ? (
            <Moon className="h-4 w-4" />
          ) : theme === 'system' ? (
            <Monitor className="h-4 w-4" />
          ) : (
            <Sun className="h-4 w-4" />
          )}
          <span className="hidden xl:inline">
            {theme === 'dark' ? 'Gelap' : theme === 'system' ? 'Sistem' : 'Terang'}
          </span>
        </button>

        {onOpenDirectFile && (
          <button
            type="button"
            onClick={() => {
              if (isDesktopMode) {
                onOpenDirectFile();
              } else {
                directFileInputRef.current?.click();
              }
            }}
            title="Buka file PDF atau EPUB langsung di Reader"
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 text-xs font-medium whitespace-nowrap text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <FileUp className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Buka File...</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (isDesktopMode && onSelectDesktopFolder) {
              onSelectDesktopFolder();
            } else {
              folderInputRef.current?.click();
            }
          }}
          className="inline-flex h-9 items-center gap-2 rounded-md bg-slate-900 px-3.5 text-xs font-medium whitespace-nowrap text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
        >
          <FolderPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Tambahkan Folder</span>
        </button>
      </div>
    </header>
  );
}
