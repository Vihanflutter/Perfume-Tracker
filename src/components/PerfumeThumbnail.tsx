import { useState } from 'react';
import type { PerfumeFormat } from '../types/perfume';

const FALLBACK_AQUATIC = '/src/assets/images/bottle_aquatic_fresh_1796983977498.jpg';
const FALLBACK_AMBER = '/src/assets/images/bottle_amber_oud_1796983978424.jpg';
const FALLBACK_DECANT = '/src/assets/images/bottle_decant_vial_1796983974783.jpg';

interface PerfumeThumbnailProps {
  src?: string;
  title: string;
  format: PerfumeFormat;
  className?: string;
}

export function pickFallbackPerfumeImage(title: string, format: PerfumeFormat): string {
  if (format === 'decant' || format === 'discovery_set') {
    return FALLBACK_DECANT;
  }
  const lower = title.toLowerCase();
  if (/ice|aqua|blue|fresh|ocean|voyage|nautica|hawas|bleu|cool|marine|citrus|neroli/.test(lower)) {
    return FALLBACK_AQUATIC;
  }
  return FALLBACK_AMBER;
}

export function PerfumeThumbnail({ src, title, format, className = 'w-[52px] h-[52px]' }: PerfumeThumbnailProps) {
  const [failed, setFailed] = useState(false);
  const fallbackUrl = pickFallbackPerfumeImage(title, format);
  const activeSrc = !failed && src ? src : fallbackUrl;

  return (
    <div
      className={`${className} shrink-0 rounded-xl overflow-hidden bg-[#F5F4F0] border border-[#E6E3DC]`}
    >
      <img
        src={activeSrc}
        alt={title}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => {
          if (!failed) setFailed(true);
        }}
        className="w-full h-full object-cover transition-transform duration-200 ease-out group-hover:scale-105"
      />
    </div>
  );
}
