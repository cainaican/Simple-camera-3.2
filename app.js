const $ = selector => document.querySelector(selector);
const $$ = selector => document.querySelectorAll(selector);

const bootScreen = $("#bootScreen");
const setupModal = $("#setupModal");
const modeBtn = $("#modeBtn");
const forumBtn = $("#forumBtn");
const donateBtn = $("#donateBtn");
const infoBtn = $("#infoBtn");
const userBadge = $("#userBadge");
const anonymousBtn = $("#anonymousBtn");
const nicknameInput = $("#nickname");
const recBtn = $("#recBtn");
const cameraStage = $("#cameraStage");
const systemStatus = $("#systemStatus");
const ambientSound = $("#ambientSound");
const syncMasterVideo = $('video[data-cam="verh"]');
const cameraVideos = Array.from(document.querySelectorAll('.camera-video, video[data-cam]'));

const POSTER_DELAY_MS = 500;
const POSTER_IMAGE_SRC = "final-poster.png";
const AUDIO_DELAY_SECONDS = 0;
const AUDIO_RATE_TOLERANCE = 0.12;
const AUDIO_HARD_RESYNC_TOLERANCE = 2.5;
const AUDIO_SYNC_INTERVAL_MS = 1000;
const MEDIA_FORWARD_SYNC_TOLERANCE = 0.35;
const MEDIA_HARD_CATCH_UP_TOLERANCE = 1.25;
const VIDEO_HARD_CATCH_UP_TOLERANCE = 1.5;

let isRecording = false;
let mediaRecorder = null;
let recordedChunks = [];
let screenStream = null;
let ambientPlayRequestPending = false;
let ambientStarted = false;
let ambientDelayReleased = false;
let audioDelayAnimationFrame = null;
let videosStarted = false;
let isAuthorized = false;
let posterRevealTimer = null;
let posterVisible = false;
let playbackTimelineStartedAtMs = null;
let ambientPermissionPrimed = false;
let ambientPrimePending = false;
const endedCameraVideos = new Set();

// Не даём HTML-атрибутам autoplay запустить звук или видео
// под окном авторизации.
if (ambientSound) {
  ambientSound.autoplay = false;
  ambientSound.pause();
}

cameraVideos.forEach(video => {
  video.autoplay = false;
  video.pause();
});


function ensurePosterOverlay() {
  let overlay = document.getElementById("finalPosterOverlay");
  if (overlay) return overlay;

  const style = document.createElement("style");
  style.id = "finalPosterStyles";
  style.textContent = `
    #finalPosterOverlay {
      position: fixed;
      inset: 0;
      z-index: 99999;
      overflow-x: hidden;
      overflow-y: auto;
      background: #fff;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      overscroll-behavior: contain;
      scrollbar-gutter: stable;
      transition: opacity 800ms ease, visibility 0s linear 800ms;
    }

    #finalPosterOverlay.show {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transition: opacity 800ms ease;
    }

    #finalPosterOverlay .final-poster-shell {
      box-sizing: border-box;
      width: 100%;
      min-height: 100%;
      display: flex;
      justify-content: center;
      align-items: flex-start;
      padding: 2vh 2vw 6vh;
      opacity: 0;
      transform: scale(0.96);
      transform-origin: center top;
      transition:
        opacity 900ms ease,
        transform 900ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    #finalPosterOverlay.show .final-poster-shell {
      opacity: 1;
      transform: scale(1);
    }

    #finalPosterOverlay .final-poster-image {
      display: block;
      width: min(96vw, 1400px);
      max-width: none;
      height: auto;
      margin: 0 auto;
      user-select: none;
      -webkit-user-drag: none;
    }

    body.poster-open {
      overflow: hidden;
    }
  `;
  document.head.appendChild(style);

  overlay = document.createElement("div");
  overlay.id = "finalPosterOverlay";
  overlay.setAttribute("aria-hidden", "true");
  overlay.innerHTML = `
    <div class="final-poster-shell">
      <img
        class="final-poster-image"
        src="${POSTER_IMAGE_SRC}"
        alt="Information poster"
        draggable="false"
      >
    </div>
  `;
  document.body.appendChild(overlay);
  return overlay;
}

function resetPosterState() {
  if (posterRevealTimer) {
    clearTimeout(posterRevealTimer);
    posterRevealTimer = null;
  }

  posterVisible = false;
  endedCameraVideos.clear();
  document.body.classList.remove("poster-open");

  const overlay = document.getElementById("finalPosterOverlay");
  if (overlay) {
    overlay.classList.remove("show");
    overlay.setAttribute("aria-hidden", "true");
    overlay.scrollTop = 0;
  }
}

function showFinalPoster() {
  if (posterVisible) return;

  posterVisible = true;
  posterRevealTimer = null;

  if (audioDelayAnimationFrame) {
    cancelAnimationFrame(audioDelayAnimationFrame);
    audioDelayAnimationFrame = null;
  }

  cameraVideos.forEach(video => video.pause());
  if (ambientSound) {
    ambientSound.loop = false;
    ambientSound.pause();
  }
  closePanels();

  const overlay = ensurePosterOverlay();
  overlay.scrollTop = 0;
  overlay.setAttribute("aria-hidden", "false");
  document.body.classList.add("poster-open");

  requestAnimationFrame(() => {
    requestAnimationFrame(() => overlay.classList.add("show"));
  });
}

function schedulePosterWhenAllVideosEnded() {
  if (posterVisible || posterRevealTimer || cameraVideos.length === 0) return;

  const allVideosEnded = cameraVideos.every(video =>
    video.ended || endedCameraVideos.has(video)
  );

  if (!allVideosEnded) return;

  // Звук завершается вместе с видео и никогда не запускается заново.
  if (ambientSound) {
    ambientSound.loop = false;
    ambientSound.pause();
  }

  posterRevealTimer = setTimeout(showFinalPoster, POSTER_DELAY_MS);
}

window.addEventListener("DOMContentLoaded", () => {
  // До завершения авторизации аудио и видео остановлены.
  // После авторизации видео и звук запускаются одновременно с начала.
  ensurePosterOverlay();
  resetPosterState();
  prepareAmbientAfterReload();
  prepareVideosAfterReload();

  const savedUser = sessionStorage.getItem("nightWatchName");
  if (savedUser && nicknameInput) nicknameInput.value = savedUser;

  setTimeout(() => bootScreen.classList.add("fade-away"), 3000);
});

function resumeMediaTimelineAfterBackground() {
  if (!isAuthorized || posterVisible) return;

  // Браузер может замедлить или временно остановить медиа во вкладке,
  // которая находится в фоне. При возвращении догоняем только вперёд
  // по реальному времени и никогда не перематываем видео или звук назад.
  syncAllMediaToTimeline();
  playVideosWithoutRestart();
  if (ambientStarted) {
    syncAudioToTimeline();
    watchAudioDelayRelease();
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) resumeMediaTimelineAfterBackground();
});
window.addEventListener("focus", resumeMediaTimelineAfterBackground);
window.addEventListener("pageshow", resumeMediaTimelineAfterBackground);

function setAmbientStartPosition() {
  if (!ambientSound || ambientSound.readyState < 1) return false;

  try {
    ambientSound.currentTime = 0;
    return true;
  } catch (error) {
    console.warn("Audio start position failed:", error);
    return false;
  }
}

function prepareAmbientAfterReload() {
  if (!ambientSound) return;

  ambientSound.loop = false;
  ambientSound.muted = false;
  ambientSound.volume = 0.55;
  ambientSound.playbackRate = 1;
  ambientSound.preservesPitch = true;
  ambientSound.pause();


  ambientStarted = false;
  ambientDelayReleased = false;
  ambientPermissionPrimed = false;
  ambientPrimePending = false;
  if (audioDelayAnimationFrame) {
    cancelAnimationFrame(audioDelayAnimationFrame);
    audioDelayAnimationFrame = null;
  }
  isAuthorized = false;
  setAmbientStartPosition();
}

function resetVideoToStart(video) {
  if (!video) return false;

  try {
    // HLS-поток уже прикреплён через hls.js — перезагружать элемент нельзя,
    // иначе сбросится MediaSource. Достаточно перевести позицию в начало.
    if (!hlsInstances.has(video) && video.readyState >= 1) {
      video.load();
    }
    video.currentTime = 0;
    return true;
  } catch (error) {
    console.warn('Video start position failed:', error);
    return false;
  }
}

function prepareVideosAfterReload() {
  videosStarted = false;
  playbackTimelineStartedAtMs = null;
  endedCameraVideos.clear();

  cameraVideos.forEach(video => {
    video.autoplay = false;
    video.pause();
    video.playbackRate = 1;
    attachHlsToVideo(video);
    // Перезагружаем, чтобы браузер выбрал правильный source
    if (!hlsInstances.has(video)) video.load();
    resetVideoToStart(video);
  });
}

// ===== АДАПТИВНЫЙ СТРИМИНГ (HLS, как YouTube) =====
// Каждое видео проигрывается через hls.js с несколькими уровнями качества.
// Старт всегда с самого низкого уровня (мгновенный запуск), дальше hls.js
// сам поднимает качество по скорости сети и запасу буфера.

const hlsInstances = new Map(); // video -> { hls, url }

function isHlsVideo(video) {
  return Boolean(video.dataset.hls);
}

function manifestUrlFor(video) {
  const base = video.dataset.hls;
  if (!base) return '';
  const isMobile = window.innerWidth < 768;
  return `${base}/${isMobile ? 'mobile' : 'desktop'}/master.m3u8`;
}

function fallbackToMp4(video) {
  const entry = hlsInstances.get(video);
  if (entry) {
    entry.hls.destroy();
    hlsInstances.delete(video);
  }
  video.removeAttribute('data-hls');
  video.load();
}

function attachHlsToVideo(video) {
  const url = manifestUrlFor(video);
  const existing = hlsInstances.get(video);

  if (existing) {
    // Уже играет этот же манифест.
    if (existing.url === url) return existing.hls;
    // Сменился форм-фактор (desktop <-> mobile) — пересоздаём поток.
    existing.hls.destroy();
    hlsInstances.delete(video);
  }

  if (!url || !window.Hls || !Hls.isSupported()) return null;

  // Нативный HLS (Safari): просто указываем манифест, медиа-фолбэки не нужны.
  if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = url;
    return null;
  }

  const hls = new Hls({
    startLevel: 0,             // всегда начинаем с самого низкого качества
    capLevelToPlayerSize: true, // не качаем разрешение больше размера экрана
    maxBufferLength: 30,        // запас буфера для плавного подъёма качества
    maxMaxBufferLength: 60,
    backBufferLength: 60,
    abrEwmaDefaultEstimate: 500000,
    fragLoadingMaxRetry: 5,
    manifestLoadingMaxRetry: 2,
  });

  hls.loadSource(url);
  hls.attachMedia(video);
  hlsInstances.set(video, { hls, url });

  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal) return;

    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      // Манифест/сегменты недоступны — откатываемся на обычный mp4.
      if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR || data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT) {
        console.warn('HLS manifest недоступен, fallback на mp4:', video.dataset.cam);
        fallbackToMp4(video);
        return;
      }
      hls.startLoad();
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError();
    } else {
      console.warn('HLS fatal error, fallback на mp4:', video.dataset.cam, data);
      fallbackToMp4(video);
    }
  });

  return hls;
}

// Переключение HLS-манифеста при смене форм-фактора с сохранением позиции.
function switchHlsManifest(video) {
  const url = manifestUrlFor(video);
  const existing = hlsInstances.get(video);
  if (existing && existing.url === url) return;

  const savedTime = video.currentTime || 0;
  const wasPlaying = videosStarted && isAuthorized && !video.paused && !video.ended;

  attachHlsToVideo(video);
  const entry = hlsInstances.get(video);
  if (!entry) return;

  const restore = () => {
    entry.hls.off(Hls.Events.MANIFEST_PARSED, restore);
    if (savedTime > 0 && Number.isFinite(video.duration) && video.duration > 0) {
      try { video.currentTime = Math.min(savedTime, video.duration); } catch (_) { }
    }
    if (wasPlaying && !endedCameraVideos.has(video)) {
      video.play().catch(() => { });
    }
  };
  entry.hls.on(Hls.Events.MANIFEST_PARSED, restore);
}
function getPlaybackTimelineSeconds() {
  if (!videosStarted || playbackTimelineStartedAtMs === null) return 0;
  return Math.max(0, (Date.now() - playbackTimelineStartedAtMs) / 1000);
}

function setMediaTimeForwardOnly(media, targetTime, tolerance = MEDIA_FORWARD_SYNC_TOLERANCE) {
  if (!media || media.readyState < 1 || !Number.isFinite(targetTime)) return false;

  const currentTime = Number.isFinite(media.currentTime) ? media.currentTime : 0;
  if (targetTime <= currentTime + tolerance) return false;

  try {
    media.currentTime = targetTime;
    return true;
  } catch (error) {
    console.warn('Forward media sync failed:', error);
    return false;
  }
}

function syncVideoToTimeline(video) {
  if (!video || !videosStarted || posterVisible || video.readyState < 1) return;

  const timelineTime = getPlaybackTimelineSeconds();
  const hasDuration = Number.isFinite(video.duration) && video.duration > 0;
  const targetTime = hasDuration
    ? Math.min(timelineTime, video.duration)
    : timelineTime;

  if (hasDuration && timelineTime >= video.duration - 0.05) {
    setMediaTimeForwardOnly(video, video.duration, 0.02);
    video.pause();
    endedCameraVideos.add(video);
    video.closest('.camera')?.classList.add('signal-lost');
    return;
  }

  setMediaTimeForwardOnly(video, targetTime);

  const drift = (video.currentTime || 0) - targetTime;
  if (drift > MEDIA_FORWARD_SYNC_TOLERANCE) {
    // Не перематываем назад: слегка замедляемся, пока реальное время не догонит.
    video.playbackRate = 0.99;
  } else if (drift < -VIDEO_HARD_CATCH_UP_TOLERANCE && video.readyState >= 3) {
    // Сильное отставание от таймлайна (stall или фоновая вкладка):
    // перескакиваем вперёд к реальному времени, но только когда в буфере
    // уже есть данные — иначе при медленной сети получим цикл перескоков.
    setMediaTimeForwardOnly(video, targetTime);
    video.playbackRate = 1;
  } else if (drift < -MEDIA_FORWARD_SYNC_TOLERANCE) {
    video.playbackRate = 1.01;
  } else {
    video.playbackRate = 1;
  }
}

function syncAllMediaToTimeline() {
  if (!isAuthorized || !videosStarted || posterVisible) return;

  cameraVideos.forEach(syncVideoToTimeline);
  syncAudioToTimeline();
  schedulePosterWhenAllVideosEnded();
}

function playVideosWithoutRestart() {
  if (!isAuthorized || !videosStarted || posterVisible) return;

  cameraVideos.forEach(video => {
    syncVideoToTimeline(video);
    if (video.ended || endedCameraVideos.has(video)) return;
    video.play().catch(error => {
      console.warn('Video playback blocked or failed:', error);
    });
  });
}

function startVideosAfterAuthorization() {
  if (!isAuthorized) return;

  // Все камеры переводятся на 00:00 только один раз —
  // непосредственно после закрытия окна авторизации.
  if (!videosStarted) {
    resetPosterState();
    cameraVideos.forEach(video => {
      video.pause();
      if (!hlsInstances.has(video)) video.load();
      resetVideoToStart(video);
    });
    playbackTimelineStartedAtMs = Date.now();
    videosStarted = true;
  }

  syncAllMediaToTimeline();
  playVideosWithoutRestart();
}
cameraVideos.forEach(video => {
  video.addEventListener('loadedmetadata', () => {
    // Проверяем, подходит ли текущий source под размер экрана
    const currentWidth = window.innerWidth;
    const isMobile = currentWidth < 768;
    const sources = video.querySelectorAll('source');
    let correctSourceLoaded = false;
    
    sources.forEach(source => {
      const media = source.getAttribute('media');
      if (media) {
        const isDesktopSource = media.includes('min-width: 768px');
        const isMobileSource = media.includes('max-width: 767px');
        
        if ((isMobile && isMobileSource) || (!isMobile && isDesktopSource)) {
          correctSourceLoaded = true;
        }
      }
    });
    
    if (!videosStarted) {
      video.pause();
      resetVideoToStart(video);
    } else if (isAuthorized) {
      syncVideoToTimeline(video);
      if (!endedCameraVideos.has(video)) video.play().catch(() => { });
    }
  });
});

async function primeAmbientPlaybackPermission() {
  if (
    !ambientSound ||
    ambientPermissionPrimed ||
    ambientPrimePending ||
    posterVisible
  ) return;

  ambientPrimePending = true;
  ambientSound.loop = false;
  ambientSound.muted = true;
  setAmbientStartPosition();

  try {
    // Короткий play/pause выполняется непосредственно из клика авторизации.
    // Это разблокирует последующий запуск, но дорожка не проигрывает первые
    // беззвучно и затем не откатывается обратно на 00:00.
    await ambientSound.play();
    ambientSound.pause();
    setAmbientStartPosition();
    ambientPermissionPrimed = true;
    document.body.classList.remove('audio-blocked');
  } catch (error) {
    document.body.classList.add('audio-blocked');
    console.warn('Ambient permission priming failed:', error);
  } finally {
    ambientSound.muted = false;
    ambientPrimePending = false;
    if (isAuthorized && ambientStarted) syncAudioToTimeline();
  }
}

async function playAmbientWithoutRestart() {
  if (
    !ambientSound ||
    !isAuthorized ||
    !ambientDelayReleased ||
    posterVisible ||
    ambientSound.ended ||
    ambientPlayRequestPending ||
    !ambientSound.paused
  ) return;

  ambientPlayRequestPending = true;

  try {
    await ambientSound.play();
    document.body.classList.remove('audio-blocked');
  } catch (error) {
    document.body.classList.add('audio-blocked');
    console.warn('Ambient playback blocked or failed:', error);
  } finally {
    ambientPlayRequestPending = false;
  }
}

function releaseDelayedAudio() {
  if (
    !ambientSound ||
    ambientDelayReleased ||
    ambientPrimePending ||
    !isAuthorized ||
    posterVisible
  ) return;

  const timelineTime = getPlaybackTimelineSeconds();
  if (timelineTime < AUDIO_DELAY_SECONDS) return;

  const desiredAudioTime = Math.max(0, timelineTime - AUDIO_DELAY_SECONDS);
  const hasDuration = Number.isFinite(ambientSound.duration) && ambientSound.duration > 0;
  const targetTime = hasDuration
    ? Math.min(desiredAudioTime, ambientSound.duration)
    : desiredAudioTime;

  // Только догоняем вперёд. Обратной перемотки больше нет.
  setMediaTimeForwardOnly(ambientSound, targetTime, 0.04);
  ambientSound.playbackRate = 1;
  ambientSound.muted = false;
  ambientDelayReleased = true;

  if (audioDelayAnimationFrame) {
    cancelAnimationFrame(audioDelayAnimationFrame);
    audioDelayAnimationFrame = null;
  }

  playAmbientWithoutRestart();
}

function syncAudioToTimeline() {
  if (
    !ambientSound ||
    !isAuthorized ||
    !ambientStarted ||
    posterVisible
  ) return;

  const timelineTime = getPlaybackTimelineSeconds();
  if (timelineTime < AUDIO_DELAY_SECONDS) {
    ambientSound.playbackRate = 1;
    if (!ambientPrimePending) ambientSound.pause();
    return;
  }

  if (ambientPrimePending) return;
  if (!ambientDelayReleased) releaseDelayedAudio();
  if (!ambientDelayReleased || ambientSound.ended) return;

  const desiredAudioTime = Math.max(0, timelineTime - AUDIO_DELAY_SECONDS);
  const hasDuration = Number.isFinite(ambientSound.duration) && ambientSound.duration > 0;
  const targetTime = hasDuration
    ? Math.min(desiredAudioTime, ambientSound.duration)
    : desiredAudioTime;

  if (hasDuration && desiredAudioTime >= ambientSound.duration - 0.05) {
    setMediaTimeForwardOnly(ambientSound, ambientSound.duration, 0.02);
    ambientSound.loop = false;
    ambientSound.pause();
    return;
  }

  const currentTime = ambientSound.currentTime || 0;
  const drift = currentTime - targetTime;

  if (drift < -MEDIA_HARD_CATCH_UP_TOLERANCE) {
    // После фонового режима перескакиваем только вперёд к реальному времени.
    setMediaTimeForwardOnly(ambientSound, targetTime, 0.04);
    ambientSound.playbackRate = 1;
  } else if (drift > AUDIO_RATE_TOLERANCE) {
    // Если звук немного впереди, не откатываем его — только плавно замедляем.
    ambientSound.playbackRate = 0.99;
  } else if (drift < -AUDIO_RATE_TOLERANCE) {
    ambientSound.playbackRate = 1.01;
  } else {
    ambientSound.playbackRate = 1;
  }

  playAmbientWithoutRestart();
}

function watchAudioDelayRelease() {
  if (
    audioDelayAnimationFrame ||
    ambientDelayReleased ||
    !isAuthorized ||
    posterVisible
  ) return;

  const check = () => {
    audioDelayAnimationFrame = null;

    if (!isAuthorized || posterVisible || ambientDelayReleased) return;
    syncAudioToTimeline();

    if (!ambientDelayReleased) {
      audioDelayAnimationFrame = requestAnimationFrame(check);
    }
  };

  audioDelayAnimationFrame = requestAnimationFrame(check);
}

function startAmbientAfterAuthorization() {
  if (!ambientSound || !isAuthorized || posterVisible) return;

  if (!ambientStarted) {
    ambientSound.loop = false;
    ambientSound.muted = false;
    ambientSound.volume = 0.55;
    ambientSound.playbackRate = 1;
    setAmbientStartPosition();
    ambientDelayReleased = false;
    ambientStarted = true;
  }

  // Разблокируем дорожку кликом и запускаем по общему таймлайну.
  primeAmbientPlaybackPermission();
  syncAudioToTimeline();
  watchAudioDelayRelease();
}

ambientSound?.addEventListener('loadedmetadata', () => {
  if (!ambientStarted) setAmbientStartPosition();
  if (isAuthorized && !posterVisible) syncAudioToTimeline();
});

ambientSound?.addEventListener('ended', () => {
  ambientSound.loop = false;
  ambientSound.pause();
});

// Реальное время является главным таймлайном. Даже если браузер замедлил
// скрытую вкладку, после возвращения медиа догоняют только вперёд.
setInterval(() => {
  syncAllMediaToTimeline();
}, AUDIO_SYNC_INTERVAL_MS);

function enterSite(name) {
  setupModal.classList.add("hidden");
  userBadge.textContent = name.toUpperCase();
  sessionStorage.setItem("nightWatchName", name);
  isAuthorized = true;

  // Вызов начинается прямо внутри клика по кнопке авторизации.
  primeAmbientPlaybackPermission();
  startVideosAfterAuthorization();
  startAmbientAfterAuthorization();
  setupTicker();
}

anonymousBtn.addEventListener("click", () => {
  const name = nicknameInput.value.trim() || "anonymous";
  enterSite(name);
});

// Если браузер заблокировал autoplay, первый клик после авторизации
// только продолжает ту же дорожку и не возвращает её в начало.
const unlockMedia = () => {
  if (!isAuthorized) return;
  startVideosAfterAuthorization();
  startAmbientAfterAuthorization();
  document.removeEventListener("pointerdown", unlockMedia);
  document.removeEventListener("keydown", unlockMedia);
};
document.addEventListener("pointerdown", unlockMedia);
document.addEventListener("keydown", unlockMedia);

// Клик по камере открывает её в моно-режиме.
$$('.camera').forEach(cam => {
  cam.addEventListener('click', () => {
    $$('.camera').forEach(c => c.classList.remove('selected'));
    cam.classList.add('selected');
    cameraStage.classList.replace('multi', 'mono');
    modeBtn.querySelector('b').textContent = 'СЕТКА';
  });
});

modeBtn.addEventListener('click', () => {
  if (cameraStage.classList.contains('mono')) {
    cameraStage.classList.replace('mono', 'multi');
    $$('.camera').forEach(c => c.classList.remove('selected'));
    modeBtn.querySelector('b').textContent = 'МОНО';
  } else {
    const mainCam = $('.cam-top-wide');
    if (!mainCam) return;
    $$('.camera').forEach(c => c.classList.remove('selected'));
    mainCam.classList.add('selected');
    cameraStage.classList.replace('multi', 'mono');
    modeBtn.querySelector('b').textContent = 'СЕТКА';
  }
});

cameraVideos.forEach(video => {
  video.addEventListener('ended', () => {
    endedCameraVideos.add(video);
    video.closest('.camera')?.classList.add('signal-lost');
    schedulePosterWhenAllVideosEnded();
  });

  video.addEventListener('play', () => {
    if (!video.ended) endedCameraVideos.delete(video);
  });
});

function getRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }

  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ];

  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || '';
}

function setRecordingInterface(active, pending = false) {
  if (!recBtn) return;

  const label = recBtn.querySelector('b');
  recBtn.disabled = pending;
  recBtn.classList.toggle('recording-active', active);

  if (label) {
    label.textContent = pending ? 'SELECT SCREEN' : (active ? 'STOP REC' : 'REC SYSTEM');
  }

  if (systemStatus) {
    systemStatus.textContent = pending
      ? '● SELECT SOURCE'
      : (active ? '● REC ACTIVE' : '● SYSTEM LIVE');
    systemStatus.classList.toggle('status-rec', active);
  }
}

function releaseRecordingStream() {
  screenStream?.getTracks().forEach(track => {
    try { track.stop(); } catch (_) { }
  });
  screenStream = null;
}

function downloadRecordedVideo(chunks, mimeType) {
  if (!chunks.length) {
    alert('Запись не была сохранена: браузер не передал видеоданные.');
    return;
  }

  const type = mimeType || 'video/webm';
  const blob = new Blob(chunks, { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `monitor-capture-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();

  // Не отзываем URL сразу: некоторым браузерам требуется время,
  // чтобы начать загрузку большого файла.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function startSystemRecording() {
  if (isRecording || !recBtn) return;

  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
    alert('Запись экрана недоступна. Открой сайт через HTTPS или localhost в Chrome/Edge и попробуй снова.');
    return;
  }

  setRecordingInterface(false, true);

  try {
    // Браузер покажет окно выбора. Для записи звука выбери вкладку сайта
    // и включи пункт «Поделиться звуком вкладки».
    screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 30, max: 60 }
      },
      audio: true
    });

    const mimeType = getRecorderMimeType();
    const options = mimeType ? { mimeType } : undefined;

    recordedChunks = [];
    mediaRecorder = options
      ? new MediaRecorder(screenStream, options)
      : new MediaRecorder(screenStream);

    mediaRecorder.addEventListener('dataavailable', event => {
      if (event.data && event.data.size > 0) recordedChunks.push(event.data);
    });

    mediaRecorder.addEventListener('error', event => {
      console.error('MediaRecorder error:', event.error || event);
      alert('Во время записи произошла ошибка браузера.');
      stopSystemRecording();
    });

    mediaRecorder.addEventListener('stop', () => {
      const finalChunks = recordedChunks.slice();
      const finalType = mediaRecorder?.mimeType || mimeType || 'video/webm';

      recordedChunks = [];
      downloadRecordedVideo(finalChunks, finalType);
      mediaRecorder = null;
      releaseRecordingStream();
      isRecording = false;
      setRecordingInterface(false);
    }, { once: true });

    const videoTrack = screenStream.getVideoTracks()[0];
    if (!videoTrack) throw new Error('Браузер не создал видеодорожку записи.');

    videoTrack.addEventListener('ended', () => {
      if (isRecording) stopSystemRecording();
    }, { once: true });

    // Таймслайс гарантирует регулярную выдачу данных и снижает риск
    // потери всей записи при остановке захвата браузером.
    mediaRecorder.start(1000);
    isRecording = true;
    setRecordingInterface(true);
  } catch (error) {
    console.warn('Screen capture rejected or failed:', error);
    releaseRecordingStream();
    mediaRecorder = null;
    recordedChunks = [];
    isRecording = false;
    setRecordingInterface(false);

    // Отмена окна выбора не считается поломкой и не требует второго сообщения.
    if (error?.name !== 'NotAllowedError' && error?.name !== 'AbortError') {
      alert(`Не удалось начать запись: ${error?.message || 'неизвестная ошибка'}`);
    }
  }
}

function stopSystemRecording() {
  if (!isRecording && (!mediaRecorder || mediaRecorder.state === 'inactive')) {
    releaseRecordingStream();
    setRecordingInterface(false);
    return;
  }

  isRecording = false;
  setRecordingInterface(false, true);

  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try {
      if (mediaRecorder.state === 'recording') mediaRecorder.requestData();
    } catch (_) { }

    try {
      mediaRecorder.stop();
    } catch (error) {
      console.warn('Recorder stop failed:', error);
      releaseRecordingStream();
      mediaRecorder = null;
      recordedChunks = [];
      setRecordingInterface(false);
    }
  } else {
    releaseRecordingStream();
    setRecordingInterface(false);
  }
}

recBtn?.addEventListener('click', () => {
  if (isRecording) stopSystemRecording();
  else startSystemRecording();
});

function closePanels() {
  $$('.side-panel').forEach(panel => panel.classList.remove('open'));
}

function openPanel(panelId) {
  closePanels();
  $(panelId)?.classList.add('open');
}

forumBtn?.addEventListener('click', () => openPanel('#forumPanel'));
donateBtn?.addEventListener('click', () => openPanel('#donatePanel'));
infoBtn?.addEventListener('click', () => openPanel('#infoPanel'));
$$('[data-close-panel]').forEach(button => button.addEventListener('click', closePanels));

$('#forumLink')?.addEventListener('click', event => {
  if (event.currentTarget.getAttribute('href') === '#') event.preventDefault();
});

setInterval(() => {
  const clock = $('#clock');
  if (clock) clock.textContent = new Date().toTimeString().split(' ')[0];
}, 1000);

// Нижнее видео: поддержка snizu.mp4 и snizu.MP4.
// Основное рекомендуемое имя файла — videos/snizu.mp4.
const bottomVideo = document.querySelector('video[data-cam="snizu"]');
if (bottomVideo) {
  let bottomFallbackUsed = false;

  bottomVideo.addEventListener('error', () => {
    if (bottomFallbackUsed) return;
    bottomFallbackUsed = true;

    const currentPath = bottomVideo.getAttribute('src') || '';
    if (currentPath.endsWith('/snizu.mp4')) {
      endedCameraVideos.delete(bottomVideo);
      bottomVideo.src = 'videos/snizu.MP4';
      bottomVideo.load();

      if (isAuthorized && videosStarted) {
        bottomVideo.play().catch(() => { });
      } else {
        bottomVideo.pause();
      }
    }
  });
}

// ===== ЧАТ =====
const CHAT_API_URL = '/api/messages';
const CHAT_POLL_INTERVAL = 2000;

let chatPollingInterval = null;
let chatSendCooldown = false;
let lastMessageCount = 0; // Для отслеживания количества сообщений
let isChatOpen = false;

// Элементы чата
const chatMessages = document.getElementById('chatMessages');
const chatInput = document.getElementById('chatInput');
const chatSendBtn = document.getElementById('chatSendBtn');
const chatStatus = document.getElementById('chatStatus');
const charCounter = document.getElementById('charCounter');

// Загрузка сообщений с проверкой на изменения
async function loadChatMessages() {
  try {
    const response = await fetch(CHAT_API_URL);
    if (!response.ok) throw new Error('Ошибка загрузки сообщений');

    const messages = await response.json();

    // Проверяем, изменилось ли количество сообщений
    if (messages.length === lastMessageCount && lastMessageCount > 0) {
      return messages; // Не обновляем DOM, если ничего не изменилось
    }

    lastMessageCount = messages.length;
    renderChatMessages(messages);
    return messages;
  } catch (error) {
    console.error('Ошибка загрузки чата:', error);
    showChatStatus('Не удалось загрузить сообщения', 'error');
    return [];
  }
}

// Отображение сообщений
function renderChatMessages(messages) {
  if (!chatMessages) return;

  if (messages.length === 0) {
    chatMessages.innerHTML = '<div class="chat-loading">Нет сообщений. Будьте первым!</div>';
    return;
  }

  const html = messages.map(msg => {
    const time = new Date(msg.timestamp).toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit'
    });

    const isSystem = msg.username === 'Система' || (msg.text && msg.text.startsWith('['));

    return `
            <div class="chat-message ${isSystem ? 'system' : ''}">
                <div class="msg-header">
                    <span class="msg-username">${escapeHtml(msg.username || 'Аноним')}</span>
                    <span class="msg-time">${time}</span>
                </div>
                <div class="msg-text">${escapeHtml(msg.text || '')}</div>
            </div>
        `;
  }).join('');

  chatMessages.innerHTML = html;
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// Экранирование HTML
function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Отправка сообщения
async function sendChatMessage(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }

  if (chatSendCooldown || !chatInput) return;

  const text = chatInput.value.trim();
  if (!text) {
    showChatStatus('Введите сообщение', 'error');
    return;
  }

  const username = sessionStorage.getItem('nightWatchName') || 'Оператор';

  // Блокируем интерфейс
  chatSendBtn.disabled = true;
  chatInput.disabled = true;
  chatSendCooldown = true;

  try {
    const response = await fetch(CHAT_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, text })
    });

    let data;
    try {
      data = await response.json();
    } catch {
      const textResponse = await response.text();
      console.warn('Ответ сервера (не JSON):', textResponse);
      showChatStatus('⚠️ Странный ответ сервера', 'error');
      return;
    }

    if (!response.ok) {
      if (response.status === 429) {
        const minutes = Math.ceil((data.bannedUntil || 1800000) / 60000);
        showChatStatus(`⛔ Бан на ${minutes} мин`, 'banned');
        chatInput.disabled = true;
        chatSendBtn.disabled = true;

        setTimeout(() => {
          chatInput.disabled = false;
          chatSendBtn.disabled = false;
          showChatStatus('Бан снят', 'success');
        }, data.bannedUntil || 1800000);
        return;
      }
      throw new Error(data.error || `Ошибка ${response.status}`);
    }

    // Успех
    chatInput.value = '';
    updateCharCounter();
    showChatStatus('✅ Отправлено', 'success');

    // Сбрасываем счетчик, чтобы принудительно обновить
    lastMessageCount = 0;
    await loadChatMessages();

  } catch (error) {
    console.error('Ошибка отправки:', error);
    showChatStatus(`❌ ${error.message || 'Ошибка'}`, 'error');
  } finally {
    chatSendBtn.disabled = false;
    chatInput.disabled = false;
    chatSendCooldown = false;
    chatInput.focus();
  }
}

// Статус чата
function showChatStatus(message, type = 'info') {
  if (!chatStatus) return;
  chatStatus.textContent = message;
  chatStatus.className = 'chat-status ' + type;

  clearTimeout(chatStatus._timeout);
  chatStatus._timeout = setTimeout(() => {
    if (chatStatus) chatStatus.textContent = '';
  }, 5000);
}

// Счетчик символов
function updateCharCounter() {
  if (!chatInput || !charCounter) return;
  const length = chatInput.value.length;
  const maxLength = 300;
  charCounter.textContent = `${length}/${maxLength}`;
  charCounter.className = length > maxLength * 0.9 ? 'near-limit' : '';
  if (length >= maxLength) charCounter.classList.add('over-limit');
}

// Инициализация чата
function initChat() {
  if (!chatInput || !chatSendBtn) return;

  chatInput.addEventListener('input', updateCharCounter);

  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage(e);
    }
  });

  chatSendBtn.addEventListener('click', sendChatMessage);
  updateCharCounter();
}

// Открытие/закрытие чата с polling
function setupChatPanel() {
  const origOpenPanel = openPanel;
  openPanel = function (panelId) {
    origOpenPanel(panelId);

    if (panelId === '#forumPanel') {
      isChatOpen = true;
      lastMessageCount = 0; // Сброс для принудительной загрузки
      loadChatMessages();
      if (!chatPollingInterval) {
        chatPollingInterval = setInterval(loadChatMessages, CHAT_POLL_INTERVAL);
      }
      setTimeout(() => chatInput?.focus(), 300);
    } else {
      isChatOpen = false;
      if (chatPollingInterval) {
        clearInterval(chatPollingInterval);
        chatPollingInterval = null;
      }
    }
  };

  const origClosePanels = closePanels;
  closePanels = function () {
    origClosePanels();
    isChatOpen = false;
    if (chatPollingInterval) {
      clearInterval(chatPollingInterval);
      chatPollingInterval = null;
    }
  };
}

// Запуск
document.addEventListener('DOMContentLoaded', () => {
  initChat();
  setupChatPanel();
});

// Очистка при уходе
window.addEventListener('beforeunload', () => {
  if (chatPollingInterval) {
    clearInterval(chatPollingInterval);
    chatPollingInterval = null;
  }
});
// ===== АДАПТИВНАЯ ПОДГРУЗКА ВИДЕО =====
let resizeTimeout = null;
let lastWindowWidth = window.innerWidth;

function updateVideosForScreenSize() {
  const currentWidth = window.innerWidth;
  const isMobile = currentWidth < 768;
  const wasMobile = lastWindowWidth < 768;
  
  // Если тип устройства изменился - перезагружаем видео
  if (isMobile !== wasMobile) {
    console.log(`📱 Смена устройства: ${wasMobile ? 'mobile' : 'desktop'} → ${isMobile ? 'mobile' : 'desktop'}`);
    
    cameraVideos.forEach(video => {
      // Сохраняем текущее время
      const currentTime = video.currentTime || 0;

      // HLS: пересоздаём поток с новым манифестом (desktop/mobile)
      if (hlsInstances.has(video) || video.dataset.hls) {
        switchHlsManifest(video);
        return;
      }

      // Перезагружаем видео, чтобы браузер выбрал новый source
      video.load();
      
      // Восстанавливаем позицию, если видео уже было запущено
      if (videosStarted && isAuthorized) {
        video.currentTime = Math.min(currentTime, video.duration || 0);
        if (!video.ended && !endedCameraVideos.has(video)) {
          video.play().catch(() => {});
        }
      }
    });
  }
  
  lastWindowWidth = currentWidth;
}

// Отслеживаем изменение размера окна
window.addEventListener('resize', function() {
  clearTimeout(resizeTimeout);
  resizeTimeout = setTimeout(() => {
    updateVideosForScreenSize();
  }, 300);
});

// Также обновляем при повороте экрана на мобильных
window.addEventListener('orientationchange', function() {
  setTimeout(() => {
    updateVideosForScreenSize();
  }, 400);
});
// Вспомогательная функция для проверки загруженных видео
function checkVideoSources() {
  console.log('=== ВИДЕО-ИСТОЧНИКИ ===');
  cameraVideos.forEach((video, index) => {
    const entry = hlsInstances.get(video);
    const currentSrc = video.currentSrc || video.src || 'не загружено';
    let hlsInfo = 'mp4 (нативный)';
    if (entry) {
      const level = entry.hls.currentLevel;
      const levels = entry.hls.levels;
      const lvl = levels[level];
      hlsInfo = `HLS ${lvl ? lvl.height + 'p' : '?'} (уровень ${level}/${levels.length - 1})`;
    }
    console.log(`Видео ${index + 1} [${video.dataset.cam}]:`, {
      sources: video.querySelectorAll('source').length,
      currentSrc: currentSrc,
      isMobile: window.innerWidth < 768,
      mode: hlsInfo
    });
  });
}

// Можно вызвать в консоли для отладки: checkVideoSources()
// Запуск бегущей строки
function setupTicker() {
  const ticker = document.querySelector('.ticker');
  const tickerText = document.querySelector('.ticker-text');
  if (!ticker || !tickerText) return;

  const measure = () => {
    const container = ticker.clientWidth;
    const text = tickerText.scrollWidth;
    // Полный путь от появления справа до полного ухода текста слева
    const travel = -(text + container);
    // Идемпотентно настраиваем ширину и скорость
    const duration = Math.max((container + text) / 90, 8);
    tickerText.style.setProperty('--travel', travel + 'px');
    tickerText.style.setProperty('--dur', duration + 's');
  };

  measure();
  window.addEventListener('resize', measure);
  // Запуск анимации
  setTimeout(() => {
    tickerText.classList.add('animate');
  }, 17000);
};

function positionOverlays() {
  document.querySelectorAll('.camera').forEach(container => {
    const video = container.querySelector('.camera-video');
    const overlay = container.querySelector('.vcr-overlay');

    if (!video.videoWidth) return;

    const contRect = container.getBoundingClientRect();
    const vidRect = video.getBoundingClientRect();

    let displayWidth, displayHeight, offsetX, offsetY;

    const padding = 5;

    // Левый верхний угол
    overlay.style.left = (vidRect.x - contRect.x + padding) + 'px';
    overlay.style.top = (vidRect.y - contRect.y + padding) + 'px';
  });
}

// Запускаем
window.addEventListener('load', positionOverlays);
window.addEventListener('resize', positionOverlays);

const observer = new ResizeObserver(positionOverlays);
document.querySelectorAll('.camera').forEach(el => observer.observe(el));

document.querySelectorAll('.camera-video').forEach(v => {
  v.addEventListener('loadedmetadata', positionOverlays);
});