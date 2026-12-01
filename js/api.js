(function () {
  const cache = new Map();
  const cacheTimes = { ratings: 15000, recent_matches: 15000, events: 15000, player_directory: 15000 };
  let legacyReads;
  const countryCodes = "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW".split(" ");
  const countrySet = new Set(countryCodes);
  const regionNames = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;

  function countryCode(value) {
    const code = String(value ?? "").trim().toUpperCase();
    if (code === "UK") return "GB";
    if (code === "EL") return "GR";
    return countrySet.has(code) ? code : "";
  }

  function countryName(value) {
    const code = countryCode(value);
    return code ? regionNames?.of(code) || code : "";
  }

  function flag(value, { decorative = false } = {}) {
    const code = countryCode(value);
    if (!code) return null;
    const wrapper = document.createElement("span");
    wrapper.className = "country-flag country-flag-sprite";
    wrapper.title = countryName(code);
    const index = countryCodes.indexOf(code);
    wrapper.style.backgroundPosition = `${-(index % 16) * 24}px ${-Math.floor(index / 16) * 16}px`;
    if (decorative) wrapper.setAttribute("aria-hidden", "true");
    else {
      wrapper.setAttribute("role", "img");
      wrapper.setAttribute("aria-label", wrapper.title);
    }
    return wrapper;
  }

  function url(action, params = {}) {
    if (!window.API?.BASE) throw new Error("The Slaps results connection is unavailable.");
    const endpoint = new URL(window.API.BASE);
    endpoint.search = new URLSearchParams({ ...params, action });
    return endpoint.href;
  }

  async function request(endpoint, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 18000);
    try {
      const response = await fetch(endpoint, {
        ...options,
        credentials: "omit",
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`The server responded with HTTP ${response.status}.`);
      const result = await response.json();
      if (result?.success === false || (result?.error && result?.success !== true)) {
        const error = new Error(result.error || "The request could not be completed.");
        error.code = result.code;
        error.details = result;
        throw error;
      }
      return result;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("The request timed out. You can retry.");
      if (error instanceof SyntaxError) throw new Error("The server returned an unexpected response.");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  function read(action, params) {
    return request(url(action, params), { cache: "no-store" });
  }

  function mergeManagedHonours(profile, managed) {
    if (!profile || !managed?.managed_tournaments) return profile;
    const normalize = name => String(name || "").trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");
    const events = [...(managed.upcoming || []), ...(managed.in_progress || []), ...(managed.past || [])];
    const managedNames = new Set(events.flatMap(event => [event.name, ...(event.aliases || [])]).map(normalize));
    const historical = (profile.honours || []).filter(honour => !managedNames.has(normalize(honour.event_name)));
    const podium = (managed.past || []).flatMap(event => event.podium || [])
      .filter(honour => normalize(honour.player_name) === normalize(profile.name));
    return { ...profile, honours: [...historical, ...podium].sort((a, b) => String(b.date).localeCompare(String(a.date))) };
  }

  async function getLegacyReads() {
    if (!legacyReads) {
      legacyReads = import("./legacy-read.js?v=managed-release-1")
        .then(() => {
          let storage;
          try { storage = window.sessionStorage; }
          catch { /* Public results are still available when storage is disabled. */ }
          const requireApi = new URLSearchParams(window.location.search).has("fresh");
          const refresh = requireApi ||
            window.performance?.getEntriesByType?.("navigation")?.[0]?.type === "reload";
          const sheetId = window.API.SHEET_ID;
          const readSheet = sheetId ? async action => {
            const { readSlapsLegacySheet } = await import("./legacy-sheet.js?v=managed-release-1");
            return readSlapsLegacySheet(action, { sheetId, usePlayedDate: window.API.MATCH_PLAYED_DATE === true });
          } : undefined;
          return window.createSlapsLegacyReads(read, { storage, endpoint: window.API.BASE, refresh, requireApi, readSheet });
        })
        .catch(error => { legacyReads = undefined; throw error; });
    }
    return legacyReads;
  }

  async function get(action, params) {
    if (window.API?.LEGACY) {
      if (action === "match_recording") return read(action, params);
      const reader = await getLegacyReads();
      if (window.API.MANAGED_TOURNAMENTS === true) {
        if (action === "player_profile") {
          const [profile, managed] = await Promise.all([
            reader.get(action, params), read("managed_events").catch(() => null)
          ]);
          return mergeManagedHonours(profile, managed);
        }
        if (action === "competition") {
          const reply = await read("managed_competition", params).catch(error => {
            if (String(params?.competition || "").startsWith("event-")) throw error;
            return null;
          });
          if (reply?.managed_tournaments && reply.competition) return reply.competition;
        }
        if (action === "events" || action === "competition_options") {
          const [archive, managed] = await Promise.all([reader.get(action, params), read("managed_events").catch(() => null)]);
          if (managed?.managed_tournaments) {
            const upcoming = managed.upcoming || [];
            const inProgress = managed.in_progress || [];
            const past = managed.past || [];
            const events = [...upcoming, ...inProgress, ...past];
            const nameKey = name => String(name || "").trim().normalize("NFC").toLowerCase().replace(/\s+/g, " ");
            const managedNames = new Set(events.flatMap(event => [event.name, ...(event.aliases || [])]).map(nameKey));
            const omitManaged = event => !managedNames.has(nameKey(event.name));
            return action === "events" ? { upcoming, in_progress: inProgress,
              past: [...past, ...archive.past.filter(omitManaged)] } : [...events, ...archive.filter(omitManaged)];
          }
          return archive;
        }
      }
      return reader.get(action, params);
    }
    const endpoint = url(action, params);
    const lifetime = cacheTimes[action];
    const prior = cache.get(endpoint);
    if (prior && prior.expires > Date.now()) return prior.promise;
    const promise = request(endpoint, { cache: "no-store" });
    if (lifetime) cache.set(endpoint, { promise, expires: Date.now() + lifetime });
    try {
      return await promise;
    } catch (error) {
      if (cache.get(endpoint)?.promise === promise) cache.delete(endpoint);
      throw error;
    }
  }

  function announceResultsChange() {
    window.dispatchEvent(new Event("slaps:results-changed"));
    try { localStorage.setItem("slaps:results-changed", String(Date.now())); }
    catch { /* The next history refresh will still pick up the changes. */ }
  }

  async function invalidateReads({ announce = true } = {}) {
    cache.clear();
    if (window.API?.LEGACY) {
      const reader = await getLegacyReads().catch(() => null);
      reader?.clear();
    }
    if (announce) announceResultsChange();
  }

  async function post(action, payload = {}) {
    if (window.API?.LEGACY) {
      if (action === "tournament_apply" && window.API.MANAGED_TOURNAMENTS === true) {
        return request(url(action), { method: "POST", body: new URLSearchParams({
          slaps_tournament_api: "1", action, payload: JSON.stringify(payload)
        }) });
      }
      if (action !== "submit_match") throw new Error("This action is unavailable on the current site.");
      await import("./legacy-write.js?v=match-recording-1");
      const originalName = value => typeof value === "string" ? value.trim() : "";
      const reader = await getLegacyReads().catch(() => null);
      reader?.clear();
      try {
        return await window.submitSlapsLegacyMatch(window.API.BASE, payload, {
          request, resolvePlayer: originalName, resolveCompetition: originalName
        });
      } finally {
        // A timed-out submission may already be saved in the original ledger.
        reader?.clear();
        announceResultsChange();
      }
    }
    const result = await request(url(action), {
      method: "POST",
      body: new URLSearchParams({ action, payload: JSON.stringify(payload) })
    });
    if (!["admin_login", "admin_logout", "admin_state", "admin_preview_match"].includes(action)) {
      cache.clear();
      if (action === "submit_match" || (action.startsWith("admin_") && !action.includes("preview"))) announceResultsChange();
    }
    return result;
  }

  function escapeHtml(value) {
    const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(value ?? "").replace(/[&<>"']/g, char => entities[char]);
  }

  function populateNationalities(select) {
    if (!select || select.dataset.nationalities) return;
    const chosen = select.value;
    const options = countryCodes.map(code => [code, countryName(code)]);
    options.sort((a, b) => a[1].localeCompare(b[1]));
    for (const [code, name] of options) select.add(new Option(name, code));
    select.value = chosen;
    select.dataset.nationalities = "true";
  }

  const tournamentStages = [
    ["league", "League match"],
    ["knockout", "Knockout match"],
    ["quarter_final", "Quarter-final"],
    ["semi_final", "Semi-final"],
    ["final", "Final"],
    ["third_place", "Third-place playoff"]
  ];
  const stageLabel = stage => tournamentStages.find(([value]) => value === stage)?.[1] || "";

  window.Slaps = { get, post, url, invalidateReads, escapeHtml, populateNationalities, countryName, flag, tournamentStages, stageLabel };

  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const buttons = document.querySelectorAll("[data-theme-toggle]");
  let preference = null;

  function themePreference(value) {
    return value === "dark" || value === "light" ? value : null;
  }

  function applyTheme() {
    const theme = preference || (systemTheme.matches ? "dark" : "light");
    const changed = root.dataset.theme !== theme;
    root.dataset.theme = theme;

    for (const button of buttons) {
      const dark = theme === "dark";
      const icon = document.createElement("span");
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = dark ? "☀" : "☾";
      button.replaceChildren(icon);
      const label = dark ? "Switch to light theme" : "Switch to dark theme";
      button.setAttribute("aria-label", label);
      button.title = label;
    }

    if (changed) window.dispatchEvent(new CustomEvent("slaps:theme-change", { detail: { theme } }));
  }

  try {
    preference = themePreference(localStorage.getItem("theme"));
  } catch {
    // System appearance remains available if storage is blocked.
  }
  applyTheme();
  systemTheme.addEventListener("change", applyTheme);
  window.addEventListener("storage", event => {
    if (event.key === "theme" || event.key === null) {
      preference = themePreference(event.newValue);
      applyTheme();
    }
  });
  for (const button of buttons) {
    button.addEventListener("click", () => {
      preference = root.dataset.theme === "dark" ? "light" : "dark";
      applyTheme();
      try {
        localStorage.setItem("theme", preference);
      } catch {
        // The theme still applies for this page when storage is unavailable.
      }
    });
  }
})();
