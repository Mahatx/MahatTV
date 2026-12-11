import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import { apiClient } from '../../services/apiClient.js';
import { platformBridge } from '../../services/platformBridge.js';
import { watchHistoryService, formatDuration } from '../../services/watchHistoryService.js';
import { escapeHtml, tryConvertXtreamToHls } from '../../utils/format.js';

const SPEED_STEPS = [1, 1.25, 1.5, 2];

export function createPlayerController({
  state,
  els,
  onScannerUpdate,
  onChannelStarted,
  onChannelStopped,
  onLoadChannelEpg
}) {
  let hlsPlayer = null;
  let mpegtsPlayer = null;
  let autoReconnectTimer = null;
  let startupTimeoutTimer = null;
  let liveEdgeWatchdogTimer = null;
  let controlsIdleTimer = null;
  let nativeExoActive = false;
  let nativeExoPaused = false;
  let nativeExoMuted = false;
  let nativeExoVolume = 1.0;

  // Estado Cinema VOD (Filmes & Séries)
  let currentIsVod = false;
  let currentVodContext = null; // { seriesDetail, seasonIndex, episodeIndex }
  let vodDurationSec = 0;
  let vodCurrentSec = 0;
  let vodIsSeeking = false;
  let vodSpeedIdx = 0;
  let lastHistorySaveAt = 0;
  let nextEpCountdownTimer = null;
  let seekFeedbackTimer = null;

  function isVodItem(item) {
    if (!item) return false;
    return item.type === 'mp4' || item.mediaKind === 'movie' || item.mediaKind === 'episode' || item.isLive === false;
  }

  function getNextEpisodeTarget() {
    if (!currentVodContext || !currentVodContext.seriesDetail) return null;
    const seasons = currentVodContext.seriesDetail.seasons || [];
    const sIdx = currentVodContext.seasonIndex;
    const eIdx = currentVodContext.episodeIndex;
    const curSeason = seasons[sIdx];
    if (curSeason && eIdx + 1 < curSeason.episodes.length) {
      return {
        episode: curSeason.episodes[eIdx + 1],
        seasonIndex: sIdx,
        episodeIndex: eIdx + 1
      };
    }
    if (sIdx + 1 < seasons.length && seasons[sIdx + 1].episodes?.length) {
      return {
        episode: seasons[sIdx + 1].episodes[0],
        seasonIndex: sIdx + 1,
        episodeIndex: 0
      };
    }
    return null;
  }

  function clearNextEpisodeBanner() {
    if (nextEpCountdownTimer) {
      clearInterval(nextEpCountdownTimer);
      nextEpCountdownTimer = null;
    }
    els.vodNextEpBanner?.classList.add('hidden');
  }

  function playNextEpisodeNow() {
    const next = getNextEpisodeTarget();
    clearNextEpisodeBanner();
    if (!next) return;
    playStream(next.episode, {
      startTimeSec: 0,
      vodContext: {
        seriesDetail: currentVodContext.seriesDetail,
        seasonIndex: next.seasonIndex,
        episodeIndex: next.episodeIndex
      }
    });
  }

  function triggerNextEpisodeCountdown() {
    const next = getNextEpisodeTarget();
    if (!next || !els.vodNextEpBanner) return;
    clearNextEpisodeBanner();

    let remaining = 8;
    if (els.vodNextEpTitle) {
      els.vodNextEpTitle.textContent = `${next.episode.episodeCode || ''} • ${next.episode.title || next.episode.name}`;
    }
    if (els.vodNextEpLabel) {
      els.vodNextEpLabel.textContent = `Próximo episódio em ${remaining}s`;
    }
    els.vodNextEpBanner.classList.remove('hidden');

    nextEpCountdownTimer = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        playNextEpisodeNow();
      } else if (els.vodNextEpLabel) {
        els.vodNextEpLabel.textContent = `Próximo episódio em ${remaining}s`;
      }
    }, 1000);
  }

  function showSeekFeedback(text, side = 'right') {
    const el = els.vodSeekFeedback;
    if (!el) return;
    clearTimeout(seekFeedbackTimer);
    el.classList.remove('hidden', 'left', 'right');
    el.classList.add(side);
    el.textContent = text;
    // Reinicia animação CSS
    void el.offsetWidth;
    seekFeedbackTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 580);
  }

  function updateVodTimelineUI(curSec, durSec) {
    vodCurrentSec = Math.max(0, Number(curSec) || 0);
    vodDurationSec = Math.max(0, Number(durSec) || 0);
    if (els.vodCurrentTime) els.vodCurrentTime.textContent = formatDuration(vodCurrentSec);
    if (els.vodDuration) els.vodDuration.textContent = durSec > 0 ? formatDuration(vodDurationSec) : '--:--';
    if (els.vodSeekSlider && !vodIsSeeking && vodDurationSec > 0) {
      els.vodSeekSlider.value = String(Math.min(1000, Math.round((vodCurrentSec / vodDurationSec) * 1000)));
    }
  }

  function saveCurrentVodProgress(force = false) {
    if (!currentIsVod || !state.currentStream) return;
    const now = Date.now();
    if (!force && now - lastHistorySaveAt < 4500) return;
    const cur = nativeExoActive ? vodCurrentSec : els.videoPlayer?.currentTime || 0;
    const dur = nativeExoActive ? vodDurationSec : els.videoPlayer?.duration || 0;
    if (cur < 5 && !force) return;
    lastHistorySaveAt = now;
    watchHistoryService.recordProgress(state.currentStream, cur, isFinite(dur) ? dur : 0);
  }

  function seekVodRelative(deltaSec) {
    if (!currentIsVod) return;
    if (nativeExoActive) {
      window.MahatNative?.seekRelativeMs?.(Math.round(deltaSec * 1000));
      updateVodTimelineUI(Math.max(0, vodCurrentSec + deltaSec), vodDurationSec);
    } else if (els.videoPlayer) {
      const dur = isFinite(els.videoPlayer.duration) ? els.videoPlayer.duration : vodDurationSec;
      const next = Math.max(0, Math.min(dur > 0 ? dur - 1 : Infinity, (els.videoPlayer.currentTime || 0) + deltaSec));
      els.videoPlayer.currentTime = next;
      updateVodTimelineUI(next, dur);
    }
    showSeekFeedback(deltaSec > 0 ? `+${deltaSec}s ↻` : `↺ ${deltaSec}s`, deltaSec > 0 ? 'right' : 'left');
    saveCurrentVodProgress(true);
    wakeControls(3200);
  }

  function updateLiveBadgeUI(isAtLiveEdge, customText) {
    if (!els.ctrlLiveEdgeBtn || !els.ctrlLiveText) return;
    if (isAtLiveEdge) {
      els.ctrlLiveEdgeBtn.classList.add('is-live-edge');
      els.ctrlLiveEdgeBtn.classList.remove('is-behind');
      els.ctrlLiveText.textContent = customText || 'AO VIVO';
    } else {
      els.ctrlLiveEdgeBtn.classList.remove('is-live-edge');
      els.ctrlLiveEdgeBtn.classList.add('is-behind');
      els.ctrlLiveText.textContent = customText || '⚡ SINCRONIZAR AO VIVO';
    }
  }

  function wakeControls(timeoutMs = 2600) {
    els.videoWrapper.classList.remove('controls-idle');
    clearTimeout(controlsIdleTimer);
    const isPaused = nativeExoActive ? nativeExoPaused : els.videoPlayer.paused;
    if (!isPaused) {
      controlsIdleTimer = setTimeout(() => {
        const stillPaused = nativeExoActive ? nativeExoPaused : els.videoPlayer.paused;
        if (!stillPaused && !document.body.classList.contains('tv-overlay-open')) {
          els.videoWrapper.classList.add('controls-idle');
        }
      }, timeoutMs);
    }
  }

  function jumpToLiveEdge(forceSnap = false) {
    const video = els.videoPlayer;
    if (!video || !state.currentStream) return;

    try {
      if (nativeExoActive) {
        if (forceSnap) window.MahatNative?.seekToLive?.();
        updateLiveBadgeUI(true, 'AO VIVO');
        return;
      }
      if (hlsPlayer) {
        if (forceSnap && typeof hlsPlayer.liveSyncPosition === 'number' && hlsPlayer.liveSyncPosition > 0) {
          if (hlsPlayer.liveSyncPosition - video.currentTime > 6) {
            video.currentTime = hlsPlayer.liveSyncPosition;
          }
        }
        updateLiveBadgeUI(true, 'AO VIVO');
        return;
      }

      if (video.buffered && video.buffered.length > 0) {
        const bufferEnd = video.buffered.end(video.buffered.length - 1);
        const lag = bufferEnd - video.currentTime;
        const safeMargin = state.bufferProfile === 'max' ? 12.0 : state.bufferProfile === 'fast' ? 4.0 : 8.0;

        if ((forceSnap && lag > safeMargin + 4) || lag > 55) {
          video.currentTime = Math.max(0, bufferEnd - safeMargin);
          video.playbackRate = 1.0;
          updateLiveBadgeUI(true, 'AO VIVO');
        } else if (lag > 32) {
          video.playbackRate = 1.02;
          updateLiveBadgeUI(true, 'AO VIVO');
        } else if (lag < safeMargin + 4 && video.playbackRate !== 1.0) {
          video.playbackRate = 1.0;
          updateLiveBadgeUI(true, 'AO VIVO');
        }
      }
    } catch {
      // Ignorar se buffer ainda inicializando
    }
  }

  function startLiveEdgeWatchdog() {
    if (liveEdgeWatchdogTimer) clearInterval(liveEdgeWatchdogTimer);
    liveEdgeWatchdogTimer = setInterval(() => {
      const video = els.videoPlayer;
      if (!video || video.paused || !state.currentStream) return;
      if (state.currentStream.type === 'mp4' && !state.currentStream.isLive) return;
      jumpToLiveEdge(false);
    }, 4000);
  }

  function stopPlayer() {
    saveCurrentVodProgress(true);
    clearNextEpisodeBanner();
    if (autoReconnectTimer) {
      clearTimeout(autoReconnectTimer);
      autoReconnectTimer = null;
    }
    if (startupTimeoutTimer) {
      clearTimeout(startupTimeoutTimer);
      startupTimeoutTimer = null;
    }
    if (liveEdgeWatchdogTimer) {
      clearInterval(liveEdgeWatchdogTimer);
      liveEdgeWatchdogTimer = null;
    }
    currentIsVod = false;
    currentVodContext = null;
    vodDurationSec = 0;
    vodCurrentSec = 0;
    vodSpeedIdx = 0;
    els.videoWrapper?.classList.remove('is-vod');
    if (els.ctrlSpeedBtn) els.ctrlSpeedBtn.textContent = '1x';
    els.ctrlNextEpisodeBtn?.classList.add('hidden');
    els.ctrlAudioTrackBtn?.classList.add('hidden');
    els.ctrlSubTrackBtn?.classList.add('hidden');
    if (nativeExoActive) {
      nativeExoActive = false;
      nativeExoPaused = false;
      window.__onNativePlayerEvent = null;
      document.body.classList.remove('native-exo-active');
      document.documentElement.classList.remove('native-exo-active');
      try {
        window.MahatNative?.stopStream?.();
      } catch {
        // Ignorar
      }
    }
    if (hlsPlayer) {
      hlsPlayer.destroy();
      hlsPlayer = null;
    }
    if (mpegtsPlayer) {
      mpegtsPlayer.pause();
      mpegtsPlayer.unload();
      mpegtsPlayer.detachMediaElement();
      mpegtsPlayer.destroy();
      mpegtsPlayer = null;
    }
    els.videoPlayer.onplaying = null;
    els.videoPlayer.oncanplay = null;
    els.videoPlayer.onerror = null;
    els.videoPlayer.pause();
    els.videoPlayer.playbackRate = 1.0;
    els.videoPlayer.removeAttribute('src');
    els.videoPlayer.load();
  }

  async function reportStreamStatusFromPlayer(item, status) {
    try {
      const data = await apiClient.checkSingleChannel(item, status);
      item.status = status;
      if (data.scanner) onScannerUpdate(data.scanner);
    } catch {
      // Silencioso
    }
  }

  function playStream(item, options = {}) {
    const {
      forceContinuousTs = false,
      forceNativeVideo = false,
      nativeFallbackUrl = null,
      tsAttempt = 0,
      startTimeSec = 0,
      vodContext = null
    } = options;
    stopPlayer();
    state.currentStream = item;
    currentIsVod = isVodItem(item);
    currentVodContext = vodContext;
    lastHistorySaveAt = 0;

    els.videoWrapper?.classList.toggle('is-vod', currentIsVod);
    if (currentIsVod) {
      updateVodTimelineUI(startTimeSec || 0, 0);
      els.ctrlNextEpisodeBtn?.classList.toggle('hidden', !getNextEpisodeTarget());
    }

    els.playerSection.classList.remove('hidden');
    els.playerErrorBox.classList.add('hidden');
    if (els.tvErrorToast) els.tvErrorToast.classList.add('hidden');
    els.playerOverlay.classList.remove('hidden');
    els.playerStatusText.textContent = currentIsVod
      ? `Carregando ${item.name}...`
      : forceNativeVideo
      ? `Abrindo ${item.name} no decodificador nativo...`
      : `Sincronizando ${item.name} ao vivo...`;

    els.nowPlayingTitle.textContent = item.name;
    if (els.ctrlChannelMiniTitle) els.ctrlChannelMiniTitle.textContent = item.name;
    els.nowPlayingGroup.textContent = `${item.group} • Lista: ${item.playlist}`;
    els.nowPlayingUrl.textContent = item.url;
    els.openExternalBtn.href = item.url;
    updateLiveBadgeUI(true, 'AO VIVO');

    onChannelStarted(item);
    if (!currentIsVod) {
      onLoadChannelEpg(item);
    } else if (els.playerEpgBox) {
      els.playerEpgBox.classList.add('hidden');
      els.tvHudEpgWrap?.classList.add('hidden');
    }

    const hasNativeProxy = Boolean(platformBridge.getLocalStreamProxyBaseUrl());
    const useProxy = els.useProxyToggle.checked && (!platformBridge.isStandaloneMobile() || hasNativeProxy);
    const useSmartAntiFreeze = els.smartHlsToggle.checked && !forceContinuousTs;
    const isNativeMobile = platformBridge.isMobileNative();
    const isMobile = isNativeMobile || window.innerWidth <= 960;
    const canNativeHls = Boolean(els.videoPlayer.canPlayType('application/vnd.apple.mpegurl'));

    let markedOnline = false;
    const hideOverlayAndMarkOnline = () => {
      if (startupTimeoutTimer) {
        clearTimeout(startupTimeoutTimer);
        startupTimeoutTimer = null;
      }
      els.playerOverlay.classList.add('hidden');
      els.playerErrorBox.classList.add('hidden');
      if (els.tvErrorToast) els.tvErrorToast.classList.add('hidden');
      updateLiveBadgeUI(true, 'AO VIVO');
      if (!markedOnline) {
        markedOnline = true;
        if (!currentIsVod) {
          reportStreamStatusFromPlayer(item, 'online');
        }
      }
    };

    const showError = (msg) => {
      if (startupTimeoutTimer) {
        clearTimeout(startupTimeoutTimer);
        startupTimeoutTimer = null;
      }
      els.playerOverlay.classList.add('hidden');
      els.playerErrorBox.classList.remove('hidden');
      els.playerErrorBox.innerHTML = `<strong>Aviso de Reprodução:</strong><br/>${escapeHtml(msg)}`;
      if (els.tvErrorToast && els.tvErrorText) {
        els.tvErrorText.textContent = msg;
        els.tvErrorToast.classList.remove('hidden');
      }
    };

    els.videoPlayer.onplaying = hideOverlayAndMarkOnline;
    els.videoPlayer.oncanplay = hideOverlayAndMarkOnline;

    const convertedHlsUrl = item.type === 'ts' && useSmartAntiFreeze ? tryConvertXtreamToHls(item.url) : null;

    // =========================================================================
    // MOTOR NATIVO ANDROID (Google Media3 ExoPlayer em Hardware)
    // Reproduz .ts contínuo, HLS .m3u8, MP4, H.264, H.265/HEVC, AAC, MP2 e AC-3
    // diretamente em hardware sem CORS, sem MSE e com início rápido (~1-2s).
    // =========================================================================
    if (platformBridge.hasNativeExoPlayer()) {
      nativeExoActive = true;
      nativeExoPaused = false;
      document.body.classList.add('native-exo-active');
      document.documentElement.classList.add('native-exo-active');
      els.iconPlay.classList.add('hidden');
      els.iconPause.classList.remove('hidden');

      window.__onNativePlayerEvent = (type, detail) => {
        if (!state.currentStream || state.currentStream.url !== item.url) return;
        if (type === 'mode' && detail) {
          els.nowPlayingBadge.textContent = detail;
          return;
        }
        if (type === 'timeupdate' && detail) {
          const [posMsStr, durMsStr] = String(detail).split('|');
          const posSec = (parseInt(posMsStr, 10) || 0) / 1000;
          const durSec = (parseInt(durMsStr, 10) || 0) / 1000;
          updateVodTimelineUI(posSec, durSec);
          saveCurrentVodProgress(false);
          return;
        }
        if (type === 'tracks' && detail) {
          const [audioCountStr, subCountStr] = String(detail).split('|');
          const audioCount = parseInt(audioCountStr, 10) || 0;
          const subCount = parseInt(subCountStr, 10) || 0;
          els.ctrlAudioTrackBtn?.classList.toggle('hidden', audioCount <= 1);
          els.ctrlSubTrackBtn?.classList.toggle('hidden', subCount < 1);
          return;
        }
        if (type === 'track_toast' && detail) {
          showSeekFeedback(detail, 'right');
          return;
        }
        if (type === 'ended' && currentIsVod) {
          saveCurrentVodProgress(true);
          triggerNextEpisodeCountdown();
          return;
        }
        if (type === 'buffering') {
          els.playerStatusText.textContent = detail || `Conectando ${item.name}...`;
          els.playerOverlay.classList.remove('hidden');
          return;
        }
        if (type === 'playing') {
          nativeExoPaused = false;
          els.iconPlay.classList.add('hidden');
          els.iconPause.classList.remove('hidden');
          hideOverlayAndMarkOnline();
          wakeControls(3000);
          return;
        }
        if (type === 'paused') {
          nativeExoPaused = true;
          els.iconPlay.classList.remove('hidden');
          els.iconPause.classList.add('hidden');
          if (!currentIsVod) updateLiveBadgeUI(false, 'PAUSADO • VOLTAR AO VIVO');
          els.videoWrapper.classList.remove('controls-idle');
          saveCurrentVodProgress(true);
          return;
        }
        if (type === 'error') {
          showError(detail || 'Não foi possível reproduzir este conteúdo no momento.');
        }
      };

      window.MahatNative.setBufferProfile?.(state.bufferProfile || 'stable');
      window.MahatNative.setVolume(nativeExoMuted ? 0 : nativeExoVolume);
      if (currentIsVod && typeof window.MahatNative.playVod === 'function') {
        els.nowPlayingBadge.textContent = 'CINEMA • EXOPLAYER VOD';
        window.MahatNative.playVod(item.url, Math.round((startTimeSec || 0) * 1000));
        return;
      }

      const preferHls = item.type === 'm3u8' || Boolean(convertedHlsUrl);
      const hlsTarget = item.type === 'm3u8' ? item.url : convertedHlsUrl || '';
      els.nowPlayingBadge.textContent = preferHls ? 'AO VIVO • EXOPLAYER HLS' : 'AO VIVO • EXOPLAYER TS';
      window.MahatNative.playStream(item.url, hlsTarget, preferHls);
      return;
    }

    if (!currentIsVod) {
      startLiveEdgeWatchdog();
    }

    // Caminho Nativo HTML5/Hardware (Android MediaPlayer/ExoPlayer — decodifica H.265/HEVC e MP2/AC-3)
    if (forceNativeVideo) {
      els.nowPlayingBadge.textContent = 'AO VIVO • NATIVO HW';
      const targetUrl = nativeFallbackUrl || (useProxy ? apiClient.buildProxyUrl(item.url, { continuous: item.type === 'ts' }) : item.url);
      startupTimeoutTimer = setTimeout(() => {
        if (state.currentStream && state.currentStream.url === item.url && !markedOnline) {
          showError('Canal indisponível ou codec incompatível com este aparelho. Tente o próximo canal.');
        }
      }, 13000);

      els.videoPlayer.onerror = () => {
        if (state.currentStream && state.currentStream.url === item.url && !markedOnline) {
          showError('Este canal está offline ou usa codec incompatível no player embutido. Tente o próximo canal ou "Abrir Direto".');
        }
      };
      els.videoPlayer.src = targetUrl;
      els.videoPlayer.play().catch(() => {});
      return;
    }

    // Timeout de segurança para não ficar girando infinitamente se o servidor travar
    startupTimeoutTimer = setTimeout(() => {
      if (state.currentStream && state.currentStream.url === item.url && !markedOnline) {
        if (convertedHlsUrl) {
          playStream(item, { forceContinuousTs: true, tsAttempt: 0 });
        } else if (isNativeMobile && !forceNativeVideo) {
          const fallbackUrl = useProxy ? apiClient.buildProxyUrl(item.url, { continuous: item.type === 'ts' }) : item.url;
          playStream(item, { forceNativeVideo: true, nativeFallbackUrl: fallbackUrl });
        } else {
          showError('Tempo esgotado ao conectar ao canal. Tente novamente ou pule para o próximo canal.');
        }
      }
    }, isMobile ? 12000 : 18000);

    if (item.type === 'm3u8' || convertedHlsUrl) {
      const targetHlsUrl = convertedHlsUrl || item.url;
      const proxiedHlsUrl = useProxy ? apiClient.buildProxyUrl(targetHlsUrl) : targetHlsUrl;
      els.nowPlayingBadge.textContent = convertedHlsUrl ? 'AO VIVO • HLS TEMPO REAL' : 'AO VIVO • HLS';

      // No Android nativo, canais H.265/HEVC funcionam melhor direto no decodificador nativo de hardware
      const isHevcNamed = /\b(h\.?265|hevc)\b/i.test(item.name || '');
      if (isNativeMobile && isHevcNamed && canNativeHls) {
        playStream(item, { forceNativeVideo: true, nativeFallbackUrl: proxiedHlsUrl });
        return;
      }

      if (Hls && Hls.isSupported()) {
        let mediaRecoverAttempts = 0;
        let networkRecoverAttempts = 0;
        let fallbackTriggered = false;

        const profile = state.bufferProfile || 'stable';
        const hlsProfileCfg =
          profile === 'max'
            ? { back: 45, maxBuf: 95, maxMaxBuf: 190, liveSync: 5, liveMaxLat: 14 }
            : profile === 'fast'
            ? { back: 15, maxBuf: 30, maxMaxBuf: 60, liveSync: 2.5, liveMaxLat: 6 }
            : { back: 30, maxBuf: 65, maxMaxBuf: 130, liveSync: 4, liveMaxLat: 11 };

        hlsPlayer = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: hlsProfileCfg.back,
          maxBufferLength: hlsProfileCfg.maxBuf,
          maxMaxBufferLength: hlsProfileCfg.maxMaxBuf,
          maxBufferSize: 140 * 1000 * 1000,
          maxBufferHole: 1.8,
          highBufferWatchdogPeriod: 3,
          nudgeOffset: 0.25,
          nudgeMaxRetry: 10,
          liveSyncDurationCount: hlsProfileCfg.liveSync,
          liveMaxLatencyDurationCount: hlsProfileCfg.liveMaxLat,
          maxLiveSyncPlaybackRate: 1.01,
          manifestLoadingTimeOut: 18000,
          levelLoadingTimeOut: 18000,
          fragLoadingTimeOut: 35000,
          manifestLoadingMaxRetry: 5,
          levelLoadingMaxRetry: 5,
          fragLoadingMaxRetry: 8,
          fragLoadingRetryDelay: 1000,
          fragLoadingMaxRetryTimeout: 12000
        });

        hlsPlayer.loadSource(proxiedHlsUrl);
        hlsPlayer.attachMedia(els.videoPlayer);

        hlsPlayer.on(Hls.Events.MANIFEST_PARSED, () => {
          els.videoPlayer.play().catch(() => {});
        });

        hlsPlayer.on(Hls.Events.FRAG_LOADED, () => {
          networkRecoverAttempts = 0;
        });

        hlsPlayer.on(Hls.Events.ERROR, (_, data) => {
          if (fallbackTriggered) return;

          // Salta pequenos buracos no buffer de streams IPTV sem travar a reprodução
          if (!data.fatal && data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
            try {
              const v = els.videoPlayer;
              if (v && v.buffered && v.buffered.length > 0) {
                const end = v.buffered.end(v.buffered.length - 1);
                if (end - v.currentTime > 0.5) {
                  v.currentTime = Math.min(end - 0.1, v.currentTime + 0.35);
                }
              }
            } catch {
              // Ignorar
            }
            return;
          }

          // Failover IMEDIATO (<0.3s) quando servidor Xtream retorna 403/404/502/503 no manifesto .m3u8
          const httpCode = data?.response?.code || 0;
          if (
            convertedHlsUrl &&
            (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
              data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR) &&
            httpCode >= 400
          ) {
            fallbackTriggered = true;
            playStream(item, { forceContinuousTs: true, tsAttempt: 0 });
            return;
          }

          // Erro de codec no MSE (ex.: H.265/HEVC disfarçado em canal FHD): tenta decodificador nativo no Android
          if (
            isNativeMobile &&
            canNativeHls &&
            (data.details === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR ||
              data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR)
          ) {
            fallbackTriggered = true;
            playStream(item, { forceNativeVideo: true, nativeFallbackUrl: proxiedHlsUrl });
            return;
          }

          if (data.fatal) {
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && markedOnline && networkRecoverAttempts < 3) {
              networkRecoverAttempts++;
              const delayMs = networkRecoverAttempts === 1 ? 800 : networkRecoverAttempts === 2 ? 1500 : 2500;
              els.playerStatusText.textContent = `Servidor oscilou, reconectando (${networkRecoverAttempts}/3)...`;
              els.playerOverlay.classList.remove('hidden');
              clearTimeout(autoReconnectTimer);
              autoReconnectTimer = setTimeout(() => {
                if (hlsPlayer && state.currentStream && state.currentStream.url === item.url) {
                  hlsPlayer.startLoad();
                }
              }, delayMs);
              return;
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              if (mediaRecoverAttempts < 2) {
                mediaRecoverAttempts++;
                hlsPlayer.recoverMediaError();
                return;
              }
              if (isNativeMobile && canNativeHls) {
                fallbackTriggered = true;
                playStream(item, { forceNativeVideo: true, nativeFallbackUrl: proxiedHlsUrl });
                return;
              }
            }
            if (convertedHlsUrl) {
              fallbackTriggered = true;
              playStream(item, { forceContinuousTs: true, tsAttempt: 0 });
              return;
            }
            if (isNativeMobile && canNativeHls) {
              fallbackTriggered = true;
              playStream(item, { forceNativeVideo: true, nativeFallbackUrl: proxiedHlsUrl });
              return;
            }
            showError(`Erro HLS (${data.details || 'Stream indisponível ou offline'}).`);
          }
        });
      } else if (canNativeHls) {
        playStream(item, { forceNativeVideo: true, nativeFallbackUrl: proxiedHlsUrl });
      }
      return;
    }

    if (item.type === 'ts') {
      els.nowPlayingBadge.textContent = 'AO VIVO • TS CONTÍNUO';
      const tsUrl = useProxy ? apiClient.buildProxyUrl(item.url, { continuous: true }) : item.url;
      const fullTsUrl = new URL(tsUrl, window.location.origin).toString();

      if (mpegts && mpegts.getFeatureList().mseLivePlayback) {
        let handledError = false;
        const profile = state.bufferProfile || 'stable';
        const tsStashBytes =
          profile === 'max'
            ? 2048 * 1024
            : profile === 'fast'
            ? 512 * 1024
            : 1024 * 1024;

        mpegtsPlayer = mpegts.createPlayer(
          {
            type: 'mpegts',
            isLive: true,
            url: fullTsUrl
          },
          {
            enableWorker: true,
            enableStashBuffer: true,
            stashInitialSize: tsStashBytes,
            lazyLoad: false,
            liveBufferLatencyChasing: false,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: isMobile ? 25 : 45,
            autoCleanupMinBackwardDuration: isMobile ? 12 : 20
          }
        );

        mpegtsPlayer.attachMediaElement(els.videoPlayer);
        mpegtsPlayer.load();
        mpegtsPlayer.play().catch(() => {});

        mpegtsPlayer.on(mpegts.Events.ERROR, (errorType, errorDetail, errorInfo) => {
          if (handledError) return;
          if (!state.currentStream || state.currentStream.url !== item.url) return;
          handledError = true;

          // Erro de codec/MSE (ex.: áudio MP2 no Eurosport ou vídeo HEVC): nunca entra em loop; tenta player nativo HW
          if (errorType === mpegts.ErrorTypes.MEDIA_ERROR) {
            if (isNativeMobile) {
              playStream(item, { forceNativeVideo: true, nativeFallbackUrl: fullTsUrl });
            } else {
              showError(`Codec não suportado pelo navegador (${errorDetail}). Use "Abrir Direto" (VLC/MX Player) ou pule para o próximo canal.`);
            }
            return;
          }

          // Erro HTTP definitivo (403/404/410/502): não fica tentando reconectar infinitamente
          const httpCode = errorInfo?.code || 0;
          if (httpCode >= 400 && httpCode < 600) {
            showError(`Servidor do canal recusou a conexão (HTTP ${httpCode}). Tente o próximo canal.`);
            return;
          }

          // Erro de rede transitório: apenas 1 tentativa rápida antes de exibir erro limpo
          if (tsAttempt < 1) {
            els.playerStatusText.textContent = 'Reconectando transmissão ao vivo...';
            els.playerOverlay.classList.remove('hidden');
            clearTimeout(autoReconnectTimer);
            autoReconnectTimer = setTimeout(() => {
              if (state.currentStream && state.currentStream.url === item.url) {
                playStream(item, { forceContinuousTs: true, tsAttempt: tsAttempt + 1 });
              }
            }, 800);
          } else {
            showError(`Conexão instável ou canal offline (${errorDetail || errorType}).`);
          }
        });
      } else if (isNativeMobile) {
        playStream(item, { forceNativeVideo: true, nativeFallbackUrl: fullTsUrl });
      } else {
        showError('Seu navegador não suporta Media Source Extensions para MPEG-TS.');
      }
      return;
    }

    els.nowPlayingBadge.textContent = item.mediaKind === 'episode' ? `🍿 ${item.episodeCode || 'SÉRIE'}` : '🎬 FILME • VOD';
    const mp4Url = useProxy ? apiClient.buildProxyUrl(item.url) : item.url;
    els.videoPlayer.src = mp4Url;
    els.videoPlayer.onloadedmetadata = () => {
      if (state.currentStream && state.currentStream.url === item.url) {
        if (startTimeSec > 0 && isFinite(els.videoPlayer.duration) && startTimeSec < els.videoPlayer.duration - 15) {
          els.videoPlayer.currentTime = startTimeSec;
        }
        updateVodTimelineUI(els.videoPlayer.currentTime || 0, els.videoPlayer.duration || 0);
      }
    };
    els.videoPlayer.onerror = () => {
      showError('O arquivo de vídeo (.mp4) não pôde ser carregado ou está offline no servidor de origem.');
    };
    els.videoPlayer.play().catch(() => {});
  }

  function bindEvents() {
    const video = els.videoPlayer;

    const togglePlay = () => {
      if (nativeExoActive) {
        nativeExoPaused = !nativeExoPaused;
        window.MahatNative?.setPaused?.(nativeExoPaused);
        return;
      }
      if (video.paused) {
        jumpToLiveEdge(true);
        video.play().catch(() => {});
      } else {
        video.pause();
      }
    };

    const syncVolumeUI = () => {
      const isMuted = nativeExoActive ? nativeExoMuted || nativeExoVolume === 0 : video.muted || video.volume === 0;
      const vol = nativeExoActive ? nativeExoVolume : video.volume;
      els.iconVolOn.classList.toggle('hidden', isMuted);
      els.iconVolOff.classList.toggle('hidden', !isMuted);
      els.ctrlVolumeSlider.value = isMuted ? 0 : vol;
    };

    let resizeToastTimer = null;
    const toggleFullscreen = () => {
      if (nativeExoActive) {
        try {
          window.MahatNative?.setFullscreen?.(true);
          const modeLabel = window.MahatNative?.cycleResizeMode?.() || 'PREENCHER';
          updateLiveBadgeUI(true, `⛶ TELA CHEIA • ${modeLabel}`);
          clearTimeout(resizeToastTimer);
          resizeToastTimer = setTimeout(() => {
            if (!nativeExoPaused) updateLiveBadgeUI(true, 'AO VIVO');
          }, 2200);
          wakeControls(2600);
        } catch {
          // Ignorar
        }
        return;
      }

      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (!fsEl) {
        const reqFs =
          els.videoWrapper.requestFullscreen ||
          els.videoWrapper.webkitRequestFullscreen ||
          video.requestFullscreen ||
          video.webkitRequestFullscreen;
        if (reqFs) {
          Promise.resolve(reqFs.call(els.videoWrapper)).catch(() => {
            if (typeof video.webkitEnterFullscreen === 'function') {
              video.webkitEnterFullscreen();
            }
          });
        } else if (typeof video.webkitEnterFullscreen === 'function') {
          video.webkitEnterFullscreen();
        }
      } else {
        const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
        if (exitFs) exitFs.call(document);
      }
    };

    els.closePlayerBtn.addEventListener('click', () => onChannelStopped());
    els.smartHlsToggle.addEventListener('change', () => {
      if (els.cfgSmartHlsToggle) els.cfgSmartHlsToggle.checked = els.smartHlsToggle.checked;
      if (state.currentStream) playStream(state.currentStream);
    });
    els.useProxyToggle.addEventListener('change', () => {
      if (els.cfgUseProxyToggle) els.cfgUseProxyToggle.checked = els.useProxyToggle.checked;
      if (state.currentStream) playStream(state.currentStream);
    });
    els.retryStreamBtn.addEventListener('click', () => {
      if (state.currentStream) playStream(state.currentStream);
    });
    els.forceTsBtn.addEventListener('click', () => {
      if (state.currentStream) playStream(state.currentStream, { forceContinuousTs: true });
    });
    els.copyUrlBtn.addEventListener('click', async () => {
      if (!state.currentStream) return;
      try {
        const copied = await platformBridge.copyText(state.currentStream.url);
        if (!copied) throw new Error('no-clipboard');
        const original = els.copyUrlBtn.textContent;
        els.copyUrlBtn.textContent = '✅ Copiado!';
        setTimeout(() => (els.copyUrlBtn.textContent = original), 1500);
      } catch {
        alert('URL: ' + state.currentStream.url);
      }
    });

    let lastTouchEventAt = 0;

    els.ctrlPlayPauseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlay();
      wakeControls(4000);
    });
    els.videoWrapper.addEventListener('click', (e) => {
      if (e.target.closest('.custom-video-controls, .tv-top-hud, .vod-next-ep-banner, .tv-error-toast')) {
        return;
      }
      const isTouchTap = Date.now() - lastTouchEventAt < 800;
      if (nativeExoActive || isTouchTap) {
        if (els.videoWrapper.classList.contains('controls-idle')) {
          wakeControls(4500);
        } else {
          clearTimeout(controlsIdleTimer);
          els.videoWrapper.classList.add('controls-idle');
        }
        return;
      }
      wakeControls(3200);
      togglePlay();
    });
    video.addEventListener('dblclick', () => {
      if (Date.now() - lastTouchEventAt < 800) return;
      toggleFullscreen();
    });

    video.addEventListener('play', () => {
      els.iconPlay.classList.add('hidden');
      els.iconPause.classList.remove('hidden');
      if (!currentIsVod) updateLiveBadgeUI(true);
    });
    video.addEventListener('pause', () => {
      els.iconPlay.classList.remove('hidden');
      els.iconPause.classList.add('hidden');
      if (!currentIsVod) updateLiveBadgeUI(false, 'PAUSADO • VOLTAR AO VIVO');
      els.videoWrapper.classList.remove('controls-idle');
      saveCurrentVodProgress(true);
    });
    video.addEventListener('timeupdate', () => {
      if (!currentIsVod || nativeExoActive) return;
      updateVodTimelineUI(video.currentTime || 0, isFinite(video.duration) ? video.duration : 0);
      saveCurrentVodProgress(false);
    });
    video.addEventListener('ended', () => {
      if (!currentIsVod || nativeExoActive) return;
      saveCurrentVodProgress(true);
      triggerNextEpisodeCountdown();
    });

    // Controles Cinema VOD: Scrubber, ±10s, Velocidade, Próximo Episódio e Faixas
    if (els.vodSeekSlider) {
      els.vodSeekSlider.addEventListener('input', (e) => {
        vodIsSeeking = true;
        const ratio = (parseFloat(e.target.value) || 0) / 1000;
        const previewSec = vodDurationSec * ratio;
        if (els.vodCurrentTime) els.vodCurrentTime.textContent = formatDuration(previewSec);
      });
      els.vodSeekSlider.addEventListener('change', (e) => {
        const ratio = (parseFloat(e.target.value) || 0) / 1000;
        const targetSec = vodDurationSec * ratio;
        vodIsSeeking = false;
        if (nativeExoActive) {
          window.MahatNative?.seekToMs?.(Math.round(targetSec * 1000));
          updateVodTimelineUI(targetSec, vodDurationSec);
        } else if (isFinite(video.duration) && video.duration > 0) {
          video.currentTime = targetSec;
          updateVodTimelineUI(targetSec, video.duration);
        }
        saveCurrentVodProgress(true);
        wakeControls(3200);
      });
    }

    els.ctrlRewindBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      seekVodRelative(-10);
    });
    els.ctrlForwardBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      seekVodRelative(10);
    });
    els.ctrlSpeedBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      vodSpeedIdx = (vodSpeedIdx + 1) % SPEED_STEPS.length;
      const spd = SPEED_STEPS[vodSpeedIdx];
      els.ctrlSpeedBtn.textContent = `${spd}x`;
      if (nativeExoActive) {
        window.MahatNative?.setPlaybackSpeed?.(spd);
      } else {
        video.playbackRate = spd;
      }
      wakeControls(2800);
    });
    els.ctrlAudioTrackBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      window.MahatNative?.cycleAudioTrack?.();
      wakeControls(2800);
    });
    els.ctrlSubTrackBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      window.MahatNative?.cycleSubtitleTrack?.();
      wakeControls(2800);
    });
    els.ctrlNextEpisodeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      playNextEpisodeNow();
    });
    els.vodNextEpPlayNowBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      playNextEpisodeNow();
    });
    els.vodNextEpCancelBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      clearNextEpisodeBanner();
    });

    // Duplo toque nas laterais do player para voltar/avançar 10s no celular/tablet (VOD)
    let lastTapAt = 0;
    let lastTapSide = null;
    els.videoWrapper.addEventListener(
      'touchend',
      (e) => {
        if (!currentIsVod) return;
        if (e.target.closest('.custom-video-controls, .tv-top-hud, .vod-next-ep-banner')) return;
        const touch = e.changedTouches?.[0];
        if (!touch) return;
        const rect = els.videoWrapper.getBoundingClientRect();
        const relX = (touch.clientX - rect.left) / Math.max(1, rect.width);
        if (relX > 0.34 && relX < 0.66) return;
        const side = relX <= 0.34 ? 'left' : 'right';
        const now = Date.now();
        if (lastTapSide === side && now - lastTapAt < 320) {
          e.preventDefault();
          seekVodRelative(side === 'right' ? 10 : -10);
          lastTapAt = 0;
          lastTapSide = null;
        } else {
          lastTapAt = now;
          lastTapSide = side;
        }
      },
      { passive: false }
    );

    els.ctrlMuteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (nativeExoActive) {
        nativeExoMuted = !nativeExoMuted;
        window.MahatNative?.setVolume?.(nativeExoMuted ? 0 : nativeExoVolume);
        syncVolumeUI();
        return;
      }
      video.muted = !video.muted;
      syncVolumeUI();
    });
    els.ctrlVolumeSlider.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      if (nativeExoActive) {
        nativeExoVolume = val;
        nativeExoMuted = val === 0;
        window.MahatNative?.setVolume?.(val);
        syncVolumeUI();
        return;
      }
      video.volume = val;
      video.muted = video.volume === 0;
      syncVolumeUI();
    });
    els.ctrlLiveEdgeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (nativeExoActive) {
        nativeExoPaused = false;
        window.MahatNative?.seekToLive?.();
        updateLiveBadgeUI(true, 'AO VIVO');
        return;
      }
      jumpToLiveEdge(true);
      if (video.paused) video.play().catch(() => {});
    });
    els.ctrlPipBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else if (video.requestPictureInPicture) {
          await video.requestPictureInPicture();
        }
      } catch {
        // Sem suporte PiP
      }
    });
    els.ctrlFullscreenBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFullscreen();
    });

    // Interagir dentro das barras de controle renova o tempo visível sem disputar com o toque de abrir/fechar
    els.videoWrapper.addEventListener(
      'touchstart',
      (e) => {
        lastTouchEventAt = Date.now();
        if (e.target.closest('.custom-video-controls, .tv-top-hud, .vod-next-ep-banner')) {
          wakeControls(4500);
        }
      },
      { passive: true }
    );
    els.videoWrapper.addEventListener('mousemove', () => {
      if (Date.now() - lastTouchEventAt < 800) return;
      wakeControls(3200);
    });
    els.videoWrapper.addEventListener('mouseleave', () => {
      if (Date.now() - lastTouchEventAt < 800) return;
      const isPaused = nativeExoActive ? nativeExoPaused : video.paused;
      if (!isPaused) els.videoWrapper.classList.add('controls-idle');
    });

    // Atalhos de teclado Cinema VOD no PC (Setas ← / → para ±10s, Espaço para play/pause)
    document.addEventListener('keydown', (e) => {
      if (!currentIsVod || !state.currentStream) return;
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (document.body.classList.contains('tv-overlay-open')) return;
      if (els.vodDetailBackdrop && !els.vodDetailBackdrop.classList.contains('hidden')) return;
      if (els.settingsModalBackdrop && !els.settingsModalBackdrop.classList.contains('hidden')) return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekVodRelative(10);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekVodRelative(-10);
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
        wakeControls(2600);
      }
    });
  }

  return {
    bindEvents,
    playStream,
    stopPlayer,
    wakeControls
  };
}
