(() => {
  "use strict";

  const RADIO_API = "https://de1.api.radio-browser.info/json/stations";
  const FAV_KEY = "wavestation_favorites";
  const VOL_KEY = "wavestation_volume";
  const MUTE_KEY = "wavestation_mute";
  const LAST_KEY = "wavestation_last";
  const TROUBLE_KEY = "wavestation_trouble";

  const audio = new Audio();
  window.__wsAudio = audio;
  let currentStation = null; // the one playing, or trying to
  let shownStation = null; // the one in the player bar, which stays after stopping
  let favorites = [];
  let results = [];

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
  const npShareBtn = document.getElementById("np-share-btn");
  const npSleepBtn = document.getElementById("np-sleep-btn");
  const npSleepLeft = document.getElementById("np-sleep-left");
  const npVolume = document.getElementById("np-volume");
  const npMute = document.getElementById("np-mute");
  const muteIconOn = document.getElementById("mute-icon-on");
  const muteIconOff = document.getElementById("mute-icon-off");

  function readSaved(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) || fallback;
    } catch {
      return fallback;
    }
  }

  /* ---------- Favorites ---------- */
  function loadFavorites() {
    favorites = readSaved(FAV_KEY, []);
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
      favorites.push(station);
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
  let sleepFade = 1; // drops to 0 as the sleep timer runs out

  // Volume is applied after the visualizer reads the audio, so turning the sound
  // down doesn't flatten the visuals. Until that's wired up, use the element.
  function applyVolume() {
    const level = (isMuted() ? 0 : parseInt(npVolume.value, 10) / 100) * sleepFade;
    const output = window.__wsOutput;
    if (output) {
      const glide = sleepFade < 1 ? 0.3 : 0.015; // seconds
      output.gain.setTargetAtTime(level, output.context.currentTime, glide);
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

  let starting = false;
  let releaseTimer = null;
  const RELEASE_AFTER = 5 * 60000;

  function stationMeta(station) {
    return [station.country, station.tags].filter(Boolean).join(" · ");
  }

  /* ---------- Player bar ---------- */
  let songTitle = "";
  let status = ""; // shown instead of the song while something is wrong
  let notice = ""; // shown briefly over everything
  let noticeTimer = null;

  function showStation(station) {
    shownStation = station;
    npName.textContent = station.name || "Unknown Station";
    npFavicon.style.display = station.favicon ? "" : "none";
    npFavicon.onerror = () => {
      npFavicon.style.display = "none";
    };
    if (station.favicon) npFavicon.src = station.favicon;
    npBar.classList.remove("hidden");
    renderNowPlaying();
  }

  function setStatus(text) {
    status = text;
    renderNowPlaying();
  }

  function flash(text) {
    notice = text;
    renderNowPlaying();
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      notice = "";
      renderNowPlaying();
    }, 2500);
  }

  function renderNowPlaying() {
    if (!shownStation) return;
    npMeta.textContent = notice || status || songTitle || stationMeta(shownStation);
    npMeta.classList.toggle("is-song", Boolean(songTitle) && !status && !notice);
    npStopBtn.classList.toggle("is-stopped", !currentStation);
    npStopBtn.title = currentStation ? "Stop (Space)" : "Play (Space)";
    npStopBtn.setAttribute("aria-label", currentStation ? "Stop" : "Play");
    updateMediaSession();
  }

  function setSong(title) {
    if (title === songTitle) return;
    songTitle = title;
    renderNowPlaying();
    announceTrack();
  }

  // The visualizer shows this for a few seconds in fullscreen
  function announceTrack() {
    if (!currentStation) return;
    document.dispatchEvent(new CustomEvent("ws-track", {
      detail: { song: songTitle, station: currentStation.name || "" },
    }));
  }

  /* ---------- Song titles ---------- */
  let titleSource = null;
  let titleTimer = null;

  function closeTitles() {
    if (titleSource) titleSource.close();
    titleSource = null;
    clearTimeout(titleTimer);
  }

  function openTitles(id) {
    closeTitles();
    titleSource = new EventSource("/api/titles?id=" + id);
    titleSource.onmessage = (e) => {
      const station = currentStation;
      if (!station) return;
      const title = cleanTitle(JSON.parse(e.data), station);
      // Titles arrive ahead of the sound by however much is buffered
      const { buffered, currentTime } = audio;
      const ahead = buffered.length ? buffered.end(buffered.length - 1) - currentTime : 0;
      const wait = songTitle ? Math.min(30, Math.max(0, ahead)) * 1000 : 0;
      clearTimeout(titleTimer);
      titleTimer = setTimeout(() => {
        if (currentStation === station) setSong(title);
      }, wait);
    };
  }

  function cleanTitle(raw, station) {
    // Some networks send: Artist - text="Title" song_spot="M" ...
    const tagged = /^(.*?) - text="([^"]*)"/.exec(raw);
    const title = (tagged ? `${tagged[1]} - ${tagged[2]}` : raw)
      .replace(/\s+/g, " ")
      .replace(/^[\s-]+|[\s-]+$/g, "");
    const isName = title.toLowerCase() === (station.name || "").trim().toLowerCase();
    return isName || /https?:\/\//i.test(title) || !/[\p{L}\d]/u.test(title) ? "" : title;
  }

  /* ---------- Media keys and lock screen ---------- */
  const mediaSession = "MediaMetadata" in window ? navigator.mediaSession : null;

  function updateMediaSession() {
    if (!mediaSession) return;
    const { name, favicon } = shownStation;
    const hasIcon = /^https:/.test(favicon || "") && npFavicon.style.display !== "none";
    mediaSession.metadata = new MediaMetadata({
      title: songTitle || name || "WaveStation",
      artist: songTitle ? name : "WaveStation",
      artwork: [hasIcon ? { src: favicon } : { src: "/icon-512.png", sizes: "512x512", type: "image/png" }],
    });
    mediaSession.playbackState = currentStation ? "playing" : "paused";
  }

  // Next and previous go through favorites, or the list on screen without any
  function stepStation(step) {
    const list = favorites.length ? favorites : results;
    if (!list.length) return;
    const at = list.findIndex((st) => shownStation && st.url === shownStation.url);
    const next = at < 0 ? (step > 0 ? 0 : list.length - 1) : (at + step + list.length) % list.length;
    playStation(list[next]);
  }

  function togglePlay() {
    if (currentStation) stopStation();
    else playStation(shownStation);
  }

  if (mediaSession) {
    const actions = {
      play: () => playStation(shownStation),
      pause: () => stopStation(),
      stop: () => stopStation(),
      nexttrack: () => stepStation(1),
      previoustrack: () => stepStation(-1),
    };
    Object.entries(actions).forEach(([name, run]) => {
      try {
        mediaSession.setActionHandler(name, run);
      } catch {
        // This browser doesn't have that control
      }
    });
  }

  /* ---------- Starting and stopping ---------- */

  function playStation(station) {
    if (!station?.url) return;
    clearRetry();
    currentStation = station;
    retryCount = 0;
    hasPlayed = false;
    setConnectionLost(false);
    startStream(station);

    songTitle = "";
    status = "";
    showStation(station);
    announceTrack();
    localStorage.setItem(LAST_KEY, JSON.stringify(station));
    highlightPlaying();
  }

  async function startStream(station) {
    const attempt = ++playAttempt;
    starting = true;
    clearTimeout(releaseTimer);
    destroyHls();
    closeTitles();
    resetStallTimer();
    let src = "/api/stream?url=" + encodeURIComponent(station.url);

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
        if (!isHls(station)) {
          const id = crypto.randomUUID();
          src += "&id=" + id;
          openTitles(id);
        }
        audio.src = src;
      }
      await audio.play();
    } catch (e) {
      // Switching stations aborts the previous play(); that isn't a failure
      if (attempt !== playAttempt || e.name === "AbortError") return;
      console.warn("Playback failed:", e);
      scheduleRetry();
    } finally {
      if (attempt === playAttempt) starting = false;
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
      closeTitles();
      if (!hasPlayed && navigator.onLine) markTrouble(currentStation.url, true);
      setConnectionLost(true);
      return;
    }
    // A station that was playing fine is usually back at once
    const delay = hasPlayed && retryCount === 0 ? 200 : RETRY_DELAYS[retryCount];
    retryCount++;
    setStatus("Reconnecting...");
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
      setStatus("Connection lost — tap to retry");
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
    setStatus("Reconnecting...");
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
    setStatus("");
  });

  // Unplugging headphones or taking a call can pause the audio without us
  audio.addEventListener("pause", () => {
    if (currentStation && !starting && !retryTimer && !connectionLost && !audio.ended) stopStation();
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
        setStatus("This station is only sending silence right now");
        markTrouble(currentStation.url, true);
      }
    } else {
      if (silentSecs >= SILENCE_LIMIT) setStatus("");
      markTrouble(currentStation.url, false);
      silentSecs = 0;
    }
  }, 1000);

  function stopStation() {
    clearRetry();
    playAttempt++;
    currentStation = null;
    starting = false;
    destroyHls();
    closeTitles();
    audio.pause();
    // Lock screen controls go away with the stream, so hold on to it for a while
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      audio.removeAttribute("src");
      audio.load();
    }, RELEASE_AFTER);
    setSleep(0);
    setConnectionLost(false);
    songTitle = "";
    setStatus("");
    highlightPlaying();
  }

  /* ---------- Sleep timer ---------- */
  const SLEEP_CHOICES = [0, 15, 30, 60]; // minutes
  const SLEEP_FADE = 20; // seconds
  let sleepMinutes = 0;
  let sleepAt = 0;
  let sleepTick = null;

  function setSleep(minutes) {
    clearInterval(sleepTick);
    sleepMinutes = minutes;
    if (minutes) {
      sleepAt = Date.now() + minutes * 60000;
      sleepTick = setInterval(updateSleep, 500);
    }
    updateSleep();
  }

  function updateSleep() {
    const left = sleepMinutes ? (sleepAt - Date.now()) / 1000 : 0;
    if (sleepMinutes && left <= 0) return stopStation(); // which also turns this off
    const fade = sleepMinutes ? Math.min(1, left / SLEEP_FADE) : 1;
    if (fade !== sleepFade) {
      sleepFade = fade;
      applyVolume();
    }
    npSleepBtn.classList.toggle("is-on", sleepMinutes > 0);
    npSleepLeft.textContent = sleepMinutes ? Math.ceil(left / 60) : "";
  }

  npSleepBtn.addEventListener("click", () => {
    if (!currentStation) return flash("Play a station first");
    const next = SLEEP_CHOICES[(SLEEP_CHOICES.indexOf(sleepMinutes) + 1) % SLEEP_CHOICES.length];
    setSleep(next);
    flash(next ? `Stopping in ${next} minutes` : "Sleep timer off");
  });

  /* ---------- Stations with problems ---------- */
  // Ones that were silent or wouldn't play here go to the end of lists for a while
  const TROUBLE_DAYS = 3;
  const trouble = readSaved(TROUBLE_KEY, {});
  Object.keys(trouble).forEach((url) => {
    if (Date.now() - trouble[url] > TROUBLE_DAYS * 86400000) delete trouble[url];
  });

  function markTrouble(url, bad) {
    if (Boolean(trouble[url]) === bad) return;
    if (bad) trouble[url] = Date.now();
    else delete trouble[url];
    localStorage.setItem(TROUBLE_KEY, JSON.stringify(trouble));
  }

  /* ---------- Links to a station ---------- */
  const STATION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

  // Stations saved before links existed have no id, so look those up by name
  async function stationId(station) {
    if (!station.id) {
      const params = new URLSearchParams({ name: station.name, nameExact: "true", limit: "50" });
      const found = await (await fetch(`${RADIO_API}/search?${params}`)).json();
      const match = found.find((st) => toStation(st).url === station.url);
      if (match) station.id = match.stationuuid;
    }
    return station.id;
  }

  async function shareStation() {
    const station = shownStation;
    try {
      const id = await stationId(station);
      if (!id) return flash("This station can't be linked");
      const params = new URLSearchParams({ station: id });
      const theme = window.__wsThemeName && window.__wsThemeName();
      if (theme) params.set("theme", theme.toLowerCase());
      const url = `${location.origin}/?${params}`;
      // Phones have a useful share menu; on a computer, copying is quicker
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: `${station.name} on WaveStation`, url });
      } else {
        try {
          await navigator.clipboard.writeText(url);
          flash("Link copied");
        } catch {
          prompt("Copy this link:", url);
        }
      }
    } catch (e) {
      if (e.name !== "AbortError") flash("Couldn't create a link");
    }
  }

  npShareBtn.addEventListener("click", shareStation);

  // Browsers only allow sound after a click, so a linked or remembered station
  // waits in the player bar.
  async function restoreStation() {
    const last = readSaved(LAST_KEY, null);
    if (last && last.url) showStation(last);

    const id = new URLSearchParams(location.search).get("station");
    if (!id || !STATION_ID.test(id)) return;
    try {
      const [found] = await (await fetch(`${RADIO_API}/byuuid/${id}`)).json();
      if (currentStation) return; // already picked something else
      if (!found) throw new Error("No such station");
      showStation(toStation(found));
      setStatus("Press play to listen");
    } catch (e) {
      console.warn("Linked station failed:", e);
      if (shownStation) flash("That station couldn't be found");
    }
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

  npStopBtn.addEventListener("click", togglePlay);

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
      order: "clickcount", // listens in the last day
      reverse: "true",
      hidebroken: "true",
    });
    if (query) params.set("name", query);
    if (tag) params.set("tag", tag);

    const timeout = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT);

    fetch(`${RADIO_API}/search?${params}`, { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error("Search returned " + r.status);
        return r.json();
      })
      .then((stations) => {
        clearTimeout(timeout);
        if (ctrl !== abortCtrl) return;
        const valid = (stations || []).map(toStation).filter((st) => /^https?:/.test(st.url || ""));
        renderResults([...valid.filter((st) => !trouble[st.url]), ...valid.filter((st) => trouble[st.url])]);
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

  // From Radio Browser's format to ours
  function toStation(st) {
    return {
      id: st.stationuuid,
      name: st.name,
      url: st.url_resolved || st.url,
      favicon: st.favicon || "",
      country: st.country || "",
      tags: st.tags || "",
      hls: st.hls === 1,
    };
  }

  function renderResults(stations) {
    results = stations;
    resultsList.innerHTML = "";
    if (!stations.length) {
      resultsEmpty.innerHTML = "<p>No stations found</p>";
      resultsEmpty.style.display = "";
      return;
    }
    resultsEmpty.style.display = "none";
    stations.forEach((st) => resultsList.appendChild(makeStationCard(st)));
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

  /* ---------- Keyboard shortcuts ---------- */
  const SHORTCUTS = { f: "fullscreen-btn", t: "theme-btn", m: "np-mute" };

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.target.closest("input:not([type=range]), textarea")) return;
    const button = SHORTCUTS[e.key.toLowerCase()];
    if (button) document.getElementById(button).click();
    // Space already presses whichever button has focus
    if (e.key === " " && shownStation && !e.target.closest("button, a, [role=button]")) {
      e.preventDefault();
      togglePlay();
    }
  });

  /* ---------- Init ---------- */
  loadFavorites();
  renderFavorites();
  initVolume();
  restoreStation();
  searchStations("", "");
  // Both scripts have read the link by now; without this, reloading would undo
  // whatever was picked since
  if (location.search) window.addEventListener("load", () => history.replaceState(null, "", location.pathname));
})();
