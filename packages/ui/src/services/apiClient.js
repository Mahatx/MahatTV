import { platformBridge } from './platformBridge.js';
import { mobileLocalEngine } from './mobileLocalEngine.js';

/**
 * Camada de abstração de API do MahatTV.
 * - Web / Electron / Mobile conectado ao servidor LAN -> chama /api/*
 * - Mobile nativo sem servidor LAN -> usa mobileLocalEngine (modo autônomo)
 */
async function requestJson(path, options) {
  const base = platformBridge.getApiBaseUrl();
  const res = await fetch(`${base}${path}`, options);
  return res.json();
}

function postJson(path, body) {
  return requestJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
}

export const apiClient = {
  async checkHealth(customBaseUrl) {
    const clean = String(customBaseUrl || '').trim().replace(/\/+$/, '');
    const res = await fetch(`${clean}/api/health`, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },

  getPlaylists: () =>
    platformBridge.isStandaloneMobile() ? mobileLocalEngine.getPlaylists() : requestJson('/api/playlists'),

  getCategories: (playlist, type) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.getCategories(playlist, type)
      : requestJson(`/api/categories?playlist=${encodeURIComponent(playlist)}&type=${encodeURIComponent(type)}`),

  getItems: (params) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.getItems(params)
      : requestJson(`/api/items?${new URLSearchParams(params).toString()}`),

  getFavorites: () =>
    platformBridge.isStandaloneMobile() ? mobileLocalEngine.getFavorites() : requestJson('/api/favorites'),

  syncFavorites: (favorites) =>
    platformBridge.isStandaloneMobile()
      ? Promise.resolve({ count: favorites.length })
      : postJson('/api/favorites/sync', { favorites }),

  getSeriesDetail: (seriesId) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.getSeriesDetail(seriesId)
      : requestJson(`/api/vod/series?id=${encodeURIComponent(seriesId)}`),

  getWatchHistory: () =>
    platformBridge.isStandaloneMobile()
      ? Promise.resolve({ history: [] })
      : requestJson('/api/vod/history'),

  syncWatchHistory: (history) =>
    platformBridge.isStandaloneMobile()
      ? Promise.resolve({ count: history.length })
      : postJson('/api/vod/history/sync', { history }),

  removeWatchHistory: (key) =>
    platformBridge.isStandaloneMobile()
      ? Promise.resolve({ ok: true })
      : postJson('/api/vod/history/remove', { key }),

  getScannerStatus: () =>
    platformBridge.isStandaloneMobile() ? mobileLocalEngine.getScannerStatus() : requestJson('/api/scanner/status'),

  startScanner: (payload) =>
    platformBridge.isStandaloneMobile() ? mobileLocalEngine.startScanner(payload) : postJson('/api/scanner/start', payload),

  stopScanner: () =>
    platformBridge.isStandaloneMobile() ? mobileLocalEngine.stopScanner() : postJson('/api/scanner/stop'),

  clearScanner: () =>
    platformBridge.isStandaloneMobile() ? mobileLocalEngine.clearScanner() : postJson('/api/scanner/clear'),

  checkSingleChannel: (item, forceStatus) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.checkSingleChannel(item, forceStatus)
      : postJson('/api/scanner/check-one', { item, forceStatus }),

  getGithubStatus: (force = false) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.getGithubStatus(force)
      : requestJson(`/api/github/status${force ? '?force=1' : ''}`),

  triggerGithubUpdate: (options) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.triggerGithubUpdate(options)
      : postJson('/api/github/update', options),

  getEpgGuide: (params) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.getEpgGuide(params)
      : requestJson(`/api/epg/guide?${new URLSearchParams(params).toString()}`),

  postEpgGuide: (payload) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.postEpgGuide(payload)
      : postJson('/api/epg/guide', payload),

  refreshEpg: () =>
    platformBridge.isStandaloneMobile() ? mobileLocalEngine.refreshEpg() : postJson('/api/epg/refresh'),

  getChannelEpg: (name, tvgId) =>
    platformBridge.isStandaloneMobile()
      ? mobileLocalEngine.getChannelEpg(name, tvgId)
      : requestJson(`/api/epg/channel?${new URLSearchParams({ name: name || '', tvgId: tvgId || '' }).toString()}`),

  buildProxyUrl: (url, { continuous = false } = {}) => {
    if (platformBridge.isStandaloneMobile()) {
      const nativeProxy = platformBridge.getLocalStreamProxyBaseUrl();
      if (nativeProxy) {
        return `${nativeProxy}/proxy?url=${encodeURIComponent(url)}${continuous ? '&continuous=1' : ''}`;
      }
      return url;
    }
    const base = platformBridge.getApiBaseUrl();
    return `${base}/api/proxy?url=${encodeURIComponent(url)}${continuous ? '&continuous=1' : ''}`;
  }
};
