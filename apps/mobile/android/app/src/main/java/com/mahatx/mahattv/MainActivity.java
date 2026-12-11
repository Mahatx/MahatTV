package com.mahatx.mahattv;

import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private LocalStreamProxy localStreamProxy;
    private NativeExoPlayerManager nativePlayer;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        localStreamProxy = new LocalStreamProxy();
        localStreamProxy.start();

        super.onCreate(savedInstanceState);

        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
            WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED
        );

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);

            nativePlayer = new NativeExoPlayerManager(this, webView);

            // Ponte síncrona nativa para Proxy Local (EPG/Streams) e Player ExoPlayer de Hardware
            webView.addJavascriptInterface(new Object() {
                @JavascriptInterface
                public int getProxyPort() {
                    return localStreamProxy != null ? localStreamProxy.getPort() : 0;
                }

                @JavascriptInterface
                public boolean hasNativePlayer() {
                    return nativePlayer != null;
                }

                @JavascriptInterface
                public void playStream(String url, String hlsUrl, boolean preferHls) {
                    if (nativePlayer != null) {
                        nativePlayer.play(url, hlsUrl, preferHls);
                    }
                }

                @JavascriptInterface
                public void stopStream() {
                    if (nativePlayer != null) {
                        nativePlayer.stop();
                    }
                }

                @JavascriptInterface
                public void setPaused(boolean paused) {
                    if (nativePlayer != null) {
                        nativePlayer.setPaused(paused);
                    }
                }

                @JavascriptInterface
                public void setVolume(float vol) {
                    if (nativePlayer != null) {
                        nativePlayer.setVolume(vol);
                    }
                }

                @JavascriptInterface
                public void seekToLive() {
                    if (nativePlayer != null) {
                        nativePlayer.seekToLive();
                    }
                }

                @JavascriptInterface
                public void setFullscreen(boolean enabled) {
                    if (nativePlayer != null) {
                        nativePlayer.setImmersiveFullscreen(enabled);
                    }
                }

                @JavascriptInterface
                public String cycleResizeMode() {
                    if (nativePlayer != null) {
                        return nativePlayer.cycleResizeMode();
                    }
                    return "AJUSTAR";
                }

                @JavascriptInterface
                public void setBufferProfile(String profile) {
                    if (nativePlayer != null) {
                        nativePlayer.setBufferProfile(profile);
                    }
                }

                @JavascriptInterface
                public void playVod(String url, long startPositionMs) {
                    if (nativePlayer != null) {
                        nativePlayer.playVod(url, startPositionMs);
                    }
                }

                @JavascriptInterface
                public void seekToMs(long positionMs) {
                    if (nativePlayer != null) {
                        nativePlayer.seekToMs(positionMs);
                    }
                }

                @JavascriptInterface
                public void seekRelativeMs(long deltaMs) {
                    if (nativePlayer != null) {
                        nativePlayer.seekRelativeMs(deltaMs);
                    }
                }

                @JavascriptInterface
                public void setPlaybackSpeed(float speed) {
                    if (nativePlayer != null) {
                        nativePlayer.setPlaybackSpeed(speed);
                    }
                }

                @JavascriptInterface
                public void cycleAudioTrack() {
                    if (nativePlayer != null) {
                        nativePlayer.cycleAudioTrack();
                    }
                }

                @JavascriptInterface
                public void cycleSubtitleTrack() {
                    if (nativePlayer != null) {
                        nativePlayer.cycleSubtitleTrack();
                    }
                }
            }, "MahatNative");
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && nativePlayer != null) {
            nativePlayer.reapplyImmersiveIfNeeded();
        }
    }

    @Override
    public void onPause() {
        if (nativePlayer != null) {
            nativePlayer.onActivityPause();
        }
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (nativePlayer != null) {
            nativePlayer.release();
        }
        if (localStreamProxy != null) {
            localStreamProxy.stop();
        }
        super.onDestroy();
    }
}
