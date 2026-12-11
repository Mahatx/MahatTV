import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/plus-jakarta-sans/800.css';
import './styles/main.css';

import { state } from './state/store.js';
import { queryDomElements } from './state/dom.js';
import { platformBridge } from './services/platformBridge.js';
import { createScannerController } from './features/scanner/scannerController.js';
import { createGithubSyncController } from './features/githubSync/githubSyncController.js';
import { createPlayerController } from './features/player/playerController.js';
import { createEpgController } from './features/epg/epgController.js';
import { createCatalogController } from './features/catalog/catalogController.js';
import { createTvModeController } from './features/tvMode/tvModeController.js';
import { createSettingsController } from './features/settings/settingsController.js';
import { createVodDetailController } from './features/vod/vodDetailController.js';
import { watchHistoryService } from './services/watchHistoryService.js';

document.addEventListener('DOMContentLoaded', async () => {
  // Aplica classe nativa imediatamente antes do 1º frame (elimina lag inicial em Tablets/Celulares)
  if (platformBridge.isMobileNative()) {
    document.body.classList.add('platform-mobile-native');
  }
  const els = queryDomElements();

  // Exibe versão e número de build sequencial na Sidebar e em Configurações
  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.2.0';
  const appBuild = typeof __APP_BUILD__ !== 'undefined' ? __APP_BUILD__ : 1;
  const verShort = `v${appVersion} (#${appBuild})`;
  const sidebarVerEl = document.getElementById('appVersionSidebar');
  const settingsVerEl = document.getElementById('appVersionSettings');
  if (sidebarVerEl) sidebarVerEl.textContent = verShort;
  if (settingsVerEl) settingsVerEl.textContent = `MahatTV v${appVersion} (Build #${appBuild})`;

  // Referências cruzadas resolvidas via callbacks para manter cada feature desacoplada
  let scanner;
  let githubSync;
  let player;
  let epg;
  let catalog;
  let tvMode;
  let settings;
  let vodDetail;

  scanner = createScannerController({
    state,
    els,
    onToggleSidebar: (open) => catalog.toggleMobileSidebar(open),
    onRefreshItems: () => catalog.fetchItems(),
    onSelectOnline: () => catalog.selectPlaylist('__ONLINE__')
  });

  githubSync = createGithubSyncController({
    state,
    els,
    onToggleSidebar: (open) => catalog.toggleMobileSidebar(open),
    onReloadCatalog: async () => {
      await catalog.fetchPlaylists();
      await catalog.selectPlaylist(state.currentPlaylist);
    }
  });

  player = createPlayerController({
    state,
    els,
    onScannerUpdate: (st) => scanner.updateScannerUI(st),
    onChannelStarted: (item) => {
      tvMode.updateTvHudForChannel(item);
      if (state.uiMode === 'simple' || platformBridge.hasNativeExoPlayer()) {
        tvMode.enterTvImmersiveMode();
      } else if (window.innerWidth <= 960) {
        els.playerSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      settings.syncSettingsCurrentStreamUI();
    },
    onChannelStopped: () => tvMode.exitTvAndStopPlayer(),
    onLoadChannelEpg: (item) => epg.loadPlayerChannelEpg(item)
  });

  epg = createEpgController({
    state,
    els,
    onPlayChannel: (ch) => player.playStream(ch),
    onFetchItems: () => catalog.fetchItems()
  });

  vodDetail = createVodDetailController({
    state,
    els,
    onPlayVod: (item, opts) => player.playStream(item, opts),
    onToggleFavorite: (item) => catalog.toggleFavorite(item)
  });

  catalog = createCatalogController({
    state,
    els,
    onScannerUpdate: (st) => scanner.updateScannerUI(st),
    onPlayChannel: (ch) => player.playStream(ch),
    onOpenVodMovie: (movie) => vodDetail.openMovie(movie),
    onOpenVodSeries: (series) => vodDetail.openSeries(series),
    onFetchEpgGuide: () => epg.fetchEpgGuide(),
    onExitEpgMode: () => epg.setViewMode('grid')
  });

  tvMode = createTvModeController({
    state,
    els,
    onPlayChannel: (ch, opts) => player.playStream(ch, opts),
    onStopPlayer: () => player.stopPlayer(),
    onToggleFavorite: (ch) => catalog.toggleFavorite(ch),
    onToggleSidebar: (open) => catalog.toggleMobileSidebar(open),
    onOpenSettings: () => settings.openSettingsModal(),
    onSetViewMode: (mode) => epg.setViewMode(mode),
    onSyncSettingsStream: () => settings.syncSettingsCurrentStreamUI(),
    onWakeControls: (ms) => player.wakeControls(ms)
  });

  settings = createSettingsController({
    state,
    els,
    onToggleSidebar: (open) => catalog.toggleMobileSidebar(open),
    onPlayChannel: (ch, opts) => player.playStream(ch, opts),
    onFetchItems: () => catalog.fetchItems(),
    onFetchEpgGuide: () => epg.fetchEpgGuide(),
    onSelectPlaylist: (pl) => catalog.selectPlaylist(pl),
    onCheckGithub: (force) => githubSync.checkGithubStatus(force),
    onUpdateTvHud: (ch) => tvMode.updateTvHudForChannel(ch),
    onSetTvOverlayOpen: (open) => tvMode.setTvOverlayOpen(open)
  });

  // Inicializar eventos de todos os módulos
  catalog.bindEvents();
  scanner.bindEvents();
  githubSync.bindEvents();
  player.bindEvents();
  epg.bindEvents();
  tvMode.bindEvents();
  settings.bindEvents();
  vodDetail.bindEvents();

  // UX Mobile: oculta a barra inferior enquanto o teclado virtual está aberto e fecha o teclado no "Buscar"
  const syncKeyboardState = (open) => {
    if (window.innerWidth <= 960) {
      document.body.classList.toggle('keyboard-open', open);
    } else {
      document.body.classList.remove('keyboard-open');
    }
  };
  document.addEventListener('focusin', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') {
      syncKeyboardState(true);
    }
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      const activeTag = document.activeElement?.tagName;
      if (activeTag !== 'INPUT' || document.activeElement?.type === 'checkbox') {
        syncKeyboardState(false);
      }
    }, 120);
  });
  if (els.searchInput) {
    els.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && window.innerWidth <= 960) {
        els.searchInput.blur();
      }
    });
  }

  // Integração nativa Mobile (StatusBar + botão Voltar do Android)
  platformBridge.initNativeMobile({
    onBackButton: () => {
      if (vodDetail && vodDetail.isOpen()) {
        vodDetail.closeModal();
        return true;
      }
      if (els.settingsModalBackdrop && !els.settingsModalBackdrop.classList.contains('hidden')) {
        settings.closeSettingsModal();
        return true;
      }
      if (document.body.classList.contains('tv-overlay-open')) {
        tvMode.setTvOverlayOpen(false);
        return true;
      }
      if (document.body.classList.contains('tv-active')) {
        tvMode.exitTvAndStopPlayer();
        return true;
      }
      if (els.sidebar && els.sidebar.classList.contains('open')) {
        catalog.toggleMobileSidebar(false);
        return true;
      }
      return false;
    }
  });

  // Carga inicial (hidrata favoritos e histórico VOD salvos no projeto antes de listar)
  await catalog.hydrateFavorites();
  watchHistoryService.hydrate();
  const playlistsData = await catalog.fetchPlaylists();
  // No APK autônomo, abre direto nos canais verificados Online (carregamento instantâneo)
  if (
    platformBridge.isStandaloneMobile() &&
    state.currentPlaylist === '__LIVE_BR__' &&
    playlistsData?.scanner?.savedOnlineTotal > 0
  ) {
    state.currentPlaylist = '__ONLINE__';
  }
  await catalog.selectPlaylist(state.currentPlaylist);
  scanner.pollScannerStatus();
  githubSync.checkGithubStatus(false);
  setInterval(() => githubSync.checkGithubStatus(false), 15 * 60 * 1000);
});
