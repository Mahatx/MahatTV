/**
 * Indexador e Agrupador de Filmes & Séries (VOD) do MahatTV.
 * Separa filmes de episódios, agrupa centenas de milhares de episódios em
 * séries organizadas por Temporada -> Episódio e normaliza categorias VOD.
 */

function stripEmojis(str) {
  return String(str || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toAsciiSlug(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function titleCasePt(str) {
  const small = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'ou', 'com', 'para', 'por', 'a', 'o', 'os', 'as']);
  return str
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, idx) => {
      if (w === 'tv' || w === 'hbo' || w === 'amc' || w === 'sbt' || w === 'bbc' || w === 'ufc' || w === '4k' || w === 'hd' || w === 'fhd') {
        return w.toUpperCase();
      }
      if (idx > 0 && small.has(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(' ');
}

function normalizeVodGroup(rawGroup, mediaKind = 'movie') {
  let clean = stripEmojis(rawGroup || '');
  clean = clean
    .replace(/^(FILMES|FILME|S[ÉE]RIES|S[ÉE]RIE|VOD)\s*[|/:>-]+\s*/i, '')
    .replace(/\s*[|/:>-]+\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) {
    return mediaKind === 'series' ? 'Outras Séries' : 'Filmes Gerais';
  }

  const key = clean
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Normalização das principais plataformas e gêneros para evitar duplicatas entre listas
  if (/netflix/.test(key)) return 'Netflix';
  if (/amazon|prime\s*video/.test(key)) return 'Prime Video';
  if (/disney/.test(key)) return 'Disney+';
  if (/globoplay/.test(key)) return 'Globoplay';
  if (/apple\s*tv/.test(key)) return 'Apple TV+';
  if (/paramount/.test(key)) return 'Paramount+';
  if (/discovery/.test(key)) return 'Discovery+';
  if (/crunch/.test(key)) return 'Crunchyroll & Animes';
  if (/^max$|^hbo|hbo\s*max/.test(key)) return 'Max (HBO)';
  if (/star\s*\+|star\s*plus/.test(key)) return 'Star+';
  if (/amc/.test(key)) return 'AMC+';
  if (/dorama/.test(key)) return 'Doramas';
  if (/turca/.test(key)) return 'Novelas & Séries Turcas';
  if (/mexicana/.test(key)) return 'Novelas Mexicanas';
  if (/novela/.test(key)) return 'Novelas';
  if (/anime/.test(key)) return 'Animes';
  if (/lancamento/.test(key)) return /legend/.test(key) ? 'Lançamentos Legendados' : 'Lançamentos';
  if (/legendad/.test(key)) return 'Legendados';
  if (/nacional|brasil/.test(key)) return 'Nacionais';
  if (/animac|infantil|kids/.test(key)) return 'Animação & Infantil';
  if (/terror|horror/.test(key)) return 'Terror';
  if (/acao|action/.test(key)) return 'Ação';
  if (/comedia|comedy/.test(key)) return 'Comédia';
  if (/drama/.test(key)) return 'Drama';
  if (/ficcao|sci[\s-]*fi/.test(key)) return 'Ficção Científica';
  if (/romance|romantic/.test(key)) return 'Romance';
  if (/suspense|thriller/.test(key)) return 'Suspense';
  if (/document/.test(key)) return 'Documentários';
  if (/aventura|adventure/.test(key)) return 'Aventura';
  if (/guerra|war/.test(key)) return 'Guerra';
  if (/faroeste|western/.test(key)) return 'Faroeste';
  if (/policial|crime/.test(key)) return 'Crime & Policial';
  if (/adult|xxx|18\+|\+18/.test(key)) return 'Adultos (+18)';
  if (/outras?\s*produtor/.test(key)) return 'Outras Produtoras';

  // Se veio tudo em MAIÚSCULAS, aplica capitalização elegante
  if (clean === clean.toUpperCase() && clean.length > 4) {
    return titleCasePt(clean);
  }
  return clean;
}

function parseEpisodeInfo(rawName, url = '', rawGroup = '') {
  const name = String(rawName || '').trim();
  const lowerUrl = String(url || '').toLowerCase();
  const lowerGroup = String(rawGroup || '').toLowerCase();

  // Padrões comuns: "Show S01E02", "Show S01 E02", "Show T01E02", "Show 1x02", "Show - S01E02 - Titulo"
  const patterns = [
    /^(.*?)\s*[-:|]?\s*S(\d{1,2})\s*[.\-_ ]?\s*E(\d{1,4})(?:\s*[-:|]?\s*(.*))?$/i,
    /^(.*?)\s*[-:|]?\s*T(\d{1,2})\s*[.\-_ ]?\s*E(?:P)?(\d{1,4})(?:\s*[-:|]?\s*(.*))?$/i,
    /^(.*?)\s*[-:|]?\s*(\d{1,2})x(\d{1,4})(?:\s*[-:|]?\s*(.*))?$/i,
    /^(.*?)\s*[-:|]?\s*Temporada\s*(\d{1,2})\s*(?:[-:|]?\s*)?Epis[óo]dio\s*(\d{1,4})(?:\s*[-:|]?\s*(.*))?$/i
  ];

  for (const rx of patterns) {
    const m = name.match(rx);
    if (m && m[1] && m[1].trim().length >= 1) {
      const seriesName = m[1].replace(/[\s\-:|–—]+$/g, '').trim();
      const season = Math.max(1, parseInt(m[2], 10) || 1);
      const episode = Math.max(1, parseInt(m[3], 10) || 1);
      const epSuffix = (m[4] || '').trim();
      const sPad = String(season).padStart(2, '0');
      const ePad = String(episode).padStart(2, '0');
      return {
        isSeries: true,
        seriesName,
        season,
        episode,
        episodeCode: `S${sPad}E${ePad}`,
        episodeTitle: epSuffix || `Episódio ${episode}`
      };
    }
  }

  // Fallback: URL contém /series/ ou grupo começa com SÉRIES/NOVELAS mesmo sem SxxExx explícito
  if (lowerUrl.includes('/series/') || /^(s[ée]ries|novelas)\b/i.test(stripEmojis(lowerGroup))) {
    const capMatch = name.match(/^(.*?)\s*(?:EP|Cap\.?|Capítulo)\s*(\d{1,4})\b(.*)$/i);
    if (capMatch && capMatch[1].trim()) {
      const epNum = Math.max(1, parseInt(capMatch[2], 10) || 1);
      return {
        isSeries: true,
        seriesName: capMatch[1].replace(/[\s\-:|–—]+$/g, '').trim(),
        season: 1,
        episode: epNum,
        episodeCode: `S01E${String(epNum).padStart(2, '0')}`,
        episodeTitle: (capMatch[3] || '').trim() || `Episódio ${epNum}`
      };
    }
    return {
      isSeries: true,
      seriesName: name,
      season: 1,
      episode: 1,
      episodeCode: 'S01E01',
      episodeTitle: name
    };
  }

  return { isSeries: false };
}

function extractVodMeta(name, rawGroup) {
  const combined = `${name || ''} ${rawGroup || ''}`;
  const isSubtitled = /\b(leg|legendado|legendados|subtitled)\b/i.test(combined);
  const isDubbed = /\b(dub|dublado|dublados|dual)\b/i.test(combined);
  const yearMatch = String(name || '').match(/\(?(19[4-9]\d|20[0-3]\d)\)?/);
  const upper = String(name || '').toUpperCase();
  let quality = '';
  if (/\b4K\b|\bUHD\b/.test(upper)) quality = '4K';
  else if (/\bFHD\b|\b1080P?\b/.test(upper)) quality = 'FHD';
  else if (/\bHD\b|\b720P?\b/.test(upper)) quality = 'HD';
  else if (/\bCAM\b|\bTS\b/.test(upper)) quality = 'CAM';

  return {
    isSubtitled,
    isDubbed,
    year: yearMatch ? parseInt(yearMatch[1], 10) : null,
    quality
  };
}

/**
 * Constrói o índice completo de Filmes e Séries agrupadas a partir de uma lista bruta de itens VOD.
 */
function buildVodCatalogFromItems(rawItems) {
  const movies = [];
  const movieCategories = new Map();
  const seenMovieUrls = new Set();

  const seriesMap = new Map(); // seriesId -> { summary + seasonsMap }
  const seriesCategories = new Map();

  for (const it of rawItems) {
    if (!it || it.isLive) continue;
    const epInfo = parseEpisodeInfo(it.name, it.url, it.originalGroup || it.group);
    const meta = extractVodMeta(it.name, it.originalGroup || it.group);

    if (epInfo.isSeries) {
      const group = normalizeVodGroup(it.originalGroup || it.group, 'series');
      const slug = toAsciiSlug(epInfo.seriesName) || `serie-${seriesMap.size + 1}`;
      const seriesId = `series:${slug}`;

      let seriesObj = seriesMap.get(seriesId);
      if (!seriesObj) {
        seriesObj = {
          id: seriesId,
          url: `series://${slug}`,
          mediaKind: 'series',
          name: epInfo.seriesName,
          logo: it.logo || '',
          group,
          originalGroup: it.originalGroup || it.group,
          playlist: it.playlist,
          type: 'mp4',
          isLive: false,
          isSubtitled: meta.isSubtitled,
          year: meta.year,
          quality: meta.quality,
          _seasonsMap: new Map(),
          _episodeUrls: new Set()
        };
        seriesMap.set(seriesId, seriesObj);
      } else {
        if (!seriesObj.logo && it.logo) seriesObj.logo = it.logo;
        if (!seriesObj.year && meta.year) seriesObj.year = meta.year;
      }

      if (seriesObj._episodeUrls.has(it.url)) continue;
      seriesObj._episodeUrls.add(it.url);

      let seasonArr = seriesObj._seasonsMap.get(epInfo.season);
      if (!seasonArr) {
        seasonArr = [];
        seriesObj._seasonsMap.set(epInfo.season, seasonArr);
      }

      seasonArr.push({
        id: it.id || it.url,
        name: it.name,
        title: epInfo.episodeTitle,
        episodeCode: epInfo.episodeCode,
        season: epInfo.season,
        episode: epInfo.episode,
        url: it.url,
        logo: it.logo || seriesObj.logo,
        group: seriesObj.group,
        originalGroup: it.originalGroup || it.group,
        playlist: it.playlist,
        type: 'mp4',
        mediaKind: 'episode',
        isLive: false,
        seriesId,
        seriesName: seriesObj.name
      });
    } else {
      if (seenMovieUrls.has(it.url)) continue;
      seenMovieUrls.add(it.url);
      const group = normalizeVodGroup(it.originalGroup || it.group, 'movie');
      const movieObj = {
        ...it,
        mediaKind: 'movie',
        isLive: false,
        type: 'mp4',
        group,
        originalGroup: it.originalGroup || it.group,
        isSubtitled: meta.isSubtitled,
        isDubbed: meta.isDubbed,
        year: meta.year,
        quality: meta.quality
      };
      movies.push(movieObj);
      movieCategories.set(group, (movieCategories.get(group) || 0) + 1);
    }
  }

  // Finaliza lista enxuta de Séries e ordena temporadas/episódios
  const seriesList = [];
  const seriesDetailMap = new Map();

  for (const s of seriesMap.values()) {
    const seasons = Array.from(s._seasonsMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([seasonNum, eps]) => {
        eps.sort((a, b) => a.episode - b.episode || a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
        return { season: seasonNum, episodes: eps };
      });

    const episodeCount = seasons.reduce((acc, sec) => acc + sec.episodes.length, 0);
    const summary = {
      id: s.id,
      url: s.url,
      mediaKind: 'series',
      name: s.name,
      logo: s.logo,
      group: s.group,
      originalGroup: s.originalGroup,
      playlist: s.playlist,
      type: 'mp4',
      isLive: false,
      isSubtitled: s.isSubtitled,
      year: s.year,
      quality: s.quality,
      seasonCount: seasons.length,
      episodeCount
    };

    seriesList.push(summary);
    seriesDetailMap.set(s.id, { ...summary, seasons });
    seriesCategories.set(s.group, (seriesCategories.get(s.group) || 0) + 1);
  }

  return {
    movies,
    movieCategories,
    seriesList,
    seriesDetailMap,
    seriesCategories
  };
}

module.exports = {
  normalizeVodGroup,
  parseEpisodeInfo,
  extractVodMeta,
  buildVodCatalogFromItems
};
