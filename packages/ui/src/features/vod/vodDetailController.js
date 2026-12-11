import { apiClient } from '../../services/apiClient.js';
import { watchHistoryService, formatDuration } from '../../services/watchHistoryService.js';
import { escapeHtml, escapeAttr } from '../../utils/format.js';

export function createVodDetailController({ state, els, onPlayVod, onToggleFavorite }) {
  let currentItem = null; // movie or full seriesDetail
  let selectedSeasonNum = 1;

  function isOpen() {
    return els.vodDetailBackdrop && !els.vodDetailBackdrop.classList.contains('hidden');
  }

  function closeModal() {
    if (!els.vodDetailBackdrop) return;
    els.vodDetailBackdrop.classList.add('hidden');
    currentItem = null;
  }

  function isFavorited(item) {
    return state.favorites.some((f) => f.url === item.url);
  }

  function findNextUnwatchedOrResumeEpisode(seriesDetail) {
    const entry = watchHistoryService.getEntry(seriesDetail.id);
    const seasons = seriesDetail.seasons || [];
    if (!seasons.length) return null;

    // Flatten para busca rápida do próximo episódio
    const flat = [];
    seasons.forEach((s, sIdx) => {
      (s.episodes || []).forEach((ep, eIdx) => {
        flat.push({ ep, sIdx, eIdx, season: s.season });
      });
    });
    if (!flat.length) return null;

    if (entry && entry.url) {
      const idx = flat.findIndex((x) => x.ep.url === entry.url);
      if (idx >= 0) {
        const cur = flat[idx];
        const epProg = entry.episodeProgressMap?.[entry.url] || entry;
        if (epProg.completed && idx + 1 < flat.length) {
          return { ...flat[idx + 1], resumeSec: 0, label: `Próximo: ${flat[idx + 1].ep.episodeCode}` };
        }
        const resumeSec = !epProg.completed && (epProg.currentTime || 0) >= 10 ? epProg.currentTime : 0;
        return {
          ...cur,
          resumeSec,
          label:
            resumeSec > 0
              ? `Continuar ${cur.ep.episodeCode} (${formatDuration(resumeSec)})`
              : `Assistir ${cur.ep.episodeCode}`
        };
      }
    }

    return { ...flat[0], resumeSec: 0, label: `Assistir ${flat[0].ep.episodeCode}` };
  }

  function playEpisodeFromSeries(seriesDetail, seasonIdx, epIdx, resumeSec = 0) {
    const seasonObj = seriesDetail.seasons?.[seasonIdx];
    const ep = seasonObj?.episodes?.[epIdx];
    if (!ep) return;

    closeModal();
    onPlayVod(ep, {
      startTimeSec: resumeSec,
      vodContext: {
        seriesDetail,
        seasonIndex: seasonIdx,
        episodeIndex: epIdx
      }
    });
  }

  function renderMovieModal(movie) {
    const prog = watchHistoryService.getItemProgress(movie);
    const resumeSec = prog && !prog.completed && (prog.currentTime || 0) >= 10 ? prog.currentTime : 0;
    const fav = isFavorited(movie);

    const chips = [];
    if (movie.group) chips.push(`<span class="vod-meta-chip">${escapeHtml(movie.group)}</span>`);
    if (movie.year) chips.push(`<span class="vod-meta-chip">📅 ${movie.year}</span>`);
    if (movie.quality) chips.push(`<span class="vod-meta-chip accent">${escapeHtml(movie.quality)}</span>`);
    chips.push(
      movie.isSubtitled
        ? '<span class="vod-meta-chip sub">📝 Legendado</span>'
        : '<span class="vod-meta-chip dub">🇧🇷 Dublado</span>'
    );

    const progressHtml =
      resumeSec > 0 && prog.duration > 0
        ? `
          <div class="vod-detail-progress-box">
            <div class="vod-detail-progress-meta">
              <span>Continuar de <strong>${formatDuration(resumeSec)}</strong></span>
              <span>${prog.progress || 0}% de ${formatDuration(prog.duration)}</span>
            </div>
            <div class="vod-progress-track"><div class="vod-progress-fill" style="width:${prog.progress || 0}%"></div></div>
          </div>
        `
        : '';

    els.vodDetailBody.innerHTML = `
      <div class="vod-hero" ${movie.logo ? `style="--vod-bg: url('${escapeAttr(movie.logo)}')"` : ''}>
        <div class="vod-hero-poster">
          ${
            movie.logo
              ? `<img src="${escapeAttr(movie.logo)}" alt="${escapeAttr(movie.name)}" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
                 <div class="vod-poster-fallback" style="display:none;">🎬</div>`
              : '<div class="vod-poster-fallback">🎬</div>'
          }
        </div>
        <div class="vod-hero-info">
          <span class="vod-kind-pill">🎬 FILME</span>
          <h2 class="vod-hero-title">${escapeHtml(movie.name)}</h2>
          <div class="vod-meta-row">${chips.join('')}</div>
          ${progressHtml}
          <div class="vod-hero-actions">
            <button id="vodPrimaryPlayBtn" class="btn-glass-primary vod-play-cta">
              ▶ ${resumeSec > 0 ? `Continuar (${formatDuration(resumeSec)})` : 'Assistir Filme'}
            </button>
            ${
              resumeSec > 0
                ? '<button id="vodRestartBtn" class="btn-glass-secondary">↺ Do Início</button>'
                : ''
            }
            <button id="vodDetailFavBtn" class="btn-glass-secondary ${fav ? 'is-favorited' : ''}">
              ${fav ? '★ Na Minha Lista' : '☆ Minha Lista'}
            </button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('vodPrimaryPlayBtn')?.addEventListener('click', () => {
      closeModal();
      onPlayVod(movie, { startTimeSec: resumeSec, vodContext: null });
    });

    document.getElementById('vodRestartBtn')?.addEventListener('click', () => {
      closeModal();
      onPlayVod(movie, { startTimeSec: 0, vodContext: null });
    });

    const favBtn = document.getElementById('vodDetailFavBtn');
    favBtn?.addEventListener('click', () => {
      onToggleFavorite(movie);
      const nowFav = isFavorited(movie);
      favBtn.classList.toggle('is-favorited', nowFav);
      favBtn.textContent = nowFav ? '★ Na Minha Lista' : '☆ Minha Lista';
    });
  }

  function renderSeriesModal(seriesDetail) {
    const seasons = seriesDetail.seasons || [];
    const primaryTarget = findNextUnwatchedOrResumeEpisode(seriesDetail);
    if (!seasons.some((s) => s.season === selectedSeasonNum)) {
      selectedSeasonNum = primaryTarget?.season || seasons[0]?.season || 1;
    }

    const fav = isFavorited(seriesDetail);
    const historyEntry = watchHistoryService.getEntry(seriesDetail.id);
    const epProgressMap = historyEntry?.episodeProgressMap || {};

    const chips = [];
    if (seriesDetail.group) chips.push(`<span class="vod-meta-chip accent">${escapeHtml(seriesDetail.group)}</span>`);
    chips.push(
      `<span class="vod-meta-chip">${seriesDetail.seasonCount} ${seriesDetail.seasonCount === 1 ? 'Temporada' : 'Temporadas'}</span>`
    );
    chips.push(`<span class="vod-meta-chip">${seriesDetail.episodeCount} Episódios</span>`);
    if (seriesDetail.isSubtitled) chips.push('<span class="vod-meta-chip sub">📝 Legendado</span>');

    const seasonTabsHtml = seasons
      .map(
        (s) => `
        <button type="button" class="vod-season-tab ${s.season === selectedSeasonNum ? 'active' : ''}" data-season="${s.season}">
          T${s.season} <span class="vod-season-count">(${s.episodes.length})</span>
        </button>
      `
      )
      .join('');

    const activeSeasonIdx = Math.max(
      0,
      seasons.findIndex((s) => s.season === selectedSeasonNum)
    );
    const activeSeason = seasons[activeSeasonIdx] || { season: 1, episodes: [] };

    const episodesHtml = activeSeason.episodes
      .map((ep, epIdx) => {
        const epProg = epProgressMap[ep.url];
        const isDone = Boolean(epProg?.completed);
        const pct = epProg?.progress || 0;
        const resumeHint =
          !isDone && epProg?.currentTime >= 10
            ? `<span class="vod-ep-resume">Parou em ${formatDuration(epProg.currentTime)}</span>`
            : '';

        return `
          <button type="button" class="vod-episode-row ${isDone ? 'is-watched' : ''}" data-ep-idx="${epIdx}">
            <div class="vod-ep-badge">${escapeHtml(ep.episodeCode || `E${ep.episode}`)}</div>
            <div class="vod-ep-main">
              <div class="vod-ep-title">${escapeHtml(ep.title || ep.name)}</div>
              <div class="vod-ep-sub">
                ${isDone ? '<span class="vod-ep-done">✓ Assistido</span>' : ''}
                ${resumeHint}
              </div>
              ${
                pct > 0 && !isDone
                  ? `<div class="vod-progress-track slim"><div class="vod-progress-fill" style="width:${pct}%"></div></div>`
                  : ''
              }
            </div>
            <span class="vod-ep-play-icon">▶</span>
          </button>
        `;
      })
      .join('');

    els.vodDetailBody.innerHTML = `
      <div class="vod-hero" ${seriesDetail.logo ? `style="--vod-bg: url('${escapeAttr(seriesDetail.logo)}')"` : ''}>
        <div class="vod-hero-poster">
          ${
            seriesDetail.logo
              ? `<img src="${escapeAttr(seriesDetail.logo)}" alt="${escapeAttr(seriesDetail.name)}" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
                 <div class="vod-poster-fallback" style="display:none;">🍿</div>`
              : '<div class="vod-poster-fallback">🍿</div>'
          }
        </div>
        <div class="vod-hero-info">
          <span class="vod-kind-pill series">🍿 SÉRIE</span>
          <h2 class="vod-hero-title">${escapeHtml(seriesDetail.name)}</h2>
          <div class="vod-meta-row">${chips.join('')}</div>
          <div class="vod-hero-actions">
            ${
              primaryTarget
                ? `<button id="vodPrimaryPlayBtn" class="btn-glass-primary vod-play-cta">▶ ${escapeHtml(primaryTarget.label)}</button>`
                : ''
            }
            <button id="vodDetailFavBtn" class="btn-glass-secondary ${fav ? 'is-favorited' : ''}">
              ${fav ? '★ Na Minha Lista' : '☆ Minha Lista'}
            </button>
          </div>
        </div>
      </div>

      <div class="vod-seasons-section">
        <div class="vod-seasons-header">
          <span class="section-label">Temporadas &amp; Episódios</span>
          <div class="vod-season-tabs">${seasonTabsHtml}</div>
        </div>
        <div class="vod-episodes-list">${episodesHtml || '<div class="vod-empty">Nenhum episódio encontrado.</div>'}</div>
      </div>
    `;

    document.getElementById('vodPrimaryPlayBtn')?.addEventListener('click', () => {
      if (primaryTarget) {
        playEpisodeFromSeries(seriesDetail, primaryTarget.sIdx, primaryTarget.eIdx, primaryTarget.resumeSec);
      }
    });

    const favBtn = document.getElementById('vodDetailFavBtn');
    favBtn?.addEventListener('click', () => {
      onToggleFavorite(seriesDetail);
      const nowFav = isFavorited(seriesDetail);
      favBtn.classList.toggle('is-favorited', nowFav);
      favBtn.textContent = nowFav ? '★ Na Minha Lista' : '☆ Minha Lista';
    });

    els.vodDetailBody.querySelectorAll('.vod-season-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        selectedSeasonNum = parseInt(tab.dataset.season, 10) || 1;
        renderSeriesModal(seriesDetail);
      });
    });

    els.vodDetailBody.querySelectorAll('.vod-episode-row').forEach((row) => {
      row.addEventListener('click', () => {
        const epIdx = parseInt(row.dataset.epIdx, 10) || 0;
        const ep = activeSeason.episodes[epIdx];
        const epProg = ep ? epProgressMap[ep.url] : null;
        const resumeSec = epProg && !epProg.completed && (epProg.currentTime || 0) >= 10 ? epProg.currentTime : 0;
        playEpisodeFromSeries(seriesDetail, activeSeasonIdx, epIdx, resumeSec);
      });
    });
  }

  async function openMovie(movie) {
    if (!els.vodDetailBackdrop || !els.vodDetailBody) {
      onPlayVod(movie, { startTimeSec: 0, vodContext: null });
      return;
    }
    currentItem = movie;
    els.vodDetailBackdrop.classList.remove('hidden');
    renderMovieModal(movie);
  }

  async function openSeries(seriesSummaryOrId) {
    if (!els.vodDetailBackdrop || !els.vodDetailBody) return;
    const seriesId = typeof seriesSummaryOrId === 'string' ? seriesSummaryOrId : seriesSummaryOrId?.id;
    if (!seriesId) return;

    els.vodDetailBackdrop.classList.remove('hidden');
    els.vodDetailBody.innerHTML =
      '<div class="vod-loading-state"><div class="spinner"></div><p>Carregando temporadas e episódios...</p></div>';

    try {
      const data = await apiClient.getSeriesDetail(seriesId);
      const detail = data?.series;
      if (!detail) {
        els.vodDetailBody.innerHTML =
          '<div class="vod-empty">Série não encontrada no catálogo atual.</div>';
        return;
      }
      currentItem = detail;
      const target = findNextUnwatchedOrResumeEpisode(detail);
      selectedSeasonNum = target?.season || detail.seasons?.[0]?.season || 1;
      renderSeriesModal(detail);
    } catch (err) {
      els.vodDetailBody.innerHTML = `<div class="vod-empty">Erro ao carregar série: ${escapeHtml(err?.message || 'falha de rede')}</div>`;
    }
  }

  function bindEvents() {
    els.closeVodDetailBtn?.addEventListener('click', closeModal);
    els.vodDetailBackdrop?.addEventListener('click', (e) => {
      if (e.target === els.vodDetailBackdrop) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen()) closeModal();
    });
  }

  return {
    bindEvents,
    openMovie,
    openSeries,
    closeModal,
    isOpen
  };
}
