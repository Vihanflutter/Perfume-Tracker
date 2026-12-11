// Pure fragrance-aware query matching, flanker isolation, and inspired-by clone filtering

const STOP_WORDS = new Set([
  'for',
  'men',
  'man',
  'women',
  'woman',
  'him',
  'her',
  'unisex',
  'by',
  'the',
  'of',
  'and',
  'in',
  'to',
  'a',
  'an',
  'perfume',
  'fragrance',
  'cologne',
  'spray',
  'bottle',
  'retail',
  'pack',
  'original',
  'authentic',
  'decant',
  'tester',
  'partial',
  'vial',
  'sample',
  'pour',
  'homme',
  'femme',
]);

// Known fragrance flanker / edition modifiers: if present in a product title
// when the user did NOT include them in their search query, treat as a distinct flanker.
const FLANKER_MODIFIERS = new Set([
  'ice',
  'freeze',
  'frost',
  'ultradose',
  'kenz',
  'glacier',
  'arctic',
  'black',
  'fire',
  'elixir',
  'sapphire',
  'tropical',
  'kobra',
  'cobra',
  'viper',
  'atlantis',
  'diva',
  'verve',
  'crystelle',
  'luceo',
  'boa',
  'malibu',
  'verde',
  'shadow',
  'dusk',
  'dawn',
  'mystic',
  'fusion',
  'qahwa',
  'dukhan',
  'rebel',
  'intense',
  'extreme',
  'absolu',
  'absolut',
  'absolute',
  'sport',
  'cologne',
  'fraiche',
  'lhomme',
  'ultramale',
  'ultra',
  'le',
  'paradise',
  'garden',
  'divine',
  'gold',
  'silver',
  'platinum',
  'oud',
  'noir',
  'rouge',
  'bleu',
  'blue',
  'aqua',
  'acqua',
  'profumo',
  'profondo',
  'privé',
  'prive',
  'private',
  'reserve',
  'royal',
  'imperial',
  'limited',
  'collector',
  'summer',
  'winter',
  'night',
  'nuit',
  'midnight',
  'sunset',
  'sunrise',
  'rose',
  'vanilla',
  'amber',
  'tobacco',
  'leather',
  'cherry',
  'velvet',
  'wild',
  'urban',
  'pure',
  'precious',
  'iconic',
  'untold',
  'sillage',
  'milestone',
  'precieux',
  'loyal',
  'legacy',
]);

// Abbreviations / synonyms commonly typed by fragrance buyers in India
const QUERY_SYNONYMS: Record<string, string[]> = {
  edp: ['edp', 'eau de parfum'],
  edt: ['edt', 'eau de toilette'],
  edc: ['edc', 'eau de cologne'],
  extrait: ['extrait', 'extrait de parfum'],
  ysl: ['ysl', 'yves saint laurent'],
  jpg: ['jpg', 'jean paul gaultier'],
  cdnim: ['cdnim', 'club de nuit intense'],
  adg: ['adg', 'acqua di gio'],
  bdc: ['bdc', 'bleu de chanel'],
  swy: ['swy', 'stronger with you'],
  dhi: ['dhi', 'dior homme intense'],
  '9pm': ['9pm', '9 pm'],
  '9am': ['9am', '9 am'],
};

const INSPIRED_CLONE_PATTERN =
  /\binspired\s+(?:by|from|of)\b|\bimpression\s+of\b|\balternative\s+(?:to|of|for)\b|\bdupe\s+(?:of|for)\b|\bclone\s+(?:of|for)\b|\bin\s+the\s+style\s+of\b|\bsimilar\s+to\b/i;

export interface QueryMatchResult {
  matchesAllCoreTokens: boolean;
  isInspiredClone: boolean;
  extraFlankers: string[];
  strictMatch: boolean;
  looseMatch: boolean;
  score: number;
}

export function normalizeFragranceText(input: string): string {
  return input
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/\b9\s+pm\b/g, '9pm')
    .replace(/\b9\s+am\b/g, '9am')
    .replace(/\beau\s+de\s+parfum\b/g, 'edp')
    .replace(/\beau\s+de\s+toilette\b/g, 'edt')
    .replace(/\beau\s+de\s+cologne\b/g, 'edc')
    .replace(/\byves\s+saint\s+laurent\b/g, 'ysl')
    .replace(/\bjean\s+paul\s+gaultier\b/g, 'jpg')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(normalized: string): string[] {
  return normalized
    .split(' ')
    .filter((t) => t.length >= 1 && !/^\d+ml$/.test(t));
}

function extractCoreTokens(normalizedQuery: string): string[] {
  const tokens = tokenize(normalizedQuery);
  const core = tokens.filter((t) => !STOP_WORDS.has(t) && (t.length >= 2 || /^[a-z0-9]$/.test(t)));
  return core.length > 0 ? core : tokens;
}

function titleContainsToken(normalizedTitle: string, titleTokens: Set<string>, token: string): boolean {
  if (titleTokens.has(token)) return true;
  const syns = QUERY_SYNONYMS[token];
  if (syns) {
    for (const syn of syns) {
      const normSyn = normalizeFragranceText(syn);
      if (titleTokens.has(normSyn) || normalizedTitle.includes(normSyn)) return true;
    }
  }
  // Allow safe prefix match for longer words (e.g., "sauvag" -> "sauvage"), never short 2-3 char substrings like "ice" in "price"
  if (token.length >= 5) {
    for (const t of titleTokens) {
      if (t.startsWith(token) || token.startsWith(t) && t.length >= 5) {
        return true;
      }
    }
  }
  return false;
}

export function evaluateQueryMatch(title: string, rawQuery: string): QueryMatchResult {
  const trimmedQuery = rawQuery.trim();
  if (!trimmedQuery) {
    return {
      matchesAllCoreTokens: true,
      isInspiredClone: false,
      extraFlankers: [],
      strictMatch: true,
      looseMatch: true,
      score: 1,
    };
  }

  const queryLower = trimmedQuery.toLowerCase();
  const userAskedForClone = /\binspired\b|\bclone\b|\bdupe\b|\bimpression\b|\balternative\b/.test(queryLower);
  const isInspiredClone = !userAskedForClone && INSPIRED_CLONE_PATTERN.test(title);

  // Strip the "Inspired From ..." suffix before checking if the title itself actually names the perfume
  const primaryTitle = isInspiredClone
    ? title.split(INSPIRED_CLONE_PATTERN)[0] || title
    : title;

  const normQuery = normalizeFragranceText(trimmedQuery);
  const normTitle = normalizeFragranceText(primaryTitle);
  const queryCoreTokens = extractCoreTokens(normQuery);
  const titleTokensArr = tokenize(normTitle);
  const titleTokenSet = new Set(titleTokensArr);
  const queryTokenSet = new Set(tokenize(normQuery));
  for (const qt of [...queryTokenSet]) {
    const syns = QUERY_SYNONYMS[qt];
    if (syns) {
      for (const syn of syns) {
        for (const st of tokenize(normalizeFragranceText(syn))) {
          queryTokenSet.add(st);
        }
      }
    }
  }

  let matchedCount = 0;
  for (const qt of queryCoreTokens) {
    if (titleContainsToken(normTitle, titleTokenSet, qt)) {
      matchedCount += 1;
    }
  }

  const score = queryCoreTokens.length > 0 ? matchedCount / queryCoreTokens.length : 1;
  const matchesAllCoreTokens = queryCoreTokens.length > 0 && matchedCount === queryCoreTokens.length;

  // Detect extra flanker words present in the title that were NOT requested in the query
  // (e.g., searching "hawas ice" should flag "Rasasi Hawas Ice Freeze" because "freeze" is an extra flanker!)
  const extraFlankers: string[] = [];
  if (matchesAllCoreTokens) {
    for (const word of titleTokensArr) {
      if (
        FLANKER_MODIFIERS.has(word) &&
        !queryTokenSet.has(word) &&
        word !== 'le' // ignore standalone French article unless paired, handled below
      ) {
        extraFlankers.push(word);
      }
    }
  }

  // Also check "le parfum" as a distinct flanker when user didn't ask for "parfum" or "le parfum"
  if (
    matchesAllCoreTokens &&
    /\ble\s+parfum\b/.test(normTitle) &&
    !/\ble\s+parfum\b/.test(normQuery) &&
    !queryTokenSet.has('parfum')
  ) {
    extraFlankers.push('le parfum');
  }

  const strictMatch = matchesAllCoreTokens && !isInspiredClone && extraFlankers.length === 0;
  // Loose match still requires ALL core query tokens (so "hawas ice" NEVER returns "hawas sapphire" or "ice lust"),
  // while permitting sub-flankers like "hawas ice freeze".
  const looseMatch = matchesAllCoreTokens && !isInspiredClone;

  return {
    matchesAllCoreTokens,
    isInspiredClone,
    extraFlankers,
    strictMatch,
    looseMatch,
    score,
  };
}
