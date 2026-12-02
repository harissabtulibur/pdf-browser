import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
} from 'lucide-react';
import { useState } from 'react';
import { StatusText } from '../components/StatusText';
import { formatBytes } from '../services/formatters';
import { FolderNode, LibraryDocument, ReaderTarget } from '../types/library';

interface FoldersPageProps {
  folders: FolderNode[];
  documents: LibraryDocument[];
  onOpenReader: (target: ReaderTarget) => void;
  onOpenWithDefaultReader?: (doc: LibraryDocument) => Promise<{ ok: boolean; message: string }>;
  onOpenWithSystemPicker?: (doc: LibraryDocument) => Promise<{ ok: boolean; message: string }>;
  onRevealInFolder?: (doc: LibraryDocument) => Promise<{ ok: boolean; message: string }>;
}

export function FoldersPage({
  folders,
  documents,
  onOpenReader,
  onOpenWithSystemPicker,
  onRevealInFolder,
}: FoldersPageProps) {
  const [selectedFolderPath, setSelectedFolderPath] = useState<string>(
    folders[0]?.relativePath ?? '',
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    'Kuliah UT': true,
  });

  const rootFolders = folders.filter((f) => f.parentId === null);

  const countDocsInBranch = (prefix: string) =>
    documents.filter(
      (d) => d.folderPath === prefix || d.folderPath.startsWith(`${prefix}/`),
    ).length;

  const renderFolderBranch = (node: FolderNode, depth = 0) => {
    const children = folders.filter((f) => f.parentId === node.id);
    const hasChildren = children.length > 0;
    const isExpanded = expanded[node.relativePath] ?? true;
    const isSelected = selectedFolderPath === node.relativePath;

    return (
      <div key={node.id}>
        <div
          className={`flex items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors ${
            isSelected
              ? 'bg-slate-900 font-medium text-white dark:bg-slate-100 dark:text-slate-950'
              : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
          }`}
          style={{ paddingLeft: `${depth * 16 + 8}px` }}
        >
          <button
            type="button"
            onClick={() => setSelectedFolderPath(node.relativePath)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          >
            {hasChildren ? (
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded((prev) => ({
                    ...prev,
                    [node.relativePath]: !isExpanded,
                  }));
                }}
                className="rounded-xs p-0.5 hover:bg-slate-200/50"
              >
                {isExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </span>
            ) : (
              <span className="w-4 shrink-0" />
            )}
            <Folder className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{node.name}</span>
          </button>
          <span
            className={`ml-2 text-[11px] tabular-nums ${
              isSelected ? 'text-slate-300 dark:text-slate-600' : 'text-slate-400'
            }`}
          >
            {countDocsInBranch(node.relativePath)}
          </span>
        </div>

        {hasChildren && isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {children.map((child) => renderFolderBranch(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const folderDocs = documents.filter(
    (d) =>
      !selectedFolderPath ||
      d.folderPath === selectedFolderPath ||
      d.folderPath.startsWith(`${selectedFolderPath}/`),
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          STRUKTUR ASLI DIPERTAHANKAN · TANPA MENGUBAH NAMA FILE
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Penjelajah Folder Koleksi
        </h1>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <aside className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
          <div className="mb-2 flex items-center justify-between px-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <span>MyLibrary/</span>
            <button
              type="button"
              onClick={() => setSelectedFolderPath('')}
              className="font-normal underline underline-offset-4 hover:text-slate-900 dark:hover:text-slate-100"
            >
              Tampilkan Semua
            </button>
          </div>
          <div className="space-y-0.5">{rootFolders.map((rf) => renderFolderBranch(rf))}</div>
        </aside>

        <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:col-span-8">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div className="font-mono-data text-xs font-medium text-slate-800 dark:text-slate-200">
              MyLibrary/{selectedFolderPath || '(Semua Subfolder)'}
            </div>
            <div className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {folderDocs.length} berkas
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {folderDocs.map((doc) => (
              <div
                key={doc.id}
                className="flex flex-col justify-between gap-3 px-4 py-3.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {doc.format === 'PDF' ? (
                      <FileText className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                    ) : (
                      <BookOpen className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
                    )}
                    <span className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                      {doc.fileName}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono-data">{doc.relativePath}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatBytes(doc.fileSizeBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <StatusText status={doc.indexingStatus} compact />
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {onOpenWithSystemPicker && (
                    <button
                      type="button"
                      onClick={() => {
                        void onOpenWithSystemPicker(doc);
                      }}
                      title="Pilih Aplikasi Pembaca (Open With... path file asli)"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Open With</span>
                    </button>
                  )}
                  {onRevealInFolder && (
                    <button
                      type="button"
                      onClick={() => {
                        void onRevealInFolder(doc);
                      }}
                      title="Tampilkan di Explorer"
                      aria-label={`Tampilkan ${doc.fileName} di Explorer`}
                      className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      onOpenReader({
                        documentId: doc.id,
                        pageNumber: doc.format === 'PDF' ? 1 : undefined,
                        chapterId: doc.epubChapters?.[0]?.id,
                      })
                    }
                    className="shrink-0 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-900 hover:text-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-100 dark:hover:text-slate-950"
                  >
                    Buka Dokumen
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
