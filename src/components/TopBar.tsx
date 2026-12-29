import { memo } from 'react';
import { Download } from 'lucide-react';
import type { AppView } from '../types/clip';

interface TopBarProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  onOpenExport: () => void;
  queueCount: number;
  hasActiveClip: boolean;
}

const NAV_ITEMS: Array<{ id: AppView; label: string; shortLabel?: string }> = [
  { id: 'studio', label: 'Studio' },
  { id: 'briefs', label: 'Template & Brief', shortLabel: 'Brief' },
  { id: 'queue', label: 'Antrean' },
  { id: 'guide', label: 'Panduan' },
];

export const TopBar = memo(function TopBar({
  activeView,
  onSelectView,
  onOpenExport,
  queueCount,
  hasActiveClip,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#232730] bg-[#0B0C0E] px-3 sm:gap-8 sm:px-5">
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
        className="flex min-w-0 items-center gap-2.5 overflow-x-auto text-[11.5px] font-medium sm:gap-7 sm:text-[13px]"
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

      {/* Zone 3: Single restrained primary action */}
      <div className="shrink-0">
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
