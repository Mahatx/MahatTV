import { apiClient } from '../../services/apiClient.js';
import { watchHistoryService, formatDuration } from '../../services/watchHistoryService.js';
import { escapeHtml, escapeAttr, sortClientItems } from '../../utils/format.js';

const VOD_VIRTUAL_PLAYLISTS = new Set(['__VOD_MOVIES__', '__VOD_SERIES__']);

export function createCatalogController({
  state,
  els,
  onScannerUpdate,
  onPlayChannel,
  onOpenVodMovie,
  onOpenVodSeries,
  onFetchEpgGuide,
  onExitEpgMode
}) {
  function isVodPlaylist(name = state.currentPlaylist) {
    return VOD_VIRTUAL_PLAYLISTS.has(name);
  }
  function toggleMobileSidebar(forceOpen) {
    const isOpen = typeof forceOpen === 'boolean' ? forceOpen : !els.sidebar.classList.contains('open');
    els.sidebar.classList.toggle('open', isOpen);
    els.sidebarBackdrop.classList.toggle('hidden', !isOpen);
  }

  function updateCategorySortButtonUI() {
    if (!els.catSortToggleBtn) return;
    if (state.categorySort === 'az') {
      els.catSortToggleBtn.textContent = '🔤 A–Z';
      els.catSortToggleBtn.title = 'Categorias em ordem alfabética (clique para ordenar por quantidade)';
    } else {
      els.catSortToggleBtn.textContent = '🔢 Qtd';
      els.catSortToggleBtn.title = 'Categorias por quantidade de canais (clique para ordenar A–Z)';
    }
  }

  function updateFavCounter() {
    els.favCount.textContent = state.favorites.length;
  }

  async function syncFavoritesToServer() {
    try {
      await apiClient.syncFavorites(state.favorites);
    } catch {
      // Silencioso
    }
  }

  async function hydrateFavorites() {
    try {
      const data = await apiClient.getFavorites();
      const serverFavs = Array.isArray(data?.favorites)
        ? data.favorites.filter((f) => f && typeof f === 'object' && f.url)
        : [];
      const merged = new Map();
      // Carrega primeiro os favoritos salvos no projeto/servidor, depois mescla os locais
      serverFavs.forEach((f) => merged.set(f.url, f));
      state.favorites.forEach((f) => {
        if (f && f.url) merged.set(f.url, f);
      });

      const mergedArr = Array.from(merged.values());
      const localChanged = mergedArr.length !== state.favorites.length;
      const serverNeedsUpdate = mergedArr.length !== serverFavs.length;

      state.favorites = mergedArr;
      if (localChanged) {
        localStorage.setItem('iptv_favorites_v1', JSON.stringify(state.favorites));
      }
      updateFavCounter();

      if (serverNeedsUpdate && state.favorites.length > 0) {
        await syncFavoritesToServer();
      }
    } catch {
      // Se offline, mantém apenas favoritos locais
    }
  }

  function resetFilterChipToAll() {
    if (state.typeFilter === 'FAV') {
      state.typeFilter = 'ALL';
      els.filterChips.forEach((c) => c.classList.toggle('active', c.dataset.type === 'ALL'));
    }
  }

  function updateMobileNavHighlight() {
    const isFav = state.typeFilter === 'FAV';
    els.mobNavFavs?.classList.toggle('active', isFav);
    els.mobNavOnline?.classList.toggle(
      'active',
      !isFav && !isVodPlaylist(state.currentPlaylist)
    );
    els.mobNavLiveBR?.classList.toggle('active', !isFav && state.currentPlaylist === '__LIVE_BR__');
    els.mobNavMovies?.classList.toggle('active', !isFav && state.currentPlaylist === '__VOD_MOVIES__');
    els.mobNavSeries?.classList.toggle('active', !isFav && state.currentPlaylist === '__VOD_SERIES__');
  }

  function updateSidebarActiveState(playlistName) {
    const isVod = isVodPlaylist(playlistName);
    document.body.classList.toggle('vod-mode', isVod);

    els.btnViewOnline.classList.toggle('active', playlistName === '__ONLINE__');
    els.btnViewOffline.classList.toggle('active', playlistName === '__OFFLINE__');
    els.btnViewLiveBR.classList.toggle('active', playlistName === '__LIVE_BR__');
    els.btnViewAllLists.classList.toggle('active', playlistName === '__ALL_LIVE__');
    els.btnViewMovies?.classList.toggle('active', playlistName === '__VOD_MOVIES__');
    els.btnViewSeries?.classList.toggle('active', playlistName === '__VOD_SERIES__');

    if (
      ['__ONLINE__', '__OFFLINE__', '__LIVE_BR__', '__ALL_LIVE__', '__VOD_MOVIES__', '__VOD_SERIES__'].includes(
        playlistName
      )
    ) {
      els.playlistSelect.value = '';
      if (els.cfgPlaylistSelect) els.cfgPlaylistSelect.value = '';
    } else {
      els.playlistSelect.value = playlistName;
      if (els.cfgPlaylistSelect) els.cfgPlaylistSelect.value = playlistName;
    }

    updateMobileNavHighlight();
  }

  function renderContinueWatching() {
    if (!els.continueWatchingSection || !els.continueWatchingTrack) return;
    if (!isVodPlaylist() || state.searchQuery || state.typeFilter === 'FAV') {
      els.continueWatchingSection.classList.add('hidden');
      return;
    }

    const filterKind = state.currentPlaylist === '__VOD_MOVIES__' ? 'movie' : 'series';
    const entries = watchHistoryService.getContinueWatching(filterKind, 16);
    if (!entries.length) {
      els.continueWatchingSection.classList.add('hidden');
      return;
    }

    els.continueWatchingSection.classList.remove('hidden');
    els.continueWatchingTrack.innerHTML = '';
    const frag = document.createDocumentFragment();

    entries.forEach((entry) => {
      const card = document.createElement('div');
      card.className = 'cw-card';
      const subText =
        entry.mediaKind === 'series'
          ? `${entry.episodeCode || 'Ep.'} • ${entry.completed ? 'Assistido' : formatDuration(entry.currentTime)}`
          : `${formatDuration(entry.currentTime)}${entry.duration ? ` / ${formatDuration(entry.duration)}` : ''}`;

      card.innerHTML = `
        <button class="cw-remove-btn" title="Remover de Continuar Assistindo">✕</button>
        <div class="cw-poster">
          ${
            entry.logo
              ? `<img src="${escapeAttr(entry.logo)}" alt="${escapeAttr(entry.name)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'" />`
              : `<span>${entry.mediaKind === 'series' ? '🍿' : '🎬'}</span>`
          }
        </div>
        <div class="cw-body">
          <div class="cw-title" title="${escapeAttr(entry.name)}">${escapeHtml(entry.name)}</div>
          <div class="cw-sub">${escapeHtml(subText)}</div>
          <div class="vod-progress-track slim">
            <div class="vod-progress-fill" style="width:${entry.progress || 0}%"></div>
          </div>
        </div>
      `;

      card.querySelector('.cw-remove-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        watchHistoryService.removeEntry(entry.key);
      });

      card.addEventListener('click', () => {
        if (entry.mediaKind === 'series' && entry.seriesId) {
          onOpenVodSeries?.(entry.seriesId);
        } else {
          onOpenVodMovie?.({
            url: entry.url,
            name: entry.name,
            logo: entry.logo,
            group: entry.group,
            playlist: entry.playlist,
            type: 'mp4',
            mediaKind: 'movie',
            isLive: false
          });
        }
      });

      frag.appendChild(card);
    });

    els.continueWatchingTrack.appendChild(frag);
  }

  function updateActiveCategoryPill() {
    if (!els.activeCategoryPill) return;
    els.activeCategoryPill.textContent =
      state.currentCategory === 'ALL' ? '📂 Todas as Categorias' : `📂 ${state.currentCategory}`;
  }

  function updatePaginationUI() {
    const noun =
      state.currentPlaylist === '__VOD_MOVIES__'
        ? 'filmes'
        : state.currentPlaylist === '__VOD_SERIES__'
        ? 'séries'
        : 'canais';
    els.resultsSummary.textContent = `${state.items.length} de ${state.totalItems.toLocaleString('pt-BR')} ${noun}`;
    els.pageIndicator.textContent = `${state.page} / ${state.totalPages.toLocaleString('pt-BR')}`;
    els.pageIndicatorBottom.textContent = `Página ${state.page} de ${state.totalPages.toLocaleString('pt-BR')}`;

    const isFirst = state.page <= 1;
    const isLast = state.page >= state.totalPages;
    els.prevPageBtn.disabled = isFirst;
    els.nextPageBtn.disabled = isLast;
    els.prevPageBottomBtn.disabled = isFirst;
    els.nextPageBottomBtn.disabled = isLast;
    els.bottomPagination.classList.toggle('hidden', state.totalPages <= 1);
  }

  function toggleFavorite(item) {
    const idx = state.favorites.findIndex((f) => f.url === item.url);
    if (idx >= 0) state.favorites.splice(idx, 1);
    else state.favorites.push(item);

    localStorage.setItem('iptv_favorites_v1', JSON.stringify(state.favorites));
    updateFavCounter();
    syncFavoritesToServer();

    if (state.typeFilter === 'FAV') {
      if (state.viewMode === 'epg') onFetchEpgGuide();
      else renderFavorites();
    } else if (state.sortBy === 'favorites_first') {
      fetchItems();
    }
  }

  function renderGrid(items) {
    els.itemsGrid.innerHTML = '';
    const showVodPosters =
      isVodPlaylist() ||
      (items.length > 0 && items.every((it) => it.mediaKind === 'movie' || it.mediaKind === 'series'));
    els.itemsGrid.classList.toggle('vod-poster-grid', showVodPosters);
    renderContinueWatching();

    if (!items.length) {
      const emptyHint =
        state.currentPlaylist === '__ONLINE__'
          ? 'Nenhum canal ao vivo verificado como Online ainda. Abra Configurações → Verificador para testar os canais!'
          : isVodPlaylist()
          ? 'Nenhum título encontrado. Se a lista Filmes-Series.m3u8 ainda não foi baixada, abra Repositório & Listas para sincronizar.'
          : 'Nenhum canal encontrado para os filtros selecionados.';
      els.itemsGrid.innerHTML = `
        <div style="grid-column: 1/-1; padding: 48px 20px; text-align:center; color:#94a3b8;">
          ${escapeHtml(emptyHint)}
        </div>
      `;
      return;
    }

    const frag = document.createDocumentFragment();
    const favUrls = new Set(state.favorites.map((f) => f.url));

    items.forEach((item) => {
      const isFav = favUrls.has(item.url);

      // Card Pôster Vertical 2:3 para Filmes & Séries (VOD)
      if (item.mediaKind === 'movie' || item.mediaKind === 'series' || showVodPosters) {
        const isSeries = item.mediaKind === 'series';
        const prog = watchHistoryService.getItemProgress(item);
        const pct = prog && !prog.completed ? prog.progress || 0 : 0;

        const card = document.createElement('div');
        card.className = 'vod-poster-card';

        const badges = [];
        if (isSeries) {
          badges.push(`<span class="vod-badge series">${item.seasonCount || 1}T • ${item.episodeCount || 1} Eps</span>`);
        } else if (item.quality) {
          badges.push(`<span class="vod-badge quality">${escapeHtml(item.quality)}</span>`);
        }
        if (item.isSubtitled) {
          badges.push('<span class="vod-badge sub">LEG</span>');
        }

        const metaLine = isSeries
          ? `${item.group}${prog?.episodeCode ? ` • ${prog.episodeCode}` : ''}`
          : `${item.group}${item.year ? ` • ${item.year}` : ''}`;

        card.innerHTML = `
          <div class="vod-poster-media">
            ${
              item.logo
                ? `<img src="${escapeAttr(item.logo)}" alt="${escapeAttr(item.name)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
                   <div class="vod-poster-fallback" style="display:none;">${isSeries ? '🍿' : '🎬'}</div>`
                : `<div class="vod-poster-fallback">${isSeries ? '🍿' : '🎬'}</div>`
            }
            <div class="vod-poster-gradient"></div>
            <div class="vod-poster-badges-top">${badges.join('')}</div>
            <button class="fav-btn ${isFav ? 'favorited' : ''}" title="Minha Lista">★</button>
            ${
              pct > 0
                ? `<div class="vod-poster-progress-bar"><div class="vod-poster-progress-fill" style="width:${pct}%"></div></div>`
                : ''
            }
          </div>
          <div class="vod-poster-footer">
            <div class="vod-poster-title" title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</div>
            <div class="vod-poster-meta" title="${escapeAttr(metaLine)}">${escapeHtml(metaLine)}</div>
          </div>
        `;

        const favBtn = card.querySelector('.fav-btn');
        favBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleFavorite(item);
          favBtn.classList.toggle('favorited');
        });

        card.addEventListener('click', () => {
          if (isSeries) {
            onOpenVodSeries?.(item);
          } else {
            onOpenVodMovie?.(item);
          }
        });

        frag.appendChild(card);
        return;
      }

      const isPlaying = state.currentStream && state.currentStream.url === item.url;
      const statusClass =
        item.status === 'online' ? 'status-online' : item.status === 'offline' ? 'status-offline' : '';

      const card = document.createElement('div');
      card.className = `channel-card ${isPlaying ? 'active' : ''} ${statusClass}`;

      const badgeLabel = item.type === 'mp4' ? 'VOD' : item.type === 'm3u8' ? 'HLS' : 'LIVE';
      const statusPillHtml =
        item.status === 'online'
          ? `<span class="card-status-pill online">● ONLINE</span>`
          : item.status === 'offline'
          ? `<span class="card-status-pill offline">✕ OFFLINE</span>`
          : '';

      card.innerHTML = `
        <div class="card-thumb">
          <span class="card-type-badge ${item.type}">${badgeLabel}</span>
          <button class="fav-btn ${isFav ? 'favorited' : ''}" title="Favoritar">★</button>
          ${statusPillHtml}
          <button class="check-one-btn" title="Testar canal">⚡</button>
          <div class="card-logo-circle">
            ${
              item.logo
                ? `<img src="${escapeAttr(item.logo)}" alt="${escapeAttr(item.name)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';" />
                   <div class="card-thumb-fallback" style="display:none;">📺</div>`
                : `<div class="card-thumb-fallback">📺</div>`
            }
          </div>
        </div>
        <div class="card-body">
          <div class="card-title" title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</div>
          <div class="card-group" title="${escapeAttr(item.group)} • ${escapeAttr(item.playlist)}">${escapeHtml(item.group)}</div>
          ${
            item.epgNow
              ? `<div class="card-epg-now" title="Agora no ar: ${escapeAttr(item.epgNow.title)}">
                   <div class="card-epg-text">▶ ${escapeHtml(item.epgNow.title)}</div>
                   <div class="card-epg-bar"><div class="card-epg-bar-fill" style="width:${item.epgNow.progress || 0}%"></div></div>
                 </div>`
              : ''
          }
        </div>
      `;

      const favBtn = card.querySelector('.fav-btn');
      favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(item);
        favBtn.classList.toggle('favorited');
      });

      const checkBtn = card.querySelector('.check-one-btn');
      checkBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        checkBtn.textContent = '⏳';
        checkBtn.disabled = true;
        try {
          const data = await apiClient.checkSingleChannel(item);
          item.status = data.status;
          if (data.scanner) onScannerUpdate(data.scanner);
          renderGrid(state.items);
        } catch {
          checkBtn.textContent = '!';
        }
      });

      card.addEventListener('click', () => {
        document.querySelectorAll('.channel-card.active').forEach((c) => c.classList.remove('active'));
        card.classList.add('active');
        onPlayChannel(item);
      });

      frag.appendChild(card);
    });

    els.itemsGrid.appendChild(frag);
  }

  function renderFavorites() {
    const q = state.searchQuery.toLowerCase();
    const filtered = sortClientItems(
      state.favorites.filter(
        (item) => !q || item.name.toLowerCase().includes(q) || item.group.toLowerCase().includes(q)
      ),
      state.sortBy
    );
    state.items = filtered;
    state.totalItems = filtered.length;
    state.totalPages = 1;
    state.page = 1;
    if (els.activeCategoryPill) els.activeCategoryPill.textContent = '⭐ Meus Favoritos';
    updatePaginationUI();
    renderGrid(filtered);
  }

  async function fetchItems(scrollTop = false) {
    if (state.viewMode === 'epg') return onFetchEpgGuide();
    if (state.typeFilter === 'FAV') return renderFavorites();

    const data = await apiClient.getItems({
      playlist: state.currentPlaylist,
      category: state.currentCategory,
      search: state.searchQuery,
      type: state.typeFilter,
      sort: state.sortBy,
      page: String(state.page),
      limit: String(state.limit)
    });

    state.items = data.items || [];
    state.totalItems = data.total || 0;
    state.totalPages = data.totalPages || 1;
    if (data.scanner) onScannerUpdate(data.scanner);

    updatePaginationUI();
    renderGrid(state.items);

    if (scrollTop) els.itemsGrid.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderCategories() {
    const filter = els.categorySearch.value.trim().toLowerCase();
    els.categoryList.innerHTML = '';

    const totalAll = state.categories.reduce((acc, c) => acc + c.count, 0);
    const allLi = document.createElement('li');
    allLi.className = `category-item ${state.currentCategory === 'ALL' ? 'active' : ''}`;
    allLi.innerHTML = `
      <span class="category-name">📂 Todas as Categorias</span>
      <span class="category-badge">${totalAll.toLocaleString('pt-BR')}</span>
    `;
    allLi.addEventListener('click', () => {
      state.currentCategory = 'ALL';
      state.page = 1;
      updateActiveCategoryPill();
      renderCategories();
      fetchItems();
      toggleMobileSidebar(false);
    });
    els.categoryList.appendChild(allLi);

    const filtered = filter
      ? state.categories.filter((c) => c.name.toLowerCase().includes(filter))
      : [...state.categories];

    if (state.categorySort === 'az') {
      filtered.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' }));
    } else {
      filtered.sort((a, b) => b.count - a.count);
    }

    const catFrag = document.createDocumentFragment();
    filtered.forEach((cat) => {
      const li = document.createElement('li');
      li.className = `category-item ${state.currentCategory === cat.name ? 'active' : ''}`;
      li.innerHTML = `
        <span class="category-name" title="${escapeHtml(cat.name)}">${escapeHtml(cat.name)}</span>
        <span class="category-badge">${cat.count.toLocaleString('pt-BR')}</span>
      `;
      li.addEventListener('click', () => {
        state.currentCategory = cat.name;
        state.page = 1;
        updateActiveCategoryPill();
        renderCategories();
        fetchItems();
        toggleMobileSidebar(false);
      });
      catFrag.appendChild(li);
    });
    els.categoryList.appendChild(catFrag);
  }

  async function selectPlaylist(playlistName) {
    const switchingToVod = isVodPlaylist(playlistName);
    const wasVod = isVodPlaylist(state.currentPlaylist);
    state.currentPlaylist = playlistName;
    state.currentCategory = 'ALL';
    state.page = 1;

    // Reseta filtros incompatíveis ao alternar entre TV Ao Vivo e Filmes/Séries
    if (switchingToVod !== wasVod) {
      state.typeFilter = 'ALL';
      els.filterChips.forEach((c) => c.classList.toggle('active', c.dataset.type === 'ALL'));
    }
    if (switchingToVod && state.viewMode === 'epg') {
      onExitEpgMode?.();
    }

    updateSidebarActiveState(playlistName);
    updateActiveCategoryPill();

    const labelMap = {
      __ONLINE__: '✅ Canais Ao Vivo Online',
      __OFFLINE__: '❌ Canais Ao Vivo Offline',
      __LIVE_BR__: '🇧🇷 Canais Ao Vivo (Brasil)',
      __ALL_LIVE__: '🌐 Todos Ao Vivo (Global)',
      __VOD_MOVIES__: '🎬 Catálogo de Filmes',
      __VOD_SERIES__: '🍿 Catálogo de Séries'
    };
    const displayTitle = labelMap[playlistName] || playlistName;

    els.playlistStats.textContent = `Carregando ${displayTitle}...`;
    els.resultsSummary.textContent = `Carregando ${displayTitle}...`;
    els.itemsGrid.innerHTML =
      `<div style="grid-column: 1/-1; padding: 48px; text-align:center; color:#94a3b8;">${
        switchingToVod
          ? 'Indexando catálogo de Filmes & Séries (na primeira vez pode levar alguns segundos)...'
          : 'Carregando canais...'
      }</div>`;

    try {
      const data = await apiClient.getCategories(playlistName, state.typeFilter);
      state.categories = data.categories || [];
      if (data.scanner) onScannerUpdate(data.scanner);

      els.categoryCount.textContent = state.categories.length;
      const liveNote =
        typeof data.liveCount === 'number' && data.liveCount !== data.totalItems
          ? ` (${data.liveCount.toLocaleString('pt-BR')} ao vivo)`
          : '';
      els.playlistStats.textContent = `${data.totalItems.toLocaleString('pt-BR')} itens${liveNote} • ${state.categories.length} categorias`;
      renderCategories();
      await fetchItems();
    } catch (err) {
      els.playlistStats.textContent = 'Erro ao carregar lista.';
      console.error(err);
    }
  }

  async function fetchPlaylists() {
    const data = await apiClient.getPlaylists();
    state.playlists = data.playlists || [];
    if (data.scanner) onScannerUpdate(data.scanner);

    els.playlistSelect.innerHTML = '<option value="">-- Selecione um arquivo .m3u8 --</option>';
    if (els.cfgPlaylistSelect) {
      els.cfgPlaylistSelect.innerHTML = '<option value="">-- Selecione um arquivo .m3u8 --</option>';
    }
    state.playlists.forEach((pl) => {
      const opt = document.createElement('option');
      opt.value = pl.name;
      opt.textContent = `${pl.name} (${pl.sizeMB} MB)`;
      if (pl.name === state.currentPlaylist) opt.selected = true;
      els.playlistSelect.appendChild(opt);

      if (els.cfgPlaylistSelect) {
        const opt2 = opt.cloneNode(true);
        opt2.selected = pl.name === state.currentPlaylist;
        els.cfgPlaylistSelect.appendChild(opt2);
      }
    });
    return data;
  }

  function bindEvents() {
    if (els.channelSortSelect) els.channelSortSelect.value = state.sortBy;
    updateCategorySortButtonUI();
    updateFavCounter();

    els.openSidebarBtn.addEventListener('click', () => toggleMobileSidebar(true));
    els.closeSidebarBtn.addEventListener('click', () => toggleMobileSidebar(false));
    els.sidebarBackdrop.addEventListener('click', () => toggleMobileSidebar(false));

    // Modo compacto da barra lateral + recolher ferramentas (persiste entre sessões)
    const compactBtn = document.getElementById('sidebarCompactBtn');
    const toolsWrap = document.querySelector('.sidebar-tools-collapsible');
    const toolsToggleBtn = document.getElementById('sidebarToolsToggleBtn');

    const applySidebarCompact = (compact) => {
      els.sidebar.classList.toggle('is-compact', compact);
      if (compactBtn) {
        compactBtn.classList.toggle('active', compact);
        compactBtn.title = compact
          ? 'Expandir menu lateral (mostrar mais detalhes)'
          : 'Compactar menu lateral (menos informações)';
      }
      if (toolsWrap && compact) {
        toolsWrap.classList.add('collapsed');
        if (toolsToggleBtn) toolsToggleBtn.setAttribute('aria-expanded', 'false');
      }
    };

    const savedCompact = localStorage.getItem('mahattv_sidebar_compact') === '1';
    const savedToolsCollapsed = localStorage.getItem('mahattv_sidebar_tools_collapsed') === '1';
    applySidebarCompact(savedCompact);
    if (toolsWrap && savedToolsCollapsed) {
      toolsWrap.classList.add('collapsed');
      if (toolsToggleBtn) toolsToggleBtn.setAttribute('aria-expanded', 'false');
    }

    if (compactBtn) {
      compactBtn.addEventListener('click', () => {
        const next = !els.sidebar.classList.contains('is-compact');
        localStorage.setItem('mahattv_sidebar_compact', next ? '1' : '0');
        applySidebarCompact(next);
        if (!next && toolsWrap && localStorage.getItem('mahattv_sidebar_tools_collapsed') !== '1') {
          toolsWrap.classList.remove('collapsed');
          if (toolsToggleBtn) toolsToggleBtn.setAttribute('aria-expanded', 'true');
        }
      });
    }

    if (toolsToggleBtn && toolsWrap) {
      toolsToggleBtn.addEventListener('click', () => {
        const nextCollapsed = !toolsWrap.classList.contains('collapsed');
        toolsWrap.classList.toggle('collapsed', nextCollapsed);
        toolsToggleBtn.setAttribute('aria-expanded', String(!nextCollapsed));
        localStorage.setItem('mahattv_sidebar_tools_collapsed', nextCollapsed ? '1' : '0');
      });
    }

    els.mobNavOnline?.addEventListener('click', () => {
      resetFilterChipToAll();
      selectPlaylist('__ONLINE__');
      toggleMobileSidebar(false);
    });
    els.mobNavLiveBR?.addEventListener('click', () => {
      resetFilterChipToAll();
      selectPlaylist('__LIVE_BR__');
      toggleMobileSidebar(false);
    });
    els.mobNavMovies?.addEventListener('click', () => {
      resetFilterChipToAll();
      selectPlaylist('__VOD_MOVIES__');
      toggleMobileSidebar(false);
    });
    els.mobNavSeries?.addEventListener('click', () => {
      resetFilterChipToAll();
      selectPlaylist('__VOD_SERIES__');
      toggleMobileSidebar(false);
    });
    els.mobNavCategories?.addEventListener('click', () => toggleMobileSidebar());
    els.mobNavScanner?.addEventListener('click', () => {
      toggleMobileSidebar(false);
      els.scannerPanel.classList.toggle('hidden');
      if (!els.scannerPanel.classList.contains('hidden')) {
        els.scannerPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    els.mobNavFavs?.addEventListener('click', () => {
      toggleMobileSidebar(false);
      const favChip = document.getElementById('favFilterBtn');
      if (favChip) favChip.click();
    });

    els.btnViewOnline.addEventListener('click', () => {
      selectPlaylist('__ONLINE__');
      toggleMobileSidebar(false);
    });
    els.btnViewOffline.addEventListener('click', () => {
      selectPlaylist('__OFFLINE__');
      toggleMobileSidebar(false);
    });
    els.btnViewLiveBR.addEventListener('click', () => {
      selectPlaylist('__LIVE_BR__');
      toggleMobileSidebar(false);
    });
    els.btnViewAllLists.addEventListener('click', () => {
      selectPlaylist('__ALL_LIVE__');
      toggleMobileSidebar(false);
    });
    els.btnViewMovies?.addEventListener('click', () => {
      selectPlaylist('__VOD_MOVIES__');
      toggleMobileSidebar(false);
    });
    els.btnViewSeries?.addEventListener('click', () => {
      selectPlaylist('__VOD_SERIES__');
      toggleMobileSidebar(false);
    });

    watchHistoryService.onChange(() => {
      if (isVodPlaylist()) renderContinueWatching();
    });
    els.playlistSelect.addEventListener('change', (e) => {
      if (e.target.value) {
        selectPlaylist(e.target.value);
        toggleMobileSidebar(false);
      }
    });

    if (els.catSortToggleBtn) {
      els.catSortToggleBtn.addEventListener('click', () => {
        state.categorySort = state.categorySort === 'az' ? 'count' : 'az';
        localStorage.setItem('mahattv_cat_sort', state.categorySort);
        updateCategorySortButtonUI();
        renderCategories();
      });
    }
    if (els.channelSortSelect) {
      els.channelSortSelect.addEventListener('change', (e) => {
        state.sortBy = e.target.value || 'default';
        localStorage.setItem('mahattv_sort_by', state.sortBy);
        state.page = 1;
        if (state.viewMode === 'epg') onFetchEpgGuide();
        else fetchItems();
      });
    }

    els.categorySearch.addEventListener('input', () => renderCategories());

    let searchTimeout = null;
    els.searchInput.addEventListener('input', (e) => {
      const val = e.target.value;
      els.clearSearchBtn.classList.toggle('hidden', !val);
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(() => {
        state.searchQuery = val.trim();
        state.page = 1;
        fetchItems();
      }, 260);
    });

    els.clearSearchBtn.addEventListener('click', () => {
      els.searchInput.value = '';
      els.clearSearchBtn.classList.add('hidden');
      state.searchQuery = '';
      state.page = 1;
      fetchItems();
    });

    els.filterChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        els.filterChips.forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        state.typeFilter = chip.dataset.type;
        state.page = 1;
        updateMobileNavHighlight();
        if (state.typeFilter === 'FAV') {
          if (state.viewMode === 'epg') onFetchEpgGuide();
          else renderFavorites();
        } else {
          fetchItems();
        }
      });
    });

    const goPrev = () => {
      if (state.page > 1) {
        state.page--;
        fetchItems(true);
      }
    };
    const goNext = () => {
      if (state.page < state.totalPages) {
        state.page++;
        fetchItems(true);
      }
    };

    els.prevPageBtn.addEventListener('click', goPrev);
    els.nextPageBtn.addEventListener('click', goNext);
    els.prevPageBottomBtn.addEventListener('click', goPrev);
    els.nextPageBottomBtn.addEventListener('click', goNext);
  }

  return {
    bindEvents,
    toggleMobileSidebar,
    fetchPlaylists,
    selectPlaylist,
    fetchItems,
    toggleFavorite,
    syncFavoritesToServer,
    hydrateFavorites
  };
}
