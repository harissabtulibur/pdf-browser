import { BookMarked, Check, Pencil, Plus, StickyNote, Trash2, X } from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { formatDateTimeId } from '../services/formatters';
import {
  BookmarkItem,
  LibraryDocument,
  NoteItem,
  ReaderTarget,
} from '../types/library';

export interface ActiveLocationSnapshot {
  pageNumber?: number;
  chapterId?: string;
  chapterTitle?: string;
  sectionIdentifier?: string;
  anchorId?: string;
  cfiLocator?: string;
  excerpt?: string;
}

interface ReaderNotesBookmarksDrawerProps {
  open: boolean;
  initialTab: 'bookmarks' | 'notes';
  prefillNoteQuote?: { text: string; key: number } | null;
  document: LibraryDocument;
  activeLocation: ActiveLocationSnapshot;
  bookmarks: BookmarkItem[];
  notes: NoteItem[];
  onClose: () => void;
  onJumpToLocation: (target: Partial<ReaderTarget>) => void;
  onAddBookmark: (bookmark: Omit<BookmarkItem, 'id' | 'createdAt'>) => void;
  onRemoveBookmark: (id: string) => void;
  onAddNote: (note: Omit<NoteItem, 'id' | 'createdAt'>) => void;
  onUpdateNote: (id: string, noteText: string, quotedText?: string) => void;
  onRemoveNote: (id: string) => void;
}

export function ReaderNotesBookmarksDrawer({
  open,
  initialTab,
  prefillNoteQuote,
  document: doc,
  activeLocation,
  bookmarks,
  notes,
  onClose,
  onJumpToLocation,
  onAddBookmark,
  onRemoveBookmark,
  onAddNote,
  onUpdateNote,
  onRemoveNote,
}: ReaderNotesBookmarksDrawerProps) {
  const [tab, setTab] = useState<'bookmarks' | 'notes'>(initialTab);
  const [bmLabel, setBmLabel] = useState('');
  const [noteQuote, setNoteQuote] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editQuote, setEditQuote] = useState('');
  const [editBody, setEditBody] = useState('');

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (prefillNoteQuote?.text) {
      setTab('notes');
      setNoteQuote(prefillNoteQuote.text);
    }
  }, [prefillNoteQuote]);

  const docBookmarks = useMemo(
    () => bookmarks.filter((b) => b.documentId === doc.id),
    [bookmarks, doc.id],
  );
  const docNotes = useMemo(
    () => notes.filter((n) => n.documentId === doc.id),
    [notes, doc.id],
  );

  if (!open) return null;

  const isDirectUnindexed = Boolean(doc.isDirectFile);

  const locationSummary =
    doc.format === 'PDF'
      ? `Halaman ${activeLocation.pageNumber ?? 1}`
      : `${activeLocation.chapterTitle ?? doc.title}${activeLocation.anchorId ? ` · #${activeLocation.anchorId}` : ''}`;

  const handleCreateBookmark = (e: FormEvent) => {
    e.preventDefault();
    const label = bmLabel.trim() || `${doc.title} — ${locationSummary}`;
    onAddBookmark({
      documentId: doc.id,
      documentTitle: doc.title,
      format: doc.format,
      pageNumber: doc.format === 'PDF' ? activeLocation.pageNumber ?? 1 : undefined,
      chapterId: doc.format === 'EPUB' ? activeLocation.chapterId : undefined,
      chapterTitle: doc.format === 'EPUB' ? activeLocation.chapterTitle : undefined,
      sectionIdentifier: doc.format === 'EPUB' ? activeLocation.sectionIdentifier : undefined,
      anchorId: activeLocation.anchorId,
      cfiLocator: activeLocation.cfiLocator,
      excerpt: activeLocation.excerpt,
      label,
    });
    setBmLabel('');
  };

  const handleCreateNote = (e: FormEvent) => {
    e.preventDefault();
    if (!noteBody.trim()) return;
    onAddNote({
      documentId: doc.id,
      documentTitle: doc.title,
      format: doc.format,
      pageNumber: doc.format === 'PDF' ? activeLocation.pageNumber ?? 1 : undefined,
      chapterId: doc.format === 'EPUB' ? activeLocation.chapterId : undefined,
      chapterTitle: doc.format === 'EPUB' ? activeLocation.chapterTitle : undefined,
      sectionIdentifier: doc.format === 'EPUB' ? activeLocation.sectionIdentifier : undefined,
      anchorId: activeLocation.anchorId,
      cfiLocator: activeLocation.cfiLocator,
      quotedText: (noteQuote || activeLocation.excerpt || '').trim(),
      noteText: noteBody.trim(),
    });
    setNoteQuote('');
    setNoteBody('');
  };

  const handleSaveEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!editingNoteId || !editBody.trim()) return;
    onUpdateNote(editingNoteId, editBody.trim(), editQuote.trim());
    setEditingNoteId(null);
  };

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 sm:w-96">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setTab('bookmarks')}
            className={`inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium ${
              tab === 'bookmarks'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <BookMarked className="h-3.5 w-3.5" />
            <span>Bookmark ({docBookmarks.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('notes')}
            className={`inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium ${
              tab === 'notes'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <StickyNote className="h-3.5 w-3.5" />
            <span>Catatan ({docNotes.length})</span>
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          aria-label="Tutup panel bookmark dan catatan"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="border-b border-slate-100 bg-slate-50 px-4 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400">
        Lokasi aktif: <strong className="text-slate-800 dark:text-slate-200">{locationSummary}</strong>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {isDirectUnindexed ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">
            <strong>File Dibuka Langsung:</strong> Dokumen ini dibuka langsung dari lokasi path asli
            tanpa dipindai ke database perpustakaan. Pindai foldernya melalui tombol{' '}
            <strong>Tambahkan Folder</strong> jika Anda ingin menyimpan bookmark dan catatan secara
            permanen.
          </div>
        ) : tab === 'bookmarks' ? (
          <>
            <form onSubmit={handleCreateBookmark} className="space-y-2">
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Tambah Bookmark di Posisi Saat Ini
              </label>
              <input
                type="text"
                value={bmLabel}
                onChange={(e) => setBmLabel(e.target.value)}
                placeholder={`Label (bawaan: ${locationSummary})`}
                className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Simpan Bookmark</span>
              </button>
            </form>

            <div className="space-y-2">
              {docBookmarks.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  Belum ada bookmark untuk dokumen ini.
                </p>
              ) : (
                docBookmarks.map((bm) => (
                  <div
                    key={bm.id}
                    className="rounded-md border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          onJumpToLocation({
                            pageNumber: bm.pageNumber,
                            chapterId: bm.chapterId,
                            sectionIdentifier: bm.sectionIdentifier,
                            anchorId: bm.anchorId,
                            cfiLocator: bm.cfiLocator,
                            excerpt: bm.excerpt,
                          })
                        }
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="text-xs font-semibold text-slate-900 hover:underline dark:text-slate-100">
                          {bm.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                          {bm.pageNumber
                            ? `Halaman ${bm.pageNumber}`
                            : bm.chapterTitle ?? 'Bagian EPUB'}
                          {bm.anchorId ? ` · #${bm.anchorId}` : ''}
                          {' · '}
                          {formatDateTimeId(bm.createdAt)}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveBookmark(bm.id)}
                        className="rounded p-1 text-slate-400 hover:text-rose-600"
                        aria-label="Hapus bookmark"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        ) : (
          <>
            <form onSubmit={handleCreateNote} className="space-y-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Kutipan Teks (opsional)
                </label>
                <textarea
                  rows={2}
                  value={noteQuote}
                  onChange={(e) => setNoteQuote(e.target.value)}
                  placeholder={
                    activeLocation.excerpt
                      ? `Cuplikan aktif: "${activeLocation.excerpt.slice(0, 60)}..."`
                      : 'Tempel kutipan penting dari halaman/bab...'
                  }
                  className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Catatan Pribadi
                </label>
                <textarea
                  rows={3}
                  required
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  placeholder="Tulis ringkasan atau analisis Anda..."
                  className="mt-1 w-full rounded-md border border-slate-200 bg-white p-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Simpan Catatan</span>
              </button>
            </form>

            <div className="space-y-2.5 border-t border-slate-200 pt-3 dark:border-slate-800">
              {docNotes.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  Belum ada catatan untuk dokumen ini.
                </p>
              ) : (
                docNotes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-md border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/60"
                  >
                    {editingNoteId === n.id ? (
                      <form onSubmit={handleSaveEdit} className="space-y-2">
                        <input
                          type="text"
                          value={editQuote}
                          onChange={(e) => setEditQuote(e.target.value)}
                          placeholder="Kutipan (opsional)"
                          className="w-full rounded-sm border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <textarea
                          rows={3}
                          required
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          className="w-full rounded-sm border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <div className="flex items-center gap-1.5">
                          <button
                            type="submit"
                            className="inline-flex items-center gap-1 rounded-sm bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white dark:bg-slate-100 dark:text-slate-950"
                          >
                            <Check className="h-3 w-3" />
                            <span>Simpan</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingNoteId(null)}
                            className="rounded-sm border border-slate-200 px-2.5 py-1 text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-300"
                          >
                            Batal
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                          <button
                            type="button"
                            onClick={() =>
                              onJumpToLocation({
                                pageNumber: n.pageNumber,
                                chapterId: n.chapterId,
                                sectionIdentifier: n.sectionIdentifier,
                                anchorId: n.anchorId,
                                cfiLocator: n.cfiLocator,
                                excerpt: n.quotedText || undefined,
                              })
                            }
                            className="font-medium text-slate-700 hover:underline dark:text-slate-300"
                          >
                            {n.pageNumber
                              ? `Halaman ${n.pageNumber}`
                              : n.chapterTitle ?? 'Bagian EPUB'}
                          </button>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNoteId(n.id);
                                setEditQuote(n.quotedText);
                                setEditBody(n.noteText);
                              }}
                              className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                              aria-label="Edit catatan"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onRemoveNote(n.id)}
                              className="rounded p-1 text-slate-400 hover:text-rose-600"
                              aria-label="Hapus catatan"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        {n.quotedText && (
                          <blockquote className="mt-1.5 font-serif-reader text-[11px] italic text-slate-600 dark:text-slate-400">
                            &ldquo;{n.quotedText}&rdquo;
                          </blockquote>
                        )}
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                          {n.noteText}
                        </p>
                      </>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
