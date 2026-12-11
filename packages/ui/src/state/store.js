const isTouchOrNativeMobile =
  typeof window !== 'undefined' &&
  (Boolean(window.Capacitor?.isNativePlatform?.()) ||
    window.innerWidth <= 960 ||
    (window.matchMedia?.('(pointer: coarse)')?.matches && window.innerWidth <= 1366));

export const state = {
  playlists: [],
  currentPlaylist: '__LIVE_BR__',
  categories: [],
  currentCategory: 'ALL',
  searchQuery: '',
  typeFilter: 'ALL',
  page: 1,
  limit: isTouchOrNativeMobile ? 30 : 60,
  totalPages: 1,
  totalItems: 0,
  items: [],
  currentStream: null,
  favorites: JSON.parse(localStorage.getItem('iptv_favorites_v1') || '[]'),
  scannerPollTimer: null,
  githubPollTimer: null,
  viewMode: 'grid', // 'grid' | 'epg'
  uiMode: localStorage.getItem('mahattv_ui_mode') || 'simple', // 'simple' | 'complete'
  bufferProfile: localStorage.getItem('mahattv_buffer_profile') || 'stable', // 'fast' | 'stable' | 'max'
  sortBy: localStorage.getItem('mahattv_sort_by') || 'default',
  categorySort: localStorage.getItem('mahattv_cat_sort') || 'count', // 'count' | 'az'
  epgOffsetMinutes: -30,
  epgHours: 6,
  epgDedupe: true,
  epgOnlyWithGuide: false,
  epgData: null,
  epgSelectedProgram: null
};
