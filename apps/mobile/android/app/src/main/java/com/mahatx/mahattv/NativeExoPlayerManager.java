package com.mahatx.mahattv;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DefaultLivePlaybackSpeedControl;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.ui.AspectRatioFrameLayout;

import org.json.JSONObject;

/**
 * Player nativo de hardware usando Google Media3 ExoPlayer.
 * Renderiza em um TextureView posicionado atrás da Capacitor WebView (que fica transparente
 * durante a reprodução), permitindo que toda a interface Liquid Glass (TV HUD, Zapping,
 * Overlay de Canais, Guia EPG e Configurações) flutue suavemente sobre o vídeo nativo.
 *
 * Benefícios sobre WebView MSE (hls.js/mpegts.js):
 * - Suporte nativo em hardware para H.264, H.265/HEVC, MPEG-2, AAC, MP2, AC-3, E-AC-3
 * - Sem CORS, sem WebView Blob Worker e com User-Agent VLC + redirects HTTP<->HTTPS
 * - Início rápido (~1-2s) com fallback automático instantâneo HLS (.m3u8) <-> TS contínuo
 */
@OptIn(markerClass = UnstableApi.class)
public class NativeExoPlayerManager {
    private static final String TAG = "MahatTVExo";
    private static final String VLC_UA = "VLC/3.0.20 LibVLC/3.0.20";
    private static final int DEFAULT_BG_COLOR = Color.parseColor("#060913");

    private final Activity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private FrameLayout videoRoot;
    private AspectRatioFrameLayout aspectFrame;
    private TextureView textureView;
    private ExoPlayer exoPlayer;

    private String currentOriginalUrl = "";
    private String currentHlsUrl = "";
    private boolean active = false;
    private boolean isVodMode = false;
    private boolean usingHls = false;
    private boolean triedTsFallback = false;
    private boolean hasRenderedFrame = false;
    private boolean immersiveFullscreen = false;
    private int resizeModeIndex = 0; // 0 = FIT, 1 = ZOOM (preencher sem tarjas), 2 = FILL (esticar)
    private String bufferProfile = "stable"; // "fast" | "stable" | "max"
    private int reconnectAttempts = 0;
    private float currentVolume = 1.0f;
    private float currentPlaybackSpeed = 1.0f;
    private int audioTrackCycleIndex = 0;
    private int subTrackCycleIndex = -1; // -1 = desligado

    private final Runnable vodProgressTick = new Runnable() {
        @Override
        public void run() {
            if (!active || !isVodMode || exoPlayer == null) return;
            long pos = Math.max(0L, exoPlayer.getCurrentPosition());
            long dur = exoPlayer.getDuration();
            if (dur == C.TIME_UNSET || dur < 0) dur = 0L;
            emitEvent("timeupdate", pos + "|" + dur);
            mainHandler.postDelayed(this, 1000);
        }
    };

    private final Runnable delayedBufferingOverlay = new Runnable() {
        @Override
        public void run() {
            if (active && exoPlayer != null && exoPlayer.getPlaybackState() == Player.STATE_BUFFERING) {
                emitEvent("buffering", hasRenderedFrame ? "Estabilizando buffer..." : "Conectando ao canal...");
            }
        }
    };

    private final Runnable startupWatchdog = new Runnable() {
        @Override
        public void run() {
            if (!active || hasRenderedFrame) return;
            if (usingHls && !triedTsFallback && !currentOriginalUrl.isEmpty() && !isM3u8Url(currentOriginalUrl)) {
                Log.i(TAG, "Watchdog HLS expirou, alternando para TS contínuo: " + currentOriginalUrl);
                triedTsFallback = true;
                usingHls = false;
                emitEvent("buffering", "Alternando para stream TS direto...");
                startMediaSource(currentOriginalUrl, false);
                scheduleWatchdog(12000);
            } else {
                emitEvent("error", "Tempo esgotado ao conectar ao canal. O servidor pode estar lento ou fora do ar.");
            }
        }
    };

    public NativeExoPlayerManager(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
        setupViews();
    }

    private void setupViews() {
        videoRoot = new FrameLayout(activity);
        videoRoot.setBackgroundColor(Color.BLACK);
        videoRoot.setVisibility(View.GONE);

        aspectFrame = new AspectRatioFrameLayout(activity);
        aspectFrame.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        FrameLayout.LayoutParams aspectParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
            Gravity.CENTER
        );

        textureView = new TextureView(activity);
        aspectFrame.addView(
            textureView,
            new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );
        videoRoot.addView(aspectFrame, aspectParams);

        ViewGroup contentRoot = activity.findViewById(android.R.id.content);
        if (contentRoot != null) {
            contentRoot.addView(
                videoRoot,
                0,
                new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            );
        }
    }

    private DefaultLoadControl buildLoadControlForProfile() {
        int minBufferMs = 30000;
        int maxBufferMs = 75000;
        int playbackMs = 3500;
        int rebufferMs = 6500;

        if ("fast".equals(bufferProfile)) {
            minBufferMs = 16000;
            maxBufferMs = 40000;
            playbackMs = 1800;
            rebufferMs = 3500;
        } else if ("max".equals(bufferProfile)) {
            minBufferMs = 45000;
            maxBufferMs = 105000;
            playbackMs = 5500;
            rebufferMs = 9500;
        }

        return new DefaultLoadControl.Builder()
            .setBufferDurationsMs(minBufferMs, maxBufferMs, playbackMs, rebufferMs)
            .setPrioritizeTimeOverSizeThresholds(true)
            .setBackBuffer(10000, true)
            .build();
    }

    public void setBufferProfile(String profile) {
        final String clean = ("fast".equals(profile) || "max".equals(profile)) ? profile : "stable";
        mainHandler.post(() -> {
            if (clean.equals(bufferProfile)) return;
            bufferProfile = clean;
            // Libera instância atual para que o próximo play() recrie o ExoPlayer com o novo LoadControl
            if (exoPlayer != null) {
                exoPlayer.release();
                exoPlayer = null;
            }
        });
    }

    private void ensurePlayer() {
        if (exoPlayer != null) return;

        DefaultLoadControl loadControl = buildLoadControlForProfile();

        // Impede o ExoPlayer de acelerar demais e devorar o próprio colchão de buffer em canais ao vivo
        DefaultLivePlaybackSpeedControl liveSpeedControl = new DefaultLivePlaybackSpeedControl.Builder()
            .setFallbackMinPlaybackSpeed(0.98f)
            .setFallbackMaxPlaybackSpeed(1.01f)
            .build();

        exoPlayer = new ExoPlayer.Builder(activity)
            .setLoadControl(loadControl)
            .setLivePlaybackSpeedControl(liveSpeedControl)
            .build();

        exoPlayer.setVideoTextureView(textureView);
        exoPlayer.setVolume(currentVolume);
        exoPlayer.setPlayWhenReady(true);

        exoPlayer.addListener(new Player.Listener() {
            @Override
            public void onVideoSizeChanged(@NonNull VideoSize videoSize) {
                if (videoSize.width > 0 && videoSize.height > 0 && aspectFrame != null) {
                    float ratio = (videoSize.width * videoSize.pixelWidthHeightRatio) / videoSize.height;
                    aspectFrame.setAspectRatio(ratio);
                }
            }

            @Override
            public void onRenderedFirstFrame() {
                hasRenderedFrame = true;
                reconnectAttempts = 0;
                cancelWatchdog();
                emitEvent("playing", usingHls ? "EXOPLAYER HLS" : "EXOPLAYER TS");
            }

            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (!active) return;
                if (playbackState == Player.STATE_BUFFERING) {
                    mainHandler.removeCallbacks(delayedBufferingOverlay);
                    if (!hasRenderedFrame) {
                        emitEvent("buffering", "Conectando ao canal...");
                    } else {
                        // Aguarda 800ms antes de mostrar spinner para ignorar micro-oscilações invisíveis
                        mainHandler.postDelayed(delayedBufferingOverlay, 800);
                    }
                } else if (playbackState == Player.STATE_READY) {
                    mainHandler.removeCallbacks(delayedBufferingOverlay);
                    hasRenderedFrame = true;
                    reconnectAttempts = 0;
                    cancelWatchdog();
                    if (isVodMode) {
                        emitAvailableTracks();
                        startVodProgressTicker();
                    }
                    if (exoPlayer != null && exoPlayer.getPlayWhenReady()) {
                        emitEvent("playing", isVodMode ? "EXOPLAYER VOD" : (usingHls ? "EXOPLAYER HLS" : "EXOPLAYER TS"));
                    } else {
                        emitEvent("paused", "");
                    }
                } else if (playbackState == Player.STATE_ENDED) {
                    mainHandler.removeCallbacks(delayedBufferingOverlay);
                    if (isVodMode) {
                        stopVodProgressTicker();
                        emitEvent("ended", "");
                        return;
                    }
                    // Em canais ao vivo .ts, servidor pode encerrar a conexão após alguns segundos: reconecta suavemente
                    if (reconnectAttempts < 6 && !currentOriginalUrl.isEmpty()) {
                        reconnectAttempts++;
                        emitEvent("buffering", "Reconectando transmissão (" + reconnectAttempts + "/6)...");
                        mainHandler.postDelayed(() -> {
                            if (active) {
                                startMediaSource(usingHls ? currentHlsUrl : currentOriginalUrl, usingHls);
                            }
                        }, 500);
                    } else {
                        emitEvent("error", "Transmissão encerrada pelo servidor de origem.");
                    }
                }
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                if (!active || !hasRenderedFrame) return;
                if (isPlaying) {
                    emitEvent("playing", usingHls ? "EXOPLAYER HLS" : "EXOPLAYER TS");
                } else if (exoPlayer != null && exoPlayer.getPlaybackState() == Player.STATE_READY) {
                    emitEvent("paused", "");
                }
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                if (!active) return;
                cancelWatchdog();
                Log.w(TAG, "Erro ExoPlayer (" + error.getErrorCodeName() + "): " + error.getMessage());

                int httpCode = extractHttpStatusCode(error);

                // Se falhou no HLS (.m3u8), alterna IMEDIATAMENTE para o stream .ts original!
                if (usingHls && !triedTsFallback && !currentOriginalUrl.isEmpty() && !isM3u8Url(currentOriginalUrl)) {
                    triedTsFallback = true;
                    usingHls = false;
                    emitEvent("buffering", "HLS indisponível" + (httpCode > 0 ? " (HTTP " + httpCode + ")" : "") + ", abrindo TS direto...");
                    startMediaSource(currentOriginalUrl, false);
                    scheduleWatchdog(12000);
                    return;
                }

                // Se falhou no TS direto mas havia candidato HLS ainda não tentado, tenta HLS
                if (!usingHls && !currentHlsUrl.isEmpty() && !currentHlsUrl.equals(currentOriginalUrl) && !triedTsFallback) {
                    triedTsFallback = true;
                    usingHls = true;
                    emitEvent("buffering", "Alternando para HLS...");
                    startMediaSource(currentHlsUrl, true);
                    scheduleWatchdog(12000);
                    return;
                }

                // Erro transitório de servidor (502/503/504) durante reprodução ativa: tenta até 3 reconexões suaves
                boolean isTransientGatewayError = (httpCode == 502 || httpCode == 503 || httpCode == 504 || httpCode == 408);
                if (isTransientGatewayError && hasRenderedFrame && reconnectAttempts < 3 && !currentOriginalUrl.isEmpty()) {
                    reconnectAttempts++;
                    long retryDelayMs = reconnectAttempts == 1 ? 800L : (reconnectAttempts == 2 ? 1500L : 2500L);
                    emitEvent("buffering", "Servidor oscilou (HTTP " + httpCode + "), reconectando (" + reconnectAttempts + "/3)...");
                    mainHandler.postDelayed(() -> {
                        if (active) {
                            startMediaSource(usingHls ? currentHlsUrl : currentOriginalUrl, usingHls);
                            scheduleWatchdog(14000);
                        }
                    }, retryDelayMs);
                    return;
                }

                // Erro HTTP definitivo (401/403/404/410 ou falha inicial 5xx) — não fica em loop
                if (httpCode >= 400 && httpCode < 600) {
                    emitEvent("error", "Servidor do canal recusou a conexão (HTTP " + httpCode + "). Tente o próximo canal.");
                    return;
                }

                // Erro transitório de rede / timeout: até 3 reconexões suaves se já estava tocando (ou 1 na abertura)
                int maxNetRetries = hasRenderedFrame ? 3 : 1;
                if (reconnectAttempts < maxNetRetries && !currentOriginalUrl.isEmpty()) {
                    reconnectAttempts++;
                    long retryDelayMs = reconnectAttempts == 1 ? 700L : (reconnectAttempts == 2 ? 1400L : 2400L);
                    emitEvent("buffering", "Reconectando canal (" + reconnectAttempts + "/" + maxNetRetries + ")...");
                    mainHandler.postDelayed(() -> {
                        if (active) {
                            startMediaSource(usingHls ? currentHlsUrl : currentOriginalUrl, usingHls);
                            scheduleWatchdog(14000);
                        }
                    }, retryDelayMs);
                } else {
                    emitEvent("error", "Não foi possível abrir este canal (" + error.getErrorCodeName() + ").");
                }
            }
        });
    }

    private static int extractHttpStatusCode(PlaybackException error) {
        Throwable cause = error.getCause();
        while (cause != null) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                return ((HttpDataSource.InvalidResponseCodeException) cause).responseCode;
            }
            cause = cause.getCause();
        }
        return 0;
    }

    private static boolean isM3u8Url(String url) {
        if (url == null) return false;
        String clean = url.toLowerCase();
        int q = clean.indexOf('?');
        if (q >= 0) clean = clean.substring(0, q);
        return clean.endsWith(".m3u8");
    }

    private DefaultHttpDataSource.Factory buildHttpFactory() {
        return new DefaultHttpDataSource.Factory()
            .setUserAgent(VLC_UA)
            .setAllowCrossProtocolRedirects(true)
            .setKeepPostFor302Redirects(true)
            .setConnectTimeoutMs(15000)
            .setReadTimeoutMs(35000);
    }

    private void startMediaSource(String url, boolean asHls) {
        if (exoPlayer == null || url == null || url.isEmpty()) return;

        DefaultHttpDataSource.Factory httpFactory = buildHttpFactory();
        DefaultLoadErrorHandlingPolicy errorPolicy = new DefaultLoadErrorHandlingPolicy(5);
        long targetOffsetMs = "max".equals(bufferProfile) ? 34000L : ("fast".equals(bufferProfile) ? 10000L : 24000L);
        MediaItem mediaItem = new MediaItem.Builder()
            .setUri(Uri.parse(url))
            .setLiveConfiguration(
                new MediaItem.LiveConfiguration.Builder()
                    .setTargetOffsetMs(targetOffsetMs)
                    .setMinOffsetMs(Math.max(5000L, targetOffsetMs / 2))
                    .setMaxOffsetMs(targetOffsetMs * 3)
                    .setMinPlaybackSpeed(0.98f)
                    .setMaxPlaybackSpeed(1.01f)
                    .build()
            )
            .build();
        MediaSource source;

        if (asHls || isM3u8Url(url)) {
            source = new HlsMediaSource.Factory(httpFactory)
                .setLoadErrorHandlingPolicy(errorPolicy)
                .setAllowChunklessPreparation(true)
                .createMediaSource(mediaItem);
            emitEvent("mode", "AO VIVO • EXOPLAYER HLS");
        } else {
            DefaultExtractorsFactory extractorsFactory = new DefaultExtractorsFactory()
                .setTsExtractorFlags(
                    DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES |
                    DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS
                );
            source = new ProgressiveMediaSource.Factory(httpFactory, extractorsFactory)
                .setLoadErrorHandlingPolicy(errorPolicy)
                .createMediaSource(mediaItem);
            emitEvent("mode", "AO VIVO • EXOPLAYER TS");
        }

        exoPlayer.stop();
        exoPlayer.setMediaSource(source);
        exoPlayer.prepare();
        exoPlayer.setPlayWhenReady(true);
    }

    private void scheduleWatchdog(long delayMs) {
        cancelWatchdog();
        mainHandler.postDelayed(startupWatchdog, delayMs);
    }

    private void cancelWatchdog() {
        mainHandler.removeCallbacks(startupWatchdog);
    }

    private void setWebViewTransparent(boolean transparent) {
        if (webView == null) return;
        int color = transparent ? Color.TRANSPARENT : DEFAULT_BG_COLOR;
        webView.setBackgroundColor(color);
        if (webView.getParent() instanceof View) {
            ((View) webView.getParent()).setBackgroundColor(color);
        }
        if (transparent) {
            activity.getWindow().setBackgroundDrawable(new ColorDrawable(Color.BLACK));
            activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            activity.getWindow().setBackgroundDrawable(new ColorDrawable(DEFAULT_BG_COLOR));
            activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }

    public void setImmersiveFullscreen(boolean enabled) {
        mainHandler.post(() -> {
            immersiveFullscreen = enabled;
            applySystemBarsState(enabled);
        });
    }

    public void reapplyImmersiveIfNeeded() {
        if (immersiveFullscreen) {
            mainHandler.post(() -> applySystemBarsState(true));
        }
    }

    private void applySystemBarsState(boolean hideBars) {
        try {
            Window window = activity.getWindow();
            if (window == null) return;
            View decorView = window.getDecorView();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode = hideBars
                    ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                    : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
                window.setAttributes(lp);
            }

            WindowCompat.setDecorFitsSystemWindows(window, !hideBars);
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decorView);
            if (controller != null) {
                if (hideBars) {
                    controller.setSystemBarsBehavior(
                        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                    controller.hide(WindowInsetsCompat.Type.systemBars());
                } else {
                    controller.show(WindowInsetsCompat.Type.systemBars());
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Aviso ao alterar barras do sistema: " + e.getMessage());
        }
    }

    public String cycleResizeMode() {
        resizeModeIndex = (resizeModeIndex + 1) % 3;
        final int nextIdx = resizeModeIndex;
        final String label;
        final int mode;
        if (nextIdx == 1) {
            mode = AspectRatioFrameLayout.RESIZE_MODE_ZOOM;
            label = "PREENCHER";
        } else if (nextIdx == 2) {
            mode = AspectRatioFrameLayout.RESIZE_MODE_FILL;
            label = "ESTICAR";
        } else {
            mode = AspectRatioFrameLayout.RESIZE_MODE_FIT;
            label = "AJUSTAR";
        }
        mainHandler.post(() -> {
            if (aspectFrame != null) {
                aspectFrame.setResizeMode(mode);
            }
            immersiveFullscreen = true;
            applySystemBarsState(true);
        });
        return label;
    }

    private void startVodProgressTicker() {
        mainHandler.removeCallbacks(vodProgressTick);
        if (active && isVodMode) {
            mainHandler.post(vodProgressTick);
        }
    }

    private void stopVodProgressTicker() {
        mainHandler.removeCallbacks(vodProgressTick);
    }

    private void emitAvailableTracks() {
        if (exoPlayer == null) return;
        try {
            Tracks tracks = exoPlayer.getCurrentTracks();
            int audioGroups = 0;
            int subGroups = 0;
            for (Tracks.Group g : tracks.getGroups()) {
                if (g.getType() == C.TRACK_TYPE_AUDIO && g.isSupported()) audioGroups++;
                else if (g.getType() == C.TRACK_TYPE_TEXT && g.isSupported()) subGroups++;
            }
            emitEvent("tracks", audioGroups + "|" + subGroups);
        } catch (Exception ignored) {}
    }

    private void startVodMediaSource(String url, long startPositionMs) {
        if (exoPlayer == null || url == null || url.isEmpty()) return;

        DefaultHttpDataSource.Factory httpFactory = buildHttpFactory();
        DefaultLoadErrorHandlingPolicy errorPolicy = new DefaultLoadErrorHandlingPolicy(5);
        MediaItem mediaItem = MediaItem.fromUri(Uri.parse(url));
        MediaSource source = new ProgressiveMediaSource.Factory(httpFactory)
            .setLoadErrorHandlingPolicy(errorPolicy)
            .createMediaSource(mediaItem);

        emitEvent("mode", "CINEMA • EXOPLAYER VOD");
        exoPlayer.stop();
        exoPlayer.setPlaybackParameters(new PlaybackParameters(currentPlaybackSpeed));
        exoPlayer.setMediaSource(source);
        exoPlayer.prepare();
        if (startPositionMs > 0) {
            exoPlayer.seekTo(startPositionMs);
        }
        exoPlayer.setPlayWhenReady(true);
    }

    public void playVod(String url, long startPositionMs) {
        mainHandler.post(() -> {
            ensurePlayer();
            cancelWatchdog();
            stopVodProgressTicker();

            currentOriginalUrl = url != null ? url.trim() : "";
            currentHlsUrl = "";
            active = true;
            isVodMode = true;
            usingHls = false;
            triedTsFallback = true;
            hasRenderedFrame = false;
            reconnectAttempts = 0;
            currentPlaybackSpeed = 1.0f;
            audioTrackCycleIndex = 0;
            subTrackCycleIndex = -1;

            videoRoot.setVisibility(View.VISIBLE);
            setWebViewTransparent(true);
            immersiveFullscreen = true;
            applySystemBarsState(true);

            emitEvent("buffering", "Carregando vídeo...");
            startVodMediaSource(currentOriginalUrl, Math.max(0L, startPositionMs));
            scheduleWatchdog(20000);
        });
    }

    public void seekToMs(long positionMs) {
        mainHandler.post(() -> {
            if (exoPlayer == null || !active) return;
            long dur = exoPlayer.getDuration();
            long clamped = Math.max(0L, positionMs);
            if (dur != C.TIME_UNSET && dur > 0) {
                clamped = Math.min(dur - 500L, clamped);
            }
            exoPlayer.seekTo(Math.max(0L, clamped));
        });
    }

    public void seekRelativeMs(long deltaMs) {
        mainHandler.post(() -> {
            if (exoPlayer == null || !active) return;
            long cur = Math.max(0L, exoPlayer.getCurrentPosition());
            seekToMs(cur + deltaMs);
        });
    }

    public void setPlaybackSpeed(float speed) {
        mainHandler.post(() -> {
            currentPlaybackSpeed = Math.max(0.5f, Math.min(2.5f, speed));
            if (exoPlayer != null) {
                exoPlayer.setPlaybackParameters(new PlaybackParameters(currentPlaybackSpeed));
            }
        });
    }

    public String cycleAudioTrack() {
        if (exoPlayer == null || !active) return "Padrão";
        final String[] result = new String[]{"Padrão"};
        mainHandler.post(() -> {
            try {
                java.util.List<Tracks.Group> audioGroups = new java.util.ArrayList<>();
                for (Tracks.Group g : exoPlayer.getCurrentTracks().getGroups()) {
                    if (g.getType() == C.TRACK_TYPE_AUDIO && g.isSupported()) audioGroups.add(g);
                }
                if (audioGroups.size() <= 1) return;
                audioTrackCycleIndex = (audioTrackCycleIndex + 1) % audioGroups.size();
                Tracks.Group chosen = audioGroups.get(audioTrackCycleIndex);
                String lang = chosen.getTrackFormat(0).language;
                TrackSelectionParameters params = exoPlayer.getTrackSelectionParameters()
                    .buildUpon()
                    .setOverrideForType(new TrackSelectionOverride(chosen.getMediaTrackGroup(), 0))
                    .build();
                exoPlayer.setTrackSelectionParameters(params);
                String label = (lang != null && !lang.isEmpty()) ? lang.toUpperCase() : ("Faixa " + (audioTrackCycleIndex + 1));
                emitEvent("track_toast", "🔊 Áudio: " + label);
            } catch (Exception ignored) {}
        });
        return result[0];
    }

    public String cycleSubtitleTrack() {
        if (exoPlayer == null || !active) return "Off";
        mainHandler.post(() -> {
            try {
                java.util.List<Tracks.Group> subGroups = new java.util.ArrayList<>();
                for (Tracks.Group g : exoPlayer.getCurrentTracks().getGroups()) {
                    if (g.getType() == C.TRACK_TYPE_TEXT && g.isSupported()) subGroups.add(g);
                }
                if (subGroups.isEmpty()) return;
                subTrackCycleIndex++;
                if (subTrackCycleIndex >= subGroups.size()) {
                    subTrackCycleIndex = -1;
                    TrackSelectionParameters params = exoPlayer.getTrackSelectionParameters()
                        .buildUpon()
                        .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                        .build();
                    exoPlayer.setTrackSelectionParameters(params);
                    emitEvent("track_toast", "💬 Legendas: Desativadas");
                } else {
                    Tracks.Group chosen = subGroups.get(subTrackCycleIndex);
                    String lang = chosen.getTrackFormat(0).language;
                    TrackSelectionParameters params = exoPlayer.getTrackSelectionParameters()
                        .buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .setOverrideForType(new TrackSelectionOverride(chosen.getMediaTrackGroup(), 0))
                        .build();
                    exoPlayer.setTrackSelectionParameters(params);
                    String label = (lang != null && !lang.isEmpty()) ? lang.toUpperCase() : ("Leg. " + (subTrackCycleIndex + 1));
                    emitEvent("track_toast", "💬 Legenda: " + label);
                }
            } catch (Exception ignored) {}
        });
        return "";
    }

    public void play(String originalUrl, String hlsCandidateUrl, boolean preferHls) {
        mainHandler.post(() -> {
            ensurePlayer();
            cancelWatchdog();
            stopVodProgressTicker();

            currentOriginalUrl = originalUrl != null ? originalUrl.trim() : "";
            currentHlsUrl = hlsCandidateUrl != null ? hlsCandidateUrl.trim() : "";
            active = true;
            isVodMode = false;
            currentPlaybackSpeed = 1.0f;
            if (exoPlayer != null) {
                exoPlayer.setPlaybackParameters(new PlaybackParameters(1.0f));
            }
            hasRenderedFrame = false;
            reconnectAttempts = 0;

            boolean startWithHls = isM3u8Url(currentOriginalUrl) || (preferHls && !currentHlsUrl.isEmpty());
            usingHls = startWithHls;
            triedTsFallback = !startWithHls;

            videoRoot.setVisibility(View.VISIBLE);
            setWebViewTransparent(true);
            immersiveFullscreen = true;
            applySystemBarsState(true);

            String firstUrl = startWithHls && !currentHlsUrl.isEmpty() ? currentHlsUrl : currentOriginalUrl;
            emitEvent("buffering", "Conectando ao canal...");
            startMediaSource(firstUrl, startWithHls);
            scheduleWatchdog(startWithHls ? 9000 : 12000);
        });
    }

    public void stop() {
        mainHandler.post(() -> {
            active = false;
            isVodMode = false;
            hasRenderedFrame = false;
            immersiveFullscreen = false;
            cancelWatchdog();
            stopVodProgressTicker();
            if (exoPlayer != null) {
                exoPlayer.stop();
                exoPlayer.clearMediaItems();
            }
            if (videoRoot != null) {
                videoRoot.setVisibility(View.GONE);
            }
            setWebViewTransparent(false);
            applySystemBarsState(false);
        });
    }

    public void setPaused(boolean paused) {
        mainHandler.post(() -> {
            if (exoPlayer == null || !active) return;
            exoPlayer.setPlayWhenReady(!paused);
            if (!paused) {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                emitEvent("playing", usingHls ? "EXOPLAYER HLS" : "EXOPLAYER TS");
            } else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                emitEvent("paused", "");
            }
        });
    }

    public void setVolume(float vol) {
        mainHandler.post(() -> {
            currentVolume = Math.max(0f, Math.min(1f, vol));
            if (exoPlayer != null) {
                exoPlayer.setVolume(currentVolume);
            }
        });
    }

    public void seekToLive() {
        mainHandler.post(() -> {
            if (exoPlayer == null || !active) return;
            try {
                exoPlayer.seekToDefaultPosition();
                exoPlayer.setPlayWhenReady(true);
            } catch (Exception ignored) {}
        });
    }

    public void onActivityPause() {
        mainHandler.post(() -> {
            if (exoPlayer != null && active) {
                exoPlayer.setPlayWhenReady(false);
            }
        });
    }

    public void release() {
        mainHandler.post(() -> {
            active = false;
            cancelWatchdog();
            if (exoPlayer != null) {
                exoPlayer.release();
                exoPlayer = null;
            }
        });
    }

    private void emitEvent(String type, String detail) {
        if (webView == null) return;
        mainHandler.post(() -> {
            try {
                String js = "window.__onNativePlayerEvent && window.__onNativePlayerEvent("
                    + JSONObject.quote(type) + ","
                    + JSONObject.quote(detail != null ? detail : "") + ");";
                webView.evaluateJavascript(js, null);
            } catch (Exception ignored) {}
        });
    }
}
