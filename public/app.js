(() => {
  "use strict";

  const RADIO_API = "https://de1.api.radio-browser.info/json/stations/search";
  const FAV_KEY = "wavestation_favorites";
  const VOL_KEY = "wavestation_volume";
  const MUTE_KEY = "wavestation_mute";

  const audio = new Audio();
  window.__wsAudio = audio;
  let currentStation = null;
  let favorites = [];

  // DOM refs
  const searchInput = document.getElementById("search-input");
  const searchBtn = document.getElementById("search-btn");
  const genrePills = document.getElementById("genre-pills");
  const resultsList = document.getElementById("results-list");
  const resultsEmpty = document.getElementById("results-empty");
  const resultsPanel = document.getElementById("results-panel");
  const favoritesPanel = document.getElementById("favorites-panel");
  const favoritesList = document.getElementById("favorites-list");
  const favoritesEmpty = document.getElementById("favorites-empty");
  const tabs = document.querySelectorAll(".tab");

  // Now playing
  const npBar = document.getElementById("now-playing-bar");
  const npFavicon = document.getElementById("np-favicon");
  const npInfo = document.querySelector(".np-info");
  const npName = document.getElementById("np-name");
  const npMeta = document.getElementById("np-meta");
  const npStopBtn = document.getElementById("np-stop-btn");
  const npVolume = document.getElementById("np-volume");
  const npMute = document.getElementById("np-mute");
  const muteIconOn = document.getElementById("mute-icon-on");
  const muteIconOff = document.getElementById("mute-icon-off");

  /* ---------- Favorites ---------- */
  function loadFavorites() {
    try {
      favorites = JSON.parse(localStorage.getItem(FAV_KEY)) || [];
    } catch {
      favorites = [];
    }
  }

  function saveFavorites() {
    localStorage.setItem(FAV_KEY, JSON.stringify(favorites));
  }

  function isFav(url) {
    return favorites.some((f) => f.url === url);
  }

  function toggleFav(station) {
    const idx = favorites.findIndex((f) => f.url === station.url);
    if (idx >= 0) {
      favorites.splice(idx, 1);
    } else {
      favorites.push({
        name: station.name,
        url: station.url,
        favicon: station.favicon || "",
        country: station.country || "",
        tags: station.tags || "",
        hls: Boolean(station.hls),
      });
    }
    saveFavorites();
    renderFavorites();
    refreshFavButtons();
  }

  function refreshFavButtons() {
    document.querySelectorAll(".fav-btn").forEach((btn) => {
      const url = btn.dataset.url;
      if (!url) return;
      const fav = isFav(url);
      btn.classList.toggle("is-fav", fav);
      btn.innerHTML = fav ? "&#9733;" : "&#9734;";
    });
  }

  /* ---------- Volume ---------- */
  // Volume is applied after the visualizer reads the audio, so turning the sound
  // down doesn't flatten the visuals. Until that's wired up, use the element.
  function applyVolume() {
    const level = isMuted() ? 0 : parseInt(npVolume.value, 10) / 100;
    const output = window.__wsOutput;
    if (output) {
      output.gain.setTargetAtTime(level, output.context.currentTime, 0.015);
      audio.volume = 1;
    } else {
      audio.volume = level;
    }
  }
  window.__wsApplyVolume = applyVolume;

  function initVolume() {
    const saved = parseInt(localStorage.getItem(VOL_KEY), 10);
    npVolume.value = isNaN(saved) ? 80 : Math.max(0, Math.min(100, saved));
    applyVolume();
    updateMuteIcon(isMuted());

    npVolume.addEventListener("input", () => {
      applyVolume();
      localStorage.setItem(VOL_KEY, npVolume.value);
    });

    npMute.addEventListener("click", () => {
      const next = !isMuted();
      localStorage.setItem(MUTE_KEY, next ? "1" : "");
      applyVolume();
      updateMuteIcon(next);
    });
  }

  function isMuted() {
    return localStorage.getItem(MUTE_KEY) === "1";
  }

  function updateMuteIcon(muted) {
    muteIconOn.classList.toggle("hidden", muted);
    muteIconOff.classList.toggle("hidden", !muted);
  }

  /* ---------- Playback ---------- */
  let retryCount = 0;
  let retryTimer = null;
  const MAX_RETRIES = 4;
  const MAX_FIRST_RETRIES = 2; // for a station that hasn't played yet
  const RETRY_DELAYS = [2000, 4000, 8000, 15000];
  let stallTimer = null;
  const STALL_TIMEOUT = 12000;
  let stableTimer = null;
  const STABLE_AFTER = 10000;
  let playAttempt = 0;
  let hasPlayed = false;
  let connectionLost = false;

  function stationMeta(station) {
    return [station.country, station.tags].filter(Boolean).join(" · ");
  }

  function playStation(station) {
    if (!station?.url) return;
    clearRetry();
    currentStation = station;
    retryCount = 0;
    hasPlayed = false;
    setConnectionLost(false);
    startStream(station);

    npName.textContent = station.name || "Unknown Station";
    npMeta.textContent = stationMeta(station);

    if (station.favicon) {
      npFavicon.src = station.favicon;
      npFavicon.style.display = "";
      npFavicon.onerror = () => {
        npFavicon.style.display = "none";
      };
    } else {
      npFavicon.style.display = "none";
    }

    npBar.classList.remove("hidden");
    highlightPlaying();
  }

  async function startStream(station) {
    const attempt = ++playAttempt;
    destroyHls();
    resetStallTimer();
    const src = "/api/stream?url=" + encodeURIComponent(station.url);

    try {
      if (isHls(station) && !prefersNativeHls()) {
        // Silence the previous station while the HLS player loads
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        const Hls = await loadHls();
        if (attempt !== playAttempt) return;
        attachHls(Hls, src);
      } else {
        audio.src = src;
      }
      await audio.play();
    } catch (e) {
      // Switching stations aborts the previous play(); that isn't a failure
      if (attempt !== playAttempt || e.name === "AbortError") return;
      console.warn("Playback failed:", e);
      scheduleRetry();
    }
  }

  // One failure can be reported several ways (error event, rejected play(),
  // stall timer), so only the first report schedules a retry.
  function scheduleRetry() {
    if (!currentStation || retryTimer) return;
    clearTimeout(stallTimer);
    clearTimeout(stableTimer);

    if (retryCount >= (hasPlayed ? MAX_RETRIES : MAX_FIRST_RETRIES)) {
      playAttempt++;
      destroyHls();
      setConnectionLost(true);
      return;
    }
    const delay = RETRY_DELAYS[retryCount];
    retryCount++;
    npMeta.textContent = "Reconnecting...";
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (currentStation) startStream(currentStation);
    }, delay);
  }

  function clearRetry() {
    clearTimeout(retryTimer);
    retryTimer = null;
    clearTimeout(stallTimer);
    stallTimer = null;
    clearTimeout(stableTimer);
    stableTimer = null;
  }

  function setConnectionLost(lost) {
    connectionLost = lost;
    npInfo.classList.toggle("can-retry", lost);
    if (lost) {
      npMeta.textContent = "Connection lost — tap to retry";
      npInfo.setAttribute("role", "button");
      npInfo.tabIndex = 0;
    } else {
      npInfo.removeAttribute("role");
      npInfo.removeAttribute("tabindex");
    }
  }

  function retryNow() {
    if (!connectionLost || !currentStation) return;
    clearRetry();
    retryCount = 0;
    setConnectionLost(false);
    npMeta.textContent = "Reconnecting...";
    startStream(currentStation);
  }

  npInfo.addEventListener("click", retryNow);
  npInfo.addEventListener("keydown", (e) => {
    if (connectionLost && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      retryNow();
    }
  });

  function resetStallTimer() {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      if (currentStation && !audio.paused && audio.readyState < 3) {
        console.warn("Stream stalled, reconnecting...");
        scheduleRetry();
      }
    }, STALL_TIMEOUT);
  }

  audio.addEventListener("error", () => {
    if (currentStation) scheduleRetry();
  });

  // Live radio has no end, so a clean finish means the station dropped us
  audio.addEventListener("ended", () => {
    if (currentStation) scheduleRetry();
  });

  audio.addEventListener("stalled", () => {
    resetStallTimer();
  });

  audio.addEventListener("waiting", () => {
    resetStallTimer();
  });

  audio.addEventListener("playing", () => {
    clearRetry();
    if (!currentStation) return;
    hasPlayed = true;
    silentSecs = 0;
    // Don't forgive earlier failures until the stream proves stable
    stableTimer = setTimeout(() => {
      retryCount = 0;
    }, STABLE_AFTER);
    setConnectionLost(false);
    npMeta.textContent = stationMeta(currentStation);
  });

  audio.addEventListener("timeupdate", () => {
    clearTimeout(stallTimer);
  });

  // Some stations stay online while sending nothing but silence, which looks
  // the same as a broken player unless we say so.
  const SILENCE_LIMIT = 8; // seconds
  let silentSecs = 0;
  setInterval(() => {
    const analyser = window.__wsRadioAnalyser;
    const listening =
      currentStation && analyser && analyser.context.state === "running" &&
      !connectionLost && !retryTimer && !audio.paused && audio.readyState >= 3;
    if (!listening) {
      silentSecs = 0;
      return;
    }
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    if (samples.every((v) => Math.abs(v) < 1e-5)) {
      silentSecs++;
      if (silentSecs === SILENCE_LIMIT) {
        npMeta.textContent = "This station is only sending silence right now";
      }
    } else {
      if (silentSecs >= SILENCE_LIMIT) npMeta.textContent = stationMeta(currentStation);
      silentSecs = 0;
    }
  }, 1000);

  function stopStation() {
    clearRetry();
    playAttempt++;
    currentStation = null;
    destroyHls();
    audio.pause();
    audio.src = "";
    setConnectionLost(false);
    npBar.classList.add("hidden");
    highlightPlaying();
  }

  /* ---------- HLS stations (.m3u8) ---------- */
  const HLS_SRC = "https://cdn.jsdelivr.net/npm/hls.js@1.7.5/dist/hls.min.js";
  const HLS_INTEGRITY =
    "sha384-OYXwUsBNRex9vwWB4Qxhv5BJQXmysScivKT6Q/AC3xiCOcczxtUcVMrTZ4DbM7M2";
  let hlsLoading = null;
  let hls = null;

  function isHls(station) {
    return Boolean(station.hls) || /\.m3u8(\?|$)/i.test(station.url);
  }

  // Safari plays HLS itself
  function prefersNativeHls() {
    return (
      /^Apple/.test(navigator.vendor) &&
      audio.canPlayType("application/vnd.apple.mpegurl") !== ""
    );
  }

  // Only fetched the first time an HLS station is played
  function loadHls() {
    if (!hlsLoading) {
      hlsLoading = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = HLS_SRC;
        script.integrity = HLS_INTEGRITY;
        script.crossOrigin = "anonymous";
        script.onload = () => resolve(window.Hls);
        script.onerror = () => {
          hlsLoading = null;
          script.remove();
          reject(new Error("HLS player failed to load"));
        };
        document.head.appendChild(script);
      });
    }
    return hlsLoading;
  }

  function attachHls(Hls, src) {
    if (!Hls.isSupported()) throw new Error("HLS is not supported in this browser");
    const instance = new Hls();
    hls = instance;
    instance.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal || hls !== instance) return;
      console.warn("HLS error:", data.details);
      scheduleRetry();
    });
    instance.loadSource(src);
    instance.attachMedia(audio);
  }

  function destroyHls() {
    if (!hls) return;
    const old = hls;
    hls = null;
    old.destroy();
  }

  function highlightPlaying() {
    document.querySelectorAll(".station-card").forEach((card) => {
      const url = card.dataset.url;
      card.classList.toggle("playing", currentStation && url === currentStation.url);
    });
  }

  npStopBtn.addEventListener("click", stopStation);

  /* ---------- Search / Browse ---------- */
  let abortCtrl = null;
  const SEARCH_TIMEOUT = 10000;

  function searchStations(query, tag) {
    if (abortCtrl) abortCtrl.abort();
    const ctrl = new AbortController();
    abortCtrl = ctrl;

    resultsList.innerHTML = "";
    resultsEmpty.innerHTML = "";
    resultsList.innerHTML =
      '<div class="loading"><div class="spinner"></div>Searching...</div>';

    const params = new URLSearchParams({
      limit: "30",
      order: "votes",
      reverse: "true",
      hidebroken: "true",
    });
    if (query) params.set("name", query);
    if (tag) params.set("tag", tag);

    const timeout = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT);

    fetch(`${RADIO_API}?${params}`, { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error("Search returned " + r.status);
        return r.json();
      })
      .then((stations) => {
        clearTimeout(timeout);
        if (ctrl !== abortCtrl) return;
        const valid = (stations || []).filter((st) => {
          const u = st.url_resolved || st.url;
          return u && (u.startsWith("https") || u.startsWith("http"));
        });
        renderResults(valid);
      })
      .catch((err) => {
        clearTimeout(timeout);
        // A newer search replaced this one; otherwise it failed or timed out
        if (ctrl !== abortCtrl) return;
        console.warn("Search failed:", err);
        resultsList.innerHTML = "";
        resultsEmpty.innerHTML = "<p>Search failed — try again</p>";
        resultsEmpty.style.display = "";
      });
  }

  function renderResults(stations) {
    resultsList.innerHTML = "";
    if (!stations.length) {
      resultsEmpty.innerHTML = "<p>No stations found</p>";
      resultsEmpty.style.display = "";
      return;
    }
    resultsEmpty.style.display = "none";
    stations.forEach((st) => {
      const url = st.url_resolved || st.url;
      const card = makeStationCard({
        name: st.name,
        url,
        favicon: st.favicon || "",
        country: st.country || "",
        tags: st.tags || "",
        hls: st.hls === 1,
      });
      resultsList.appendChild(card);
    });
    highlightPlaying();
  }

  /* ---------- Station Card ---------- */
  function makeStationCard(station) {
    const card = document.createElement("div");
    card.className = "station-card";
    card.dataset.url = station.url;

    if (station.favicon) {
      const img = document.createElement("img");
      img.className = "station-icon";
      img.src = station.favicon;
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => {
        const ph = document.createElement("div");
        ph.className = "station-icon-placeholder";
        ph.innerHTML = "&#x1F4FB;";
        img.replaceWith(ph);
      };
      card.appendChild(img);
    } else {
      const ph = document.createElement("div");
      ph.className = "station-icon-placeholder";
      ph.innerHTML = "&#x1F4FB;";
      card.appendChild(ph);
    }

    const info = document.createElement("div");
    info.className = "station-info";

    const name = document.createElement("div");
    name.className = "station-name";
    name.textContent = station.name;

    const meta = document.createElement("div");
    meta.className = "station-meta";
    meta.textContent = [station.country, station.tags]
      .filter(Boolean)
      .join(" · ");

    info.appendChild(name);
    info.appendChild(meta);
    card.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "station-actions";

    // EQ playing indicator
    const eq = document.createElement("div");
    eq.className = "play-indicator";
    eq.innerHTML =
      '<div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div>';
    actions.appendChild(eq);

    // Fav button
    const fav = document.createElement("button");
    fav.type = "button";
    fav.className = "fav-btn" + (isFav(station.url) ? " is-fav" : "");
    fav.dataset.url = station.url;
    fav.innerHTML = isFav(station.url) ? "&#9733;" : "&#9734;";
    fav.title = "Favorite";
    fav.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFav(station);
    });
    actions.appendChild(fav);

    card.appendChild(actions);

    card.addEventListener("click", () => playStation(station));

    return card;
  }

  /* ---------- Favorites rendering ---------- */
  function renderFavorites() {
    favoritesList.innerHTML = "";
    if (!favorites.length) {
      favoritesEmpty.style.display = "";
      return;
    }
    favoritesEmpty.style.display = "none";
    favorites.forEach((st) => {
      const card = makeStationCard(st);
      favoritesList.appendChild(card);
    });
    highlightPlaying();
  }

  /* ---------- Tabs ---------- */
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      tabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      const which = tab.dataset.tab;
      resultsPanel.classList.toggle("hidden", which !== "results");
      favoritesPanel.classList.toggle("hidden", which !== "favorites");
    });
  });

  /* ---------- Genre pills ---------- */
  genrePills.addEventListener("click", (e) => {
    const pill = e.target.closest(".pill");
    if (!pill) return;
    genrePills.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");

    // Switch to Stations tab
    tabs.forEach((t) => t.classList.remove("active"));
    document.querySelector('[data-tab="results"]').classList.add("active");
    resultsPanel.classList.remove("hidden");
    favoritesPanel.classList.add("hidden");

    // "All" has no genre, which lists the most popular stations
    searchInput.value = "";
    searchStations("", pill.dataset.genre);
  });

  /* ---------- Search submit ---------- */
  function doSearch() {
    const q = searchInput.value.trim();
    if (!q) return;
    genrePills.querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));

    // Switch to Stations tab
    tabs.forEach((t) => t.classList.remove("active"));
    document.querySelector('[data-tab="results"]').classList.add("active");
    resultsPanel.classList.remove("hidden");
    favoritesPanel.classList.add("hidden");

    searchStations(q, "");
  }

  searchBtn.addEventListener("click", doSearch);
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") doSearch();
  });

  /* ---------- Init ---------- */
  loadFavorites();
  renderFavorites();
  initVolume();
  searchStations("", "");
})();
