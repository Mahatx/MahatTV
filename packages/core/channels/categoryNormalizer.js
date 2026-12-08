/**
 * Normalizador e Unificador de Categorias do MahatTV.
 * Agrupa categorias fragmentadas de múltiplas fontes (Ramys, iptv-org, Free-TV)
 * em categorias limpas e consistentes em Português, preservando gêneros VOD.
 */

const CANONICAL_CATEGORIES = new Set([
  '📺 TV Aberta & Regionais',
  '⚽ Esportes',
  '🎬 Filmes & Séries',
  '📰 Notícias & Clima',
  '🎭 Entretenimento & Variedades',
  '🧸 Infantil & Animes',
  '🌍 Documentários & Ciência',
  '🎵 Música',
  '📻 Rádios',
  '🙏 Religiosos',
  '🎓 Educação & Cultura',
  '🏛️ Público & Legislativo',
  '🕒 24 Horas',
  '🌎 Internacionais',
  '🔞 Adultos (+18)',
  '📂 Outros'
]);

// Países da lista Free-TV / globais agrupados em "Internacionais" (exceto Brasil/Portugal)
const INTERNATIONAL_COUNTRIES = new Set([
  'afghanistan', 'albania', 'algeria', 'andorra', 'angola', 'argentina', 'armenia', 'aruba',
  'australia', 'austria', 'azerbaijan', 'bahamas', 'bahrain', 'bangladesh', 'barbados',
  'belarus', 'belgium', 'belize', 'benin', 'bermuda', 'bhutan', 'bolivia',
  'bosnia and herzegovina', 'bosnia', 'botswana', 'brunei', 'bulgaria', 'burkina faso',
  'cambodia', 'cameroon', 'canada', 'cape verde', 'chad', 'chile', 'china', 'colombia',
  'congo', 'costa rica', 'croatia', 'cuba', 'cyprus', 'czech republic', 'czechia', 'denmark',
  'dominican republic', 'ecuador', 'egypt', 'el salvador', 'estonia', 'ethiopia', 'faroe islands',
  'fiji', 'finland', 'france', 'gabon', 'gambia', 'georgia', 'germany', 'ghana', 'greece',
  'greenland', 'guadeloupe', 'guatemala', 'guinea', 'guyana', 'haiti', 'honduras', 'hong kong',
  'hungary', 'iceland', 'india', 'indonesia', 'iran', 'iraq', 'ireland', 'israel', 'italy',
  'ivory coast', 'jamaica', 'japan', 'jordan', 'kazakhstan', 'kenya', 'korea', 'south korea',
  'north korea', 'kosovo', 'kuwait', 'kyrgyzstan', 'laos', 'latvia', 'lebanon', 'libya',
  'liechtenstein', 'lithuania', 'luxembourg', 'macau', 'macedonia', 'north macedonia',
  'madagascar', 'malaysia', 'maldives', 'mali', 'malta', 'martinique', 'mauritania', 'mauritius',
  'mexico', 'moldova', 'monaco', 'mongolia', 'montenegro', 'morocco', 'mozambique', 'myanmar',
  'namibia', 'nepal', 'netherlands', 'new zealand', 'nicaragua', 'niger', 'nigeria', 'norway',
  'oman', 'pakistan', 'palestine', 'panama', 'paraguay', 'peru', 'philippines', 'poland',
  'puerto rico', 'qatar', 'romania', 'russia', 'rwanda', 'san marino', 'saudi arabia',
  'senegal', 'serbia', 'singapore', 'slovakia', 'slovenia', 'somalia', 'south africa', 'spain',
  'sri lanka', 'sudan', 'suriname', 'sweden', 'switzerland', 'syria', 'taiwan', 'tajikistan',
  'tanzania', 'thailand', 'togo', 'trinidad and tobago', 'tunisia', 'turkey', 'turkmenistan',
  'uganda', 'ukraine', 'united arab emirates', 'uae', 'uk', 'united kingdom', 'usa',
  'united states', 'uruguay', 'uzbekistan', 'venezuela', 'vietnam', 'yemen', 'zambia', 'zimbabwe',
  'international', 'world', 'arab', 'arabic', 'latino', 'espanol', 'english', 'french', 'german'
]);

function stripToAsciiKey(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^z\s*-\s*/i, '')
    .replace(/^(canais|canal|br|pt|bra)\s*[:|\-]\s*/gi, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\w\s;/&+\-/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeVodCategory(rawGroup) {
  const cleaned = String(rawGroup || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '🎬 Filmes & Séries';
  return cleaned
    .replace(/^FILMES\s*\|\s*/i, 'Filmes • ')
    .replace(/^S[ÉE]RIES\s*\|\s*/i, 'Séries • ')
    .replace(/\bFiccao\b/gi, 'Ficção')
    .replace(/\s+-\s*$/, '')
    .trim();
}

function normalizeCategory(rawGroup, options = {}) {
  const { isLive = true } = options;
  const raw = String(rawGroup || '').trim();

  if (!isLive) {
    return normalizeVodCategory(raw);
  }

  if (CANONICAL_CATEGORIES.has(raw)) {
    return raw;
  }

  if (!raw) return '📂 Outros';

  const key = stripToAsciiKey(raw);
  if (!key || key === 'undefined' || key === 'sem categoria' || key === 'uncategorized' || key === 'canais ao vivo' || key === 'other' || key === 'others') {
    return '📂 Outros';
  }

  // 1. Adultos (+18)
  if (/\b(adulto|adultos|adult|xxx|18\+|erotic|porn)\b/.test(key)) {
    return '🔞 Adultos (+18)';
  }

  // 2. Rádios
  if (/\b(radio|radios|fm)\b/.test(key)) {
    return '📻 Rádios';
  }

  // 3. 24 Horas
  if (/\b(24\s*horas|24h|24\/7)\b/.test(key)) {
    return '🕒 24 Horas';
  }

  // 4. Esportes (unifica Sports, Premiere, SporTV, ESPN, PPV, Libertadores, Champions, Combate, Auto)
  if (
    /\b(sport|sports|esporte|esportes|premiere|sportv|espn|ppv|combate|futebol|football|soccer|libertadores|champions|ufc|lutas|auto|automobilismo|racing|motorsport|bandsports|fox\s*sports|dazn)\b/.test(
      key
    )
  ) {
    return '⚽ Esportes';
  }

  // 5. Infantil & Animes (prioridade antes de Comédia/Educação em grupos como Animation;Kids)
  if (/\b(kid|kids|infantil|infantis|crianca|animation|animacao|anime|animes|cartoon|desenho|desenhos|disney|gloob|nick)\b/.test(key)) {
    return '🧸 Infantil & Animes';
  }

  // 6. Filmes & Séries (unifica Movies, Series, HBO, Telecine, Cine Sky, Classic, VOD Movies)
  if (
    /\b(movie|movies|filme|filmes|serie|series|hbo|telecine|cine\s*sky|cinema|classic|classicos|novela|novelas|paramount|star|megapix|tnt|universal|warner)\b/.test(
      key
    )
  ) {
    return '🎬 Filmes & Séries';
  }

  // 7. Documentários & Ciência (unifica Documentary, Discovery, Science, History, Nature)
  if (/\b(documentary|documentario|documentarios|discovery|science|ciencia|history|historia|nature|natureza|natgeo|animal)\b/.test(key)) {
    return '🌍 Documentários & Ciência';
  }

  // 8. Notícias & Clima (unifica News, Notícias, Weather, Business, Jornalismo)
  if (/\b(news|noticia|noticias|jornalismo|weather|clima|tempo|business|negocios|economia|finance|cnn|globonews|bandnews)\b/.test(key)) {
    return '📰 Notícias & Clima';
  }

  // 9. Religiosos (antes de Música para Music;Religious)
  if (/\b(religious|religioso|religiosos|religiao|gospel|igreja|church|catolico|evangelico|cristao)\b/.test(key)) {
    return '🙏 Religiosos';
  }

  // 10. Música
  if (/\b(music|musica|musicas|musical|mtv|bis|clipes|show|shows)\b/.test(key)) {
    return '🎵 Música';
  }

  // 11. Público & Legislativo
  if (/\b(legislative|legislativo|camara|senado|justica|governo|government|public)\b/.test(key) && !/\bgeneral\b/.test(key)) {
    return '🏛️ Público & Legislativo';
  }

  // 12. Educação & Cultura
  if (/\b(education|educacao|educativo|culture|cultura|cultural|arte|artes|futura|escola|universidade)\b/.test(key)) {
    return '🎓 Educação & Cultura';
  }

  // 13. TV Aberta & Regionais (Globo, Record, SBT, Band, RedeTV, Abertos, General, Brazil, Portugal)
  if (
    /\b(aberto|abertos|globo|record|sbt|band|redetv|regionais|capitais|general|brazil|brasil|portugal|local|nacional|public)\b/.test(
      key
    )
  ) {
    return '📺 TV Aberta & Regionais';
  }

  // 14. Entretenimento & Variedades (Entertainment, Comedy, Family, Lifestyle, Cooking, Travel, Outdoor, Shop, Reality)
  if (
    /\b(entertainment|entretenimento|variedades|variety|comedy|comedia|family|familia|lifestyle|estilo|cooking|culinaria|food|travel|viagem|turismo|outdoor|relax|shop|shopping|vendas|fazenda|bbb|reality|gnt|viva|multishow)\b/.test(
      key
    )
  ) {
    return '🎭 Entretenimento & Variedades';
  }

  // 15. Internacionais (países da Free-TV, VOD por país, ou nomes com caracteres CJK/cirílico/árabe)
  const cleanCountry = key.replace(/^vod\s+/i, '').trim();
  const slashParts = cleanCountry.split('/').map((s) => s.trim()).filter(Boolean);
  if (
    INTERNATIONAL_COUNTRIES.has(cleanCountry) ||
    slashParts.some((p) => INTERNATIONAL_COUNTRIES.has(p)) ||
    /[\u0400-\u04FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(raw)
  ) {
    return '🌎 Internacionais';
  }

  return '📂 Outros';
}

module.exports = {
  CANONICAL_CATEGORIES,
  normalizeCategory
};
