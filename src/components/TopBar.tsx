import { memo, useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, CopyPlus, Download, FilePlus2, Sparkles, Trash2 } from 'lucide-react';
import type { AppView } from '../types/clip';

interface TopBarProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onOpenExport: () => void;
  onOpenAutonomous?: () => void;
  onSaveDraft: () => void;
  onSaveAsNewDraft: () => void;
  onNewProject: (saveCurrentFirst: boolean) => void;
  draftSavedPulse?: boolean;
  queueCount: number;
  hasActiveClip: boolean;
}

const NAV_ITEMS: Array<{ id: AppView; label: string; shortLabel?: string }> = [
  { id: 'studio', label: 'Studio' },
  { id: 'briefs', label: 'Template & Brief', shortLabel: 'Brief' },
  { id: 'queue', label: 'Draft' },
  { id: 'guide', label: 'Panduan' },
];

export const TopBar = memo(function TopBar({
  activeView,
  onSelectView,
  onOpenExport,
  onOpenAutonomous,
  onSaveDraft,
  onSaveAsNewDraft,
  onNewProject,
  draftSavedPulse,
  queueCount,
  hasActiveClip,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#232730] bg-[#0B0C0E] px-3 sm:gap-6 sm:px-5">
      {/* Zone 1: Single-element brand wordmark */}
      <button
        type="button"
        onClick={() => onSelectView('studio')}
        className="shrink-0 whitespace-nowrap text-[14px] font-bold tracking-tight text-[#F4F5F7] transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FF5A1F] sm:text-[15px]"
      >
        KlipSiap
      </button>

      {/* Zone 2: Clean single-line typography nav links */}
      <nav
        aria-label="Navigasi utama"
        className="flex min-w-0 items-center gap-2.5 overflow-x-auto text-[11.5px] font-medium sm:gap-6 sm:text-[13px]"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeView === item.id;
          const baseLabel = item.shortLabel ? (
            <>
              <span className="sm:hidden">{item.shortLabel}</span>
              <span className="hidden sm:inline">{item.label}</span>
            </>
          ) : (
            item.label
          );
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`shrink-0 whitespace-nowrap border-b-[1.5px] py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FF5A1F] ${
                isActive
                  ? 'border-[#FF5A1F] text-[#F4F5F7]'
                  : 'border-transparent text-[#9CA3B0] hover:text-[#F4F5F7]'
              }`}
            >
              {baseLabel}
              {item.id === 'queue' && queueCount > 0 ? ` (${queueCount})` : ''}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Draft, New & Export actions */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onSaveDraft}
          disabled={!hasActiveClip}
          aria-label="Simpan Draft"
          title="Simpan proyek aktif ke daftar Draft"
          data-testid="topbar-save-draft-btn"
          className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5A1F] sm:px-2.5 ${
            draftSavedPulse
              ? 'border-[#4ADE80]/60 bg-[#4ADE80]/15 text-[#86EFAC]'
              : hasActiveClip
                ? 'border-[#232730] bg-[#181B21] text-[#E2E8F0] hover:border-[#FF5A1F]'
                : 'cursor-not-allowed border-[#232730] bg-[#14171D] text-[#525866]'
          }`}
        >
          {draftSavedPulse ? (
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <BookmarkPlus className="h-3.5 w-3.5 shrink-0 text-[#FF5A1F]" aria-hidden="true" />
          )}
          <span className="hidden md:inline">{draftSavedPulse ? 'Tersimpan' : 'Simpan Draft'}</span>
        </button>

        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="Buat proyek baru"
            aria-expanded={menuOpen}
            title="Buat baru atau duplikat draft"
            data-testid="topbar-new-project-btn"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#232730] bg-[#181B21] px-2 py-1.5 text-xs font-medium text-[#E2E8F0] transition-colors hover:border-[#FF5A1F] sm:px-2.5"
          >
            <FilePlus2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden md:inline">Baru</span>
          </button>

          {menuOpen && (
            <div
              role="menu"
              className="absolute right-0 mt-1.5 w-60 rounded-lg border border-[#2A2F3A] bg-[#14171D] p-1.5 shadow-2xl"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onNewProject(true);
                }}
                className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[#F4F5F7] hover:bg-[#1E222B]"
              >
                <BookmarkPlus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4ADE80]" aria-hidden="true" />
                <span>
                  <span className="block font-semibold">Simpan Draft & Buat Baru</span>
                  <span className="block text-[10.5px] text-[#9CA3B0]">
                    Simpan pekerjaan ini lalu mulai timeline kosong (bahan video tetap ada)
                  </span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!hasActiveClip}
                onClick={() => {
                  setMenuOpen(false);
                  onSaveAsNewDraft();
                }}
                className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-xs text-[#F4F5F7] hover:bg-[#1E222B] disabled:opacity-40"
              >
                <CopyPlus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF5A1F]" aria-hidden="true" />
                <span>
                  <span className="block font-semibold">Duplikat Jadi Draft Baru</span>
                  <span className="block text-[10.5px] text-[#9CA3B0]">
                    Buat salinan versi baru tanpa menimpa draft ini
                  </span>
                </span>
              </button>
              <div className="my-1 border-t border-[#232730]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onNewProject(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[#FCA5A5] hover:bg-[#EF4444]/10"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Kosongkan Timeline (tanpa simpan)</span>
              </button>
            </div>
          )}
        </div>

        {onOpenAutonomous && (
          <button
            type="button"
            onClick={onOpenAutonomous}
            aria-label="Produksi Video Otomatis"
            data-testid="topbar-autonomous-btn"
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#FF5A1F]/60 bg-[#FF5A1F]/12 px-2 py-1.5 text-xs font-semibold text-[#FF956B] transition-colors hover:bg-[#FF5A1F]/22 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5A1F] sm:px-2.5"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden lg:inline">Produksi Otomatis</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenExport}
          disabled={!hasActiveClip}
          aria-label="Ekspor"
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5A1F] sm:px-3 ${
            hasActiveClip
              ? 'bg-[#FF5A1F] text-[#0B0C0E] hover:bg-[#FF7340]'
              : 'cursor-not-allowed border border-[#232730] bg-[#181B21] text-[#6E7685]'
          }`}
        >
          <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Ekspor</span>
        </button>
      </div>
    </header>
  );
});

