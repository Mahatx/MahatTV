import { apiClient } from './apiClient.js';

const STORAGE_KEY = 'mahattv_watch_history_v1';

function loadLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocal(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 150)));
  } catch {
    // Quota excedida
  }
}

export function formatDuration(seconds) {
  const sec = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

class WatchHistoryService {
  constructor() {
    this.map = new Map();
    this.syncTimer = null;
    this.listeners = new Set();
    for (const entry of loadLocal()) {
      if (entry && entry.key) this.map.set(entry.key, entry);
    }
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // Ignorar
      }
    }
  }

  _scheduleServerSync() {
    clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      const list = this.getAll();
      apiClient.syncWatchHistory(list).catch(() => {});
    }, 2500);
  }

  async hydrate() {
    try {
      const data = await apiClient.getWatchHistory();
      const remote = Array.isArray(data?.history) ? data.history : [];
      let changed = false;

      for (const entry of remote) {
        if (!entry || !entry.key) continue;
        const local = this.map.get(entry.key);
        if (!local || (entry.updatedAt || 0) > (local.updatedAt || 0)) {
          this.map.set(entry.key, {
            ...entry,
            episodeProgressMap: {
              ...(local?.episodeProgressMap || {}),
              ...(entry.episodeProgressMap || {})
            }
          });
          changed = true;
        }
      }

      if (changed) {
        saveLocal(this.getAll());
        this._notify();
      } else if (this.map.size > remote.length) {
        this._scheduleServerSync();
      }
    } catch {
      // Offline: mantém histórico local
    }
  }

  getAll() {
    return Array.from(this.map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  getKeyForItem(item) {
    if (!item) return null;
    if (item.mediaKind === 'series' && item.id) return item.id;
    if (item.seriesId) return item.seriesId;
    if (item.url) return `movie:${item.url}`;
    return null;
  }

  getEntry(key) {
    return key ? this.map.get(key) || null : null;
  }

  getItemProgress(item) {
    const key = this.getKeyForItem(item);
    const entry = this.getEntry(key);
    if (!entry) return null;

    if (item.mediaKind === 'episode' && item.url) {
      return entry.episodeProgressMap?.[item.url] || null;
    }
    return entry;
  }

  getContinueWatching(filterKind = 'ALL', limit = 18) {
    const all = this.getAll();
    const out = [];
    for (const entry of all) {
      if (filterKind === 'movie' && entry.mediaKind !== 'movie') continue;
      if (filterKind === 'series' && entry.mediaKind !== 'series') continue;
      // Filmes concluídos (>92%) saem de "Continuar Assistindo"; séries ficam se houver progresso
      if (entry.mediaKind === 'movie' && entry.completed) continue;
      if ((entry.currentTime || 0) < 10 && !entry.completed) continue;
      out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  recordProgress(item, currentTimeSec, durationSec) {
    if (!item || item.isLive) return;
    const cur = Math.max(0, Math.floor(Number(currentTimeSec) || 0));
    const dur = Math.max(0, Math.floor(Number(durationSec) || 0));
    if (cur < 5 && dur <= 0) return;

    const progress = dur > 0 ? Math.min(100, Math.round((cur / dur) * 100)) : 0;
    const completed = dur > 60 && (progress >= 92 || dur - cur <= 75);
    const isEpisode = Boolean(item.seriesId || item.mediaKind === 'episode');
    const key = isEpisode ? item.seriesId : `movie:${item.url}`;
    const prev = this.map.get(key);

    const epMap = { ...(prev?.episodeProgressMap || {}) };
    if (isEpisode && item.url) {
      epMap[item.url] = {
        currentTime: cur,
        duration: dur,
        progress,
        completed,
        season: item.season || 1,
        episode: item.episode || 1,
        episodeCode: item.episodeCode || '',
        updatedAt: Date.now()
      };
    }

    const entry = {
      key,
      mediaKind: isEpisode ? 'series' : 'movie',
      url: item.url,
      name: isEpisode ? item.seriesName || item.name : item.name,
      episodeName: isEpisode ? item.name : '',
      episodeCode: isEpisode ? item.episodeCode || '' : '',
      seriesId: isEpisode ? item.seriesId : null,
      seriesName: isEpisode ? item.seriesName || item.name : null,
      season: isEpisode ? item.season || 1 : null,
      episode: isEpisode ? item.episode || 1 : null,
      logo: item.logo || prev?.logo || '',
      group: item.group || prev?.group || '',
      playlist: item.playlist || prev?.playlist || 'Filmes-Series.m3u8',
      currentTime: cur,
      duration: dur,
      progress,
      completed,
      episodeProgressMap: epMap,
      updatedAt: Date.now()
    };

    this.map.set(key, entry);
    saveLocal(this.getAll());
    this._scheduleServerSync();
    this._notify();
  }

  removeEntry(key) {
    if (!key || !this.map.has(key)) return;
    this.map.delete(key);
    saveLocal(this.getAll());
    apiClient.removeWatchHistory(key).catch(() => {});
    this._notify();
  }
}

export const watchHistoryService = new WatchHistoryService();
