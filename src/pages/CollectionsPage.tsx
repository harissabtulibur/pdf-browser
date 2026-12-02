import { BookMarked, Check, History, Pencil, Plus, StickyNote, Trash2, X } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { formatDateTimeId } from '../services/formatters';
import {
  BookmarkItem,
  LibraryDocument,
  NoteItem,
  ReaderTarget,
  ReadingHistoryItem,
} from '../types/library';

interface HistoryViewProps {
  history: ReadingHistoryItem[];
  documents: LibraryDocument[];
  onOpenReader: (target: ReaderTarget) => void;
}

export function HistoryView({ history, documents, onOpenReader }: HistoryViewProps) {
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          POSISI TERAKHIR TERSIMPAN DI LIBRARY.DB
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Riwayat Membaca
        </h1>
      </div>

      {history.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Belum ada riwayat membaca. Buka dokumen dari Daftar atau Pencarian untuk mencatat posisi terakhir.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {history.map((item) => {
            const doc = documents.find((d) => d.id === item.documentId);
            if (!doc) return null;
            return (
              <div
                key={item.documentId}
                className="flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <History className="h-3.5 w-3.5 shrink-0" />
                    <span>{doc.format}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-data">{doc.folderPath}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatDateTimeId(item.lastOpenedAt)}</span>
                  </div>
                  <h2 className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-100">
                    {doc.title}
                  </h2>
                  <div className="mt-1 text-xs text-slate-600 tabular-nums dark:text-slate-400">
                    {item.lastPage
                      ? `Terakhir di Halaman ${item.lastPage}`
                      : item.lastChapterTitle
                        ? `Terakhir di ${item.lastChapterTitle}`
                        : 'Dibuka'}
                    {item.lastAnchorId ? ` · #${item.lastAnchorId}` : ''}
                    {' · '}Progres {item.progressPercent}%
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onOpenReader({
                      documentId: doc.id,
                      pageNumber: item.lastPage,
                      chapterId: item.lastChapterId,
                      sectionIdentifier: item.lastSectionIdentifier,
                      anchorId: item.lastAnchorId,
                      cfiLocator: item.lastCfiLocator,
                      excerpt: item.lastExcerpt,
                      skipResumePrompt: true,
                    })
                  }
                  className="shrink-0 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium whitespace-nowrap text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
                >
                  Lanjutkan Membaca
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface BookmarksViewProps {
  bookmarks: BookmarkItem[];
  onOpenReader: (target: ReaderTarget) => void;
  onRemoveBookmark: (id: string) => void;
}

export function BookmarksView({
  bookmarks,
  onOpenReader,
  onRemoveBookmark,
}: BookmarksViewProps) {
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="border-b border-slate-200 pb-4 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          PENANDA HALAMAN PDF &amp; BAB EPUB
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Bookmark ({bookmarks.length})
        </h1>
      </div>

      {bookmarks.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Belum ada bookmark tersimpan. Gunakan tombol Bookmark di dalam PDF atau EPUB Reader.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {bookmarks.map((bm) => (
            <div
              key={bm.id}
              className="flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <BookMarked className="h-3.5 w-3.5 shrink-0" />
                  <span>{bm.format}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {bm.pageNumber
                      ? `Halaman ${bm.pageNumber}`
                      : bm.chapterTitle ?? 'Bagian EPUB'}
                  </span>
                  {bm.anchorId && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-data">#{bm.anchorId}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatDateTimeId(bm.createdAt)}</span>
                </div>
                <h2 className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {bm.documentTitle}
                </h2>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">{bm.label}</p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onOpenReader({
                      documentId: bm.documentId,
                      pageNumber: bm.pageNumber,
                      chapterId: bm.chapterId,
                      sectionIdentifier: bm.sectionIdentifier,
                      anchorId: bm.anchorId,
                      cfiLocator: bm.cfiLocator,
                      excerpt: bm.excerpt,
                      skipResumePrompt: true,
                    })
                  }
                  className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-slate-800 hover:bg-slate-900 hover:text-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-100 dark:hover:text-slate-950"
                >
                  Buka Lokasi
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveBookmark(bm.id)}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                  aria-label="Hapus bookmark"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface NotesViewProps {
  notes: NoteItem[];
  documents: LibraryDocument[];
  onAddNote: (note: Omit<NoteItem, 'id' | 'createdAt'>) => void;
  onUpdateNote: (id: string, noteText: string, quotedText?: string) => void;
  onRemoveNote: (id: string) => void;
  onOpenReader: (target: ReaderTarget) => void;
}

export function NotesView({
  notes,
  documents,
  onAddNote,
  onUpdateNote,
  onRemoveNote,
  onOpenReader,
}: NotesViewProps) {
  const [selectedDocId, setSelectedDocId] = useState(documents[0]?.id ?? '');
  const [quotedText, setQuotedText] = useState('');
  const [noteText, setNoteText] = useState('');
  const [filterQuery, setFilterQuery] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editQuoteText, setEditQuoteText] = useState('');
  const [editBodyText, setEditBodyText] = useState('');

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    const doc = documents.find((d) => d.id === selectedDocId);
    if (!doc || !noteText.trim()) return;
    onAddNote({
      documentId: doc.id,
      documentTitle: doc.title,
      format: doc.format,
      pageNumber: doc.format === 'PDF' ? 1 : undefined,
      chapterId: doc.epubChapters?.[0]?.id,
      chapterTitle: doc.epubChapters?.[0]?.title,
      sectionIdentifier: doc.epubChapters?.[0]?.sectionIdentifier,
      quotedText: quotedText.trim(),
      noteText: noteText.trim(),
    });
    setQuotedText('');
    setNoteText('');
  };

  const beginEdit = (note: NoteItem) => {
    setEditingNoteId(note.id);
    setEditQuoteText(note.quotedText);
    setEditBodyText(note.noteText);
  };

  const commitEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!editingNoteId || !editBodyText.trim()) return;
    onUpdateNote(editingNoteId, editBodyText.trim(), editQuoteText.trim());
    setEditingNoteId(null);
  };

  const visibleNotes = notes.filter((n) => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      n.documentTitle.toLowerCase().includes(q) ||
      n.noteText.toLowerCase().includes(q) ||
      n.quotedText.toLowerCase().includes(q)
    );
  });

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            TERHUBUNG KE DOKUMEN &amp; POSISI SUMBER
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Catatan &amp; Kutipan ({notes.length})
          </h1>
        </div>
        <input
          type="search"
          value={filterQuery}
          onChange={(e) => setFilterQuery(e.target.value)}
          placeholder="Cari catatan atau kutipan..."
          className="w-64 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        />
      </div>

      {/* Add Note Form */}
      <form
        onSubmit={handleCreate}
        className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
          Tambah Catatan Baru
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <select
            aria-label="Pilih dokumen sumber"
            value={selectedDocId}
            onChange={(e) => setSelectedDocId(e.target.value)}
            className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {documents.map((d) => (
              <option key={d.id} value={d.id}>
                [{d.format}] {d.title}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={quotedText}
            onChange={(e) => setQuotedText(e.target.value)}
            placeholder="Kutipan teks sumber (opsional)..."
            className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            required
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="Tulis catatan pribadi Anda..."
            className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium whitespace-nowrap text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Simpan Catatan</span>
          </button>
        </div>
      </form>

      {/* Notes List */}
      {visibleNotes.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Belum ada catatan yang cocok. Buat catatan langsung dari halaman ini atau di dalam Reader.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {visibleNotes.map((note) => {
            const isEditing = editingNoteId === note.id;
            return (
              <article key={note.id} className="p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <StickyNote className="h-3.5 w-3.5 shrink-0" />
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        {note.documentTitle}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {note.pageNumber
                          ? `Halaman ${note.pageNumber}`
                          : note.chapterTitle ?? note.format}
                      </span>
                      {note.anchorId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-data">#{note.anchorId}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {formatDateTimeId(note.updatedAt ?? note.createdAt)}
                      </span>
                    </div>

                    {isEditing ? (
                      <form onSubmit={commitEdit} className="mt-3 space-y-2">
                        <input
                          type="text"
                          value={editQuoteText}
                          onChange={(e) => setEditQuoteText(e.target.value)}
                          placeholder="Kutipan sumber (opsional)..."
                          className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                        <textarea
                          rows={3}
                          required
                          value={editBodyText}
                          onChange={(e) => setEditBodyText(e.target.value)}
                          className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>Simpan Perubahan</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingNoteId(null)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                          >
                            <X className="h-3.5 w-3.5" />
                            <span>Batal</span>
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        {note.quotedText && (
                          <blockquote className="mt-2 rounded-md bg-slate-50 px-3 py-2 font-serif-reader text-xs italic text-slate-600 dark:bg-slate-950 dark:text-slate-400">
                            &ldquo;{note.quotedText}&rdquo;
                          </blockquote>
                        )}
                        <p className="mt-2 text-sm text-slate-800 dark:text-slate-200">
                          {note.noteText}
                        </p>
                      </>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenReader({
                          documentId: note.documentId,
                          pageNumber: note.pageNumber,
                          chapterId: note.chapterId,
                          sectionIdentifier: note.sectionIdentifier,
                          anchorId: note.anchorId,
                          cfiLocator: note.cfiLocator,
                          excerpt: note.quotedText || undefined,
                          skipResumePrompt: true,
                        })
                      }
                      className="rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-900 hover:text-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-100 dark:hover:text-slate-950"
                    >
                      Buka Sumber
                    </button>
                    <button
                      type="button"
                      onClick={() => beginEdit(note)}
                      className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                      aria-label="Edit catatan"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveNote(note.id)}
                      className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                      aria-label="Hapus catatan"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

