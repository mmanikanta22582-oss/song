const DB_NAME = "PulseStreamDB";
const DB_VERSION = 1;
const STORE_NAME = "songs";

const importBtn = document.getElementById("importBtn");
const audioInput = document.getElementById("audioInput");
const trackListEl = document.getElementById("trackList");
const emptyStateEl = document.getElementById("emptyState");
const statusBannerEl = document.getElementById("statusBanner");
const storageCountEl = document.getElementById("storageCount");
const notifPermBtn = document.getElementById("notifPermBtn");

const playerBarEl = document.getElementById("playerBar");
const audioPlayer = document.getElementById("audioPlayer");
const nowTitleEl = document.getElementById("nowTitle");
const nowStatusEl = document.getElementById("nowStatus");
const playPauseBtn = document.getElementById("playPauseBtn");
const prevBtn = document.getElementById("prevBtn");
const nextBtn = document.getElementById("nextBtn");
const seekBar = document.getElementById("seekBar");
const currentTimeEl = document.getElementById("currentTime");
const durationTimeEl = document.getElementById("durationTime");

let tracks = [];
let currentIndex = -1;
let currentObjectUrl = null;
let isSeeking = false;
let activeNotification = null;

const AUDIO_EXTENSIONS = /\.(mp3|m4a|wav|ogg|aac|flac|opus|webm|amr|3gp)$/i;

const ARTWORK_URL =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <rect width="512" height="512" rx="96" fill="#121212"/>
      <rect x="136" y="210" width="28" height="92" rx="14" fill="#1DB954"/>
      <rect x="190" y="156" width="28" height="200" rx="14" fill="#1DB954"/>
      <rect x="244" y="116" width="28" height="280" rx="14" fill="#1DB954"/>
      <rect x="298" y="172" width="28" height="168" rx="14" fill="#1DB954"/>
      <rect x="352" y="220" width="28" height="72" rx="14" fill="#1DB954"/>
    </svg>
  `);

function showStatus(message, isError = false) {
  statusBannerEl.textContent = message;
  statusBannerEl.classList.toggle("error", isError);
  statusBannerEl.classList.remove("hidden");
  clearTimeout(showStatus._timer);
  showStatus._timer = setTimeout(() => {
    statusBannerEl.classList.add("hidden");
  }, 4500);
}

// ---------------- IndexedDB Persistent Storage ----------------
function openDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id", autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveSongToDB(file) {
  // Read into ArrayBuffer first so Android content:// file handles never expire
  const buffer = await file.arrayBuffer();
  const mimeType = file.type || "audio/mpeg";
  const blob = new Blob([buffer], { type: mimeType });

  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const record = {
      title: file.name.replace(/\.[^/.]+$/, ""),
      fileName: file.name,
      mimeType,
      size: file.size || buffer.byteLength,
      blob,
      addedAt: Date.now()
    };
    const req = store.add(record);
    req.onsuccess = () => resolve({ ...record, id: req.result });
    req.onerror = () => reject(req.error);
  });
}

async function loadAllSongsFromDB() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function deleteSongFromDB(id) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ---------------- Spotify-Style Media Notification ----------------
function updateNotificationButtonUI() {
  if (!("Notification" in window)) {
    notifPermBtn.textContent = "Notify: N/A";
    notifPermBtn.disabled = true;
    return;
  }
  if (Notification.permission === "granted") {
    notifPermBtn.textContent = "Notify: On";
    notifPermBtn.classList.add("enabled");
  } else if (Notification.permission === "denied") {
    notifPermBtn.textContent = "Notify: Blocked";
  } else {
    notifPermBtn.textContent = "Enable Notify";
  }
}

async function requestNotificationPermission() {
  if (!("Notification" in window)) return;
  if (Notification.permission === "default") {
    try {
      await Notification.requestPermission();
    } catch (_) {}
  }
  updateNotificationButtonUI();
}

function showNowPlayingNotification(track) {
  if (!track) return;

  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: "PulseStream Local Library",
      album: "Saved Offline",
      artwork: [{ src: ARTWORK_URL, sizes: "512x512", type: "image/svg+xml" }]
    });

    navigator.mediaSession.setActionHandler("play", () => audioPlayer.play());
    navigator.mediaSession.setActionHandler("pause", () => audioPlayer.pause());
    navigator.mediaSession.setActionHandler("previoustrack", () => playPrevious());
    navigator.mediaSession.setActionHandler("nexttrack", () => playNext());
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (typeof details.seekTime === "number") {
        audioPlayer.currentTime = details.seekTime;
      }
    });
  }

  if ("Notification" in window && Notification.permission === "granted") {
    try {
      if (activeNotification) {
        activeNotification.close();
      }
      activeNotification = new Notification("Now Playing • PulseStream", {
        body: track.title,
        icon: ARTWORK_URL,
        tag: "pulsestream-now-playing",
        renotify: true,
        silent: true
      });
      activeNotification.onclick = () => {
        window.focus();
        activeNotification.close();
      };
    } catch (_) {}
  }
}

// ---------------- UI & Playback Logic ----------------
function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function formatSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderTracks() {
  storageCountEl.textContent = `${tracks.length} saved ${tracks.length === 1 ? "track" : "tracks"}`;
  trackListEl.innerHTML = "";

  if (tracks.length === 0) {
    emptyStateEl.style.display = "block";
    return;
  }
  emptyStateEl.style.display = "none";

  tracks.forEach((track, index) => {
    const isCurrent = index === currentIndex;
    const li = document.createElement("li");
    li.className = `track-item${isCurrent ? " active" : ""}`;
    li.innerHTML = `
      <div class="track-main">
        <div class="track-title">${track.title}</div>
        <div class="track-sub">${formatSize(track.size)} • Saved in app</div>
      </div>
      <div class="track-actions">
        <span class="play-pill">${isCurrent && !audioPlayer.paused ? "Playing" : "Play"}</span>
        <button type="button" class="delete-btn" aria-label="Remove song">Remove</button>
      </div>
    `;

    li.querySelector(".track-main").addEventListener("click", () => playTrack(index));
    li.querySelector(".play-pill").addEventListener("click", () => playTrack(index));
    li.querySelector(".delete-btn").addEventListener("click", async (e) => {
      e.stopPropagation();
      await removeTrack(index);
    });

    trackListEl.appendChild(li);
  });
}

async function playTrack(index) {
  if (index < 0 || index >= tracks.length) return;
  currentIndex = index;
  const track = tracks[currentIndex];

  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
  }
  currentObjectUrl = URL.createObjectURL(track.blob);

  audioPlayer.src = currentObjectUrl;
  nowTitleEl.textContent = track.title;
  nowStatusEl.textContent = "Playing in background";
  playerBarEl.classList.remove("hidden");

  showNowPlayingNotification(track);
  renderTracks();

  try {
    await audioPlayer.play();
  } catch (_) {
    nowStatusEl.textContent = "Tap Play to start";
  }
}

async function removeTrack(index) {
  const target = tracks[index];
  if (!target) return;
  await deleteSongFromDB(target.id);
  tracks.splice(index, 1);

  if (index === currentIndex) {
    audioPlayer.pause();
    audioPlayer.removeAttribute("src");
    currentIndex = -1;
    playerBarEl.classList.add("hidden");
  } else if (index < currentIndex) {
    currentIndex -= 1;
  }
  renderTracks();
}

function playNext() {
  if (tracks.length === 0) return;
  playTrack((currentIndex + 1) % tracks.length);
}

function playPrevious() {
  if (tracks.length === 0) return;
  playTrack((currentIndex - 1 + tracks.length) % tracks.length);
}

// Open native file picker directly on user click (no async prompt blocking picker gesture)
importBtn.addEventListener("click", () => {
  audioInput.click();
});

notifPermBtn.addEventListener("click", requestNotificationPermission);

audioInput.addEventListener("change", async (event) => {
  const rawFiles = Array.from(event.target.files || []);
  if (rawFiles.length === 0) return;

  const validFiles = rawFiles.filter(
    (f) => (f.type && f.type.startsWith("audio/")) || AUDIO_EXTENSIONS.test(f.name)
  );

  if (validFiles.length === 0) {
    showStatus("Selected file is not an audio file. Pick MP3, M4A, WAV, AAC, or FLAC.", true);
    event.target.value = "";
    return;
  }

  showStatus(`Importing ${validFiles.length} ${validFiles.length === 1 ? "song" : "songs"}...`);

  const wasEmpty = tracks.length === 0;
  let importedCount = 0;

  for (const file of validFiles) {
    try {
      const saved = await saveSongToDB(file);
      tracks.push(saved);
      importedCount += 1;
    } catch (err) {
      showStatus(`Could not save "${file.name}": ${err.message || "Storage error"}`, true);
    }
  }

  renderTracks();

  if (importedCount > 0) {
    showStatus(`Saved ${importedCount} ${importedCount === 1 ? "song" : "songs"} to your library.`);
    if (wasEmpty) {
      playTrack(0);
    }
  }

  event.target.value = "";
});

playPauseBtn.addEventListener("click", () => {
  if (currentIndex === -1 && tracks.length > 0) {
    playTrack(0);
    return;
  }
  if (audioPlayer.paused) {
    audioPlayer.play();
  } else {
    audioPlayer.pause();
  }
});

prevBtn.addEventListener("click", playPrevious);
nextBtn.addEventListener("click", playNext);

audioPlayer.addEventListener("play", () => {
  playPauseBtn.textContent = "Pause";
  nowStatusEl.textContent = document.hidden ? "Playing in background" : "Playing";
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = "playing";
  }
  if (currentIndex >= 0) {
    showNowPlayingNotification(tracks[currentIndex]);
  }
  renderTracks();
});

audioPlayer.addEventListener("pause", () => {
  playPauseBtn.textContent = "Play";
  nowStatusEl.textContent = "Paused";
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = "paused";
  }
  renderTracks();
});

audioPlayer.addEventListener("ended", playNext);

audioPlayer.addEventListener("loadedmetadata", () => {
  seekBar.max = Number.isFinite(audioPlayer.duration) ? audioPlayer.duration : 100;
  durationTimeEl.textContent = formatTime(audioPlayer.duration);
});

audioPlayer.addEventListener("timeupdate", () => {
  if (!isSeeking) {
    seekBar.value = audioPlayer.currentTime || 0;
  }
  currentTimeEl.textContent = formatTime(audioPlayer.currentTime);
  durationTimeEl.textContent = formatTime(audioPlayer.duration);
});

seekBar.addEventListener("input", () => {
  isSeeking = true;
  currentTimeEl.textContent = formatTime(Number(seekBar.value));
});

seekBar.addEventListener("change", () => {
  audioPlayer.currentTime = Number(seekBar.value);
  isSeeking = false;
});

document.addEventListener("visibilitychange", () => {
  if (!audioPlayer.paused) {
    nowStatusEl.textContent = document.hidden ? "Playing in background" : "Playing";
  }
});

(async function initApp() {
  updateNotificationButtonUI();
  try {
    tracks = await loadAllSongsFromDB();
  } catch (_) {
    showStatus("Storage unavailable in private/incognito mode.", true);
  }
  renderTracks();
})();
