// MARK 3 Music Player Application — Native Background Audio, MediaSession & Playlist Management
(function() {
  'use strict';

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeLoadStorage(key, fallback = []) {
    try {
      const item = localStorage.getItem(key);
      return item ? JSON.parse(item) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  // Application State
  const state = {
    queue: [],
    originalQueue: [],
    currentIndex: -1,
    isPlaying: false,
    isShuffle: false,
    repeatMode: 'off', // 'off' | 'all' | 'one'
    volume: 80,
    isMuted: false,
    likedSongs: safeLoadStorage('mark3_liked', []).map(t => ({
      ...t,
      id: t.id || t.videoId,
      videoId: t.videoId || t.id
    })).filter(t => Boolean(t.id)),
    playlists: safeLoadStorage('mark3_playlists', []).map(p => ({
      ...p,
      tracks: (p.tracks || []).map(t => ({
        ...t,
        id: t.id || t.videoId,
        videoId: t.videoId || t.id
      })).filter(t => Boolean(t.id))
    })),
    recentlyPlayed: safeLoadStorage('swarify_recently_played', []),
    curatedPlaylists: [],
    viewHistory: [{ view: 'home', playlistId: null }],
    viewHistoryIndex: 0,
    activeView: 'home',
    activeLangChip: 'all',
    activePlaylistId: null,
    selectedTrackForPlaylist: null,
    allTelugu: [],
    allHindi: [],
    allEnglish: [],
    isLyricsOpen: false,
    currentLyrics: null,
    lyricsSynced: false,
    currentLyricLineIndex: -1,
    lyricsSyncOffset: parseFloat(localStorage.getItem('swarify_lyrics_offset_v2') || '0.35'),
    userScrolledLyrics: false,
    activeLyricsTrackId: null
  };

  let activeOnPlayingListener = null;

  // Seed starter playlist & Daily beates matching user's Spotify playlist
  const initialDailyBeatesTracks = [
    {
      id: 'Es4NrOnoNb4',
      videoId: 'Es4NrOnoNb4',
      title: 'Paro',
      artist: "Aditya Rikhari, UNPLG'd",
      duration: '3:04',
      album: 'Paro',
      thumbnail: 'https://i.ytimg.com/vi/Es4NrOnoNb4/hqdefault.jpg'
    },
    {
      id: '2kjolTLZ_Mg',
      videoId: '2kjolTLZ_Mg',
      title: 'São Paulo (feat. Anitta)',
      artist: 'The Weeknd, Anitta',
      duration: '3:42',
      album: 'Hurry Up Tomorrow',
      thumbnail: 'https://i.ytimg.com/vi/2kjolTLZ_Mg/hqdefault.jpg',
      explicit: true
    },
    {
      id: '34Na4j8AVgA',
      videoId: '34Na4j8AVgA',
      title: 'Starboy (feat. Daft Punk)',
      artist: 'The Weeknd, Daft Punk',
      duration: '3:50',
      album: 'Starboy',
      thumbnail: 'https://i.ytimg.com/vi/34Na4j8AVgA/hqdefault.jpg',
      explicit: true
    },
    {
      id: 's3a4OQR-10M',
      videoId: 's3a4OQR-10M',
      title: 'Loser',
      artist: 'Tame Impala',
      duration: '3:34',
      album: 'Currents',
      thumbnail: 'https://i.ytimg.com/vi/s3a4OQR-10M/hqdefault.jpg',
      explicit: true
    },
    {
      id: 'Q6978DnF8C4',
      videoId: 'Q6978DnF8C4',
      title: 'FREAKED OUT',
      artist: 'Fat Papi, prodshushy',
      duration: '2:25',
      album: 'FREAKED OUT',
      thumbnail: 'https://i.ytimg.com/vi/Q6978DnF8C4/hqdefault.jpg',
      explicit: true
    },
    {
      id: '4NRXx6U8ABQ',
      videoId: '4NRXx6U8ABQ',
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      duration: '3:20',
      album: 'After Hours',
      thumbnail: 'https://i.ytimg.com/vi/4NRXx6U8ABQ/hqdefault.jpg'
    },
    {
      id: 'ygTZZpVkmKg',
      videoId: 'ygTZZpVkmKg',
      title: 'After Hours',
      artist: 'The Weeknd',
      duration: '6:01',
      album: 'After Hours',
      thumbnail: 'https://i.ytimg.com/vi/ygTZZpVkmKg/hqdefault.jpg'
    },
    {
      id: 'M4ZoCHID9GI',
      videoId: 'M4ZoCHID9GI',
      title: 'Call Out My Name',
      artist: 'The Weeknd',
      duration: '3:48',
      album: 'My Dear Melancholy,',
      thumbnail: 'https://i.ytimg.com/vi/M4ZoCHID9GI/hqdefault.jpg'
    }
  ];

  // Known studio albums dictionary for world chartbusters and popular hits
  const STUDIO_ALBUMS = [
    { match: /s[aã][ou]?\s*paulo/i, album: 'Hurry Up Tomorrow', cleanTitle: 'São Paulo (feat. Anitta)', artist: 'The Weeknd, Anitta' },
    { match: /\btimeless\b/i, album: 'Hurry Up Tomorrow', cleanTitle: 'Timeless (feat. Playboi Carti)', artist: 'The Weeknd, Playboi Carti' },
    { match: /dancing in the flames/i, album: 'Hurry Up Tomorrow', cleanTitle: 'Dancing in the Flames', artist: 'The Weeknd' },
    { match: /\bstarboy\b/i, album: 'Starboy', cleanTitle: 'Starboy (feat. Daft Punk)', artist: 'The Weeknd, Daft Punk' },
    { match: /\bblinding lights\b/i, album: 'After Hours', cleanTitle: 'Blinding Lights', artist: 'The Weeknd' },
    { match: /\bafter hours\b/i, album: 'After Hours', cleanTitle: 'After Hours', artist: 'The Weeknd' },
    { match: /\bsave your tears\b/i, album: 'After Hours', cleanTitle: 'Save Your Tears', artist: 'The Weeknd' },
    { match: /\bin your eyes\b/i, album: 'After Hours', cleanTitle: 'In Your Eyes', artist: 'The Weeknd' },
    { match: /\bcall out my name\b/i, album: 'My Dear Melancholy,', cleanTitle: 'Call Out My Name', artist: 'The Weeknd' },
    { match: /\bdie for you\b/i, album: 'Starboy', cleanTitle: 'Die For You', artist: 'The Weeknd' },
    { match: /\bthe hills\b/i, album: 'Beauty Behind the Madness', cleanTitle: 'The Hills', artist: 'The Weeknd' },
    { match: /\bcan['’]?t feel my face\b/i, album: 'Beauty Behind the Madness', cleanTitle: "Can't Feel My Face", artist: 'The Weeknd' },
    { match: /\bi feel it coming\b/i, album: 'Starboy', cleanTitle: 'I Feel It Coming (feat. Daft Punk)', artist: 'The Weeknd, Daft Punk' },
    { match: /\bout of time\b/i, album: 'Dawn FM', cleanTitle: 'Out of Time', artist: 'The Weeknd' },
    { match: /\btake my breath\b/i, album: 'Dawn FM', cleanTitle: 'Take My Breath', artist: 'The Weeknd' },
    { match: /\bharo\b|\bparo\b/i, album: 'Paro', cleanTitle: 'Paro', artist: "Aditya Rikhari, UNPLG'd" },
    { match: /\bloser\b/i, album: 'Currents', cleanTitle: 'Loser', artist: 'Tame Impala' },
    { match: /\bfreaked out\b/i, album: 'FREAKED OUT', cleanTitle: 'FREAKED OUT', artist: 'Fat Papi, prodshushy' }
  ];

  function normalizeTrackMetadata(track) {
    if (!track) return track;
    const t = { ...track };
    const rawTitle = t.title || '';
    const rawArtist = t.artist || '';
    const rawAlbum = t.album || '';
    const tid = t.id || t.videoId || '';

    // 1. Direct rule match by title, album, or ID
    for (const rule of STUDIO_ALBUMS) {
      if (rule.match.test(rawTitle) || rule.match.test(rawAlbum) || rule.match.test(tid)) {
        t.album = rule.album;
        if (rule.cleanTitle && (rawTitle.toLowerCase().includes('live') || rawTitle.includes('('))) {
          t.title = rule.cleanTitle;
        }
        if (rule.artist && (!rawArtist || rawArtist.toLowerCase().includes('weeknd'))) {
          t.artist = rule.artist;
        }
        return t;
      }
    }

    // 2. Clean up live tags or video noise from album
    if (t.album) {
      t.album = t.album
        .replace(/\(live.*?\)/gi, '')
        .replace(/\[live.*?\]/gi, '')
        .replace(/\b(live from|live at|live in|live)\b.*?$/gi, '')
        .replace(/\b(official video|official audio|music video|lyric video|video)\b/gi, '')
        .replace(/[-–—|:]+$/, '')
        .trim();
    }

    // 3. Fallback to clean movie or title
    if (!t.album && rawTitle) {
      if (rawTitle.includes(' — ')) {
        t.album = rawTitle.split(' — ')[1].trim();
      } else if (rawTitle.includes(' - ')) {
        const parts = rawTitle.split(' - ');
        t.album = parts[1].trim();
      } else {
        t.album = rawTitle.trim();
      }
    }

    if (!t.album) {
      t.album = 'Single';
    }

    return t;
  }

  let dailyBeatesPl = state.playlists.find(p => p.name.toLowerCase() === 'daily beates');
  if (!dailyBeatesPl) {
    dailyBeatesPl = {
      id: 'pl_daily_beates',
      name: 'Daily beates',
      description: 'Daily beats and global hits playlist',
      createdAt: Date.now(),
      tracks: initialDailyBeatesTracks.map(normalizeTrackMetadata)
    };
    state.playlists.unshift(dailyBeatesPl);
    localStorage.setItem('mark3_playlists', JSON.stringify(state.playlists));
  } else {
    // Migration: ensure existing Daily beates tracks in localStorage have their exact albums
    let modified = false;
    dailyBeatesPl.tracks = (dailyBeatesPl.tracks || []).map(t => {
      const origAlbum = t.album;
      const norm = normalizeTrackMetadata(t);
      if (norm.album !== origAlbum) modified = true;
      return norm;
    });
    if (modified) {
      localStorage.setItem('mark3_playlists', JSON.stringify(state.playlists));
    }
  }

  // Ensure all playlists fill normalized albums from known tracks
  let anyModified = false;
  state.playlists.forEach(p => {
    p.tracks = (p.tracks || []).map(t => {
      const origAlbum = t.album;
      const norm = normalizeTrackMetadata(t);
      if (norm.album !== origAlbum) anyModified = true;
      return norm;
    });
  });
  if (anyModified) {
    localStorage.setItem('mark3_playlists', JSON.stringify(state.playlists));
  }

  // DOM Elements
  const el = {
    nativeAudio: document.getElementById('native-audio'),
    // Nav
    navItems: document.querySelectorAll('.nav-item'),
    likedCount: document.getElementById('liked-count'),
    queueNavCount: document.getElementById('queue-nav-count'),
    filterChips: document.querySelectorAll('.chip'),
    // Playlists Nav
    btnOpenCreatePlaylist: document.getElementById('btn-open-create-playlist'),
    btnOpenSync: document.getElementById('btn-open-sync'),
    btnHomeSync: document.getElementById('btn-home-sync'),
    playlistNavList: document.getElementById('playlist-nav-list'),
    navAllPlaylists: document.getElementById('nav-all-playlists'),
    playlistsCount: document.getElementById('playlists-count'),
    // Brand Logo
    brandLogoIcon: document.getElementById('brand-logo-icon'),
    // Search
    searchInput: document.getElementById('search-input'),
    clearSearchBtn: document.getElementById('clear-search-btn'),
    suggestionsDropdown: document.getElementById('suggestions-dropdown'),
    // Main View
    mainView: document.getElementById('main-view'),
    heroBanner: document.getElementById('hero-banner'),
    heroTitle: document.getElementById('hero-title'),
    heroDesc: document.getElementById('hero-desc'),
    heroPlayAllBtn: document.getElementById('hero-play-all-btn'),
    heroShuffleBtn: document.getElementById('hero-shuffle-btn'),
    songsContainer: document.getElementById('songs-container'),
    homePlaylistsSection: document.getElementById('home-playlists-section'),
    homePlaylistsGrid: document.getElementById('home-playlists-grid'),
    homePlaylistsSubtitle: document.getElementById('home-playlists-subtitle'),
    teluguGrid: document.getElementById('telugu-grid'),
    hindiGrid: document.getElementById('hindi-grid'),
    englishGrid: document.getElementById('english-grid'),
    teluguSection: document.getElementById('telugu-section'),
    hindiSection: document.getElementById('hindi-section'),
    englishSection: document.getElementById('english-section'),
    // Player Controls
    playerBar: document.getElementById('player-bar'),
    playerThumb: document.getElementById('player-thumb'),
    playerTitle: document.getElementById('player-title'),
    playerArtist: document.getElementById('player-artist'),
    playerLikeBtn: document.getElementById('player-like-btn'),
    playerAddPlaylistBtn: document.getElementById('player-add-playlist-btn'),
    playingIndicator: document.getElementById('playing-indicator-overlay'),
    btnPlay: document.getElementById('btn-play'),
    playIcon: document.getElementById('play-icon'),
    pauseIcon: document.getElementById('pause-icon'),
    btnPrev: document.getElementById('btn-prev'),
    btnNext: document.getElementById('btn-next'),
    btnShuffle: document.getElementById('btn-shuffle'),
    btnRepeat: document.getElementById('btn-repeat'),
    repeatIndicator: document.querySelector('.repeat-one-indicator'),
    currentTime: document.getElementById('current-time'),
    totalDuration: document.getElementById('total-duration'),
    progressWrapper: document.getElementById('progress-wrapper'),
    scrubberTooltip: document.getElementById('scrubber-tooltip'),
    progressFill: document.getElementById('progress-fill'),
    progressThumb: document.getElementById('progress-thumb'),
    // Right Controls
    audioVisualizer: document.getElementById('audio-visualizer'),
    btnToggleQueue: document.getElementById('btn-toggle-queue'),
    btnMute: document.getElementById('btn-mute'),
    volHighIcon: document.getElementById('vol-high-icon'),
    volMuteIcon: document.getElementById('vol-mute-icon'),
    volumeSlider: document.getElementById('volume-slider'),
    // Queue Drawer
    queueDrawer: document.getElementById('queue-drawer'),
    closeQueueBtn: document.getElementById('close-queue-btn'),
    queueList: document.getElementById('queue-list'),
    toast: document.getElementById('toast'),
    // Redesign & Settings
    btnHeaderSettings: document.getElementById('btn-header-settings'),
    settingsModal: document.getElementById('settings-modal'),
    closeSettingsModal: document.getElementById('close-settings-modal'),
    navRecentlyPlayed: document.getElementById('nav-recently-played'),
    recentCount: document.getElementById('recent-count'),
    btnNavHistoryBack: document.getElementById('btn-nav-history-back'),
    btnNavHistoryForward: document.getElementById('btn-nav-history-forward'),
    mobileTabSearch: document.getElementById('mobile-tab-search'),
    mobileTabSettings: document.getElementById('mobile-tab-settings'),
    // V30 OMusic 3-Column UI Elements
    sidebarSearchInput: document.getElementById('sidebar-search-input'),
    sidebarClearSearch: document.getElementById('sidebar-clear-search'),
    sidebarSuggestionsDropdown: document.getElementById('sidebar-suggestions-dropdown'),
    heroSectionHeader: document.getElementById('hero-section-header'),
    heroKicker: document.getElementById('hero-kicker'),
    heroSectionHeading: document.getElementById('hero-section-heading'),
    heroSeeAllBtn: document.getElementById('hero-see-all-btn'),
    heroTag: document.getElementById('hero-tag'),
    globalTop50Section: document.getElementById('global-top50-section'),
    top50Rows: document.getElementById('top50-rows'),
    btnTop50SeeAll: document.getElementById('btn-top50-see-all'),
    quickPicksSection: document.getElementById('quick-picks-section'),
    quickPicksGrid: document.getElementById('quick-picks-grid'),
    featuredSection: document.getElementById('featured-section'),
    featuredTrack: document.getElementById('featured-carousel-track'),
    featuredDots: document.getElementById('featured-dots'),
    curatedMixesSection: document.getElementById('curated-mixes-section'),
    curatedMixesGrid: document.getElementById('curated-mixes-grid'),
    btnMixesPrev: document.getElementById('btn-mixes-prev'),
    btnMixesNext: document.getElementById('btn-mixes-next'),
    moodPlaylistsSection: document.getElementById('mood-playlists-section'),
    moodPlaylistsGrid: document.getElementById('mood-playlists-grid'),
    mainGradientWash: document.getElementById('main-gradient-wash'),
    homeTopHero: document.getElementById('home-top-hero'),
    homeGreeting: document.getElementById('home-greeting'),
    rpUsername: document.getElementById('rp-username'),
    rpAvatar: document.getElementById('rp-avatar'),
    rpUserBtn: document.getElementById('rp-user-btn'),
    rpBtnSync: document.getElementById('rp-btn-sync'),
    rpBtnSettings: document.getElementById('rp-btn-settings'),
    rpThumb: document.getElementById('rp-thumb'),
    rpBgBlur: document.getElementById('rp-bg-blur'),
    rpTitle: document.getElementById('rp-title'),
    rpArtist: document.getElementById('rp-artist'),
    rpLikeBtn: document.getElementById('rp-like-btn'),
    rpBtnLyrics: document.getElementById('rp-btn-lyrics'),
    rpBtnQueue: document.getElementById('rp-btn-queue'),
    rpCurrentTime: document.getElementById('rp-current-time'),
    rpTotalDuration: document.getElementById('rp-total-duration'),
    rpProgressWrapper: document.getElementById('rp-progress-wrapper'),
    rpProgressFill: document.getElementById('rp-progress-fill'),
    rpBtnShuffle: document.getElementById('rp-btn-shuffle'),
    rpBtnPrev: document.getElementById('rp-btn-prev'),
    rpBtnPlay: document.getElementById('rp-btn-play'),
    rpPlayIcon: document.getElementById('rp-play-icon'),
    rpPauseIcon: document.getElementById('rp-pause-icon'),
    rpBtnNext: document.getElementById('rp-btn-next'),
    rpBtnRepeat: document.getElementById('rp-btn-repeat'),
    rpRepeatIndicator: document.getElementById('rp-repeat-indicator'),
    // Modals
    createPlaylistModal: document.getElementById('create-playlist-modal'),
    closeCreatePlModal: document.getElementById('close-create-pl-modal'),
    cancelCreatePlBtn: document.getElementById('cancel-create-pl-btn'),
    confirmCreatePlBtn: document.getElementById('confirm-create-pl-btn'),
    plNameInput: document.getElementById('pl-name-input'),
    plDescInput: document.getElementById('pl-desc-input'),
    addToPlaylistModal: document.getElementById('add-to-playlist-modal'),
    closeAddToPlModal: document.getElementById('close-add-to-pl-modal'),
    addToPlSongTitle: document.getElementById('add-to-pl-song-title'),
    modalPlList: document.getElementById('modal-pl-list'),
    btnQuickCreatePl: document.getElementById('btn-quick-create-pl'),
    // Spotify Import Modal
    btnOpenSpotifyImport: document.getElementById('btn-open-spotify-import'),
    spotifyImportModal: document.getElementById('spotify-import-modal'),
    closeSpotifyModal: document.getElementById('close-spotify-modal'),
    cancelSpotifyBtn: document.getElementById('cancel-spotify-btn'),
    confirmSpotifyImportBtn: document.getElementById('confirm-spotify-import-btn'),
    spotifyUrlInput: document.getElementById('spotify-url-input'),
    btnPasteSpotify: document.getElementById('btn-paste-spotify'),
    spotifyImportStatus: document.getElementById('spotify-import-status'),
    spotifyStatusText: document.getElementById('spotify-status-text'),
    // Sync & Backup Modal
    syncModal: document.getElementById('sync-modal'),
    closeSyncModal: document.getElementById('close-sync-modal'),
    mySyncCode: document.getElementById('my-sync-code'),
    btnCopySyncCode: document.getElementById('btn-copy-sync-code'),
    inputRemoteSyncCode: document.getElementById('input-remote-sync-code'),
    btnLoadRemoteSync: document.getElementById('btn-load-remote-sync'),
    btnExportJson: document.getElementById('btn-export-json'),
    inputImportJson: document.getElementById('input-import-json'),
    // Mobile Controls & Full-Screen Sheet
    playerTrackInfo: document.getElementById('player-track-info'),
    mobileMiniProgressFill: document.getElementById('mobile-mini-progress-fill'),
    mobileBottomNav: document.getElementById('mobile-bottom-nav'),
    mobileNowPlayingSheet: document.getElementById('mobile-now-playing-sheet'),
    btnCollapseMobilePlayer: document.getElementById('btn-collapse-mobile-player'),
    sheetAlbumName: document.getElementById('sheet-header-album'),
    sheetBtnQueue: document.getElementById('sheet-btn-queue'),
    sheetThumb: document.getElementById('sheet-thumb'),
    sheetTitle: document.getElementById('sheet-title'),
    sheetArtist: document.getElementById('sheet-artist'),
    sheetLikeBtn: document.getElementById('sheet-like-btn'),
    sheetProgressWrapper: document.getElementById('sheet-progress-wrapper'),
    sheetProgressFill: document.getElementById('sheet-progress-fill'),
    sheetProgressThumb: document.getElementById('sheet-progress-thumb'),
    sheetCurrentTime: document.getElementById('sheet-current-time'),
    sheetTotalDuration: document.getElementById('sheet-total-duration'),
    sheetBtnShuffle: document.getElementById('sheet-btn-shuffle'),
    sheetBtnPrev: document.getElementById('sheet-btn-prev'),
    sheetBtnPlay: document.getElementById('sheet-btn-play'),
    sheetPlayIcon: document.getElementById('sheet-play-icon'),
    sheetPauseIcon: document.getElementById('sheet-pause-icon'),
    sheetBtnNext: document.getElementById('sheet-btn-next'),
    sheetBtnRepeat: document.getElementById('sheet-btn-repeat'),
    sheetBtnAddPlaylist: document.getElementById('sheet-btn-add-playlist'),
    // Lyrics & Full Screen Elements
    btnPlayerBarLyrics: document.getElementById('btn-player-bar-lyrics'),
    btnToggleLyrics: document.getElementById('btn-toggle-lyrics'),
    btnToggleFullscreen: document.getElementById('btn-toggle-fullscreen'),
    sheetBtnLyrics: document.getElementById('sheet-btn-lyrics'),
    fullscreenLyricsOverlay: document.getElementById('fullscreen-lyrics-overlay'),
    lyricsAmbientBackdrop: document.getElementById('lyrics-ambient-backdrop'),
    btnCloseLyrics: document.getElementById('btn-close-lyrics'),
    btnLyricsNativeFs: document.getElementById('btn-lyrics-native-fs'),
    lyricsHeaderThumb: document.getElementById('lyrics-header-thumb'),
    lyricsHeaderTitle: document.getElementById('lyrics-header-title'),
    lyricsHeaderArtist: document.getElementById('lyrics-header-artist'),
    lyricsSyncBadge: document.getElementById('lyrics-sync-badge'),
    lyricsSyncText: document.getElementById('lyrics-sync-text'),
    lyricsLargeThumb: document.getElementById('lyrics-large-thumb'),
    lyricsStageTitle: document.getElementById('lyrics-stage-title'),
    lyricsStageArtist: document.getElementById('lyrics-stage-artist'),
    lyricsStageAlbum: document.getElementById('lyrics-stage-album'),
    lyricsScrollContainer: document.getElementById('lyrics-scroll-container'),
    lyricsContentList: document.getElementById('lyrics-content-list'),
    lyricsLoadingState: document.getElementById('lyrics-loading-state'),
    lyricsCurrentTime: document.getElementById('lyrics-current-time'),
    lyricsTotalDuration: document.getElementById('lyrics-total-duration'),
    lyricsProgressWrapper: document.getElementById('lyrics-progress-wrapper'),
    lyricsProgressFill: document.getElementById('lyrics-progress-fill'),
    lyricsProgressThumb: document.getElementById('lyrics-progress-thumb'),
    lyricsBtnShuffle: document.getElementById('lyrics-btn-shuffle'),
    lyricsBtnPrev: document.getElementById('lyrics-btn-prev'),
    lyricsBtnPlay: document.getElementById('lyrics-btn-play'),
    lyricsPlayIcon: document.getElementById('lyrics-play-icon'),
    lyricsPauseIcon: document.getElementById('lyrics-pause-icon'),
    lyricsBtnNext: document.getElementById('lyrics-btn-next'),
    lyricsBtnRepeat: document.getElementById('lyrics-btn-repeat')
  };

  // Toast Helper
  let toastTimeout;
  function showToast(msg) {
    if (toastTimeout) clearTimeout(toastTimeout);
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    toastTimeout = setTimeout(() => {
      el.toast.classList.add('hidden');
    }, 2800);
  }

  // Format Seconds to M:SS with NaN and Infinity protection
  function formatTime(seconds) {
    if (!seconds || isNaN(seconds) || !Number.isFinite(seconds) || seconds < 0) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }

  // Parse Duration String (e.g. "3:45" or 195) to Seconds
  function parseDurationToSeconds(durStr) {
    if (!durStr) return 210;
    if (typeof durStr === 'number' && Number.isFinite(durStr) && durStr > 0) return Math.floor(durStr);
    const parts = String(durStr).split(':').map(Number);
    if (parts.length === 1 && !isNaN(parts[0]) && parts[0] > 0) return parts[0];
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) return parts[0] * 60 + parts[1];
    if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 210;
  }

  // Resolve Effective Song Duration with Finite Fallback
  function getEffectiveDuration() {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      return audio.duration;
    }
    const curTrack = state.queue[state.currentIndex];
    if (curTrack && curTrack.duration) {
      const parsed = parseDurationToSeconds(curTrack.duration);
      if (parsed > 0) return parsed;
    }
    return 210; // 3:30 sensible fallback
  }

  // ==========================================
  // 1. Native HTML5 Audio Setup (Spotify Style)
  // ==========================================
  const audio = el.nativeAudio;
  audio.preload = "metadata";
  audio.volume = state.volume / 100;

  audio.addEventListener('play', () => {
    state.isPlaying = true;
    audio.playbackRate = 1.0;
    audio.defaultPlaybackRate = 1.0;
    if ('preservesPitch' in audio) audio.preservesPitch = true;
    updatePlayPauseUI(true);
    updateMediaSessionPlaybackState(true);
    updateMediaSessionPosition();
  });

  audio.addEventListener('ratechange', () => {
    if (audio.playbackRate !== 1.0) {
      console.warn(`[PlaybackRate Guard] Enforcing 1.0x playback rate (was ${audio.playbackRate})`);
      audio.playbackRate = 1.0;
      audio.defaultPlaybackRate = 1.0;
      if ('preservesPitch' in audio) audio.preservesPitch = true;
    }
  });

  audio.addEventListener('pause', () => {
    state.isPlaying = false;
    updatePlayPauseUI(false);
    updateMediaSessionPlaybackState(false);
  });

  let lastPositionUpdateTime = 0;
  audio.addEventListener('timeupdate', () => {
    const current = audio.currentTime || 0;
    const total = getEffectiveDuration();
    const fmtCurrent = formatTime(current);
    const durRaw = state.queue[state.currentIndex]?.duration;
    const fallbackFmt = typeof durRaw === 'number' ? formatTime(durRaw) : (durRaw || formatTime(total));
    const fmtTotal = (Number.isFinite(audio.duration) && audio.duration > 0)
      ? formatTime(audio.duration)
      : fallbackFmt;

    el.currentTime.textContent = fmtCurrent;
    el.totalDuration.textContent = fmtTotal;
    if (el.sheetCurrentTime) el.sheetCurrentTime.textContent = fmtCurrent;
    if (el.sheetTotalDuration) el.sheetTotalDuration.textContent = fmtTotal;
    if (el.lyricsCurrentTime) el.lyricsCurrentTime.textContent = fmtCurrent;
    if (el.lyricsTotalDuration) el.lyricsTotalDuration.textContent = fmtTotal;
    if (el.rpCurrentTime) el.rpCurrentTime.textContent = fmtCurrent;
    if (el.rpTotalDuration) el.rpTotalDuration.textContent = fmtTotal;

    if (total > 0) {
      const percent = Math.min(100, Math.max(0, (current / total) * 100));
      el.progressFill.style.width = `${percent}%`;
      if (el.mobileMiniProgressFill) el.mobileMiniProgressFill.style.width = `${percent}%`;
      if (el.sheetProgressFill) el.sheetProgressFill.style.width = `${percent}%`;
      if (el.lyricsProgressFill) el.lyricsProgressFill.style.width = `${percent}%`;
      if (el.rpProgressFill) el.rpProgressFill.style.width = `${percent}%`;
    }

    if (state.isLyricsOpen) {
      syncLyricsWithCurrentTime(current);
    }

    const now = Date.now();
    if (now - lastPositionUpdateTime > 3500) {
      lastPositionUpdateTime = now;
      updateMediaSessionPosition();
    }
  });

  audio.addEventListener('seeked', () => {
    updateMediaSessionPosition();
    if (state.isLyricsOpen) {
      syncLyricsWithCurrentTime(audio.currentTime || 0);
    }
  });

  function onDurationUpdate() {
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      const fmt = formatTime(audio.duration);
      el.totalDuration.textContent = fmt;
      if (el.sheetTotalDuration) el.sheetTotalDuration.textContent = fmt;
      if (el.lyricsTotalDuration) el.lyricsTotalDuration.textContent = fmt;
    } else {
      const cur = state.queue[state.currentIndex];
      if (cur && cur.duration) {
        const fmtCur = typeof cur.duration === 'number' ? formatTime(cur.duration) : cur.duration;
        el.totalDuration.textContent = fmtCur;
        if (el.sheetTotalDuration) el.sheetTotalDuration.textContent = fmtCur;
        if (el.lyricsTotalDuration) el.lyricsTotalDuration.textContent = fmtCur;
      }
    }
  }

  audio.addEventListener('loadedmetadata', onDurationUpdate);
  audio.addEventListener('durationchange', onDurationUpdate);

  audio.addEventListener('waiting', () => {
    console.log('[Audio Event: waiting] buffering...');
    if (el.playingIndicator) el.playingIndicator.classList.remove('hidden');
  });

  audio.addEventListener('canplay', () => {
    console.log('[Audio Event: canplay] audio ready');
    if (el.playingIndicator) el.playingIndicator.classList.add('hidden');
    audio.playbackRate = 1.0;
    audio.defaultPlaybackRate = 1.0;
  });

  audio.addEventListener('stalled', () => {
    console.warn('[Audio Event: stalled] network buffering...');
  });

  audio.addEventListener('playing', () => {
    console.log('[Audio Event: playing]');
    if (el.playingIndicator) el.playingIndicator.classList.add('hidden');
    audio.playbackRate = 1.0;
    audio.defaultPlaybackRate = 1.0;
    state.isPlaying = true;
    updatePlayPauseUI(true);
    updateMediaSessionPlaybackState(true);
    updateMediaSessionPosition();
  });

  audio.addEventListener('ended', () => {
    handleTrackEnded();
  });

  audio.addEventListener('error', (e) => {
    const err = audio.error;
    const code = err ? err.code : 'UNKNOWN';
    const message = err ? err.message : (e?.message || 'Media resource failed');
    console.error(`[Audio Error] code=${code} message="${message}"`, err);

    const curTrack = state.queue[state.currentIndex];
    if (!curTrack) return;
    const trackId = curTrack.id || curTrack.videoId;

    if (!curTrack._retryAttempted) {
      curTrack._retryAttempted = true;
      console.warn(`[Audio Error] Retrying "${curTrack.title}" with search title hint...`);
      const hint = encodeURIComponent(`${curTrack.title} ${curTrack.artist || ''}`.trim());
      const durSec = getTrackDurationSeconds(curTrack);
      const durParam = durSec ? `&dur=${durSec}` : '';
      const artistParam = curTrack.artist ? `&artist=${encodeURIComponent(curTrack.artist)}` : '';
      audio.src = `/api/stream/${trackId}?title=${hint}${durParam}${artistParam}`;
      audio.playbackRate = 1.0;
      audio.defaultPlaybackRate = 1.0;
      audio.load();
      audio.play().catch(playErr => console.warn('Retry play caught:', playErr));
      return;
    }

    showToast(`⚠️ Could not stream "${curTrack.title}". Skipping to next...`, 3000);
    setTimeout(() => {
      playNext(true);
    }, 1500);
  });

  // ==========================================
  // 2. MediaSession API (Lock-Screen Controls!)
  // ==========================================
  function initMediaSession() {
    if (!('mediaSession' in navigator)) return;

    // Register all action handlers safely once at application initialization
    const handlers = [
      ['play', () => {
        audio.play().catch(() => {});
      }],
      ['pause', () => {
        audio.pause();
      }],
      ['previoustrack', () => {
        playPrev();
      }],
      ['nexttrack', () => {
        playNext();
      }],
      ['seekto', (details) => {
        if (details && details.seekTime !== undefined && Number.isFinite(details.seekTime)) {
          try {
            audio.currentTime = details.seekTime;
            updateMediaSessionPosition();
          } catch (_) {}
        }
      }],
      ['seekforward', (details) => {
        const offset = details?.seekOffset || 10;
        try {
          audio.currentTime = Math.min(audio.duration || 9999, (audio.currentTime || 0) + offset);
          updateMediaSessionPosition();
        } catch (_) {}
      }],
      ['seekbackward', (details) => {
        const offset = details?.seekOffset || 10;
        try {
          audio.currentTime = Math.max(0, (audio.currentTime || 0) - offset);
          updateMediaSessionPosition();
        } catch (_) {}
      }],
      ['stop', () => {
        audio.pause();
        audio.currentTime = 0;
      }]
    ];

    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (err) {
        // Some older browser engines throw for seekto or stop
        console.warn(`[MediaSession] Action '${action}' not supported:`, err);
      }
    }
  }

  function setupMediaSession(track) {
    if (!('mediaSession' in navigator) || !track) return;

    const origin = window.location.origin;
    const fallbackArtwork = `${origin}/static/icons/icon-512.png`;

    let thumb = track.thumbnail;
    if (!thumb || typeof thumb !== 'string' || !thumb.startsWith('http')) {
      thumb = track.id ? `https://i.ytimg.com/vi/${track.id}/hqdefault.jpg` : fallbackArtwork;
    }

    const artworkList = [
      { src: `${origin}/static/icons/icon-96.png`, sizes: '96x96', type: 'image/png' },
      { src: `${origin}/static/icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
      { src: `${origin}/static/icons/icon-512.png`, sizes: '512x512', type: 'image/png' }
    ];

    if (thumb && thumb.startsWith('http')) {
      artworkList.unshift(
        { src: thumb, sizes: '512x512', type: 'image/jpeg' },
        { src: thumb, sizes: '256x256', type: 'image/jpeg' }
      );
    }

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Swarify Music',
        artist: track.artist || 'Swarify',
        album: track.album || 'Swarify • 100% Ad-Free',
        artwork: artworkList
      });
    } catch (e) {
      console.warn('[MediaSession] Metadata creation failed:', e);
    }

    updateMediaSessionPlaybackState(state.isPlaying);
    updateMediaSessionPosition();
  }

  function updateMediaSessionPlaybackState(isPlaying) {
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      } catch (_) {}
    }
  }

  function updateMediaSessionPosition() {
    if ('mediaSession' in navigator && 'setPositionState' in navigator.mediaSession) {
      if (Number.isFinite(audio.duration) && audio.duration > 0 && Number.isFinite(audio.currentTime)) {
        try {
          navigator.mediaSession.setPositionState({
            duration: Math.max(0, audio.duration),
            playbackRate: audio.playbackRate || 1,
            position: Math.min(Math.max(0, audio.currentTime), audio.duration)
          });
        } catch (e) {
          // Silently ignore browser-level position state rejections
        }
      }
    }
  }


  // Battery & Background Optimization (Pause UI intervals & animations when document.hidden)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // Pause visualizer animation to conserve mobile battery
      if (el.audioVisualizer) {
        el.audioVisualizer.classList.add('paused');
      }
      if (typeof ytProgressInterval !== 'undefined' && ytProgressInterval) {
        if (typeof stopYtProgressTracking === 'function') stopYtProgressTracking();
      }
    } else {
      // Resume visualizer if actively playing
      if (state.isPlaying && el.audioVisualizer) {
        el.audioVisualizer.classList.remove('paused');
      }
      updateMediaSessionPosition();
    }
  });

  // Offline & Online Network Detection
  function updateOnlineStatus() {
    const banner = document.getElementById('offline-banner');
    if (!banner) return;
    if (navigator.onLine) {
      banner.classList.add('hidden');
    } else {
      banner.classList.remove('hidden');
      showToast('You are currently offline. Library is still playable.');
    }
  }
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  setTimeout(updateOnlineStatus, 300);

  // PWA Service Worker Registration
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .then((reg) => {
          console.log('[Swarify PWA] Service Worker registered:', reg.scope);
        })
        .catch((err) => {
          console.warn('[Swarify PWA] Service Worker registration failed:', err);
        });
    });
  }



  function getTrackDurationSeconds(track) {
    if (!track || !track.duration) return null;
    if (typeof track.duration === 'number' && track.duration > 0) {
      return Math.round(track.duration);
    }
    if (typeof track.duration === 'string' && track.duration.includes(':')) {
      const parts = track.duration.split(':').map(Number);
      if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) return parts[0] * 60 + parts[1];
      if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    return null;
  }

  function isChannelOrLabel(name) {
    if (!name) return false;
    const s = name.toLowerCase().trim();
    return /^(t-series|sony music|zee music|aditya music|lahari|saregama|tips|speed records|dan music|7clouds|vevo|times music|geetha arts|mythri|dharma|yrf|yash raj)/i.test(s)
      || /\b(music|records|company|channel|media|entertainment|production|studio|official|audios)\b/i.test(s);
  }

  function getCleanTrackHintAndArtist(track) {
    const rawTitle = (track.title || '').trim();
    let rawArtist = (track.artist || '').trim();
    // Strip YouTube Music 'and 3 more' / 'and 2 more' artist noise
    rawArtist = rawArtist.replace(/\s+and\s+\d+\s+more\b/gi, '').trim();

    // Clean bracketed marketing noise like (Official Video), [4K], etc.
    let cleanTitle = rawTitle.replace(/[\(\[\{].*?[\)\]\}]/g, '').trim();
    // Strip @ from handles: @SaiAbhyankkar -> SaiAbhyankkar
    cleanTitle = cleanTitle.replace(/@([a-zA-Z0-9_]+)/g, '$1');
    cleanTitle = cleanTitle.replace(/\s+and\s+\d+\s+more\b/gi, '');
    cleanTitle = cleanTitle.replace(/\s+/g, ' ').trim();
    const isLabel = isChannelOrLabel(rawArtist);
    const cleanArtist = isLabel ? '' : rawArtist;
    const cleanHint = cleanArtist ? `${cleanTitle} ${cleanArtist}`.trim() : (cleanTitle || rawTitle);
    return {
      hint: encodeURIComponent(cleanHint),
      artistParam: cleanArtist ? `&artist=${encodeURIComponent(cleanArtist)}` : ''
    };
  }

  function preloadNextTrackSpeculative() {
    if (state.queue.length <= 1) return;
    const nextIdx = (state.currentIndex + 1) % state.queue.length;
    const nextTrack = state.queue[nextIdx];
    if (nextTrack) {
      const nextId = nextTrack.id || nextTrack.videoId;
      if (nextId) {
        const { hint, artistParam } = getCleanTrackHintAndArtist(nextTrack);
        const durSec = getTrackDurationSeconds(nextTrack);
        const durParam = durSec ? `&dur=${durSec}` : '';
        fetch(`/api/audio-info/${nextId}?title=${hint}${durParam}${artistParam}`).catch(() => {});
      }
    }
  }

  // ==========================================
  // 4. Playback Controllers
  // ==========================================
  function loadAndPlayTrack(track, addToQueue = true) {
    if (!track) return;
    track = normalizeTrackMetadata(track);
    track.id = track.id || track.videoId;
    track.videoId = track.videoId || track.id;
    if (!track.id) return;

    if (addToQueue) {
      const existingIdx = state.queue.findIndex(t => (t.id || t.videoId) === track.id);
      if (existingIdx !== -1) {
        state.currentIndex = existingIdx;
      } else {
        state.queue.push(track);
        state.currentIndex = state.queue.length - 1;
      }
    }

    updateCurrentTrackUI(track);
    updateQueueUI();
    setupMediaSession(track);
    savePlaybackPersistence(track);

    if (activeOnPlayingListener) {
      audio.removeEventListener('playing', activeOnPlayingListener);
      activeOnPlayingListener = null;
    }

    const currentTrackId = track.id;
    activeOnPlayingListener = () => {
      audio.removeEventListener('playing', activeOnPlayingListener);
      activeOnPlayingListener = null;
      if (state.queue[state.currentIndex]?.id !== currentTrackId) return;
      if (el.playingIndicator) el.playingIndicator.classList.add('hidden');
      showToast(`Now Playing: ${track.title} 🎵`);
      preloadNextTrackSpeculative();
    };
    audio.addEventListener('playing', activeOnPlayingListener);

    try {
      const { hint, artistParam } = getCleanTrackHintAndArtist(track);
      const durSec = getTrackDurationSeconds(track);
      const durParam = durSec ? `&dur=${durSec}` : '';
      const streamUrl = `/api/stream/${track.id}?title=${hint}${durParam}${artistParam}`;
      audio.preload = "auto";
      audio.src = streamUrl;
      audio.playbackRate = 1.0;
      audio.defaultPlaybackRate = 1.0;
      if ('preservesPitch' in audio) audio.preservesPitch = true;
      audio.load();
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          if (err.name === 'NotAllowedError') {
            console.warn('[Autoplay Restriction] User interaction required to start audio.');
            updatePlayPauseUI(false);
            showToast('Tap play to start listening ▶');
          } else if (err.name === 'AbortError') {
            // Rapid track skip: user skipped before previous track finished loading (normal)
          } else {
            console.warn('Audio play error:', err);
          }
        });
      }
    } catch (err) {
      console.warn('Direct stream failed:', err);
    }
  }

  function togglePlayPause() {
    if (state.currentIndex === -1) {
      if (state.queue.length > 0) {
        playTrackAtIndex(0);
      } else if (state.allTelugu.length > 0) {
        setQueueAndPlay(state.allTelugu, 0);
      }
      return;
    }

    if (!audio.src || audio.src === '' || audio.src === window.location.href) {
      if (state.queue[state.currentIndex]) {
        playTrackAtIndex(state.currentIndex);
        return;
      }
    }

    if (audio.paused) {
      audio.play().catch(e => console.warn('Play interrupted:', e));
    } else {
      audio.pause();
    }
  }

  function playNext(auto = false) {
    if (state.queue.length === 0) return;
    
    if (state.isShuffle) {
      const nextIdx = Math.floor(Math.random() * state.queue.length);
      playTrackAtIndex(nextIdx);
      return;
    }

    if (state.currentIndex + 1 < state.queue.length) {
      playTrackAtIndex(state.currentIndex + 1);
    } else if (state.repeatMode === 'all' || !auto) {
      // Loop back to track 0 on manual skip or repeat all so lock screen controls always work
      playTrackAtIndex(0);
    } else {
      state.isPlaying = false;
      updatePlayPauseUI(false);
      updateMediaSessionPlaybackState(false);
    }
  }

  function playPrev() {
    if (state.queue.length === 0) return;
    try {
      if ((audio.currentTime || 0) > 4) {
        audio.currentTime = 0;
        updateMediaSessionPosition();
        return;
      }
    } catch (_) {}
    if (state.currentIndex > 0) {
      playTrackAtIndex(state.currentIndex - 1);
    } else {
      playTrackAtIndex(state.queue.length - 1);
    }
  }

  
  function recordRecentlyPlayed(track) {
    if (!track || !track.id) return;
    const norm = normalizeTrackMetadata(track);
    state.recentlyPlayed = (state.recentlyPlayed || []).filter(t => t.id !== norm.id);
    state.recentlyPlayed.unshift(norm);
    if (state.recentlyPlayed.length > 50) state.recentlyPlayed = state.recentlyPlayed.slice(0, 50);
    localStorage.setItem('swarify_recently_played', JSON.stringify(state.recentlyPlayed));
    if (el.recentCount) el.recentCount.textContent = state.recentlyPlayed.length;
  }

  function playTrackAtIndex(index) {
    if (index < 0 || index >= state.queue.length) return;
    state.currentIndex = index;
    const currentTrack = state.queue[index];
    recordRecentlyPlayed(currentTrack);
    loadAndPlayTrack(currentTrack, false);
  }

  function setQueueAndPlay(tracks, startIndex = 0) {
    if (!tracks || tracks.length === 0) return;
    const normTracks = tracks.map(normalizeTrackMetadata);
    state.queue = [...normTracks];
    state.originalQueue = [...normTracks];
    playTrackAtIndex(startIndex);
  }

  function handleTrackEnded() {
    if (state.repeatMode === 'one') {
      try { audio.currentTime = 0; } catch (_) {}
      audio.play().catch(e => console.warn('Repeat play caught:', e));
    } else {
      playNext(true);
    }
  }

  // ==========================================
  // 5. UI Updates & Controls
  // ==========================================
  function updatePlayPauseUI(isPlaying) {
    if (isPlaying) {
      el.playIcon.classList.add('hidden');
      el.pauseIcon.classList.remove('hidden');
      if (el.sheetPlayIcon) el.sheetPlayIcon.classList.add('hidden');
      if (el.sheetPauseIcon) el.sheetPauseIcon.classList.remove('hidden');
      if (el.lyricsPlayIcon) el.lyricsPlayIcon.classList.add('hidden');
      if (el.lyricsPauseIcon) el.lyricsPauseIcon.classList.remove('hidden');
      if (el.rpPlayIcon) el.rpPlayIcon.classList.add('hidden');
      if (el.rpPauseIcon) el.rpPauseIcon.classList.remove('hidden');
      el.playingIndicator.classList.remove('hidden');
      el.audioVisualizer.classList.add('active');
      if (el.brandLogoIcon) el.brandLogoIcon.classList.add('is-playing');
    } else {
      el.playIcon.classList.remove('hidden');
      el.pauseIcon.classList.add('hidden');
      if (el.sheetPlayIcon) el.sheetPlayIcon.classList.remove('hidden');
      if (el.sheetPauseIcon) el.sheetPauseIcon.classList.add('hidden');
      if (el.lyricsPlayIcon) el.lyricsPlayIcon.classList.remove('hidden');
      if (el.lyricsPauseIcon) el.lyricsPauseIcon.classList.add('hidden');
      if (el.rpPlayIcon) el.rpPlayIcon.classList.remove('hidden');
      if (el.rpPauseIcon) el.rpPauseIcon.classList.add('hidden');
      el.playingIndicator.classList.add('hidden');
      el.audioVisualizer.classList.remove('active');
      if (el.brandLogoIcon) el.brandLogoIcon.classList.remove('is-playing');
    }
    document.querySelectorAll('.card-playing-eq').forEach(eq => {
      eq.classList.toggle('paused', !isPlaying);
    });
    const lyricsArt = document.querySelector('.lyrics-art-wrapper');
    if (lyricsArt) lyricsArt.classList.toggle('paused', !isPlaying);

    if (isPlaying && state.isLyricsOpen && typeof startLyricsRaf === 'function') {
      startLyricsRaf();
    }
  }

  const artworkColorCache = new Map();

  function updateGreetingHeader() {
    if (!el.homeGreeting) return;
    const hour = new Date().getHours();
    const period = hour < 12 ? 'morning' : (hour < 17 ? 'afternoon' : 'evening');
    const userName = localStorage.getItem('swarify_username') || (el.rpUsername ? el.rpUsername.textContent.trim() : '') || 'Nani';
    el.homeGreeting.textContent = `Good ${period}, ${userName}`;
  }

  function fallbackColorFromTrack() {
    return '#1f1f1f';
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        case b: h = (r - g) / d + 4; break;
      }
      h *= 60;
    }
    return [h, s, l];
  }

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [
      Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
      Math.round(hue2rgb(p, q, h) * 255),
      Math.round(hue2rgb(p, q, h - 1 / 3) * 255)
    ];
  }

  function toSubtleWashColor(r, g, b) {
    const [h, s, l] = rgbToHsl(r, g, b);
    // Reject pink, purple, magenta, or red hues and fall back to neutral dark gray #1f1f1f
    if ((h <= 25 || h >= 260) && s > 0.12) {
      return '#1f1f1f';
    }
    const cappedS = Math.min(s, 0.25);
    const [nr, ng, nb] = hslToRgb(h, cappedS, Math.min(Math.max(l, 0.16), 0.36));
    return `rgba(${nr}, ${ng}, ${nb}, 0.15)`;
  }

  function applyWashColor(rgbColor) {
    if (!el.mainGradientWash || !rgbColor) return;
    el.mainGradientWash.style.setProperty('--wash-color', rgbColor);
  }

  function updateArtworkGradientWash(thumbUrl, track = null) {
    if (!el.mainGradientWash) return;
    if (!thumbUrl) {
      applyWashColor(fallbackColorFromTrack(track, ''));
      return;
    }
    if (artworkColorCache.has(thumbUrl)) {
      applyWashColor(artworkColorCache.get(thumbUrl));
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const size = 16;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('no-2d-ctx');
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
          if (a < 128) continue;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          if (maxC < 28 || minC > 235) continue;
          const satWeight = 1 + ((maxC - minC) / 255) * 2.5;
          rSum += r * satWeight;
          gSum += g * satWeight;
          bSum += b * satWeight;
          wSum += satWeight;
        }

        const color = wSum > 0
          ? toSubtleWashColor(Math.round(rSum / wSum), Math.round(gSum / wSum), Math.round(bSum / wSum))
          : '#1f1f1f';
        artworkColorCache.set(thumbUrl, color);
        applyWashColor(color);
      } catch (e) {
        const fb = fallbackColorFromTrack();
        artworkColorCache.set(thumbUrl, fb);
        applyWashColor(fb);
      }
    };
    img.onerror = () => {
      const fb = fallbackColorFromTrack();
      artworkColorCache.set(thumbUrl, fb);
      applyWashColor(fb);
    };
    img.src = thumbUrl;
  }

  function updateCurrentTrackUI(track) {
    const title = track.title || 'Unknown Title';
    const artist = track.artist || 'Swarify';
    const thumbUrl = track.thumbnail || `https://i.ytimg.com/vi/${track.id}/hqdefault.jpg`;
    updateArtworkGradientWash(thumbUrl, track);
    const rawDur = track.duration || '3:30';
    const dur = typeof rawDur === 'number' ? formatTime(rawDur) : rawDur;

    el.playerTitle.textContent = title;
    el.playerArtist.textContent = artist;
    el.playerThumb.src = thumbUrl;
    el.totalDuration.textContent = dur;

    // Mobile Sheet sync
    if (el.sheetTitle) el.sheetTitle.textContent = title;
    if (el.sheetArtist) el.sheetArtist.textContent = artist;
    if (el.sheetThumb) el.sheetThumb.src = thumbUrl;
    if (el.sheetTotalDuration) el.sheetTotalDuration.textContent = dur;
    if (el.sheetAlbumName) el.sheetAlbumName.textContent = track.album || (track.language ? `${track.language.toUpperCase()} Hits` : 'Swarify Chartbusters');

    // Right Floating Now-Playing Card sync
    if (el.rpTitle) el.rpTitle.textContent = title;
    if (el.rpArtist) el.rpArtist.textContent = artist;
    if (el.rpThumb) el.rpThumb.src = thumbUrl;
    if (el.rpBgBlur) el.rpBgBlur.src = thumbUrl;
    if (el.rpTotalDuration) el.rpTotalDuration.textContent = dur;

    // Full Screen Lyrics Header & Stage sync
    if (el.lyricsHeaderTitle) el.lyricsHeaderTitle.textContent = title;
    if (el.lyricsHeaderArtist) el.lyricsHeaderArtist.textContent = artist;
    if (el.lyricsHeaderThumb) el.lyricsHeaderThumb.src = thumbUrl;
    if (el.lyricsLargeThumb) el.lyricsLargeThumb.src = thumbUrl;
    if (el.lyricsStageTitle) el.lyricsStageTitle.textContent = title;
    if (el.lyricsStageArtist) el.lyricsStageArtist.textContent = artist;
    if (el.lyricsStageAlbum) el.lyricsStageAlbum.textContent = track.album || (track.language ? `${track.language.toUpperCase()} Hits` : 'Swarify Master Audio');
    if (el.lyricsAmbientBackdrop) {
      el.lyricsAmbientBackdrop.style.backgroundImage = `url('${thumbUrl}')`;
    }

    const isTelugu = isTeluguTrack(track);
    const lyricsBtnTitle = isTelugu ? 'Lyrics are turned off for Telugu songs' : 'Show Synchronized Lyrics';
    if (el.btnPlayerBarLyrics) el.btnPlayerBarLyrics.title = lyricsBtnTitle;
    if (el.sheetBtnLyrics) el.sheetBtnLyrics.title = lyricsBtnTitle;
    if (el.btnToggleLyrics) el.btnToggleLyrics.title = lyricsBtnTitle;

    if (state.isLyricsOpen) {
      fetchAndRenderLyrics(track);
    }

    const isLiked = state.likedSongs.some(t => t.id === track.id);
    if (isLiked) {
      el.playerLikeBtn.classList.add('active');
      el.playerLikeBtn.querySelector('svg').style.fill = '#ef4444';
      el.playerLikeBtn.querySelector('svg').style.stroke = '#ef4444';
      if (el.sheetLikeBtn) {
        el.sheetLikeBtn.classList.add('active');
        el.sheetLikeBtn.querySelector('svg').style.fill = '#ef4444';
        el.sheetLikeBtn.querySelector('svg').style.stroke = '#ef4444';
      }
      if (el.rpLikeBtn) el.rpLikeBtn.classList.add('active');
    } else {
      el.playerLikeBtn.classList.remove('active');
      el.playerLikeBtn.querySelector('svg').style.fill = 'none';
      el.playerLikeBtn.querySelector('svg').style.stroke = 'currentColor';
      if (el.sheetLikeBtn) {
        el.sheetLikeBtn.classList.remove('active');
        el.sheetLikeBtn.querySelector('svg').style.fill = 'none';
        el.sheetLikeBtn.querySelector('svg').style.stroke = 'currentColor';
      }
      if (el.rpLikeBtn) el.rpLikeBtn.classList.remove('active');
    }

    // Synchronize all visible song cards and Top 50 rows with active track
    document.querySelectorAll('.song-card').forEach(c => {
      const match = c.dataset.trackId === track.id;
      c.classList.toggle('is-playing', match);
      const eq = c.querySelector('.card-playing-eq');
      if (eq) eq.classList.toggle('hidden', !match);
    });
    document.querySelectorAll('.top50-row').forEach(row => {
      row.classList.toggle('is-current', row.dataset.trackId === track.id);
    });
    document.querySelectorAll('.quick-pick-pill').forEach(pill => {
      pill.classList.toggle('is-playing', pill.dataset.trackId === track.id);
    });
  }

  // Universal Seeker Scrubber (Click & Clean Release Seek)
  function setupScrubber(wrapper, fillElements) {
    if (!wrapper) return;
    let isDragging = false;
    let pendingFraction = 0;

    function getFraction(e) {
      const clientX = (e.touches && e.touches.length > 0)
        ? e.touches[0].clientX
        : (e.changedTouches && e.changedTouches.length > 0 ? e.changedTouches[0].clientX : e.clientX);
      const rect = wrapper.getBoundingClientRect();
      if (!rect.width) return 0;
      const clickX = clientX - rect.left;
      return Math.max(0, Math.min(1, clickX / rect.width));
    }

    function applyVisualProgress(fraction) {
      fillElements.forEach(f => {
        if (f) f.style.width = `${fraction * 100}%`;
      });
      const total = getEffectiveDuration();
      if (total > 0 && Number.isFinite(total)) {
        const previewSec = fraction * total;
        el.currentTime.textContent = formatTime(previewSec);
        if (el.sheetCurrentTime) el.sheetCurrentTime.textContent = formatTime(previewSec);
        if (el.rpCurrentTime) el.rpCurrentTime.textContent = formatTime(previewSec);
      }
    }

    function commitSeek(fraction) {
      const total = getEffectiveDuration();
      if (total > 0 && Number.isFinite(total)) {
        try {
          audio.currentTime = fraction * total;
          updateMediaSessionPosition();
        } catch (_) {}
      }
      applyVisualProgress(fraction);
    }

    // Direct Click: instant commit
    wrapper.addEventListener('click', (e) => {
      const fraction = getFraction(e);
      commitSeek(fraction);
    });

    // Touch Drag: update visual ONLY while moving; commit audio.currentTime ONCE on release!
    wrapper.addEventListener('touchstart', (e) => {
      isDragging = true;
      pendingFraction = getFraction(e);
      applyVisualProgress(pendingFraction);
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
      if (!isDragging) return;
      pendingFraction = getFraction(e);
      applyVisualProgress(pendingFraction);
    }, { passive: true });

    const endDrag = (e) => {
      if (!isDragging) return;
      isDragging = false;
      if (e) pendingFraction = getFraction(e);
      commitSeek(pendingFraction);
    };

    window.addEventListener('touchend', endDrag);
    window.addEventListener('touchcancel', () => {
      isDragging = false;
    });

    // Desktop Hover Timestamp Preview Tooltip (Micro-interaction)
    if (wrapper === el.progressWrapper && el.scrubberTooltip) {
      wrapper.addEventListener('mousemove', (e) => {
        const rect = wrapper.getBoundingClientRect();
        if (!rect.width) return;
        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const total = getEffectiveDuration();
        if (total > 0 && Number.isFinite(total)) {
          el.scrubberTooltip.textContent = formatTime(frac * total);
          el.scrubberTooltip.style.left = `${frac * 100}%`;
          el.scrubberTooltip.classList.remove('hidden');
        }
      });
      wrapper.addEventListener('mouseleave', () => {
        el.scrubberTooltip.classList.add('hidden');
      });
    }
  }

  setupScrubber(el.progressWrapper, [el.progressFill, el.mobileMiniProgressFill, el.rpProgressFill]);
  if (el.rpProgressWrapper) {
    setupScrubber(el.rpProgressWrapper, [el.rpProgressFill, el.progressFill, el.mobileMiniProgressFill, el.sheetProgressFill, el.lyricsProgressFill]);
  }
  if (el.sheetProgressWrapper) {
    setupScrubber(el.sheetProgressWrapper, [el.sheetProgressFill, el.progressFill, el.mobileMiniProgressFill, el.rpProgressFill]);
  }
  if (el.lyricsProgressWrapper) {
    setupScrubber(el.lyricsProgressWrapper, [el.lyricsProgressFill, el.progressFill, el.mobileMiniProgressFill, el.sheetProgressFill, el.rpProgressFill]);
  }

  // Volume Slider
  el.volumeSlider.addEventListener('input', function(e) {
    const val = parseInt(e.target.value, 10);
    state.volume = val;
    state.isMuted = val === 0;
    audio.volume = val / 100;
    updateVolumeUI();
    try {
      localStorage.setItem('swarify_volume', val.toString());
    } catch (_) {}
  });

  el.btnMute.addEventListener('click', function() {
    state.isMuted = !state.isMuted;
    if (state.isMuted) {
      audio.muted = true;
    } else {
      audio.muted = false;
      audio.volume = (state.volume || 50) / 100;
    }
    updateVolumeUI();
  });

  function updateVolumeUI() {
    const isMuted = state.isMuted || state.volume === 0;
    if (isMuted) {
      el.volHighIcon.classList.add('hidden');
      el.volMuteIcon.classList.remove('hidden');
      if (el.volumeSlider) {
        el.volumeSlider.style.background = 'linear-gradient(to right, #727272 0%, rgba(255, 255, 255, 0.2) 0%)';
      }
    } else {
      el.volHighIcon.classList.remove('hidden');
      el.volMuteIcon.classList.add('hidden');
      if (el.volumeSlider) {
        el.volumeSlider.style.background = `linear-gradient(to right, var(--primary) ${state.volume}%, rgba(255, 255, 255, 0.2) ${state.volume}%)`;
      }
    }
  }

  // Shuffle & Repeat
  el.btnShuffle.addEventListener('click', function() {
    state.isShuffle = !state.isShuffle;
    el.btnShuffle.classList.toggle('active', state.isShuffle);
    if (el.sheetBtnShuffle) el.sheetBtnShuffle.classList.toggle('active', state.isShuffle);
    if (el.lyricsBtnShuffle) el.lyricsBtnShuffle.classList.toggle('active', state.isShuffle);
    if (el.rpBtnShuffle) el.rpBtnShuffle.classList.toggle('active', state.isShuffle);
    showToast(state.isShuffle ? 'Shuffle turned ON' : 'Shuffle turned OFF');
  });

  el.btnRepeat.addEventListener('click', function() {
    if (state.repeatMode === 'off') {
      state.repeatMode = 'all';
      el.btnRepeat.classList.add('active');
      el.repeatIndicator.classList.add('hidden');
      if (el.sheetBtnRepeat) el.sheetBtnRepeat.classList.add('active');
      if (el.lyricsBtnRepeat) el.lyricsBtnRepeat.classList.add('active');
      if (el.rpBtnRepeat) el.rpBtnRepeat.classList.add('active');
      if (el.rpRepeatIndicator) el.rpRepeatIndicator.classList.add('hidden');
      showToast('Repeat ALL tracks');
    } else if (state.repeatMode === 'all') {
      state.repeatMode = 'one';
      el.btnRepeat.classList.add('active');
      el.repeatIndicator.classList.remove('hidden');
      if (el.sheetBtnRepeat) el.sheetBtnRepeat.classList.add('active');
      if (el.lyricsBtnRepeat) el.lyricsBtnRepeat.classList.add('active');
      if (el.rpBtnRepeat) el.rpBtnRepeat.classList.add('active');
      if (el.rpRepeatIndicator) el.rpRepeatIndicator.classList.remove('hidden');
      showToast('Repeat ONE track');
    } else {
      state.repeatMode = 'off';
      el.btnRepeat.classList.remove('active');
      el.repeatIndicator.classList.add('hidden');
      if (el.sheetBtnRepeat) el.sheetBtnRepeat.classList.remove('active');
      if (el.lyricsBtnRepeat) el.lyricsBtnRepeat.classList.remove('active');
      if (el.rpBtnRepeat) el.rpBtnRepeat.classList.remove('active');
      if (el.rpRepeatIndicator) el.rpRepeatIndicator.classList.add('hidden');
      showToast('Repeat OFF');
    }
  });


  // Mobile Sheet Expand & Collapse with Touch Gesture Swipe-Down to Dismiss
  function openMobilePlayerSheet() {
    if (window.innerWidth <= 768 && el.mobileNowPlayingSheet) {
      el.mobileNowPlayingSheet.style.transform = '';
      el.mobileNowPlayingSheet.classList.remove('hidden');
    }
  }

  function closeMobilePlayerSheet() {
    if (el.mobileNowPlayingSheet) {
      el.mobileNowPlayingSheet.style.transform = '';
      el.mobileNowPlayingSheet.classList.add('hidden');
    }
  }

  // Touch Gestures: Swipe-Down to Dismiss Mobile Sheet
  if (el.mobileNowPlayingSheet) {
    let touchStartY = 0;
    let touchCurrentY = 0;
    let isDraggingSheet = false;

    el.mobileNowPlayingSheet.addEventListener('touchstart', (e) => {
      // Only drag if scrolled at top of the sheet or touching the drag handle/header
      if (el.mobileNowPlayingSheet.scrollTop <= 0 || e.target.closest('#sheet-drag-pill') || e.target.closest('.sheet-header')) {
        touchStartY = e.touches[0].clientY;
        touchCurrentY = touchStartY;
        isDraggingSheet = true;
        el.mobileNowPlayingSheet.style.transition = 'none';
      }
    }, { passive: true });

    el.mobileNowPlayingSheet.addEventListener('touchmove', (e) => {
      if (!isDraggingSheet) return;
      touchCurrentY = e.touches[0].clientY;
      const deltaY = touchCurrentY - touchStartY;
      if (deltaY > 0) {
        // Dragging downward
        el.mobileNowPlayingSheet.style.transform = `translateY(${deltaY}px)`;
      }
    }, { passive: true });

    el.mobileNowPlayingSheet.addEventListener('touchend', () => {
      if (!isDraggingSheet) return;
      isDraggingSheet = false;
      el.mobileNowPlayingSheet.style.transition = 'transform 0.32s cubic-bezier(0.32, 0.72, 0, 1)';
      const deltaY = touchCurrentY - touchStartY;
      if (deltaY > 80) {
        // Swipe threshold reached: dismiss sheet
        closeMobilePlayerSheet();
      } else {
        // Snap back to open position
        el.mobileNowPlayingSheet.style.transform = 'translateY(0)';
      }
    }, { passive: true });
  }

  // Expand full player on mobile mini-player tap
  const playerBarEl = document.getElementById('player-bar');
  if (playerBarEl) {
    playerBarEl.addEventListener('click', (e) => {
      if (window.innerWidth > 768) return;
      if (e.target.closest('button') || e.target.closest('input') || e.target.closest('.btn-icon') || e.target.closest('.btn-ctrl')) return;
      openMobilePlayerSheet();
    });
  }

  // Swipe Left / Right on Full Player Album Art to Skip Next / Previous
  const sheetArtworkBox = document.querySelector('.sheet-artwork-container');
  if (sheetArtworkBox) {
    let artStartX = 0;
    let artStartY = 0;
    sheetArtworkBox.addEventListener('touchstart', (e) => {
      artStartX = e.touches[0].clientX;
      artStartY = e.touches[0].clientY;
    }, { passive: true });

    sheetArtworkBox.addEventListener('touchend', (e) => {
      const deltaX = e.changedTouches[0].clientX - artStartX;
      const deltaY = e.changedTouches[0].clientY - artStartY;
      if (Math.abs(deltaX) > 40 && Math.abs(deltaX) > Math.abs(deltaY) * 1.4) {
        if (deltaX < 0) {
          playNext();
          showToast('Next Track ⏭');
        } else {
          playPrev();
          showToast('Previous Track ⏮');
        }
      }
    }, { passive: true });
  }

  if (el.btnCollapseMobilePlayer) {
    el.btnCollapseMobilePlayer.addEventListener('click', closeMobilePlayerSheet);
  }

  // Mobile Sheet Controls
  if (el.sheetBtnPlay) el.sheetBtnPlay.addEventListener('click', togglePlayPause);
  if (el.sheetBtnNext) el.sheetBtnNext.addEventListener('click', () => playNext());
  if (el.sheetBtnPrev) el.sheetBtnPrev.addEventListener('click', playPrev);

  if (el.sheetBtnShuffle) {
    el.sheetBtnShuffle.addEventListener('click', function() {
      state.isShuffle = !state.isShuffle;
      el.btnShuffle.classList.toggle('active', state.isShuffle);
      el.sheetBtnShuffle.classList.toggle('active', state.isShuffle);
      showToast(state.isShuffle ? 'Shuffle ON' : 'Shuffle OFF');
    });
  }

  if (el.sheetBtnRepeat) {
    el.sheetBtnRepeat.addEventListener('click', function() {
      el.btnRepeat.click();
      el.sheetBtnRepeat.classList.toggle('active', state.repeatMode !== 'off');
    });
  }

  if (el.sheetLikeBtn) {
    el.sheetLikeBtn.addEventListener('click', function() {
      if (state.currentIndex === -1 || !state.queue[state.currentIndex]) return;
      toggleLikeTrack(state.queue[state.currentIndex]);
    });
  }

  if (el.sheetBtnAddPlaylist) {
    el.sheetBtnAddPlaylist.addEventListener('click', function() {
      if (state.currentIndex === -1 || !state.queue[state.currentIndex]) return;
      openAddToPlaylistModal(state.queue[state.currentIndex]);
    });
  }



  if (el.sheetBtnQueue) {
    el.sheetBtnQueue.addEventListener('click', function() {
      closeMobilePlayerSheet();
      el.btnToggleQueue.click();
    });
  }

  const TELUGU_TRACK_IDS = [
    'g44vxmcfh4', '_0ak7rwplmu', 'ybbg6v6zerc', '2mdcvzruyzq', '-gydnfptgus',
    'vqtx4eswify', 'amgn686qci0', 'edvydlhcviy', 'lh6c2btm8p0', '4_eegjhsbmo',
    'lpezoe8zihi', 'dokqeqgnjwy', 'gvyuuxdrdr4', 'a-yrni_zzqy', 'n26h9rkchy4',
    'wnhvcmmdnrw', 'fla_f979gfu'
  ];

  const TELUGU_KEYWORDS = [
    'telugu', 'mella mellaga', 'mellaga mellaga', 'mellaga karagani', 'mellaga',
    'hey idi nenena', 'hey idhi nenena', 'vellipomaake', 'vellipomaakey',
    'chi la sow', 'varsham', 'solo brathuke so better', 'samajavaragamana',
    'butta bomma', 'ramuloo ramulaa', 'saranga dariya', 'oo antava', 'srivalli',
    'naatu naatu', 'dheevara', 'pilla raa'
  ];

  function isTeluguTrack(track) {
    if (!track) return false;
    const lang = (track.language || '').toLowerCase().trim();
    if (lang === 'telugu') return true;

    const title = (track.title || '').toLowerCase();
    const artist = (track.artist || '').toLowerCase();
    const album = (track.album || '').toLowerCase();
    const trackId = (track.id || track.videoId || '').toLowerCase();

    if (TELUGU_TRACK_IDS.includes(trackId)) return true;
    if (title.includes('telugu') || artist.includes('telugu') || album.includes('telugu')) return true;

    for (const kw of TELUGU_KEYWORDS) {
      if (title.includes(kw) || album.includes(kw)) return true;
    }
    return false;
  }

  // ==========================================
  // Full-Screen Synchronized Lyrics Experience
  // ==========================================
  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toggleNativeFullscreen() {
    try {
      if (!document.fullscreenElement) {
        const root = document.documentElement;
        if (root.requestFullscreen) root.requestFullscreen();
        else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
        else if (root.msRequestFullscreen) root.msRequestFullscreen();
      } else {
        if (document.exitFullscreen) document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        else if (document.msExitFullscreen) document.msExitFullscreen();
      }
    } catch (e) {
      console.warn('Fullscreen toggle error:', e);
    }
  }

  function openLyricsOverlay() {
    if (!el.fullscreenLyricsOverlay) return;
    state.isLyricsOpen = true;
    el.fullscreenLyricsOverlay.classList.remove('hidden');
    if (el.btnToggleLyrics) el.btnToggleLyrics.classList.add('active');
    if (el.btnPlayerBarLyrics) el.btnPlayerBarLyrics.classList.add('active');
    if (el.sheetBtnLyrics) el.sheetBtnLyrics.classList.add('active');

    // Close mobile sheet if currently visible
    closeMobilePlayerSheet();

    // Sync button active states
    if (el.lyricsBtnShuffle) el.lyricsBtnShuffle.classList.toggle('active', state.isShuffle);
    if (el.lyricsBtnRepeat) el.lyricsBtnRepeat.classList.toggle('active', state.repeatMode !== 'off');

    // Sync current track metadata & load lyrics
    const curTrack = state.queue[state.currentIndex];
    if (curTrack) {
      updateCurrentTrackUI(curTrack);
      fetchAndRenderLyrics(curTrack);
    } else {
      if (el.lyricsContentList) {
        el.lyricsContentList.innerHTML = `
          <div class="lyrics-empty-state">
            <div class="lyrics-empty-icon">🎵</div>
            <h3>No Track Playing</h3>
            <p>Select a song to start listening and view live synced lyrics.</p>
          </div>
        `;
      }
    }
    startLyricsRaf();
    requestWakeLock();
  }

  function closeLyricsOverlay() {
    if (!el.fullscreenLyricsOverlay) return;
    state.isLyricsOpen = false;
    el.fullscreenLyricsOverlay.classList.add('hidden');
    if (el.btnToggleLyrics) el.btnToggleLyrics.classList.remove('active');
    if (el.btnPlayerBarLyrics) el.btnPlayerBarLyrics.classList.remove('active');
    if (el.sheetBtnLyrics) el.sheetBtnLyrics.classList.remove('active');
    stopLyricsRaf();
  }

  function toggleLyricsOverlay() {
    if (state.isLyricsOpen) {
      closeLyricsOverlay();
    } else {
      openLyricsOverlay();
    }
  }

  async function fetchAndRenderLyrics(track) {
    if (!track) return;
    const trackId = track.id || track.videoId;
    if (!trackId) return;

    // Remove / disable lyrics for Telugu songs completely
    if (isTeluguTrack(track)) {
      state.activeLyricsTrackId = trackId;
      state.currentLyrics = null;
      state.lyricsSynced = false;
      state.currentLyricLineIndex = -1;
      state.userScrolledLyrics = false;
      if (el.lyricsSyncBadge) el.lyricsSyncBadge.classList.add('hidden');
      if (el.lyricsContentList) {
        el.lyricsContentList.innerHTML = `
          <div class="lyrics-empty-state">
            <div class="lyrics-empty-icon">🎵</div>
            <h3>Lyrics Disabled</h3>
            <p>Lyrics are turned off for Telugu songs.</p>
          </div>
        `;
      }
      return;
    }

    // Avoid refetching if same track lyrics are already active
    if (state.activeLyricsTrackId === trackId && state.currentLyrics && state.currentLyrics.length > 0) {
      syncLyricsWithCurrentTime(audio.currentTime || 0);
      return;
    }

    state.activeLyricsTrackId = trackId;
    state.currentLyricLineIndex = -1;
    state.userScrolledLyrics = false;

    if (el.lyricsContentList) {
      el.lyricsContentList.innerHTML = `
        <div class="lyrics-loading-state">
          <div class="lyrics-spinner"></div>
          <p>Loading synchronized lyrics for "${escapeHtml(track.title || 'song')}"...</p>
        </div>
      `;
    }

    try {
      const durSec = (audio && !isNaN(audio.duration) && audio.duration > 30)
        ? Math.round(audio.duration)
        : getTrackDurationSeconds(track);
      const params = new URLSearchParams({
        title: track.title || '',
        artist: track.artist || '',
        id: trackId,
        duration: durSec ? String(durSec) : (track.duration || ''),
        lang: track.language || ''
      });

      const res = await fetch(`/api/lyrics?${params.toString()}`);
      if (!res.ok) throw new Error(`Lyrics HTTP ${res.status}`);
      const data = await res.json();

      // Ensure track hasn't changed while request was in-flight
      if (state.activeLyricsTrackId !== trackId) return;

      const isOk = data && (data.success || data.status === 'ok' || data.available);
      if (!isOk || !data.lines || data.lines.length === 0) {
        state.currentLyrics = null;
        state.lyricsSynced = false;
        if (el.lyricsSyncBadge) el.lyricsSyncBadge.classList.add('hidden');
        if (el.lyricsContentList) {
          const isTeluguMsg = data && data.message && data.message.toLowerCase().includes('telugu');
          el.lyricsContentList.innerHTML = `
            <div class="lyrics-empty-state">
              <div class="lyrics-empty-icon">🎵</div>
              <h3>${isTeluguMsg ? 'Lyrics Disabled' : 'No Synced Lyrics Found'}</h3>
              <p>${isTeluguMsg ? 'Lyrics are turned off for Telugu songs.' : `We couldn't locate synchronized lyrics for "${escapeHtml(track.title)}". Enjoy the rhythm!`}</p>
            </div>
          `;
        }
        return;
      }

      state.currentLyrics = data.lines;
      state.lyricsSynced = Boolean(data.synced);
      state.currentLyricLineIndex = -1;
      state.userScrolledLyrics = false;

      // Update sync badge
      if (el.lyricsSyncBadge) {
        el.lyricsSyncBadge.classList.remove('hidden');
        if (data.synced) {
          el.lyricsSyncBadge.classList.remove('unsynced');
          if (el.lyricsSyncText) el.lyricsSyncText.textContent = 'LIVE SYNC';
        } else {
          el.lyricsSyncBadge.classList.add('unsynced');
          if (el.lyricsSyncText) el.lyricsSyncText.textContent = 'PLAIN LYRICS';
        }
      }

      // Render line nodes
      const frag = document.createDocumentFragment();
      data.lines.forEach((l, idx) => {
        const div = document.createElement('div');
        div.className = 'lyric-line' + (data.synced ? ' synced' : ' plain-line');
        div.id = `lyric-line-${idx}`;
        div.dataset.index = String(idx);
        div.dataset.dist = String(idx);
        if (l.time !== undefined && l.time !== null) {
          div.dataset.time = String(l.time);
        }

        const textSpan = document.createElement('span');
        textSpan.className = 'lyric-text';
        textSpan.textContent = l.text || '♪';
        div.appendChild(textSpan);

        if (data.synced && typeof l.time === 'number') {
          div.addEventListener('click', () => {
            audio.currentTime = Math.max(0, l.time);
            if (audio.paused) {
              togglePlayPause();
            }
            state.userScrolledLyrics = false;
            syncLyricsWithCurrentTime(audio.currentTime || 0);
            scrollActiveLyricToCenter(idx, true);
          });
        }
        frag.appendChild(div);
      });

      if (el.lyricsContentList) {
        el.lyricsContentList.innerHTML = '';
        el.lyricsContentList.appendChild(frag);
      }

      // Sync highlight, distance blur, and scroll immediately
      syncLyricsWithCurrentTime(audio.currentTime || 0);
      if (state.isPlaying) {
        startLyricsRaf();
      }

    } catch (err) {
      console.warn('[Lyrics] Fetch failed:', err);
      if (state.activeLyricsTrackId !== trackId) return;
      state.currentLyrics = null;
      state.lyricsSynced = false;
      if (el.lyricsSyncBadge) el.lyricsSyncBadge.classList.add('hidden');
      if (el.lyricsContentList) {
        el.lyricsContentList.innerHTML = `
          <div class="lyrics-empty-state">
            <div class="lyrics-empty-icon">⚠️</div>
            <h3>Unable to Load Lyrics</h3>
            <p>Could not fetch lyrics right now. Keep listening!</p>
          </div>
        `;
      }
    }
  }

  // Synchronize Lyrics with Sentence-Level Spotlight (Instant solid line highlight)
  function syncLyricsWithCurrentTime(currentTime) {
    if (!state.currentLyrics || state.currentLyrics.length === 0 || !state.lyricsSynced) return;

    // Precise vocal onset offset (+0.08s for instant real-time audio-visual synchronization without delay)
    const offset = 0.08;
    const t = currentTime + offset;

    let activeIdx = -1;
    for (let i = 0; i < state.currentLyrics.length; i++) {
      if (t >= state.currentLyrics[i].time) {
        activeIdx = i;
      } else {
        break;
      }
    }

    if (activeIdx !== state.currentLyricLineIndex) {
      state.currentLyricLineIndex = activeIdx;
      if (el.lyricsContentList) {
        const lines = el.lyricsContentList.children;
        for (let i = 0; i < lines.length; i++) {
          const lEl = lines[i];
          if (!lEl.classList.contains('lyric-line')) continue;
          const dist = Math.abs(i - activeIdx);
          lEl.dataset.dist = String(Math.min(dist, 4));

          if (i === activeIdx) {
            lEl.classList.add('active');
            lEl.classList.remove('past');
          } else if (i < activeIdx) {
            lEl.classList.remove('active');
            lEl.classList.add('past');
          } else {
            lEl.classList.remove('active');
            lEl.classList.remove('past');
          }
        }
      }

      if (!state.userScrolledLyrics && activeIdx >= 0) {
        scrollActiveLyricToCenter(activeIdx, true);
      }
    }
  }

  // 60-120 FPS Fluid RAF Lyric Animation Loop with Continuous Active Line Sync
  let lyricsRafId = null;

  function runLyricsRaf() {
    if (!state.isLyricsOpen) {
      lyricsRafId = null;
      return;
    }

    if (state.lyricsSynced && state.currentLyrics && !audio.paused) {
      // Evaluate active line and karaoke gradient sweep on EVERY single frame for instant auto-sync!
      syncLyricsWithCurrentTime(audio.currentTime || 0);
    }

    lyricsRafId = requestAnimationFrame(runLyricsRaf);
  }

  function startLyricsRaf() {
    if (!lyricsRafId) {
      lyricsRafId = requestAnimationFrame(runLyricsRaf);
    }
  }

  function stopLyricsRaf() {
    if (lyricsRafId) {
      cancelAnimationFrame(lyricsRafId);
      lyricsRafId = null;
    }
  }

  function scrollActiveLyricToCenter(index, smooth = true) {
    if (!el.lyricsScrollContainer) return;
    const targetLine = document.getElementById(`lyric-line-${index}`);
    if (!targetLine) return;

    const container = el.lyricsScrollContainer;
    const targetTop = targetLine.offsetTop;
    const targetHeight = targetLine.offsetHeight;
    const containerHeight = container.clientHeight;

    const scrollTo = targetTop - (containerHeight / 2) + (targetHeight / 2);
    container.scrollTo({
      top: Math.max(0, scrollTo),
      behavior: smooth ? 'smooth' : 'auto'
    });
  }

  // Automatic User Scroll Detection on Lyrics Container
  // When user touches or scrolls to read ahead, auto-resumes centered live sync after 2.5s of idle
  let lyricsUserScrollTimer = null;
  if (el.lyricsScrollContainer) {
    const handleLyricsUserScroll = () => {
      if (!state.isLyricsOpen || !state.lyricsSynced) return;
      state.userScrolledLyrics = true;

      if (lyricsUserScrollTimer) clearTimeout(lyricsUserScrollTimer);
      lyricsUserScrollTimer = setTimeout(() => {
        state.userScrolledLyrics = false;
        if (state.currentLyricLineIndex >= 0) {
          scrollActiveLyricToCenter(state.currentLyricLineIndex, true);
        }
      }, 2500);
    };

    el.lyricsScrollContainer.addEventListener('wheel', handleLyricsUserScroll, { passive: true });
    el.lyricsScrollContainer.addEventListener('touchmove', handleLyricsUserScroll, { passive: true });
  }

  // Wire up Lyrics Header & Controls
  if (el.btnToggleLyrics) el.btnToggleLyrics.addEventListener('click', toggleLyricsOverlay);
  if (el.btnPlayerBarLyrics) el.btnPlayerBarLyrics.addEventListener('click', toggleLyricsOverlay);
  if (el.btnToggleFullscreen) el.btnToggleFullscreen.addEventListener('click', toggleNativeFullscreen);
  if (el.sheetBtnLyrics) el.sheetBtnLyrics.addEventListener('click', openLyricsOverlay);
  if (el.btnCloseLyrics) el.btnCloseLyrics.addEventListener('click', closeLyricsOverlay);
  if (el.btnLyricsNativeFs) el.btnLyricsNativeFs.addEventListener('click', toggleNativeFullscreen);

  if (el.lyricsBtnPlay) el.lyricsBtnPlay.addEventListener('click', togglePlayPause);
  if (el.lyricsBtnNext) el.lyricsBtnNext.addEventListener('click', () => playNext());
  if (el.lyricsBtnPrev) el.lyricsBtnPrev.addEventListener('click', playPrev);
  if (el.lyricsBtnShuffle) el.lyricsBtnShuffle.addEventListener('click', () => el.btnShuffle.click());
  if (el.lyricsBtnRepeat) el.lyricsBtnRepeat.addEventListener('click', () => el.btnRepeat.click());

  // Mobile Bottom Navigation Tabs
  document.querySelectorAll('.mobile-nav-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const view = tab.dataset.view;
      if (view === 'settings') {
        openSettingsModal();
        return;
      }
      document.querySelectorAll('.mobile-nav-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      if (view) switchView(view);
    });
  });

  // Liked Songs
  function toggleLikeTrack(track) {
    if (!track) return;
    const tid = track.id || track.videoId;
    if (!tid) return;
    track.id = tid;
    track.videoId = tid;

    const idx = state.likedSongs.findIndex(t => (t.id || t.videoId) === tid);
    if (idx !== -1) {
      state.likedSongs.splice(idx, 1);
      showToast('Removed from Liked Songs');
    } else {
      state.likedSongs.push(track);
      showToast('Added to Liked Songs ❤️');
    }
    localStorage.setItem('mark3_liked', JSON.stringify(state.likedSongs));
    updateLikedCountUI();
    autoSyncToCloud();

    if (state.activeView === 'liked') {
      renderLikedView();
    }
    const curId = state.queue[state.currentIndex]?.id || state.queue[state.currentIndex]?.videoId;
    if (curId === tid) {
      updateCurrentTrackUI(track);
    }
    document.querySelectorAll(`.card-btn-icon[data-song-id="${tid}"]`).forEach(btn => {
      btn.classList.toggle('liked', idx === -1);
    });
    document.querySelectorAll(`.top50-like-btn[data-song-id="${tid}"]`).forEach(btn => {
      btn.classList.toggle('liked', idx === -1);
    });
  }

  el.playerLikeBtn.addEventListener('click', function() {
    if (state.currentIndex === -1 || !state.queue[state.currentIndex]) return;
    toggleLikeTrack(state.queue[state.currentIndex]);
  });

  function updateLikedCountUI() {
    el.likedCount.textContent = state.likedSongs.length;
  }

  // ==========================================
  // 6. Custom Playlist System & Cloud Sync
  // ==========================================
  let syncDebounceTimer = null;
  function autoSyncToCloud() {
    const code = localStorage.getItem('mark3_sync_code');
    if (!code) return;
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      fetch('/api/sync/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: code,
          playlists: state.playlists,
          liked_songs: state.likedSongs
        })
      }).catch(() => {});
    }, 1200);
  }

  async function ensureSyncCode() {
    let code = localStorage.getItem('mark3_sync_code');
    if (!code) {
      try {
        const resp = await fetch('/api/sync/generate-code');
        const data = await resp.json();
        code = data.code;
        localStorage.setItem('mark3_sync_code', code);
      } catch (e) {
        code = 'SW-' + Math.floor(1000 + Math.random() * 9000);
        localStorage.setItem('mark3_sync_code', code);
      }
    }
    autoSyncToCloud();
    return code;
  }

  function savePlaylists() {
    localStorage.setItem('mark3_playlists', JSON.stringify(state.playlists));
    updatePlaylistsSidebar();
    renderHomePlaylistsSection();
    autoSyncToCloud();
  }

  function createPlaylist(name, description = '') {
    if (!name.trim()) {
      showToast('Please provide a playlist name');
      return;
    }
    const newPl = {
      id: 'pl_' + Date.now(),
      name: name.trim(),
      description: description.trim(),
      createdAt: Date.now(),
      tracks: []
    };
    state.playlists.push(newPl);
    savePlaylists();
    showToast(`Playlist "${newPl.name}" created! 📁`);

    // If initiated from "Add to Playlist" modal, automatically add the selected track
    if (state.selectedTrackForPlaylist) {
      addTrackToPlaylist(newPl.id, state.selectedTrackForPlaylist);
      state.selectedTrackForPlaylist = null;
    }

    viewPlaylist(newPl.id);
  }

  function deletePlaylist(playlistId) {
    const pl = state.playlists.find(p => p.id === playlistId);
    if (!pl) return;
    if (confirm(`Are you sure you want to delete "${pl.name}"?`)) {
      state.playlists = state.playlists.filter(p => p.id !== playlistId);
      savePlaylists();
      showToast(`Deleted "${pl.name}"`);
      switchView('home');
    }
  }

  function addTrackToPlaylist(playlistId, track) {
    const pl = state.playlists.find(p => p.id === playlistId);
    if (!pl || !track) return;
    track = normalizeTrackMetadata(track);
    const tid = track.id || track.videoId;
    if (!tid) return;
    track.id = tid;
    track.videoId = tid;

    if (pl.tracks.some(t => (t.id || t.videoId) === tid)) {
      showToast(`Song already in "${pl.name}"`);
      return;
    }

    pl.tracks.push(track);
    savePlaylists();
    showToast(`Added to "${pl.name}" 🎵`);

    if (state.activeView === 'playlist' && state.activePlaylistId === playlistId) {
      renderPlaylistView(playlistId);
    }
  }

  function removeTrackFromPlaylist(playlistId, trackId) {
    const pl = state.playlists.find(p => p.id === playlistId);
    if (!pl || !trackId) return;

    pl.tracks = pl.tracks.filter(t => (t.id || t.videoId) !== trackId);
    savePlaylists();
    showToast('Removed from playlist');

    if (state.activeView === 'playlist' && state.activePlaylistId === playlistId) {
      renderPlaylistView(playlistId);
    }
  }

  function updatePlaylistsSidebar() {
    if (!el.playlistNavList) return;
    el.playlistNavList.innerHTML = '';
    state.playlists.forEach(pl => {
      const item = document.createElement('button');
      item.className = `playlist-nav-item ${state.activeView === 'playlist' && state.activePlaylistId === pl.id ? 'active' : ''}`;
      item.innerHTML = `
        <span class="pl-nav-title">${escapeHtml(pl.name)}</span>
        <span class="pl-track-count">${pl.tracks.length}</span>
      `;
      item.addEventListener('click', () => {
        viewPlaylist(pl.id);
      });
      el.playlistNavList.appendChild(item);
    });
    if (el.playlistsCount) {
      el.playlistsCount.textContent = state.playlists.length;
    }
  }

  function populatePlaylistCards(container) {
    if (!container) return;
    container.innerHTML = '';

    // "+ Create New Playlist" card
    const createCard = document.createElement('div');
    createCard.className = 'create-playlist-card';
    createCard.innerHTML = `
      <div class="create-pl-icon">+</div>
      <div class="create-pl-text">Create Playlist</div>
    `;
    createCard.addEventListener('click', openCreatePlaylistModal);
    container.appendChild(createCard);

    state.playlists.forEach(pl => {
      const card = document.createElement('div');
      card.className = 'home-playlist-card text-only-pl-card';
      const trackCount = (pl.tracks || []).length;
      const safeName = escapeHtml(pl.name);

      card.innerHTML = `
        <div class="pl-card-body">
          <div class="pl-card-title" title="${safeName}">${safeName}</div>
          <div class="pl-card-meta">${trackCount} ${trackCount === 1 ? 'song' : 'songs'}</div>
        </div>
        <button class="pl-quick-play" title="Play Playlist" aria-label="Play ${safeName}">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
        </button>
      `;

      const qpBtn = card.querySelector('.pl-quick-play');
      if (qpBtn) {
        qpBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (pl.tracks && pl.tracks.length > 0) {
            setQueueAndPlay(pl.tracks, 0);
          } else {
            showToast(`Playlist "${pl.name}" is empty`);
          }
        });
      }

      card.addEventListener('click', () => {
        viewPlaylist(pl.id);
      });

      container.appendChild(card);
    });

    if (el.playlistsCount) {
      el.playlistsCount.textContent = state.playlists.length;
    }
  }

  function renderHomePlaylistsSection() {
    if (!el.homePlaylistsGrid) return;
    if (el.homePlaylistsSubtitle) {
      el.homePlaylistsSubtitle.textContent = `${state.playlists.length} custom playlists in your library`;
    }
    populatePlaylistCards(el.homePlaylistsGrid);
  }

  function renderAllPlaylistsView() {
    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
    if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');

    el.heroBanner.classList.remove('hidden');
    el.heroTitle.textContent = 'Your Playlists';
    el.heroDesc.textContent = `${state.playlists.length} playlists created & synced across your devices.`;

    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();
    const prevSearch = document.getElementById('search-results-section');
    if (prevSearch) prevSearch.remove();

    const section = document.createElement('div');
    section.className = 'content-section';
    section.id = 'custom-view-section';
    section.innerHTML = `
      <div class="section-header">
        <div class="section-title-group">
          <h2>All Custom Playlists</h2>
          <span class="section-subtitle">Synced & stored in your library</span>
        </div>
        <div class="section-actions-group" style="display: flex; gap: 8px;">
          <button class="btn-sync-pill" id="btn-library-sync">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
            <span>Sync Devices</span>
          </button>
          <button class="btn-primary" id="btn-new-pl-view" style="padding: 6px 14px; font-size: 0.85rem;">+ New Playlist</button>
        </div>
      </div>
      <div class="playlist-cards-grid" id="all-playlists-grid"></div>
    `;
    el.songsContainer.appendChild(section);

    document.getElementById('btn-library-sync')?.addEventListener('click', openSyncModal);
    document.getElementById('btn-new-pl-view')?.addEventListener('click', openCreatePlaylistModal);

    const grid = document.getElementById('all-playlists-grid');
    populatePlaylistCards(grid);

    const allTracks = state.playlists.flatMap(p => p.tracks);
    el.heroPlayAllBtn.onclick = () => {
      if (allTracks.length > 0) setQueueAndPlay(allTracks, 0);
      else showToast('No songs in your playlists yet');
    };
    el.heroShuffleBtn.onclick = () => {
      if (allTracks.length > 0) {
        state.isShuffle = true;
        el.btnShuffle.classList.add('active');
        setQueueAndPlay(allTracks, Math.floor(Math.random() * allTracks.length));
      } else {
        showToast('No songs in your playlists yet');
      }
    };
  }

  // Format Total Playlist Duration (e.g. "1h 35min" or "42 min")
  function formatPlaylistDuration(tracks) {
    if (!tracks || tracks.length === 0) return '0 min';
    const totalSecs = tracks.reduce((acc, t) => acc + parseDurationToSeconds(t.duration), 0);
    const hours = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    if (hours > 0) {
      return `${hours}h ${mins}min`;
    }
    return `${mins} min`;
  }

  // Update Spotify Big Play Button Icon State
  function updateSpotifyPlayBtnState() {
    const playIcon = document.getElementById('sp-big-play-icon');
    if (!playIcon) return;
    const isThisPlPlaying = state.isPlaying && state.activePlaylistId && (state.playlists.find(p => p.id === state.activePlaylistId)?.tracks || []).some(t => t.id === state.queue[state.currentIndex]?.id);
    if (isThisPlPlaying) {
      playIcon.innerHTML = '<rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/>';
    } else {
      playIcon.innerHTML = '<polygon points="7 5 19 12 7 19 7 5"/>';
    }
  }

  function updateNavHistoryButtons() {
    if (el.btnNavHistoryBack) {
      el.btnNavHistoryBack.disabled = state.viewHistoryIndex <= 0;
    }
    if (el.btnNavHistoryForward) {
      el.btnNavHistoryForward.disabled = state.viewHistoryIndex >= state.viewHistory.length - 1;
    }
  }

  function pushNavHistory(view, playlistId = null) {
    const curr = state.viewHistory[state.viewHistoryIndex];
    if (curr && curr.view === view && curr.playlistId === playlistId) {
      updateNavHistoryButtons();
      return;
    }
    state.viewHistory = state.viewHistory.slice(0, state.viewHistoryIndex + 1);
    state.viewHistory.push({ view, playlistId });
    state.viewHistoryIndex = state.viewHistory.length - 1;
    updateNavHistoryButtons();
  }

  // View Playlist
  function viewPlaylist(playlistId, fromHistory = false) {
    state.previousView = state.activeView || 'home';
    state.activeView = 'playlist';
    state.activePlaylistId = playlistId;
    if (!fromHistory) pushNavHistory('playlist', playlistId);

    document.body.classList.add('is-playlist-view');

    el.navItems.forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.playlist-nav-item').forEach(b => {
      b.classList.toggle('active', b.dataset.playlistId === playlistId);
    });
    document.querySelectorAll('.mobile-nav-tab').forEach(t => {
      t.classList.toggle('active', t.dataset.view === 'all-playlists' || t.dataset.view === 'liked');
    });
    updatePlaylistsSidebar();

    renderPlaylistView(playlistId);
  }

  // Render Spotify Playlist View (Mobile & Laptop)
  function renderPlaylistView(playlistId) {
    const pl = state.playlists.find(p => p.id === playlistId) || state.curatedPlaylists.find(p => p.id === playlistId);
    if (!pl) {
      switchView('home');
      return;
    }

    document.body.classList.add('is-playlist-view');

    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
    if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');
    if (el.heroSectionHeader) el.heroSectionHeader.classList.add('hidden');
    if (el.globalTop50Section) el.globalTop50Section.classList.add('hidden');
    if (el.quickPicksSection) el.quickPicksSection.classList.add('hidden');
    if (el.featuredSection) el.featuredSection.classList.add('hidden');
    if (el.curatedMixesSection) el.curatedMixesSection.classList.add('hidden');
    if (el.moodPlaylistsSection) el.moodPlaylistsSection.classList.add('hidden');
    el.heroBanner.classList.add('hidden');

    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();
    const prevSearch = document.getElementById('search-results-section');
    if (prevSearch) prevSearch.remove();

    const safeName = escapeHtml(pl.name);
    const safeDesc = escapeHtml(pl.description || '');
    const trackCount = (pl.tracks || []).length;
    const totalDurationText = formatPlaylistDuration(pl.tracks || []);

    // Get up to 4 covers for 2x2 collage
    const covers = [];
    (pl.tracks || []).forEach(t => {
      const thumb = t.thumbnail || (t.id ? `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg` : '');
      if (thumb && !covers.includes(thumb) && covers.length < 4) {
        covers.push(thumb);
      }
    });

    let artworkHtml = '';
    if (covers.length >= 4) {
      artworkHtml = `
        <div class="sp-collage-grid">
          <img src="${covers[0]}" alt="${safeName}" />
          <img src="${covers[1]}" alt="${safeName}" />
          <img src="${covers[2]}" alt="${safeName}" />
          <img src="${covers[3]}" alt="${safeName}" />
        </div>
      `;
    } else if (covers.length > 0) {
      artworkHtml = `
        <div class="sp-single-art">
          <img src="${covers[0]}" alt="${safeName}" />
        </div>
      `;
    } else {
      artworkHtml = `
        <div class="sp-empty-art">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
          </svg>
        </div>
      `;
    }

    const userName = escapeHtml(localStorage.getItem('swarify_username') || 'Nani');
    const userInitial = userName.charAt(0).toUpperCase() || 'N';

    const section = document.createElement('div');
    section.className = 'spotify-playlist-view';
    section.id = 'custom-view-section';

    section.innerHTML = `
      <!-- Mobile Top Sticky Navigation Bar -->
      <div class="sp-sticky-top-bar" id="sp-sticky-top-bar">
        <button type="button" class="sp-top-nav-btn sp-btn-back" id="sp-btn-back" title="Go Back" aria-label="Go Back">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/>
          </svg>
        </button>
        <span class="sp-sticky-title" id="sp-sticky-title">${safeName}</span>
        <button type="button" class="sp-top-nav-btn sp-btn-more-options" id="sp-btn-pl-options" title="Playlist options" aria-label="Playlist options">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <circle cx="12" cy="5" r="2.2"/>
            <circle cx="12" cy="12" r="2.2"/>
            <circle cx="12" cy="19" r="2.2"/>
          </svg>
        </button>
      </div>

      <!-- Mobile Header Section -->
      <div class="sp-mobile-header">
        <!-- Find in playlist Search Bar -->
        <div class="sp-search-bar-wrap">
          <div class="sp-search-input-box">
            <svg class="sp-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <circle cx="11" cy="11" r="7"/>
              <line x1="16.5" y1="16.5" x2="22" y2="22"/>
            </svg>
            <input type="text" class="sp-search-input" id="sp-search-input" placeholder="Find in playlist" autocomplete="off" />
            <button type="button" class="sp-search-clear-btn" id="sp-search-clear-btn" title="Clear">✕</button>
          </div>
        </div>

        <!-- Centered Artwork -->
        <div class="sp-artwork-container">
          ${artworkHtml}
        </div>

        <!-- Mobile Title & Meta -->
        <div class="sp-mobile-meta">
          <h1 class="sp-mobile-title">${safeName}</h1>
          <div class="sp-mobile-creator-row">
            <div class="sp-creator-avatar">${userInitial}</div>
            <span class="sp-creator-name">${userName}</span>
            <button type="button" class="sp-creator-add-btn" id="sp-creator-add-btn" title="Add collaborator" aria-label="Add collaborator">+</button>
          </div>
          <div class="sp-mobile-details">
            <span class="sp-globe-icon">🌐</span>
            <span class="sp-total-duration">${totalDurationText}</span>
          </div>
        </div>
      </div>

      <!-- Desktop Header Section (for Laptop / Desktop) -->
      <div class="sp-desktop-header">
        <div class="sp-artwork-container">
          ${artworkHtml}
        </div>
        <div class="sp-desktop-meta">
          <span class="sp-desktop-type">Public Playlist</span>
          <h1 class="sp-desktop-title">${safeName}</h1>
          ${safeDesc ? `<p class="sp-desktop-desc">${safeDesc}</p>` : ''}
          <div class="sp-desktop-creator-row">
            <div class="sp-creator-avatar">${userInitial}</div>
            <span class="sp-creator-name">${userName}</span>
            <span class="sp-meta-dot">•</span>
            <span>${trackCount} ${trackCount === 1 ? 'song' : 'songs'}</span>
            <span class="sp-meta-dot">•</span>
            <span class="sp-desktop-duration">${totalDurationText}</span>
          </div>
        </div>
      </div>

      <!-- Action Bar -->
      <div class="sp-action-bar">
        <div class="sp-actions-left">
          <button type="button" class="sp-action-icon-btn" id="sp-btn-stack" title="Cover view" aria-label="Cover view">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="4" y="2" width="14" height="15" rx="2"/>
              <path d="M7 21h12a2 2 0 0 0 2-2V7"/>
            </svg>
          </button>
          <button type="button" class="sp-action-icon-btn sp-download-btn" id="sp-btn-download" title="Download playlist for offline" aria-label="Download playlist">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/>
              <path d="M12 8v8m-4-4l4 4 4-4"/>
            </svg>
          </button>
          <button type="button" class="sp-action-icon-btn sp-share-btn" id="sp-btn-share" title="Share playlist" aria-label="Share playlist">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="18" cy="5" r="3"/>
              <circle cx="6" cy="12" r="3"/>
              <circle cx="18" cy="19" r="3"/>
              <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>
              <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
            </svg>
          </button>
        </div>
        <div class="sp-actions-right">
          <button type="button" class="sp-action-icon-btn sp-shuffle-btn ${state.isShuffle ? 'active' : ''}" id="sp-btn-shuffle" title="Shuffle" aria-label="Shuffle playlist">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2">
              <path d="M16 3h5v5M4 20l17-17M21 16v5h-5M15 15l6 6M4 4l5 5"/>
            </svg>
            <span class="sp-shuffle-dot"></span>
          </button>
          <button type="button" class="sp-big-play-btn" id="sp-big-play-btn" title="Play playlist" aria-label="Play playlist">
            <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" id="sp-big-play-icon">
              <polygon points="7 5 19 12 7 19 7 5"/>
            </svg>
          </button>
        </div>
      </div>

      <!-- Action Chips / Pills Row -->
      <div class="sp-chips-bar">
        <button type="button" class="sp-chip-pill" id="sp-chip-add">
          <span class="sp-chip-icon">+</span>
          <span>Add</span>
        </button>
        <button type="button" class="sp-chip-pill" id="sp-chip-edit">
          <span class="sp-chip-icon">≡</span>
          <span>Edit</span>
        </button>
        <button type="button" class="sp-chip-pill" id="sp-chip-details">
          <span class="sp-chip-icon">✎</span>
          <span>Name and details</span>
        </button>
        <button type="button" class="sp-chip-pill" id="sp-chip-sort">
          <span class="sp-chip-icon">⇅</span>
          <span id="sp-sort-label">Sort</span>
        </button>
      </div>

      <!-- Tracklist Section -->
      <div class="sp-tracklist-section">
        <!-- Desktop Table Header -->
        <div class="sp-tracklist-header-desktop">
          <span class="sp-th-index">#</span>
          <span class="sp-th-title">Title</span>
          <span class="sp-th-album">Album</span>
          <span class="sp-th-duration">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/>
              <polyline points="12 6 12 12 16 14"/>
            </svg>
          </span>
        </div>

        <!-- Rendered Track Rows Container -->
        <div class="sp-tracklist-container" id="sp-tracklist-container"></div>
      </div>
    `;

    el.songsContainer.appendChild(section);

    let currentFilter = '';
    let currentSort = 'default';

    function renderTracklistRows() {
      const container = document.getElementById('sp-tracklist-container');
      if (!container) return;
      container.innerHTML = '';

      let tracks = [...(pl.tracks || [])];

      // Live search filter
      if (currentFilter.trim()) {
        const q = currentFilter.toLowerCase().trim();
        tracks = tracks.filter(t =>
          (t.title && t.title.toLowerCase().includes(q)) ||
          (t.artist && t.artist.toLowerCase().includes(q)) ||
          (t.album && t.album.toLowerCase().includes(q))
        );
      }

      // Sort
      if (currentSort === 'title') {
        tracks.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
      } else if (currentSort === 'artist') {
        tracks.sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
      } else if (currentSort === 'duration') {
        tracks.sort((a, b) => parseDurationToSeconds(b.duration) - parseDurationToSeconds(a.duration));
      }

      if (tracks.length === 0) {
        if (currentFilter.trim()) {
          container.innerHTML = `
            <div class="sp-empty-playlist-card">
              <h3>No results found for "${escapeHtml(currentFilter)}"</h3>
              <p>Check your spelling or search for another track in this playlist.</p>
              <button type="button" class="sp-btn-find-songs" id="sp-btn-clear-search">Clear Search</button>
            </div>
          `;
          document.getElementById('sp-btn-clear-search')?.addEventListener('click', () => {
            const input = document.getElementById('sp-search-input');
            const clearBtn = document.getElementById('sp-search-clear-btn');
            if (input) input.value = '';
            if (clearBtn) clearBtn.classList.remove('visible');
            currentFilter = '';
            renderTracklistRows();
          });
        } else {
          container.innerHTML = `
            <div class="sp-empty-playlist-card">
              <h3>This playlist is empty</h3>
              <p>Discover hits across Telugu, Hindi, and English chartbusters and add them to this playlist.</p>
              <button type="button" class="sp-btn-find-songs" id="sp-empty-add-btn">Add Songs</button>
            </div>
          `;
          document.getElementById('sp-empty-add-btn')?.addEventListener('click', () => {
            openAddSongsModal(playlistId);
          });
        }
        return;
      }

      tracks.forEach((track, idx) => {
        const row = createSpotifyTrackRow(track, idx, tracks, pl.id);
        container.appendChild(row);
      });

      updateSpotifyPlayBtnState();
    }

    renderTracklistRows();

    // Event: Back button
    document.getElementById('sp-btn-back')?.addEventListener('click', () => {
      const target = (state.previousView && state.previousView !== 'playlist') ? state.previousView : 'home';
      switchView(target);
    });

    // Event: Playlist options button
    document.getElementById('sp-btn-pl-options')?.addEventListener('click', () => {
      openPlaylistOptionsSheet(playlistId);
    });

    // Event: Find in playlist search input
    const searchInput = document.getElementById('sp-search-input');
    const searchClearBtn = document.getElementById('sp-search-clear-btn');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        currentFilter = searchInput.value;
        if (searchClearBtn) {
          searchClearBtn.classList.toggle('visible', Boolean(currentFilter.trim()));
        }
        renderTracklistRows();
      });
    }
    if (searchClearBtn) {
      searchClearBtn.addEventListener('click', () => {
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        searchClearBtn.classList.remove('visible');
        currentFilter = '';
        renderTracklistRows();
      });
    }

    // Event: Big Play Button
    const bigPlayBtn = document.getElementById('sp-big-play-btn');
    if (bigPlayBtn) {
      bigPlayBtn.addEventListener('click', () => {
        if (!pl.tracks || pl.tracks.length === 0) {
          showToast(`Playlist "${pl.name}" is empty`);
          return;
        }
        const isThisPlPlaying = state.isPlaying && (pl.tracks || []).some(t => t.id === state.queue[state.currentIndex]?.id);
        if (isThisPlPlaying) {
          togglePlayPause();
        } else {
          setQueueAndPlay(pl.tracks, 0);
        }
        updateSpotifyPlayBtnState();
      });
    }

    // Event: Shuffle Button
    const shuffleBtn = document.getElementById('sp-btn-shuffle');
    if (shuffleBtn) {
      shuffleBtn.addEventListener('click', () => {
        state.isShuffle = !state.isShuffle;
        shuffleBtn.classList.toggle('active', state.isShuffle);
        if (el.btnShuffle) el.btnShuffle.classList.toggle('active', state.isShuffle);
        if (state.isShuffle && pl.tracks && pl.tracks.length > 0) {
          const randIdx = Math.floor(Math.random() * pl.tracks.length);
          setQueueAndPlay(pl.tracks, randIdx);
          showToast('Shuffle play activated');
        } else {
          showToast(state.isShuffle ? 'Shuffle on' : 'Shuffle off');
        }
      });
    }

    // Event: Download Offline Button
    document.getElementById('sp-btn-download')?.addEventListener('click', () => {
      showToast('All tracks marked for offline background playback');
    });

    // Event: Share Button
    document.getElementById('sp-btn-share')?.addEventListener('click', () => {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(window.location.origin + `?playlist=${playlistId}`);
        showToast('Playlist link copied to clipboard!');
      } else {
        showToast(`Shared "${pl.name}"`);
      }
    });

    // Event: Chips
    document.getElementById('sp-chip-add')?.addEventListener('click', () => {
      openAddSongsModal(playlistId);
    });

    document.getElementById('sp-creator-add-btn')?.addEventListener('click', () => {
      openAddSongsModal(playlistId);
    });

    document.getElementById('sp-chip-edit')?.addEventListener('click', () => {
      openPlaylistOptionsSheet(playlistId);
    });

    document.getElementById('sp-chip-details')?.addEventListener('click', () => {
      openEditPlaylistModal(playlistId);
    });

    const sortLabel = document.getElementById('sp-sort-label');
    document.getElementById('sp-chip-sort')?.addEventListener('click', () => {
      if (currentSort === 'default') {
        currentSort = 'title';
        if (sortLabel) sortLabel.textContent = 'Title (A-Z)';
        showToast('Sorted by Title');
      } else if (currentSort === 'title') {
        currentSort = 'artist';
        if (sortLabel) sortLabel.textContent = 'Artist (A-Z)';
        showToast('Sorted by Artist');
      } else if (currentSort === 'artist') {
        currentSort = 'duration';
        if (sortLabel) sortLabel.textContent = 'Duration';
        showToast('Sorted by Duration');
      } else {
        currentSort = 'default';
        if (sortLabel) sortLabel.textContent = 'Sort';
        showToast('Default Custom Order');
      }
      renderTracklistRows();
    });
  }

  // Create Spotify Track Row
  function createSpotifyTrackRow(track, index, listRef, playlistId) {
    const row = document.createElement('div');
    const isCurrent = state.queue[state.currentIndex]?.id === track.id;
    row.className = `sp-track-item ${isCurrent ? 'is-current' : ''}`;
    row.dataset.trackId = track.id;

    // Normalize track metadata to ensure authentic studio album, clean title & artist
    const norm = normalizeTrackMetadata(track);
    track.album = norm.album;
    track.title = norm.title;
    track.artist = norm.artist;

    const safeTitle = escapeHtml(norm.title);
    const safeArtist = escapeHtml(norm.artist || 'Swarify Artist');
    const safeThumb = escapeHtml(norm.thumbnail || `https://i.ytimg.com/vi/${norm.id}/hqdefault.jpg`);
    const safeAlbum = escapeHtml(norm.album || (norm.language ? `${norm.language.toUpperCase()} Hits` : 'Single'));
    const isExplicit = Boolean(norm.explicit || /explicit/i.test(norm.title || ''));
    const durRaw = norm.duration || '3:30';
    const durFormatted = typeof durRaw === 'number' ? formatTime(durRaw) : durRaw;

    row.innerHTML = `
      <!-- Desktop Index Column -->
      <div class="sp-track-col-index">
        <span class="sp-track-num">${index + 1}</span>
        <button type="button" class="sp-track-hover-play" title="Play">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <polygon points="6 4 20 12 6 20 6 4"/>
          </svg>
        </button>
        <div class="sp-playing-eq">
          <span></span><span></span><span></span>
        </div>
      </div>

      <!-- Main Cell: Thumbnail + Info -->
      <div class="sp-track-main-cell">
        <div class="sp-track-thumb-wrap">
          <img src="${safeThumb}" alt="${safeTitle}" class="sp-track-thumb" loading="lazy" decoding="async" />
        </div>
        <div class="sp-track-info">
          <div class="sp-track-title" title="${safeTitle}">${safeTitle}</div>
          <div class="sp-track-subtitle">
            ${isExplicit ? '<span class="sp-explicit-tag">E</span>' : ''}
            <span class="sp-track-artist" title="${safeArtist}">${safeArtist}</span>
            <span class="sp-track-mobile-album">• ${safeAlbum}</span>
          </div>
        </div>
      </div>

      <!-- Desktop Album Column -->
      <div class="sp-track-col-album">
        <span title="${safeAlbum}">${safeAlbum}</span>
      </div>

      <!-- Desktop Duration Column -->
      <div class="sp-track-col-duration">
        <span>${durFormatted}</span>
      </div>

      <!-- Options 3-Dots Button -->
      <div class="sp-track-actions">
        <button type="button" class="sp-track-options-btn" data-track-id="${escapeHtml(track.id)}" title="More options" aria-label="More options for ${safeTitle}">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <circle cx="12" cy="5" r="2.2"/>
            <circle cx="12" cy="12" r="2.2"/>
            <circle cx="12" cy="19" r="2.2"/>
          </svg>
        </button>
      </div>
    `;

    // Row Click to Play
    row.addEventListener('click', (e) => {
      if (e.target.closest('.sp-track-options-btn') || e.target.closest('.sp-track-hover-play')) return;
      setQueueAndPlay(listRef, index);
    });

    // Play icon on desktop hover
    row.querySelector('.sp-track-hover-play')?.addEventListener('click', (e) => {
      e.stopPropagation();
      setQueueAndPlay(listRef, index);
    });

    // Three-dot options menu
    row.querySelector('.sp-track-options-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openTrackOptionsSheet(track, playlistId);
    });

    return row;
  }

  // Open Track Options Sheet
  function openTrackOptionsSheet(track, playlistId) {
    const sheet = document.getElementById('sp-options-sheet');
    const header = document.getElementById('sp-sheet-header');
    const items = document.getElementById('sp-sheet-items');
    if (!sheet || !header || !items) return;

    const safeTitle = escapeHtml(track.title);
    const safeArtist = escapeHtml(track.artist || 'Swarify');
    const safeThumb = escapeHtml(track.thumbnail || `https://i.ytimg.com/vi/${track.id}/hqdefault.jpg`);
    const isLiked = state.likedSongs.some(t => t.id === track.id);

    header.innerHTML = `
      <img src="${safeThumb}" alt="${safeTitle}" class="sp-sheet-thumb" />
      <div class="sp-sheet-meta">
        <div class="sp-sheet-title">${safeTitle}</div>
        <div class="sp-sheet-sub">${safeArtist}</div>
      </div>
    `;

    items.innerHTML = `
      <button type="button" class="sp-sheet-item" id="sheet-opt-play-next">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 4 15 12 5 20 5 4"></polygon><line x1="19" y1="5" x2="19" y2="19"></line></svg>
        <span>Play next</span>
      </button>
      <button type="button" class="sp-sheet-item" id="sheet-opt-add-queue">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        <span>Add to queue</span>
      </button>
      <button type="button" class="sp-sheet-item" id="sheet-opt-toggle-like">
        <svg viewBox="0 0 24 24" fill="${isLiked ? '#1DB954' : 'none'}" stroke="${isLiked ? '#1DB954' : 'currentColor'}" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
        <span>${isLiked ? 'Remove from Liked Songs' : 'Save to your Liked Songs'}</span>
      </button>
      <button type="button" class="sp-sheet-item" id="sheet-opt-add-pl">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 11H5M19 16H5M11 6H5M19 6h-4"></path></svg>
        <span>Add to other playlist</span>
      </button>
      <button type="button" class="sp-sheet-item" id="sheet-opt-remove-pl" style="color: #ef4444;">
        <svg viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        <span>Remove from this playlist</span>
      </button>
      <button type="button" class="sp-sheet-item" id="sheet-opt-share">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
        <span>Share track link</span>
      </button>
    `;

    sheet.classList.remove('hidden');

    document.getElementById('sheet-opt-play-next').onclick = () => {
      sheet.classList.add('hidden');
      state.queue.splice(state.currentIndex + 1, 0, track);
      updateQueueUI();
      showToast(`Playing "${track.title}" next`);
    };

    document.getElementById('sheet-opt-add-queue').onclick = () => {
      sheet.classList.add('hidden');
      state.queue.push(track);
      updateQueueUI();
      showToast(`Added "${track.title}" to queue`);
    };

    document.getElementById('sheet-opt-toggle-like').onclick = () => {
      sheet.classList.add('hidden');
      toggleLikeTrack(track);
    };

    document.getElementById('sheet-opt-add-pl').onclick = () => {
      sheet.classList.add('hidden');
      openAddToPlaylistModal(track);
    };

    document.getElementById('sheet-opt-remove-pl').onclick = () => {
      sheet.classList.add('hidden');
      removeTrackFromPlaylist(playlistId, track.id);
    };

    document.getElementById('sheet-opt-share').onclick = () => {
      sheet.classList.add('hidden');
      if (navigator.clipboard) {
        navigator.clipboard.writeText(window.location.origin + `?track=${track.id}`);
        showToast('Track link copied to clipboard!');
      } else {
        showToast(`Share: ${track.title} - ${track.artist}`);
      }
    };
  }

  // Open Playlist Options Sheet
  function openPlaylistOptionsSheet(playlistId) {
    const pl = state.playlists.find(p => p.id === playlistId);
    if (!pl) return;
    const sheet = document.getElementById('sp-options-sheet');
    const header = document.getElementById('sp-sheet-header');
    const items = document.getElementById('sp-sheet-items');
    if (!sheet || !header || !items) return;

    const safeName = escapeHtml(pl.name);
    const count = (pl.tracks || []).length;

    header.innerHTML = `
      <div class="sp-sheet-meta" style="padding: 4px 0;">
        <div class="sp-sheet-title">${safeName}</div>
        <div class="sp-sheet-sub">${count} ${count === 1 ? 'song' : 'songs'} in playlist</div>
      </div>
    `;

    items.innerHTML = `
      <button type="button" class="sp-sheet-item" id="pl-opt-add-songs">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        <span>Add songs to this playlist</span>
      </button>
      <button type="button" class="sp-sheet-item" id="pl-opt-edit">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
        <span>Edit name and details</span>
      </button>
      <button type="button" class="sp-sheet-item" id="pl-opt-share">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
        <span>Share playlist link</span>
      </button>
      <button type="button" class="sp-sheet-item" id="pl-opt-delete" style="color: #ef4444;">
        <svg viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
        <span>Delete playlist</span>
      </button>
    `;

    sheet.classList.remove('hidden');

    document.getElementById('pl-opt-add-songs').onclick = () => {
      sheet.classList.add('hidden');
      openAddSongsModal(playlistId);
    };

    document.getElementById('pl-opt-edit').onclick = () => {
      sheet.classList.add('hidden');
      openEditPlaylistModal(playlistId);
    };

    document.getElementById('pl-opt-share').onclick = () => {
      sheet.classList.add('hidden');
      if (navigator.clipboard) {
        navigator.clipboard.writeText(window.location.origin + `?playlist=${playlistId}`);
        showToast('Playlist link copied to clipboard!');
      } else {
        showToast(`Share: ${pl.name}`);
      }
    };

    document.getElementById('pl-opt-delete').onclick = () => {
      sheet.classList.add('hidden');
      if (confirm(`Are you sure you want to delete playlist "${pl.name}"?`)) {
        deletePlaylist(playlistId);
      }
    };
  }

  // Open Edit Playlist Modal
  function openEditPlaylistModal(playlistId) {
    const pl = state.playlists.find(p => p.id === playlistId);
    if (!pl) return;
    const modal = document.getElementById('edit-playlist-modal');
    const nameInput = document.getElementById('edit-pl-name-input');
    const descInput = document.getElementById('edit-pl-desc-input');
    const saveBtn = document.getElementById('save-edit-pl-btn');
    if (!modal || !nameInput || !descInput) return;

    nameInput.value = pl.name || '';
    descInput.value = pl.description || '';
    modal.classList.remove('hidden');
    setTimeout(() => nameInput.focus(), 60);

    saveBtn.onclick = () => {
      const newName = nameInput.value.trim();
      if (!newName) {
        showToast('Playlist name cannot be empty');
        return;
      }
      pl.name = newName;
      pl.description = descInput.value.trim();
      savePlaylists();
      modal.classList.add('hidden');
      renderPlaylistView(playlistId);
      showToast(`Updated playlist "${newName}"`);
    };
  }

  // Open In-Playlist Add Songs Modal
  function openAddSongsModal(playlistId) {
    const pl = state.playlists.find(p => p.id === playlistId);
    if (!pl) return;
    const modal = document.getElementById('sp-add-songs-modal');
    const nameLabel = document.getElementById('sp-add-songs-pl-name');
    const searchInput = document.getElementById('sp-add-songs-search-input');
    const resultsContainer = document.getElementById('sp-add-songs-results');
    if (!modal || !searchInput || !resultsContainer) return;

    if (nameLabel) nameLabel.textContent = `Adding tracks to: ${pl.name}`;
    searchInput.value = '';
    modal.classList.remove('hidden');

    const pool = [...state.allTelugu, ...state.allHindi, ...state.allEnglish];
    renderAddSongPool(pool.slice(0, 24));

    function renderAddSongPool(trackList) {
      resultsContainer.innerHTML = '';
      if (!trackList || trackList.length === 0) {
        resultsContainer.innerHTML = '<div style="text-align: center; padding: 24px; color: #888;">No tracks found</div>';
        return;
      }

      trackList.forEach(t => {
        const row = document.createElement('div');
        row.className = 'sp-add-song-row';
        const isAlreadyAdded = (pl.tracks || []).some(x => x.id === t.id);
        const safeT = escapeHtml(t.title);
        const safeA = escapeHtml(t.artist);
        const safeTh = escapeHtml(t.thumbnail || `https://i.ytimg.com/vi/${t.id}/hqdefault.jpg`);

        row.innerHTML = `
          <img src="${safeTh}" alt="${safeT}" class="sp-add-song-thumb" loading="lazy" />
          <div class="sp-add-song-info">
            <div class="sp-add-song-title" title="${safeT}">${safeT}</div>
            <div class="sp-add-song-artist" title="${safeA}">${safeA}</div>
          </div>
          <button type="button" class="sp-btn-add-track-action ${isAlreadyAdded ? 'added' : ''}" data-id="${escapeHtml(t.id)}">
            ${isAlreadyAdded ? '✓ Added' : '+ Add'}
          </button>
        `;

        const btn = row.querySelector('.sp-btn-add-track-action');
        btn.onclick = (e) => {
          e.stopPropagation();
          const inPl = (pl.tracks || []).some(x => x.id === t.id);
          if (inPl) {
            removeTrackFromPlaylist(playlistId, t.id);
            btn.classList.remove('added');
            btn.textContent = '+ Add';
          } else {
            addTrackToPlaylist(playlistId, t);
            btn.classList.add('added');
            btn.textContent = '✓ Added';
            showToast(`Added "${t.title}" to ${pl.name}`);
          }
          if (state.activePlaylistId === playlistId) {
            renderPlaylistView(playlistId);
          }
        };

        resultsContainer.appendChild(row);
      });
    }

    let searchDebounce;
    searchInput.oninput = () => {
      clearTimeout(searchDebounce);
      const q = searchInput.value.trim().toLowerCase();
      searchDebounce = setTimeout(async () => {
        if (!q) {
          renderAddSongPool(pool.slice(0, 24));
          return;
        }
        const matches = pool.filter(t =>
          (t.title && t.title.toLowerCase().includes(q)) ||
          (t.artist && t.artist.toLowerCase().includes(q))
        );
        if (matches.length > 0) {
          renderAddSongPool(matches);
        } else {
          try {
            const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
            if (resp.ok) {
              const data = await resp.json();
              renderAddSongPool(data.results || []);
            }
          } catch(err) {
            console.error('Search error', err);
          }
        }
      }, 250);
    };

    setTimeout(() => searchInput.focus(), 60);
  }

  // Sticky header scroll listener
  if (el.mainView) {
    el.mainView.addEventListener('scroll', () => {
      const topBar = document.getElementById('sp-sticky-top-bar');
      if (!topBar) return;
      topBar.classList.toggle('scrolled', el.mainView.scrollTop > 140);
    });
  }

  // Modal event listeners for Edit Playlist, Sheet & Add Songs
  document.getElementById('close-edit-pl-modal')?.addEventListener('click', () => {
    document.getElementById('edit-playlist-modal')?.classList.add('hidden');
  });
  document.getElementById('cancel-edit-pl-btn')?.addEventListener('click', () => {
    document.getElementById('edit-playlist-modal')?.classList.add('hidden');
  });
  document.getElementById('edit-playlist-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'edit-playlist-modal') {
      document.getElementById('edit-playlist-modal').classList.add('hidden');
    }
  });

  document.getElementById('sp-sheet-close')?.addEventListener('click', () => {
    document.getElementById('sp-options-sheet')?.classList.add('hidden');
  });
  document.getElementById('sp-options-sheet')?.addEventListener('click', (e) => {
    if (e.target.id === 'sp-options-sheet') {
      document.getElementById('sp-options-sheet').classList.add('hidden');
    }
  });

  document.getElementById('close-sp-add-songs-modal')?.addEventListener('click', () => {
    document.getElementById('sp-add-songs-modal')?.classList.add('hidden');
  });
  document.getElementById('sp-add-songs-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'sp-add-songs-modal') {
      document.getElementById('sp-add-songs-modal').classList.add('hidden');
    }
  });

  // Modals Controller
  function openCreatePlaylistModal() {
    el.plNameInput.value = '';
    el.plDescInput.value = '';
    el.createPlaylistModal.classList.remove('hidden');
    setTimeout(() => el.plNameInput.focus(), 50);
  }

  function closeCreatePlaylistModal() {
    el.createPlaylistModal.classList.add('hidden');
  }

  el.btnOpenCreatePlaylist.addEventListener('click', openCreatePlaylistModal);
  el.closeCreatePlModal.addEventListener('click', closeCreatePlaylistModal);
  el.cancelCreatePlBtn.addEventListener('click', closeCreatePlaylistModal);

  el.confirmCreatePlBtn.addEventListener('click', () => {
    const name = el.plNameInput.value;
    const desc = el.plDescInput.value;
    if (name.trim()) {
      createPlaylist(name, desc);
      closeCreatePlaylistModal();
    } else {
      showToast('Please enter a playlist name');
    }
  });

  el.plNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      el.confirmCreatePlBtn.click();
    }
  });

  // Sync Modal Controller
  function openSyncModal() {
    ensureSyncCode().then(code => {
      if (el.mySyncCode) el.mySyncCode.textContent = code;
    });
    if (el.inputRemoteSyncCode) el.inputRemoteSyncCode.value = '';
    if (el.syncModal) el.syncModal.classList.remove('hidden');
  }

  function closeSyncModal() {
    if (el.syncModal) el.syncModal.classList.add('hidden');
  }

  async function loadRemoteLibrary(remoteCode) {
    const code = (remoteCode || '').trim().toUpperCase();
    if (!code) {
      showToast('Please enter a sync code');
      return;
    }
    showToast('Connecting to cloud library...');
    try {
      const resp = await fetch(`/api/sync/load?code=${encodeURIComponent(code)}`);
      if (!resp.ok) {
        showToast('Sync code not found. Check code and try again.');
        return;
      }
      const data = await resp.json();
      if (Array.isArray(data.playlists) && data.playlists.length > 0) {
        state.playlists = data.playlists;
        localStorage.setItem('mark3_playlists', JSON.stringify(state.playlists));
      }
      if (Array.isArray(data.liked_songs)) {
        state.likedSongs = data.liked_songs;
        localStorage.setItem('mark3_liked', JSON.stringify(state.likedSongs));
        updateLikedCountUI();
      }
      localStorage.setItem('mark3_sync_code', code);
      if (el.mySyncCode) el.mySyncCode.textContent = code;

      updatePlaylistsSidebar();
      renderHomePlaylistsSection();
      showToast(`Library synced from ${code}! 📁`);
      closeSyncModal();

      if (state.activeView === 'all-playlists') {
        renderAllPlaylistsView();
      } else if (state.activeView === 'home') {
        renderHomePlaylistsSection();
      }
    } catch (e) {
      showToast('Failed to sync library: ' + e.message);
    }
  }

  function exportLibraryJson() {
    const data = {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      playlists: state.playlists,
      likedSongs: state.likedSongs
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `swarify_music_backup_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Library backup exported! 💾');
  }

  function importLibraryJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
      try {
        const data = JSON.parse(e.target.result);
        if (Array.isArray(data.playlists)) {
          state.playlists = data.playlists;
          savePlaylists();
        }
        if (Array.isArray(data.likedSongs)) {
          state.likedSongs = data.likedSongs;
          localStorage.setItem('mark3_liked', JSON.stringify(state.likedSongs));
          updateLikedCountUI();
        }
        showToast('Backup imported successfully! 🎵');
        closeSyncModal();
        if (state.activeView === 'all-playlists') {
          renderAllPlaylistsView();
        } else if (state.activeView === 'home') {
          renderHomePlaylistsSection();
        }
      } catch (err) {
        showToast('Invalid backup file');
      }
    };
    reader.readAsText(file);
  }

  if (el.btnOpenSync) el.btnOpenSync.addEventListener('click', openSyncModal);
  if (el.btnHomeSync) el.btnHomeSync.addEventListener('click', openSyncModal);
  if (el.closeSyncModal) el.closeSyncModal.addEventListener('click', closeSyncModal);
  if (el.btnCopySyncCode) {
    el.btnCopySyncCode.addEventListener('click', () => {
      const code = el.mySyncCode ? el.mySyncCode.textContent : '';
      if (code && code !== 'Generating...') {
        navigator.clipboard.writeText(code).then(() => {
          showToast(`Copied sync code: ${code} 📋`);
        }).catch(() => {
          showToast(`Your sync code: ${code}`);
        });
      }
    });
  }
  if (el.btnLoadRemoteSync) {
    el.btnLoadRemoteSync.addEventListener('click', () => {
      const code = el.inputRemoteSyncCode ? el.inputRemoteSyncCode.value : '';
      loadRemoteLibrary(code);
    });
  }
  if (el.inputRemoteSyncCode) {
    el.inputRemoteSyncCode.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        loadRemoteLibrary(el.inputRemoteSyncCode.value);
      }
    });
  }
  if (el.btnExportJson) el.btnExportJson.addEventListener('click', exportLibraryJson);
  if (el.inputImportJson) {
    el.inputImportJson.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        importLibraryJson(e.target.files[0]);
      }
    });
  }

  // Spotify Modal Controller
  function openSpotifyModal() {
    if (el.spotifyImportModal) {
      if (el.spotifyUrlInput) el.spotifyUrlInput.value = '';
      if (el.spotifyImportStatus) el.spotifyImportStatus.classList.add('hidden');
      if (el.confirmSpotifyImportBtn) el.confirmSpotifyImportBtn.disabled = false;
      el.spotifyImportModal.classList.remove('hidden');
      setTimeout(() => {
        if (el.spotifyUrlInput) el.spotifyUrlInput.focus();
      }, 60);
    }
  }

  function closeSpotifyModal() {
    if (el.spotifyImportModal) {
      el.spotifyImportModal.classList.add('hidden');
    }
    if (el.spotifyImportStatus) el.spotifyImportStatus.classList.add('hidden');
    if (el.confirmSpotifyImportBtn) el.confirmSpotifyImportBtn.disabled = false;
  }

  async function importSpotifyPlaylist(rawUrl) {
    const url = (rawUrl || '').trim();
    if (!url) {
      showToast('Please paste a Spotify playlist or album URL');
      return;
    }

    if (el.spotifyImportStatus) el.spotifyImportStatus.classList.remove('hidden');
    if (el.spotifyStatusText) el.spotifyStatusText.textContent = 'Importing tracks from Spotify...';
    if (el.confirmSpotifyImportBtn) el.confirmSpotifyImportBtn.disabled = true;

    try {
      const resp = await fetch('/api/spotify/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });

      const data = await resp.json();
      if (!resp.ok || data.error) {
        showToast(data.error || 'Failed to import playlist');
        return;
      }

      const importedPl = {
        id: data.id || ('pl_spotify_' + Date.now()),
        name: data.name || 'Spotify Playlist',
        description: data.description || 'Imported from Spotify',
        cover: data.cover || '',
        createdAt: Date.now(),
        tracks: (data.tracks || []).map(t => ({
          ...t,
          id: t.id,
          videoId: t.id
        }))
      };

      const existingIndex = state.playlists.findIndex(p => p.id === importedPl.id);
      if (existingIndex >= 0) {
        state.playlists[existingIndex] = importedPl;
      } else {
        state.playlists.push(importedPl);
      }

      savePlaylists();
      closeSpotifyModal();
      showToast(`Imported "${importedPl.name}" (${importedPl.tracks.length} tracks)! 🟢`);
      viewPlaylist(importedPl.id);
    } catch (err) {
      console.error('Spotify import error:', err);
      showToast('Connection error importing Spotify playlist');
    } finally {
      if (el.spotifyImportStatus) el.spotifyImportStatus.classList.add('hidden');
      if (el.confirmSpotifyImportBtn) el.confirmSpotifyImportBtn.disabled = false;
    }
  }

  if (el.btnOpenSpotifyImport) el.btnOpenSpotifyImport.addEventListener('click', openSpotifyModal);
  if (el.closeSpotifyModal) el.closeSpotifyModal.addEventListener('click', closeSpotifyModal);
  if (el.cancelSpotifyBtn) el.cancelSpotifyBtn.addEventListener('click', closeSpotifyModal);

  if (el.confirmSpotifyImportBtn) {
    el.confirmSpotifyImportBtn.addEventListener('click', () => {
      if (el.spotifyUrlInput) importSpotifyPlaylist(el.spotifyUrlInput.value);
    });
  }

  if (el.spotifyUrlInput) {
    el.spotifyUrlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (el.confirmSpotifyImportBtn) el.confirmSpotifyImportBtn.click();
      }
    });
  }

  if (el.btnPasteSpotify) {
    el.btnPasteSpotify.addEventListener('click', async () => {
      try {
        const clipText = await navigator.clipboard.readText();
        if (clipText && el.spotifyUrlInput) {
          el.spotifyUrlInput.value = clipText.trim();
          showToast('Link pasted from clipboard! 📋');
          el.spotifyUrlInput.focus();
        }
      } catch (err) {
        showToast('Clipboard access unavailable. Please paste manually (Ctrl+V).');
      }
    });
  }

  if (el.spotifyImportModal) {
    el.spotifyImportModal.addEventListener('click', (e) => {
      if (e.target === el.spotifyImportModal) closeSpotifyModal();
    });
  }

  function openAddToPlaylistModal(track) {
    state.selectedTrackForPlaylist = track;
    el.addToPlSongTitle.textContent = `Add "${track.title}" to:`;
    el.modalPlList.innerHTML = '';

    if (state.playlists.length === 0) {
      el.modalPlList.innerHTML = '<p style="color: var(--text-dim); padding: 12px 0;">No playlists created yet. Create one below!</p>';
    } else {
      state.playlists.forEach(pl => {
        const hasTrack = pl.tracks.some(t => t.id === track.id);
        const item = document.createElement('div');
        item.className = 'modal-pl-item';
        item.innerHTML = `
          <div>
            <div class="modal-pl-name">${escapeHtml(pl.name)}</div>
            <div class="modal-pl-tracks-count">${pl.tracks.length} songs</div>
          </div>
          <button class="btn-primary" style="padding: 6px 14px; font-size: 0.8rem;">
            ${hasTrack ? '✓ Added' : '+ Add'}
          </button>
        `;
        item.addEventListener('click', () => {
          addTrackToPlaylist(pl.id, track);
          closeAddToPlaylistModal();
        });
        el.modalPlList.appendChild(item);
      });
    }

    el.addToPlaylistModal.classList.remove('hidden');
  }

  function closeAddToPlaylistModal() {
    el.addToPlaylistModal.classList.add('hidden');
    state.selectedTrackForPlaylist = null;
  }

  el.closeAddToPlModal.addEventListener('click', closeAddToPlaylistModal);

  el.btnQuickCreatePl.addEventListener('click', () => {
    closeAddToPlaylistModal();
    openCreatePlaylistModal();
  });

  el.playerAddPlaylistBtn.addEventListener('click', () => {
    if (state.currentIndex === -1 || !state.queue[state.currentIndex]) {
      showToast('No song currently playing');
      return;
    }
    openAddToPlaylistModal(state.queue[state.currentIndex]);
  });

  // Queue Drawer
  function updateQueueUI() {
    if (el.queueNavCount) el.queueNavCount.textContent = state.queue.length;
    el.queueList.innerHTML = '';
    if (state.queue.length === 0) {
      el.queueList.innerHTML = `
        <div class="empty-state-card" style="margin: 32px 0; padding: 32px 14px; border: none; background: transparent;">
          <svg class="empty-state-icon" viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>
          <h4 class="empty-state-title" style="font-size: 0.95rem;">Queue is empty</h4>
          <p class="empty-state-desc" style="font-size: 0.78rem;">Play any song to queue it up next.</p>
        </div>
      `;
      return;
    }

    state.queue.forEach((track, i) => {
      const item = document.createElement('div');
      item.className = `queue-item ${i === state.currentIndex ? 'active' : ''}`;
      item.innerHTML = `
        <img class="queue-thumb" src="${escapeHtml(track.thumbnail)}" alt="" loading="lazy" decoding="async" />
        <div class="queue-info">
          <div class="queue-title">${escapeHtml(track.title)}</div>
          <div class="queue-artist">${escapeHtml(track.artist)}</div>
        </div>
        <button class="queue-remove-btn" title="Remove" data-index="${i}">&times;</button>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.classList.contains('queue-remove-btn')) return;
        playTrackAtIndex(i);
      });

      item.querySelector('.queue-remove-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        removeTrackFromQueue(i);
      });

      el.queueList.appendChild(item);
    });
  }

  function removeTrackFromQueue(index) {
    if (index === state.currentIndex) {
      playNext();
    }
    state.queue.splice(index, 1);
    if (index < state.currentIndex) {
      state.currentIndex--;
    }
    updateQueueUI();
  }

  el.btnToggleQueue.addEventListener('click', () => {
    el.queueDrawer.classList.toggle('hidden');
    el.btnToggleQueue.classList.toggle('active', !el.queueDrawer.classList.contains('hidden'));
  });

  el.closeQueueBtn.addEventListener('click', () => {
    el.queueDrawer.classList.add('hidden');
    el.btnToggleQueue.classList.remove('active');
  });



  // ==========================================
  // 7. Song Card Generator
  // ==========================================
  function createSongCard(track, index, listRef, isPlaylistView = false, playlistId = null) {
    track = normalizeTrackMetadata(track);
    const card = document.createElement('div');
    const isCurrent = state.queue[state.currentIndex]?.id === track.id;
    card.className = `song-card ${isCurrent ? 'is-playing' : ''}`;
    card.dataset.trackId = track.id;
    const isLiked = state.likedSongs.some(t => t.id === track.id);

    const safeTitle = escapeHtml(track.title);
    const safeArtist = escapeHtml(track.artist);
    const safeThumb = escapeHtml(track.thumbnail);
    const safeId = escapeHtml(track.id);

    card.innerHTML = `
      <div class="card-thumb-wrapper song-thumb-wrapper">
        <img class="song-card-img" src="${safeThumb}" alt="${safeTitle}" loading="lazy" decoding="async" />
        <span class="card-duration-tag">${typeof track.duration === 'number' ? formatTime(track.duration) : escapeHtml(track.duration || '3:30')}</span>
        <div class="card-playing-eq ${isCurrent ? '' : 'hidden'}">
          <span></span><span></span><span></span>
        </div>
        <button class="card-play-btn" title="Play">
          <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
        </button>
      </div>
      <div class="card-info song-info">
        <div class="card-title song-title" title="${safeTitle}">${safeTitle}</div>
        <div class="card-artist song-artist" title="${safeArtist}">${safeArtist}</div>
      </div>
      <div class="card-actions">
        <button class="card-btn-icon ${isLiked ? 'liked' : ''}" data-song-id="${safeId}" title="Like">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
        </button>
        <button class="card-btn-icon add-playlist-btn" title="Add to Playlist">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 11H5M19 16H5M11 6H5M19 6h-4"></path></svg>
        </button>
        ${isPlaylistView ? `
          <button class="card-btn-icon remove-pl-track-btn" title="Remove from this playlist">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        ` : `
          <button class="card-btn-icon add-queue-btn" title="Add to Queue">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          </button>
        `}
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.card-btn-icon')) return;
      setQueueAndPlay(listRef, index);
    });

    card.querySelector('.card-btn-icon[data-song-id]').addEventListener('click', (e) => {
      e.stopPropagation();
      toggleLikeTrack(track);
    });

    card.querySelector('.add-playlist-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      openAddToPlaylistModal(track);
    });

    if (isPlaylistView) {
      card.querySelector('.remove-pl-track-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        removeTrackFromPlaylist(playlistId, track.id);
      });
    } else {
      card.querySelector('.add-queue-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        state.queue.push(track);
        updateQueueUI();
        showToast(`Added to queue: ${track.title}`);
      });
    }

    return card;
  }

  // Initial Catalog Loader
  async function loadInitialCatalog() {
    try {
      const safeFetchTrending = async (lang) => {
        try {
          const res = await fetch(`/api/trending?lang=${lang}`);
          if (res.ok) return await res.json();
          return { tracks: [] };
        } catch {
          return { tracks: [] };
        }
      };

      const [telRes, hinRes, engRes] = await Promise.all([
        safeFetchTrending('telugu'),
        safeFetchTrending('hindi'),
        safeFetchTrending('english')
      ]);

      state.allTelugu = telRes.tracks || [];
      state.allHindi = hinRes.tracks || [];
      state.allEnglish = engRes.tracks || [];

      // Seed starter playlist if empty
      const starterPl = state.playlists.find(p => p.id === 'pl_favorites_telugu');
      if (starterPl && starterPl.tracks.length === 0 && state.allTelugu.length > 0) {
        starterPl.tracks = state.allTelugu.slice(0, 4);
        savePlaylists();
      }

      renderHomeGrids();
      renderTop50Section(false);
      renderQuickPicksSection();
      renderFeaturedSection();
      renderCuratedPlaylists();
      if (state.activeView === 'home') {
        setHeroSectionHeader('Top', 'Trending', 'Playlist', false, false);
        el.heroBanner.classList.add('hidden');
        if (el.quickPicksSection) el.quickPicksSection.classList.remove('hidden');
        if (el.featuredSection) el.featuredSection.classList.remove('hidden');
        if (el.curatedMixesSection) el.curatedMixesSection.classList.remove('hidden');
        if (el.moodPlaylistsSection) el.moodPlaylistsSection.classList.remove('hidden');
      }

      // Seed idle Right Panel Now-Playing card art/title from top catalog track if queue is empty
      if (state.queue.length === 0) {
        const previewTrack = state.allEnglish[0] || state.allHindi[0] || state.allTelugu[0];
        if (previewTrack) {
          const norm = normalizeTrackMetadata(previewTrack);
          const thumbSrc = norm.thumbnail || `https://i.ytimg.com/vi/${norm.id}/hqdefault.jpg`;
          if (el.rpTitle) el.rpTitle.textContent = norm.title;
          if (el.rpArtist) el.rpArtist.textContent = norm.artist;
          if (el.rpThumb) el.rpThumb.src = thumbSrc;
          if (el.rpBgBlur) el.rpBgBlur.src = thumbSrc;
          if (el.rpTotalDuration) el.rpTotalDuration.textContent = typeof norm.duration === 'number' ? formatTime(norm.duration) : (norm.duration || '3:20');
          updateArtworkGradientWash(thumbSrc, norm);
        }
      }
    } catch (err) {
      console.error('Failed to load initial songs:', err);
      showToast('Could not load songs. Check server connection.');
    }
  }

  function renderHomeGrids() {
    el.teluguGrid.innerHTML = '';
    el.hindiGrid.innerHTML = '';
    el.englishGrid.innerHTML = '';

    // Remove existing shelf buttons if any
    document.querySelectorAll('.btn-shelf-more').forEach(b => b.remove());

    state.allTelugu.forEach((track, idx) => {
      el.teluguGrid.appendChild(createSongCard(track, idx, state.allTelugu));
    });
    if (state.allTelugu.length > 6) {
      const moreBtn = document.createElement('button');
      moreBtn.className = 'btn-shelf-more';
      moreBtn.innerHTML = `<span>Explore all ${state.allTelugu.length} Telugu Blockbusters</span> &rarr;`;
      moreBtn.addEventListener('click', () => switchView('telugu'));
      el.teluguSection.appendChild(moreBtn);
    }

    state.allHindi.forEach((track, idx) => {
      el.hindiGrid.appendChild(createSongCard(track, idx, state.allHindi));
    });
    if (state.allHindi.length > 6) {
      const moreBtn = document.createElement('button');
      moreBtn.className = 'btn-shelf-more';
      moreBtn.innerHTML = `<span>Explore all ${state.allHindi.length} Bollywood Hits</span> &rarr;`;
      moreBtn.addEventListener('click', () => switchView('hindi'));
      el.hindiSection.appendChild(moreBtn);
    }

    state.allEnglish.forEach((track, idx) => {
      el.englishGrid.appendChild(createSongCard(track, idx, state.allEnglish));
    });
    if (state.allEnglish.length > 6) {
      const moreBtn = document.createElement('button');
      moreBtn.className = 'btn-shelf-more';
      moreBtn.innerHTML = `<span>Explore all ${state.allEnglish.length} Global Hits</span> &rarr;`;
      moreBtn.addEventListener('click', () => switchView('english'));
      el.englishSection.appendChild(moreBtn);
    }
  }

  let isTop50Expanded = false;
  function getTop50Pool() {
    const interleaved = [];
    const maxLen = Math.max(state.allEnglish.length, state.allHindi.length, state.allTelugu.length);
    for (let i = 0; i < maxLen; i++) {
      if (state.allEnglish[i]) interleaved.push(normalizeTrackMetadata(state.allEnglish[i]));
      if (state.allHindi[i]) interleaved.push(normalizeTrackMetadata(state.allHindi[i]));
      if (state.allTelugu[i]) interleaved.push(normalizeTrackMetadata(state.allTelugu[i]));
    }
    const seen = new Set();
    return interleaved.filter(t => {
      const tid = t.id || t.videoId;
      if (!tid || seen.has(tid)) return false;
      seen.add(tid);
      return true;
    });
  }

  function renderTop50Section(expanded = isTop50Expanded) {
    if (!el.top50Rows) return;
    isTop50Expanded = expanded;
    const pool = getTop50Pool();
    const limit = expanded ? Math.min(20, pool.length) : Math.min(5, pool.length);
    const items = pool.slice(0, limit);
    el.top50Rows.innerHTML = '';

    if (el.btnTop50SeeAll) {
      el.btnTop50SeeAll.textContent = expanded ? 'Show less' : 'See all';
    }

    items.forEach((track, idx) => {
      const tid = track.id || track.videoId;
      const isLiked = state.likedSongs.some(t => (t.id || t.videoId) === tid);
      const isCurrent = state.queue[state.currentIndex]?.id === tid;
      const dur = typeof track.duration === 'number' ? formatTime(track.duration) : (track.duration || '3:20');
      const thumb = track.thumbnail || `https://i.ytimg.com/vi/${tid}/hqdefault.jpg`;

      const row = document.createElement('div');
      row.className = `top50-row ${isCurrent ? 'is-current' : ''}`;
      row.dataset.trackId = tid;
      row.innerHTML = `
        <span class="top50-num">${String(idx + 1).padStart(2, '0')}</span>
        <div class="top50-song-cell">
          <img class="top50-thumb" src="${escapeHtml(thumb)}" alt="${escapeHtml(track.title)}" loading="lazy" />
          <div class="top50-title-wrap">
            <div class="top50-title" title="${escapeHtml(track.title)}">${escapeHtml(track.title)}</div>
            <div class="top50-mobile-artist">${escapeHtml(track.artist || 'Swarify Artist')}</div>
          </div>
        </div>
        <div class="top50-artist-cell" title="${escapeHtml(track.artist || 'Swarify Artist')}">${escapeHtml(track.artist || 'Swarify Artist')}</div>
        <div class="top50-time-cell">${escapeHtml(dur)}</div>
        <button type="button" class="top50-like-btn ${isLiked ? 'liked' : ''}" data-song-id="${escapeHtml(tid)}" title="Like Song" aria-label="Like song">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
        </button>
        <button type="button" class="top50-more-btn" title="Add to Playlist" aria-label="Add to Playlist">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><circle cx="12" cy="5" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="12" cy="19" r="1.8"></circle></svg>
        </button>
      `;

      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        setQueueAndPlay(pool, idx);
      });
      row.querySelector('.top50-like-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleLikeTrack(track);
      });
      row.querySelector('.top50-more-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        openAddToPlaylistModal(track);
      });

      el.top50Rows.appendChild(row);
    });
  }

  function renderQuickPicksSection() {
    if (!el.quickPicksGrid) return;
    const pool = getTop50Pool();
    const picks = pool.slice(0, 8);
    el.quickPicksGrid.innerHTML = '';

    picks.forEach((track, idx) => {
      const pill = document.createElement('div');
      pill.className = 'quick-pick-pill';
      pill.dataset.trackId = track.id;
      if (state.currentTrack && state.currentTrack.id === track.id) {
        pill.classList.add('is-playing');
      }
      pill.setAttribute('role', 'button');
      pill.setAttribute('tabindex', '0');
      const subText = track.artist || track.album || '';
      pill.title = subText ? `${track.title} — ${subText}` : track.title;
      pill.setAttribute('aria-label', `Play ${track.title}${subText ? ' by ' + subText : ''}`);

      pill.innerHTML = `
        <span class="quick-pick-thumb-wrap">
          <img class="quick-pick-thumb" src="${escapeHtml(track.thumbnail)}" alt="${escapeHtml(track.title)}" loading="lazy" decoding="async" />
        </span>
        <div class="quick-pick-meta">
          <div class="quick-pick-title">${escapeHtml(track.title)}</div>
          <div class="quick-pick-artist">${escapeHtml(subText)}</div>
        </div>
        <div class="quick-pick-action">
          <button type="button" class="quick-pick-play" aria-label="Play ${escapeHtml(track.title)}">
            <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
          </button>
          <div class="quick-pick-eq" aria-hidden="true">
            <span></span><span></span><span></span>
          </div>
        </div>
      `;

      const handleActivate = () => setQueueAndPlay(picks, idx);
      pill.addEventListener('click', handleActivate);
      pill.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleActivate();
        }
      });

      el.quickPicksGrid.appendChild(pill);
    });
  }

  let featuredAutoTimer = null;
  let featuredPaused = false;
  let featuredActiveIndex = 0;

  function scrollFeaturedTo(idx) {
    if (!el.featuredTrack) return;
    const cards = el.featuredTrack.querySelectorAll('.featured-hero-card');
    if (!cards.length) return;
    const targetIdx = ((idx % cards.length) + cards.length) % cards.length;
    featuredActiveIndex = targetIdx;
    const card = cards[targetIdx];
    el.featuredTrack.scrollTo({
      left: card.offsetLeft,
      behavior: 'smooth'
    });
    updateFeaturedDotsUI();
  }

  function updateFeaturedDotsUI() {
    if (!el.featuredDots) return;
    el.featuredDots.querySelectorAll('.featured-dot').forEach((dot, i) => {
      const isAct = i === featuredActiveIndex;
      dot.classList.toggle('active', isAct);
      dot.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });
  }

  function startFeaturedAutoAdvance() {
    if (featuredAutoTimer) clearInterval(featuredAutoTimer);
    featuredAutoTimer = setInterval(() => {
      if (featuredPaused || document.hidden || state.activeView !== 'home') return;
      const count = el.featuredTrack ? el.featuredTrack.querySelectorAll('.featured-hero-card').length : 0;
      if (count > 1) scrollFeaturedTo(featuredActiveIndex + 1);
    }, 6000);
  }

  function renderFeaturedSection() {
    if (!el.featuredTrack || !el.featuredDots) return;
    const tel = (state.allTelugu || []).map(normalizeTrackMetadata);
    const hin = (state.allHindi || []).map(normalizeTrackMetadata);
    const eng = (state.allEnglish || []).map(normalizeTrackMetadata);

    const slides = [
      tel[1] ? {
        eyebrow: 'TRENDING IN TELUGU',
        accent: '#6ee7b7',
        title: tel[1].title,
        subtitle: `${tel[1].artist} — Devara Blockbuster`,
        track: tel[1],
        queue: tel
      } : null,
      eng[0] ? {
        eyebrow: 'NEW RELEASE • SPOTLIGHT',
        accent: '#f9a8d4',
        title: eng[0].title,
        subtitle: `${eng[0].artist} — Global Chart-Topper`,
        track: eng[0],
        queue: eng
      } : null,
      hin[0] ? {
        eyebrow: 'BOLLYWOOD ANTHEMS',
        accent: '#fcd34d',
        title: hin[0].title,
        subtitle: `${hin[0].artist} — Top Romance`,
        track: hin[0],
        queue: hin
      } : null,
      tel[2] ? {
        eyebrow: 'TOLLYWOOD CLASSICS',
        accent: '#93c5fd',
        title: tel[2].title,
        subtitle: `${tel[2].artist} — Sid Sriram Essential`,
        track: tel[2],
        queue: tel
      } : null
    ].filter(Boolean);

    el.featuredTrack.innerHTML = '';
    el.featuredDots.innerHTML = '';
    featuredActiveIndex = 0;

    slides.forEach((s, idx) => {
      const card = document.createElement('div');
      card.className = 'featured-hero-card';
      card.style.setProperty('--feat-accent', s.accent);
      const startIdx = Math.max(0, s.queue.findIndex(t => t.id === s.track.id));

      card.innerHTML = `
        <img class="featured-bg-img" src="${escapeHtml(s.track.thumbnail)}" alt="${escapeHtml(s.title)}" loading="lazy" decoding="async" />
        <div class="featured-card-scrim" aria-hidden="true"></div>
        <div class="featured-content-row">
          <div class="featured-text-col">
            <span class="featured-eyebrow">${escapeHtml(s.eyebrow)}</span>
            <h3 class="featured-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</h3>
            <p class="featured-subtitle" title="${escapeHtml(s.subtitle)}">${escapeHtml(s.subtitle)}</p>
          </div>
          <button type="button" class="featured-play-pill" aria-label="Play ${escapeHtml(s.title)}">
            <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
            <span>Play</span>
          </button>
        </div>
      `;

      const playSlide = () => setQueueAndPlay(s.queue, startIdx);
      card.querySelector('.featured-play-pill')?.addEventListener('click', (e) => {
        e.stopPropagation();
        playSlide();
      });
      card.addEventListener('click', playSlide);
      el.featuredTrack.appendChild(card);

      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `featured-dot ${idx === 0 ? 'active' : ''}`;
      dot.setAttribute('role', 'tab');
      dot.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
      dot.setAttribute('aria-label', `Go to featured slide ${idx + 1}`);
      dot.addEventListener('click', () => {
        scrollFeaturedTo(idx);
        startFeaturedAutoAdvance();
      });
      el.featuredDots.appendChild(dot);
    });

    if (el.featuredSection && !el.featuredSection.dataset.boundCarousel) {
      el.featuredSection.dataset.boundCarousel = '1';
      el.featuredSection.addEventListener('mouseenter', () => { featuredPaused = true; });
      el.featuredSection.addEventListener('mouseleave', () => { featuredPaused = false; });
      el.featuredTrack.addEventListener('scroll', () => {
        const cards = Array.from(el.featuredTrack.querySelectorAll('.featured-hero-card'));
        const curLeft = el.featuredTrack.scrollLeft;
        let bestIdx = 0;
        let bestDist = Infinity;
        cards.forEach((c, i) => {
          const dist = Math.abs(c.offsetLeft - curLeft);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        });
        if (bestIdx !== featuredActiveIndex) {
          featuredActiveIndex = bestIdx;
          updateFeaturedDotsUI();
        }
      }, { passive: true });
    }

    el.featuredTrack.scrollLeft = 0;
    startFeaturedAutoAdvance();
  }

  function dedupeNormalizedTracks(tracks, limit = 12) {
    const seen = new Set();
    const out = [];
    for (const raw of tracks) {
      if (!raw) continue;
      const t = normalizeTrackMetadata(raw);
      const tid = t.id || t.videoId;
      if (!tid || seen.has(tid)) continue;
      seen.add(tid);
      out.push(t);
      if (out.length >= limit) break;
    }
    return out;
  }

  function summarizeArtists(tracks, maxNames = 3) {
    const names = [];
    const seen = new Set();
    for (const t of tracks) {
      const first = (t.artist || '').split(',')[0].trim();
      if (first && !seen.has(first)) {
        seen.add(first);
        names.push(first);
        if (names.length >= maxNames) break;
      }
    }
    return names.length > 0 ? `${names.join(', ')} and more` : `${tracks.length} songs`;
  }

  function buildCuratedPlaylists() {
    const tel = state.allTelugu || [];
    const hin = state.allHindi || [];
    const eng = state.allEnglish || [];
    const pool = getTop50Pool();

    const makeMix = (id, name, badge, description, rawTracks, extra = {}) => {
      const tracks = dedupeNormalizedTracks(rawTracks, 12);
      return {
        id,
        name,
        badge,
        description,
        isCurated: true,
        tracks,
        subtitle: summarizeArtists(tracks, extra.maxArtists || 3),
        ...extra
      };
    };

    const madeForYou = [
      makeMix('curated_daily_mix_1', 'Daily Mix 1', 'MIX 01', 'Top Telugu hits curated for your daily rotation.', [...tel.slice(0, 8), ...pool.slice(0, 4)], {
        coverTitle: 'Daily Mix 1',
        gradient: ['#1f3a2e', '#111613'],
        accent: '#1DB954'
      }),
      makeMix('curated_daily_mix_2', 'Daily Mix 2', 'MIX 02', 'Bollywood melodies & chartbusters made for you.', [...hin.slice(0, 8), ...pool.slice(2, 6)], {
        coverTitle: 'Daily Mix 2',
        gradient: ['#2a2a2a', '#141414'],
        accent: '#ffffff'
      }),
      makeMix('curated_daily_mix_3', 'Daily Mix 3', 'MIX 03', 'Global English pop & chart-toppers.', [...eng.slice(0, 8), ...pool.slice(1, 5)], {
        coverTitle: 'Daily Mix 3',
        gradient: ['#1e2b38', '#111418'],
        accent: '#a7a7a7'
      }),
      makeMix('curated_on_repeat', 'On Repeat', 'REPEAT', 'Your recent plays, liked favorites, and top picks.', [...state.recentlyPlayed, ...state.likedSongs, ...pool.slice(0, 10)], {
        coverTitle: 'On Repeat',
        gradient: ['#262c28', '#121413'],
        accent: '#1DB954'
      }),
      makeMix('curated_all_party', 'Party Mix', 'PARTY', 'Non-stop Telugu, Hindi & English bangers.', [tel[0], hin[1], eng[0], tel[3], hin[0], eng[3], tel[1], hin[4], eng[4], tel[2]], {
        coverTitle: 'Party',
        gradient: ['#2e2a24', '#141311'],
        accent: '#ffffff'
      }),
      makeMix('curated_chill_mix', 'Chill Mix', 'CHILL', 'Laid-back tracks and acoustic grooves across languages.', [...eng.slice(2, 7), ...hin.slice(3, 8), ...tel.slice(3, 7)], {
        coverTitle: 'Chill Mix',
        gradient: ['#22262b', '#121316'],
        accent: '#a7a7a7'
      })
    ].filter(p => p.tracks.length > 0);

    const arijitAndRomance = hin.filter(t => /arijit|shreya|pritam|kesariya|tum hi ho|heeriye|apna bana/i.test(`${t.title} ${t.artist}`));
    const massTelugu = tel.filter(t => /fear|chuttamalle|butta|naatu|kurchi|sooseki|pushpa|devara|anirudh|thaman/i.test(`${t.title} ${t.artist}`));

    const moodVibes = [
      makeMix('curated_tollywood_mass', 'Tollywood Mass & Dance', 'MASS', 'High-energy Telugu beats by Anirudh, Thaman S & DSP.', [...massTelugu, ...tel]),
      makeMix('curated_romantic_evenings', 'Arijit & Romantic Evenings', 'ROMANCE', 'Soulful Bollywood love songs and acoustic evenings.', [...arijitAndRomance, ...hin.slice(2)]),
      makeMix('curated_late_night_chill', 'Late Night Chill', 'CHILL', 'Smooth, atmospheric tracks for late nights.', [...eng.slice(1, 6), ...hin.slice(4, 9), ...tel.slice(4, 7)]),
      makeMix('curated_chartbuster_anthems', 'Chartbuster Anthems', 'HITS', 'Biggest crowd-favorite anthems across languages.', [eng[0], tel[1], hin[0], eng[2], tel[2], hin[2], eng[4], tel[4], hin[3]]),
      makeMix('curated_weekend_drive', 'Weekend Drive Mix', 'DRIVE', 'Feel-good highway soundtrack across Telugu, Hindi & English.', [...tel.slice(5, 10), ...hin.slice(5, 10), ...eng.slice(5, 10), ...pool.slice(6, 12)])
    ].filter(p => p.tracks.length > 0);

    state.curatedPlaylists = [...madeForYou, ...moodVibes];
    return { madeForYou, moodVibes };
  }

  function createMadeForYouCard(pl) {
    const card = document.createElement('div');
    card.className = 'song-card curated-playlist-card made-for-you-card';
    card.dataset.playlistId = pl.id;

    const artistThumbs = [];
    for (const t of pl.tracks) {
      if (t.thumbnail && !artistThumbs.includes(t.thumbnail)) {
        artistThumbs.push(t.thumbnail);
        if (artistThumbs.length >= 3) break;
      }
    }

    const [gradStart, gradEnd] = pl.gradient || ['#1db954', '#121212'];
    const accent = pl.accent || '#1db954';
    const safeName = escapeHtml(pl.name);
    const safeCoverTitle = escapeHtml(pl.coverTitle || pl.name);
    const safeSub = escapeHtml(pl.subtitle);

    card.innerHTML = `
      <div class="card-thumb-wrapper song-thumb-wrapper is-img-loaded mix-cover-box" style="--mix-grad-start: ${escapeHtml(gradStart)}; --mix-grad-end: ${escapeHtml(gradEnd)}; --mix-accent: ${escapeHtml(accent)};">
        <div class="mix-circle-collage" aria-hidden="true">
          ${artistThumbs.map((src, i) => `
            <span class="mix-circle-photo mix-circle-${i + 1}">
              <img src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async" />
              <span class="mix-circle-scrim"></span>
            </span>
          `).join('')}
        </div>
        <div class="mix-cover-vignette" aria-hidden="true"></div>
        <div class="mix-cover-label">${safeCoverTitle}</div>
        <button class="card-play-btn" title="Play ${safeName}" aria-label="Play ${safeName}">
          <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
        </button>
      </div>
      <div class="card-info song-info">
        <div class="card-title song-title" title="${safeName}">${safeName}</div>
        <div class="card-artist song-artist" title="${safeSub}">${safeSub}</div>
      </div>
    `;

    card.querySelector('.card-play-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (pl.tracks.length > 0) setQueueAndPlay(pl.tracks, 0);
    });

    card.addEventListener('click', () => {
      viewPlaylist(pl.id);
    });

    return card;
  }

  function pickUniquePlaylistCover(tracks, usedCovers) {
    const candidates = tracks.map(t => t && t.thumbnail).filter(Boolean);
    if (candidates.length === 0) return '';
    const unused = candidates.filter(src => !usedCovers.has(src));
    const pool = unused.length > 0 ? unused : candidates;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    usedCovers.add(chosen);
    return chosen;
  }

  function createCuratedPlaylistCard(pl, usedCovers = new Set()) {
    const card = document.createElement('div');
    card.className = 'song-card curated-playlist-card';
    card.dataset.playlistId = pl.id;

    const cover = pickUniquePlaylistCover(pl.tracks, usedCovers);
    const fallbackCover = (pl.tracks.find(t => t && t.thumbnail && t.thumbnail !== cover) || pl.tracks[0])?.thumbnail || '';
    const safeName = escapeHtml(pl.name);
    const safeSub = escapeHtml(pl.subtitle);
    const safeBadge = escapeHtml(pl.badge);

    card.innerHTML = `
      <div class="card-thumb-wrapper song-thumb-wrapper">
        <img class="song-card-img" src="${escapeHtml(cover)}" alt="${safeName}" loading="lazy" decoding="async" />
        <span class="playlist-card-badge">${safeBadge}</span>
        <button class="card-play-btn" title="Play ${safeName}" aria-label="Play ${safeName}">
          <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
        </button>
      </div>
      <div class="card-info song-info">
        <div class="card-title song-title" title="${safeName}">${safeName}</div>
        <div class="card-artist song-artist" title="${safeSub}">${safeSub}</div>
      </div>
    `;

    const imgEl = card.querySelector('.song-card-img');
    if (imgEl && fallbackCover) {
      imgEl.addEventListener('error', () => {
        if (imgEl.dataset.fallbackApplied) return;
        imgEl.dataset.fallbackApplied = '1';
        imgEl.src = fallbackCover;
      });
    }

    card.querySelector('.card-play-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (pl.tracks.length > 0) setQueueAndPlay(pl.tracks, 0);
    });

    card.addEventListener('click', () => {
      viewPlaylist(pl.id);
    });

    return card;
  }

  function updateMixCarouselArrows() {
    if (!el.curatedMixesGrid) return;
    const { scrollLeft, scrollWidth, clientWidth } = el.curatedMixesGrid;
    if (el.btnMixesPrev) el.btnMixesPrev.disabled = scrollLeft <= 4;
    if (el.btnMixesNext) el.btnMixesNext.disabled = scrollLeft + clientWidth >= scrollWidth - 4;
  }

  function renderCuratedPlaylists() {
    const { madeForYou, moodVibes } = buildCuratedPlaylists();
    const usedCovers = new Set();
    if (el.curatedMixesGrid) {
      el.curatedMixesGrid.innerHTML = '';
      madeForYou.forEach(pl => el.curatedMixesGrid.appendChild(createMadeForYouCard(pl)));
      requestAnimationFrame(updateMixCarouselArrows);
    }
    if (el.moodPlaylistsGrid) {
      el.moodPlaylistsGrid.innerHTML = '';
      moodVibes.forEach(pl => el.moodPlaylistsGrid.appendChild(createCuratedPlaylistCard(pl, usedCovers)));
    }
  }

  function setHeroSectionHeader(kicker, heading, tag, showHeader = true, showTop50 = false) {
    if (el.heroSectionHeader) el.heroSectionHeader.classList.toggle('hidden', !showHeader);
    if (el.heroKicker) el.heroKicker.textContent = kicker;
    if (el.heroSectionHeading) el.heroSectionHeading.textContent = heading;
    if (el.heroTag) el.heroTag.textContent = tag;
    if (el.globalTop50Section) el.globalTop50Section.classList.toggle('hidden', !showTop50);
  }

  // Search & Suggestions with 250ms Debounce & AbortController
  let searchDebounce;
  let currentSearchAbortController = null;
  let currentSuggestionsAbortController = null;

  el.searchInput.addEventListener('input', function() {
    const query = el.searchInput.value.trim();
    if (el.sidebarSearchInput && el.sidebarSearchInput.value !== el.searchInput.value) {
      el.sidebarSearchInput.value = el.searchInput.value;
    }
    if (el.sidebarClearSearch) el.sidebarClearSearch.classList.toggle('hidden', query.length === 0);
    el.clearSearchBtn.classList.toggle('hidden', query.length === 0);

    if (query.length === 0) {
      el.suggestionsDropdown.classList.add('hidden');
      if (el.sidebarSuggestionsDropdown) el.sidebarSuggestionsDropdown.classList.add('hidden');
      if (currentSuggestionsAbortController) {
        currentSuggestionsAbortController.abort();
        currentSuggestionsAbortController = null;
      }
      return;
    }

    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => {
      fetchSuggestions(query);
      if (query.length >= 3) {
        performSearch(query);
      }
    }, 450);
  });

  el.searchInput.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      const q = el.searchInput.value.trim();
      if (q) {
        clearTimeout(searchDebounce);
        hideAllSuggestions();
        performSearch(q);
      }
    }
  });

  el.clearSearchBtn.addEventListener('click', function() {
    el.searchInput.value = '';
    if (el.sidebarSearchInput) el.sidebarSearchInput.value = '';
    if (el.sidebarClearSearch) el.sidebarClearSearch.classList.add('hidden');
    el.clearSearchBtn.classList.add('hidden');
    hideAllSuggestions();
    if (currentSearchAbortController) {
      currentSearchAbortController.abort();
      currentSearchAbortController = null;
    }
    switchView('home');
  });

  if (el.sidebarSearchInput) {
    el.sidebarSearchInput.addEventListener('input', function() {
      el.searchInput.value = el.sidebarSearchInput.value;
      el.searchInput.dispatchEvent(new Event('input'));
    });
    el.sidebarSearchInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        const q = el.sidebarSearchInput.value.trim();
        if (q) {
          clearTimeout(searchDebounce);
          hideAllSuggestions();
          performSearch(q);
        }
      }
    });
  }

  if (el.sidebarClearSearch) {
    el.sidebarClearSearch.addEventListener('click', function() {
      el.clearSearchBtn.click();
    });
  }

  async function fetchSuggestions(query) {
    if (currentSuggestionsAbortController) {
      currentSuggestionsAbortController.abort();
    }
    currentSuggestionsAbortController = new AbortController();
    try {
      const res = await fetch(`/api/suggestions?q=${encodeURIComponent(query)}`, {
        signal: currentSuggestionsAbortController.signal
      });
      const data = await res.json();
      if (data.suggestions && data.suggestions.length > 0) {
        renderSuggestions(data.suggestions);
      } else {
        hideAllSuggestions();
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        hideAllSuggestions();
      }
    } finally {
      currentSuggestionsAbortController = null;
    }
  }

  function hideAllSuggestions() {
    if (el.suggestionsDropdown) el.suggestionsDropdown.classList.add('hidden');
    if (el.sidebarSuggestionsDropdown) el.sidebarSuggestionsDropdown.classList.add('hidden');
  }

  function renderSuggestions(sugs) {
    const targets = [el.suggestionsDropdown, el.sidebarSuggestionsDropdown].filter(Boolean);
    targets.forEach(dropEl => {
      dropEl.innerHTML = '';
      sugs.forEach(text => {
        const item = document.createElement('div');
        item.className = 'suggestion-item';
        item.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <span>${escapeHtml(text)}</span>
        `;
        item.addEventListener('click', () => {
          el.searchInput.value = text;
          if (el.sidebarSearchInput) el.sidebarSearchInput.value = text;
          el.clearSearchBtn.classList.remove('hidden');
          if (el.sidebarClearSearch) el.sidebarClearSearch.classList.remove('hidden');
          hideAllSuggestions();
          performSearch(text);
        });
        dropEl.appendChild(item);
      });
      dropEl.classList.remove('hidden');
    });
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-container') && !e.target.closest('.sidebar-search-wrap')) {
      hideAllSuggestions();
    }
  });

  function renderSearchSkeletons(query) {
    document.body.classList.remove('is-playlist-view');
    if (el.globalTop50Section) el.globalTop50Section.classList.add('hidden');
    if (el.quickPicksSection) el.quickPicksSection.classList.add('hidden');
    if (el.featuredSection) el.featuredSection.classList.add('hidden');
    if (el.curatedMixesSection) el.curatedMixesSection.classList.add('hidden');
    if (el.moodPlaylistsSection) el.moodPlaylistsSection.classList.add('hidden');
    if (el.homeTopHero) el.homeTopHero.classList.add('hidden');
    let existingSearch = document.getElementById('search-results-section');
    if (!existingSearch) {
      existingSearch = document.createElement('div');
      existingSearch.className = 'content-section';
      existingSearch.id = 'search-results-section';
      el.songsContainer.prepend(existingSearch);
    }
    existingSearch.classList.remove('hidden');
    existingSearch.innerHTML = `
      <div class="section-header">
        <div class="section-title-group">
          <h2>Searching for "${escapeHtml(query)}"...</h2>
          <span class="section-subtitle">Finding top music tracks</span>
        </div>
      </div>
      <div class="song-grid">
        ${Array.from({ length: 8 }).map(() => `
          <div class="skeleton-card">
            <div class="skeleton-thumb-box shimmer"></div>
            <div class="skeleton-info">
              <div class="skeleton-line shimmer"></div>
              <div class="skeleton-line shimmer short"></div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
  }

  async function performSearch(query) {
    if (currentSearchAbortController) {
      currentSearchAbortController.abort();
    }
    currentSearchAbortController = new AbortController();

    // Render skeleton placeholders immediately for zero layout shift (CLS)
    renderSearchSkeletons(query);

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
        signal: currentSearchAbortController.signal
      });
      const data = await res.json();
      const results = data.results || [];
      renderSearchResultsView(query, results);
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Search failed:', err);
        showToast('Search failed. Please try again.');
      }
    } finally {
      currentSearchAbortController = null;
    }
  }

  function renderSearchResultsView(query, results) {
    document.body.classList.remove('is-playlist-view');
    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
    if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');
    setHeroSectionHeader('Search', 'Results', 'Search Mix', true, false);
    el.heroBanner.classList.remove('hidden');

    el.heroTitle.textContent = `Search: "${query}"`;
    el.heroDesc.textContent = `Found ${results.length} songs. Click any track to stream instantly.`;
    
    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();
    const prevSearch = document.getElementById('search-results-section');
    if (prevSearch) prevSearch.remove();

    const searchSection = document.createElement('div');
    searchSection.className = 'content-section';
    searchSection.id = 'search-results-section';
    searchSection.innerHTML = `
      <div class="section-header">
        <div class="section-title-group">
          <h2>Search Results</h2>
          <span class="section-subtitle">${results.length} songs found</span>
        </div>
      </div>
      <div class="song-grid" id="search-grid"></div>
    `;

    el.songsContainer.appendChild(searchSection);
    const searchGrid = document.getElementById('search-grid');

    if (results.length === 0) {
      searchGrid.innerHTML = `
        <div class="empty-state-card">
          <svg class="empty-state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
          <h4 class="empty-state-title">No songs found for "${escapeHtml(query)}"</h4>
          <p class="empty-state-desc">Try checking your spelling or searching for another artist, movie, or song title.</p>
          <button class="btn-secondary" id="btn-clear-search-view" style="padding: 9px 22px; font-size: 0.85rem;">Clear Search</button>
        </div>
      `;
      document.getElementById('btn-clear-search-view')?.addEventListener('click', () => {
        el.clearSearchBtn.click();
      });
      return;
    }

    results.forEach((track, idx) => {
      searchGrid.appendChild(createSongCard(track, idx, results));
    });

    el.heroPlayAllBtn.onclick = () => setQueueAndPlay(results, 0);
    el.heroShuffleBtn.onclick = () => {
      state.isShuffle = true;
      el.btnShuffle.classList.add('active');
      const randIdx = Math.floor(Math.random() * results.length);
      setQueueAndPlay(results, randIdx);
    };
  }

  // Views & Tabs
  function switchView(viewName, fromHistory = false) {
    if (viewName === 'settings') {
      openSettingsModal();
      return;
    }
    state.activeView = viewName;
    state.activePlaylistId = null;
    if (!fromHistory && viewName !== 'queue-view') {
      pushNavHistory(viewName, null);
    }
    document.body.classList.remove('is-playlist-view');

    if (el.mainView) {
      el.mainView.classList.toggle('is-home', viewName === 'home');
    }

    el.navItems.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.playlist-nav-item').forEach(btn => {
      btn.classList.remove('active');
    });
    document.querySelectorAll('.mobile-nav-tab').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.view === viewName);
    });

    // Bidirectional language filter chips synchronization
    const chipTarget = (viewName === 'home') ? 'all' : (['telugu', 'hindi', 'english', 'podcasts'].includes(viewName) ? viewName : null);
    el.filterChips.forEach(chip => {
      const match = Boolean(chipTarget && chip.dataset.lang === chipTarget);
      chip.classList.toggle('active', match);
      chip.setAttribute('aria-selected', match ? 'true' : 'false');
    });

    if (el.homeTopHero) {
      el.homeTopHero.classList.toggle('hidden', !['home', 'telugu', 'hindi', 'english', 'podcasts'].includes(viewName));
    }

    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();
    const prevSearch = document.getElementById('search-results-section');
    if (prevSearch) prevSearch.remove();

    if (el.quickPicksSection) {
      el.quickPicksSection.classList.toggle('hidden', viewName !== 'home');
    }
    if (el.featuredSection) {
      el.featuredSection.classList.toggle('hidden', viewName !== 'home');
    }
    if (el.curatedMixesSection) {
      el.curatedMixesSection.classList.toggle('hidden', viewName !== 'home');
    }
    if (el.moodPlaylistsSection) {
      el.moodPlaylistsSection.classList.toggle('hidden', viewName !== 'home');
    }

    if (viewName === 'home') {
      setHeroSectionHeader('Top', 'Trending', 'Playlist', false, false);
      el.heroBanner.classList.add('hidden');
      el.heroTitle.textContent = 'Top Hits Of The Week';
      el.heroDesc.textContent = 'Stream top Telugu, Hindi & English chartbusters ad-free in crystal clarity.';
      if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');
      el.teluguSection.classList.remove('hidden');
      el.hindiSection.classList.remove('hidden');
      el.englishSection.classList.remove('hidden');

      const allCombined = [...state.allEnglish, ...state.allHindi, ...state.allTelugu];
      el.heroPlayAllBtn.onclick = () => setQueueAndPlay(allCombined, 0);
      el.heroShuffleBtn.onclick = () => {
        state.isShuffle = true;
        el.btnShuffle.classList.add('active');
        if (el.rpBtnShuffle) el.rpBtnShuffle.classList.add('active');
        const randIdx = Math.floor(Math.random() * allCombined.length);
        setQueueAndPlay(allCombined, randIdx);
      };
    } else {
      if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');
    }

    if (viewName === 'all-playlists') {
      setHeroSectionHeader('Library', 'Your Playlists', 'Collection', true, false);
      renderAllPlaylistsView();
    } else if (viewName === 'telugu') {
      setHeroSectionHeader('Regional', 'Telugu Hits', 'Featured Playlist', true, false);
      el.heroBanner.classList.remove('hidden');
      el.heroTitle.textContent = 'Telugu Blockbuster Hits (తెలుగు)';
      el.heroDesc.textContent = 'Devara, Pushpa 2, Ala Vaikunthapurramuloo, RRR, Anirudh, Thaman, DSP and more.';
      el.teluguSection.classList.remove('hidden');
      el.hindiSection.classList.add('hidden');
      el.englishSection.classList.add('hidden');

      el.heroPlayAllBtn.onclick = () => setQueueAndPlay(state.allTelugu, 0);
      el.heroShuffleBtn.onclick = () => {
        state.isShuffle = true;
        el.btnShuffle.classList.add('active');
        if (el.rpBtnShuffle) el.rpBtnShuffle.classList.add('active');
        setQueueAndPlay(state.allTelugu, Math.floor(Math.random() * state.allTelugu.length));
      };
    } else if (viewName === 'hindi') {
      setHeroSectionHeader('Regional', 'Hindi Hits', 'Featured Playlist', true, false);
      el.heroBanner.classList.remove('hidden');
      el.heroTitle.textContent = 'Bollywood Top Hits';
      el.heroDesc.textContent = 'Arijit Singh, Pritam, Shreya Ghoshal, Sachin-Jigar and romantic melodies.';
      el.teluguSection.classList.add('hidden');
      el.hindiSection.classList.remove('hidden');
      el.englishSection.classList.add('hidden');

      el.heroPlayAllBtn.onclick = () => setQueueAndPlay(state.allHindi, 0);
      el.heroShuffleBtn.onclick = () => {
        state.isShuffle = true;
        el.btnShuffle.classList.add('active');
        if (el.rpBtnShuffle) el.rpBtnShuffle.classList.add('active');
        setQueueAndPlay(state.allHindi, Math.floor(Math.random() * state.allHindi.length));
      };
    } else if (viewName === 'english') {
      setHeroSectionHeader('Global', 'English Hits', 'Featured Playlist', true, false);
      el.heroBanner.classList.remove('hidden');
      el.heroTitle.textContent = 'Global English Chartbusters';
      el.heroDesc.textContent = 'The Weeknd, Taylor Swift, Ed Sheeran, Harry Styles, Dua Lipa and Billboard Top 50.';
      el.teluguSection.classList.add('hidden');
      el.hindiSection.classList.add('hidden');
      el.englishSection.classList.remove('hidden');

      el.heroPlayAllBtn.onclick = () => setQueueAndPlay(state.allEnglish, 0);
      el.heroShuffleBtn.onclick = () => {
        state.isShuffle = true;
        el.btnShuffle.classList.add('active');
        if (el.rpBtnShuffle) el.rpBtnShuffle.classList.add('active');
        setQueueAndPlay(state.allEnglish, Math.floor(Math.random() * state.allEnglish.length));
      };
    } else if (viewName === 'podcasts') {
      setHeroSectionHeader('Discover', 'Podcasts', 'Audio Shows', false, false);
      renderPodcastsView();
    } else if (viewName === 'liked') {
      setHeroSectionHeader('Library', 'Liked Songs', 'Favorites', true, false);
      renderLikedView();
    } else if (viewName === 'recently-played') {
      setHeroSectionHeader('History', 'Recently Played', 'Listening Log', true, false);
      renderRecentlyPlayedView();
    } else if (viewName === 'settings') {
      openSettingsModal();
    } else if (viewName === 'search' || viewName === 'search-view') {
      setHeroSectionHeader('Discover', 'Browse & Search', 'Explore', true, false);
      if (el.searchInput) {
        el.searchInput.focus();
        if (!el.searchInput.value.trim()) renderBrowseGenresView();
      }
    } else if (viewName === 'queue-view') {
      el.queueDrawer.classList.remove('hidden');
      el.btnToggleQueue.classList.add('active');
    }
  }

  
  function renderPodcastsView() {
    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
    if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');
    el.heroBanner.classList.add('hidden');

    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();
    const prevSearch = document.getElementById('search-results-section');
    if (prevSearch) prevSearch.remove();

    const section = document.createElement('div');
    section.className = 'content-section';
    section.id = 'custom-view-section';
    section.innerHTML = `
      <div class="empty-state-card">
        <svg class="empty-state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>
        <h4 class="empty-state-title">Podcasts &amp; Audio Shows</h4>
        <p class="empty-state-desc">Podcast feeds are coming soon. Meanwhile, explore Telugu, Hindi, and English music mixes.</p>
        <button type="button" class="btn-secondary" id="btn-podcasts-back-all" style="padding: 9px 22px; font-size: 0.85rem;">Explore All Music</button>
      </div>
    `;
    el.songsContainer.appendChild(section);
    document.getElementById('btn-podcasts-back-all')?.addEventListener('click', () => switchView('home'));
  }

  function renderRecentlyPlayedView() {
    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
    if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');

    el.heroBanner.classList.remove('hidden');
    el.heroTitle.textContent = 'Recently Played';
    el.heroDesc.textContent = `${state.recentlyPlayed.length} songs recently streamed on this device.`;

    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();
    const prevSearch = document.getElementById('search-results-section');
    if (prevSearch) prevSearch.remove();

    const section = document.createElement('div');
    section.className = 'content-section';
    section.id = 'custom-view-section';
    section.innerHTML = `
      <div class="section-header" style="margin-bottom: 20px;">
        <div class="section-title-group">
          <h2>Listening History</h2>
          <span class="section-subtitle">${state.recentlyPlayed.length} tracks</span>
        </div>
        ${state.recentlyPlayed.length > 0 ? '<button class="btn-secondary" id="btn-clear-recents" style="padding: 6px 16px; font-size: 0.78rem;">Clear History</button>' : ''}
      </div>
      <div class="sp-tracklist-section" style="background: transparent; padding: 0;">
        <div class="sp-tracklist-header-desktop">
          <span class="sp-th-index">#</span>
          <span class="sp-th-title">Title</span>
          <span class="sp-th-album">Album</span>
          <span class="sp-th-duration">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
          </span>
        </div>
        <div class="sp-tracklist-container" id="recent-rows-container"></div>
      </div>
    `;
    el.songsContainer.appendChild(section);

    const rowsContainer = document.getElementById('recent-rows-container');
    if (state.recentlyPlayed.length === 0) {
      rowsContainer.innerHTML = '<div style="padding: 40px; text-align: center; color: var(--text-dim); font-size: 0.9rem;">No recently played songs yet. Start streaming to populate your history!</div>';
    } else {
      state.recentlyPlayed.forEach((track, idx) => {
        const row = createSpotifyTrackRow(track, idx, state.recentlyPlayed, null);
        rowsContainer.appendChild(row);
      });
    }

    document.getElementById('btn-clear-recents')?.addEventListener('click', () => {
      state.recentlyPlayed = [];
      localStorage.removeItem('swarify_recently_played');
      if (el.recentCount) el.recentCount.textContent = '0';
      renderRecentlyPlayedView();
      showToast('Listening history cleared');
    });

    el.heroPlayAllBtn.onclick = () => {
      if (state.recentlyPlayed.length > 0) setQueueAndPlay(state.recentlyPlayed, 0);
    };
    el.heroShuffleBtn.onclick = () => {
      if (state.recentlyPlayed.length > 0) {
        state.isShuffle = true;
        el.btnShuffle.classList.add('active');
        setQueueAndPlay(state.recentlyPlayed, Math.floor(Math.random() * state.recentlyPlayed.length));
      }
    };
  }

  function renderBrowseGenresView() {
    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
    if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');

    el.heroBanner.classList.remove('hidden');
    el.heroTitle.textContent = 'Explore & Search Music';
    el.heroDesc.textContent = 'Browse chart-topping genres, regional blockbusters, and trending artist collections.';

    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();
    const prevSearch = document.getElementById('search-results-section');
    if (prevSearch) prevSearch.remove();

    const section = document.createElement('div');
    section.className = 'content-section';
    section.id = 'custom-view-section';
    section.innerHTML = `
      <div class="section-header">
        <div class="section-title-group">
          <h2>Browse All Categories</h2>
          <span class="section-subtitle">Tap any genre to discover top hits</span>
        </div>
      </div>
      <div class="song-grid" id="browse-grid" style="grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));">
        <div class="song-card genre-card" data-genre="Telugu Blockbusters" style="background: linear-gradient(135deg, #1DB954 0%, #0d5225 100%);">
          <h3 style="font-size: 1.25rem; font-weight: 800; color: #fff; margin-bottom: 4px;">Tollywood Hits</h3>
          <p style="font-size: 0.8rem; color: rgba(255,255,255,0.8);">Devara, Pushpa 2 & Chartbusters</p>
        </div>
        <div class="song-card genre-card" data-genre="Bollywood Top Hits" style="background: linear-gradient(135deg, #EC4899 0%, #831843 100%);">
          <h3 style="font-size: 1.25rem; font-weight: 800; color: #fff; margin-bottom: 4px;">Bollywood Hits</h3>
          <p style="font-size: 0.8rem; color: rgba(255,255,255,0.8);">Arijit, Pritam & Romantics</p>
        </div>
        <div class="song-card genre-card" data-genre="The Weeknd" style="background: linear-gradient(135deg, #8B5CF6 0%, #4c1d95 100%);">
          <h3 style="font-size: 1.25rem; font-weight: 800; color: #fff; margin-bottom: 4px;">The Weeknd</h3>
          <p style="font-size: 0.8rem; color: rgba(255,255,255,0.8);">Starboy, São Paulo & After Hours</p>
        </div>
        <div class="song-card genre-card" data-genre="Travis Scott" style="background: linear-gradient(135deg, #F59E0B 0%, #78350f 100%);">
          <h3 style="font-size: 1.25rem; font-weight: 800; color: #fff; margin-bottom: 4px;">Hip-Hop & Trap</h3>
          <p style="font-size: 0.8rem; color: rgba(255,255,255,0.8);">FE!N, Utopia & Global Beats</p>
        </div>
        <div class="song-card genre-card" data-genre="English Pop Hits" style="background: linear-gradient(135deg, #3B82F6 0%, #1e3a8a 100%);">
          <h3 style="font-size: 1.25rem; font-weight: 800; color: #fff; margin-bottom: 4px;">Global Pop 50</h3>
          <p style="font-size: 0.8rem; color: rgba(255,255,255,0.8);">Taylor Swift, Dua Lipa, Ed Sheeran</p>
        </div>
        <div class="song-card genre-card" data-genre="Aditya Rikhari" style="background: linear-gradient(135deg, #10B981 0%, #064e3b 100%);">
          <h3 style="font-size: 1.25rem; font-weight: 800; color: #fff; margin-bottom: 4px;">Indie & Acoustic</h3>
          <p style="font-size: 0.8rem; color: rgba(255,255,255,0.8);">Paro, Unplugged & Chill Vibes</p>
        </div>
      </div>
    `;
    el.songsContainer.appendChild(section);

    document.querySelectorAll('.genre-card').forEach(card => {
      card.addEventListener('click', () => {
        const q = card.dataset.genre;
        if (el.searchInput) {
          el.searchInput.value = q;
          el.clearSearchBtn.classList.remove('hidden');
          performSearch(q);
        }
      });
    });
  }

  function openSettingsModal() {
    if (el.settingsModal) el.settingsModal.classList.remove('hidden');
  }

  function closeSettingsModal() {
    if (el.settingsModal) el.settingsModal.classList.add('hidden');
  }

  if (el.btnHeaderSettings) {
    el.btnHeaderSettings.addEventListener('click', openSettingsModal);
  }
  if (el.closeSettingsModal) {
    el.closeSettingsModal.addEventListener('click', closeSettingsModal);
  }
  if (el.settingsModal) {
    el.settingsModal.addEventListener('click', (e) => {
      if (e.target === el.settingsModal) closeSettingsModal();
    });
  }

  if (el.btnNavHistoryBack) {
    el.btnNavHistoryBack.addEventListener('click', () => {
      if (state.viewHistoryIndex <= 0) return;
      state.viewHistoryIndex -= 1;
      const entry = state.viewHistory[state.viewHistoryIndex];
      updateNavHistoryButtons();
      if (entry.view === 'playlist' && entry.playlistId) {
        viewPlaylist(entry.playlistId, true);
      } else {
        switchView(entry.view || 'home', true);
      }
    });
  }

  if (el.btnNavHistoryForward) {
    el.btnNavHistoryForward.addEventListener('click', () => {
      if (state.viewHistoryIndex >= state.viewHistory.length - 1) return;
      state.viewHistoryIndex += 1;
      const entry = state.viewHistory[state.viewHistoryIndex];
      updateNavHistoryButtons();
      if (entry.view === 'playlist' && entry.playlistId) {
        viewPlaylist(entry.playlistId, true);
      } else {
        switchView(entry.view || 'home', true);
      }
    });
  }

  function applyBlurPreference(enabled) {
    document.body.classList.toggle('no-glass-blur', !enabled);
  }

  const toggleNormalizeEl = document.getElementById('setting-toggle-normalize');
  if (toggleNormalizeEl) {
    const savedNorm = localStorage.getItem('swarify_normalize');
    if (savedNorm !== null) toggleNormalizeEl.checked = savedNorm !== 'false';
    toggleNormalizeEl.addEventListener('change', () => {
      localStorage.setItem('swarify_normalize', String(toggleNormalizeEl.checked));
      showToast(`Audio normalization ${toggleNormalizeEl.checked ? 'enabled' : 'disabled'}`);
    });
  }

  const toggleBlurEl = document.getElementById('setting-toggle-blur');
  if (toggleBlurEl) {
    const savedBlur = localStorage.getItem('swarify_blur');
    const blurEnabled = savedBlur !== 'false';
    toggleBlurEl.checked = blurEnabled;
    applyBlurPreference(blurEnabled);
    toggleBlurEl.addEventListener('change', () => {
      localStorage.setItem('swarify_blur', String(toggleBlurEl.checked));
      applyBlurPreference(toggleBlurEl.checked);
      showToast(`Glassmorphism & ambient blur ${toggleBlurEl.checked ? 'enabled' : 'disabled'}`);
    });
  }

  const savedAudioQuality = localStorage.getItem('swarify_audio_quality');
  if (savedAudioQuality) {
    document.querySelectorAll('.btn-quality-pill').forEach(b => {
      b.classList.toggle('active', b.dataset.quality === savedAudioQuality);
    });
  }

  document.querySelectorAll('.btn-quality-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.btn-quality-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const q = btn.dataset.quality;
      localStorage.setItem('swarify_audio_quality', q);
      showToast(`Audio quality set to ${q} kbps fidelity`);
    });
  });

  document.getElementById('btn-settings-open-sync')?.addEventListener('click', () => {
    closeSettingsModal();
    openSyncModal();
  });
  document.getElementById('btn-settings-export-json')?.addEventListener('click', () => {
    exportLibraryJson();
  });
  document.getElementById('btn-settings-clear-cache')?.addEventListener('click', async () => {
    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      } catch (e) {
        console.warn('Cache clear error:', e);
      }
    }
    showToast('Cache cleared successfully. Reloading...');
    setTimeout(() => window.location.reload(), 800);
  });

  function renderLikedView() {
    el.teluguSection.classList.add('hidden');
    el.hindiSection.classList.add('hidden');
    el.englishSection.classList.add('hidden');
    if (el.homePlaylistsSection) el.homePlaylistsSection.classList.add('hidden');

    el.heroBanner.classList.remove('hidden');
    el.heroTitle.textContent = 'Your Liked Songs ❤️';
    el.heroDesc.textContent = `${state.likedSongs.length} favorites saved to your local library.`;

    const prevSection = document.getElementById('custom-view-section');
    if (prevSection) prevSection.remove();

    const section = document.createElement('div');
    section.className = 'content-section';
    section.id = 'custom-view-section';
    section.innerHTML = `
      <div class="section-header">
        <div class="section-title-group">
          <h2>Favorites Collection</h2>
          <span class="section-subtitle">Persisted locally in your browser</span>
        </div>
      </div>
      <div class="song-grid" id="liked-grid"></div>
    `;
    el.songsContainer.appendChild(section);

    const likedGrid = document.getElementById('liked-grid');
    if (state.likedSongs.length === 0) {
      likedGrid.innerHTML = `
        <div class="empty-state-card">
          <svg class="empty-state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          <h4 class="empty-state-title">Songs you like will appear here</h4>
          <p class="empty-state-desc">Save songs by tapping the heart icon on any Telugu, Hindi, or English track.</p>
          <button class="btn-primary" id="btn-explore-liked" style="padding: 9px 22px; font-size: 0.85rem;">Explore Hits</button>
        </div>
      `;
      document.getElementById('btn-explore-liked')?.addEventListener('click', () => switchView('home'));
      return;
    }

    state.likedSongs.forEach((track, idx) => {
      likedGrid.appendChild(createSongCard(track, idx, state.likedSongs));
    });

    el.heroPlayAllBtn.onclick = () => setQueueAndPlay(state.likedSongs, 0);
    el.heroShuffleBtn.onclick = () => {
      state.isShuffle = true;
      el.btnShuffle.classList.add('active');
      setQueueAndPlay(state.likedSongs, Math.floor(Math.random() * state.likedSongs.length));
    };
  }

  el.navItems.forEach(btn => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view);
    });
  });

  el.filterChips.forEach(chip => {
    chip.addEventListener('click', () => {
      el.filterChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      const lang = chip.dataset.lang;
      state.activeLangChip = lang;

      if (lang === 'all') switchView('home');
      else if (lang === 'telugu') switchView('telugu');
      else if (lang === 'hindi') switchView('hindi');
      else if (lang === 'english') switchView('english');
      else if (lang === 'podcasts') switchView('podcasts');
    });
  });

  document.querySelectorAll('.btn-view-all').forEach(btn => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.target);
    });
  });

  // Global Keyboard Shortcuts
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      if (el.settingsModal && !el.settingsModal.classList.contains('hidden')) {
        e.preventDefault();
        closeSettingsModal();
        return;
      } else if (state.isLyricsOpen) {
        e.preventDefault();
        closeLyricsOverlay();
        return;
      }
    }

    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.key.toLowerCase() === 'l') {
      e.preventDefault();
      toggleLyricsOverlay();
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      toggleNativeFullscreen();
    } else if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      openSettingsModal();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      try {
        const total = getEffectiveDuration();
        audio.currentTime = Math.min(total || 9999, (audio.currentTime || 0) + 5);
        updateMediaSessionPosition();
      } catch (_) {}
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      try {
        audio.currentTime = Math.max(0, (audio.currentTime || 0) - 5);
        updateMediaSessionPosition();
      } catch (_) {}
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const newVol = Math.min(100, state.volume + 5);
      el.volumeSlider.value = newVol;
      el.volumeSlider.dispatchEvent(new Event('input'));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const newVol = Math.max(0, state.volume - 5);
      el.volumeSlider.value = newVol;
      el.volumeSlider.dispatchEvent(new Event('input'));
    } else if (e.key.toLowerCase() === 'n') {
      playNext();
    } else if (e.key.toLowerCase() === 'p') {
      playPrev();
    } else if (e.key.toLowerCase() === 'm') {
      el.btnMute.click();
    }
  });

  el.btnPlay.addEventListener('click', togglePlayPause);
  el.btnNext.addEventListener('click', () => playNext());
  el.btnPrev.addEventListener('click', playPrev);

  // 10-Minute Auto Keep-Alive & Wake Lock
  let wakeLock = null;
  async function requestWakeLock() {
    if ('wakeLock' in navigator) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } catch (_) {}
    }
  }

  audio.addEventListener('play', () => {
    requestWakeLock();
  });

  // Persistence (Remember Last Played Song & Volume)
  function savePlaybackPersistence(track) {
    if (!track) return;
    try {
      localStorage.setItem('swarify_last_track', JSON.stringify({
        id: track.id || track.videoId,
        title: track.title,
        artist: track.artist,
        thumbnail: track.thumbnail,
        duration: track.duration
      }));
    } catch (_) {}
  }

  function restorePlaybackPersistence() {
    try {
      const savedVol = localStorage.getItem('swarify_volume');
      if (savedVol !== null) {
        const v = parseInt(savedVol, 10);
        if (!isNaN(v) && v >= 0 && v <= 100) {
          state.volume = v;
          audio.volume = v / 100;
          if (el.volumeSlider) el.volumeSlider.value = v;
          updateVolumeUI();
        }
      }

      const savedTrackJson = localStorage.getItem('swarify_last_track');
      if (savedTrackJson) {
        const savedTrack = JSON.parse(savedTrackJson);
        if (savedTrack && savedTrack.id) {
          state.queue = [savedTrack];
          state.currentIndex = 0;
          updateCurrentTrackUI(savedTrack);
          setupMediaSession(savedTrack);
        }
      }
    } catch (_) {}
  }

  // PWA Install Prompt & App Download Modal
  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    showToast('🎉 Swarify was installed successfully!');
    const m = document.getElementById('app-modal');
    if (m) m.classList.add('hidden');
  });

  const appModal = document.getElementById('app-modal');
  const btnHeaderGetApp = document.getElementById('btn-header-get-app');
  const btnSidebarGetApp = document.getElementById('btn-sidebar-get-app');
  const closeAppModalBtn = document.getElementById('close-app-modal');
  const btnTriggerPwaInstall = document.getElementById('btn-trigger-pwa-install');

  function openAppModal() {
    if (appModal) appModal.classList.remove('hidden');
  }
  function closeAppModal() {
    if (appModal) appModal.classList.add('hidden');
  }

  if (btnHeaderGetApp) btnHeaderGetApp.addEventListener('click', openAppModal);
  if (btnSidebarGetApp) btnSidebarGetApp.addEventListener('click', openAppModal);
  if (closeAppModalBtn) closeAppModalBtn.addEventListener('click', closeAppModal);
  if (appModal) {
    appModal.addEventListener('click', (e) => {
      if (e.target === appModal) closeAppModal();
    });
  }

  const btnDownloadApk = document.getElementById('btn-download-apk');
  if (btnDownloadApk) {
    btnDownloadApk.addEventListener('click', () => {
      showToast('📥 Starting Swarify APK download...');
    });
  }

  if (btnTriggerPwaInstall) {
    btnTriggerPwaInstall.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
          showToast('🎉 Installing Swarify...');
          closeAppModal();
        }
        deferredInstallPrompt = null;
      } else {
        showToast('📱 To install: Tap browser menu ⋮ > Add to Home screen!', 4000);
      }
    });
  }

  // Global Exports for Navigation and Deep-Linking
  window.viewPlaylist = viewPlaylist;
  window.switchView = switchView;

  // Right Panel & Section Quick Controls
  if (el.rpBtnPlay) el.rpBtnPlay.addEventListener('click', togglePlayPause);
  if (el.rpBtnPrev) el.rpBtnPrev.addEventListener('click', playPrev);
  if (el.rpBtnNext) el.rpBtnNext.addEventListener('click', () => playNext());
  if (el.rpBtnShuffle) el.rpBtnShuffle.addEventListener('click', () => el.btnShuffle.click());
  if (el.rpBtnRepeat) el.rpBtnRepeat.addEventListener('click', () => el.btnRepeat.click());
  if (el.rpLikeBtn) el.rpLikeBtn.addEventListener('click', () => el.playerLikeBtn.click());
  if (el.rpBtnLyrics) el.rpBtnLyrics.addEventListener('click', toggleLyricsOverlay);
  if (el.rpBtnQueue) el.rpBtnQueue.addEventListener('click', () => el.btnToggleQueue.click());
  if (el.rpBtnSettings) el.rpBtnSettings.addEventListener('click', openSettingsModal);
  if (el.rpUserBtn) el.rpUserBtn.addEventListener('click', openSettingsModal);
  if (el.rpBtnSync) el.rpBtnSync.addEventListener('click', openSyncModal);
  if (el.heroSeeAllBtn) el.heroSeeAllBtn.addEventListener('click', () => switchView('english'));
  if (el.btnTop50SeeAll) {
    el.btnTop50SeeAll.addEventListener('click', () => renderTop50Section(!isTop50Expanded));
  }

  function bindImageFadeElement(img) {
    if (!img || img.dataset.dsFadeBound) return;
    img.dataset.dsFadeBound = '1';
    img.classList.add('ds-fade-img');
    const wrap = img.closest('.song-thumb-wrapper, .card-thumb-wrapper, .quick-pick-thumb-wrap');
    const markLoaded = () => {
      img.classList.add('is-loaded');
      if (wrap) wrap.classList.add('is-img-loaded');
    };
    if (img.complete && img.naturalWidth > 0) {
      markLoaded();
    } else {
      img.addEventListener('load', markLoaded, { once: true });
      img.addEventListener('error', () => {
        if (wrap) wrap.classList.add('is-img-loaded');
        img.classList.add('is-loaded');
      }, { once: true });
    }
  }

  function setupMainImageFadeIn() {
    if (!el.mainView) return;
    el.mainView.querySelectorAll('img').forEach(bindImageFadeElement);
    if (typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.tagName === 'IMG') bindImageFadeElement(node);
            else if (node.querySelectorAll) node.querySelectorAll('img').forEach(bindImageFadeElement);
          }
        }
      });
      obs.observe(el.mainView, { childList: true, subtree: true });
    }
  }

  if (el.btnMixesPrev && el.curatedMixesGrid) {
    el.btnMixesPrev.addEventListener('click', () => {
      el.curatedMixesGrid.scrollBy({ left: -360, behavior: 'smooth' });
    });
  }
  if (el.btnMixesNext && el.curatedMixesGrid) {
    el.btnMixesNext.addEventListener('click', () => {
      el.curatedMixesGrid.scrollBy({ left: 360, behavior: 'smooth' });
    });
  }
  if (el.curatedMixesGrid) {
    el.curatedMixesGrid.addEventListener('scroll', updateMixCarouselArrows, { passive: true });
    window.addEventListener('resize', updateMixCarouselArrows, { passive: true });
  }

  // Initialize
  initMediaSession();
  setupMainImageFadeIn();
  restorePlaybackPersistence();
  updateLikedCountUI();
  if (el.recentCount) el.recentCount.textContent = state.recentlyPlayed.length;
  const displayUser = localStorage.getItem('swarify_username') || 'Nani';
  if (el.rpUsername) el.rpUsername.textContent = displayUser;
  if (el.rpAvatar) el.rpAvatar.textContent = displayUser.charAt(0).toUpperCase() || 'N';
  updateGreetingHeader();
  updateNavHistoryButtons();
  updatePlaylistsSidebar();
  renderHomePlaylistsSection();
  ensureSyncCode();
  loadInitialCatalog();

  // Check URL params for playlist deep link
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const plParam = urlParams.get('playlist');
    if (plParam) {
      setTimeout(() => viewPlaylist(plParam), 150);
    }
  } catch (e) {}
})();
