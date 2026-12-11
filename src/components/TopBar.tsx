import { Plus } from 'lucide-react';
import type { ActiveTab } from '../types/perfume';

interface TopBarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  onOpenAddStore: () => void;
  savedCount: number;
  offersCount: number;
  enabledStoresCount: number;
}

const NAV_ITEMS: Array<{ id: ActiveTab; label: string }> = [
  { id: 'compare', label: 'Compare Prices' },
  { id: 'offers', label: 'Active Offers' },
  { id: 'stores', label: 'Tracked Stores' },
  { id: 'saved', label: 'Saved List' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  onOpenAddStore,
  savedCount,
  offersCount,
  enabledStoresCount,
}: TopBarProps) {
  const getCountHint = (id: ActiveTab): string => {
    if (id === 'saved' && savedCount > 0) return ` (${savedCount})`;
    if (id === 'offers' && offersCount > 0) return ` (${offersCount})`;
    if (id === 'stores') return ` (${enabledStoresCount})`;
    return '';
  };

  return (
    <header className="sticky top-0 z-30 bg-[#F5F4F0]/88 backdrop-blur-md border-b border-[#E4E1DA]">
      <div className="max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4 sm:gap-8">
        {/* Zone 1: Brand wordmark (single text element) */}
        <button
          type="button"
          onClick={() => onSelectTab('compare')}
          className="font-[family-name:var(--font-display)] text-[26px] sm:text-[28px] font-bold tracking-[-0.02em] text-[#141311] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0B6B4F]"
        >
          ScentIndex
        </button>

        {/* Zone 2: Primary navigation links (desktop) */}
        <nav aria-label="Primary" className="hidden md:flex items-center gap-8">
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-5 text-[13.5px] font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B6B4F] ${
                  isActive
                    ? 'text-[#141311] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#141311]'
                    : 'text-[#6A675F] hover:text-[#141311]'
                }`}
              >
                {item.label}
                <span className="font-mono text-[11.5px] text-[#7D796F] tabular-nums">
                  {getCountHint(item.id)}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenAddStore}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-[13px] font-medium text-white bg-[#141311] hover:bg-[#2A2824] rounded-lg transition-all duration-150 shadow-xs whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B6B4F]"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Add Store</span>
          </button>
        </div>
      </div>

      {/* Compact mobile navigation row */}
      <nav
        aria-label="Mobile navigation"
        className="flex md:hidden items-center gap-1 px-4 border-t border-[#E8E5DE] overflow-x-auto bg-[#F5F4F0]/95"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`px-3 py-2.5 text-xs font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                isActive
                  ? 'border-[#141311] text-[#141311]'
                  : 'border-transparent text-[#6A675F]'
              }`}
            >
              {item.label}
              {getCountHint(item.id)}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
