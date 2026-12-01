(function () {
  const query = document.getElementById("player-query");
  const playerResults = document.getElementById("player-results");
  const playerStatus = document.getElementById("player-status");
  const firstSelect = document.getElementById("predict-first");
  const secondSelect = document.getElementById("predict-second");
  const prediction = document.getElementById("predict-result");
  const predictionComparison = document.getElementById("predict-comparison");
  const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
  let directoryRequest;
  let playerOptions = new Map();

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function dateLabel(value) {
    const day = String(value || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    if (!day) return "";
    const stamp = Date.parse(day + "T00:00:00Z");
    return Number.isFinite(stamp) ? dateFormat.format(stamp) : day;
  }

  function link(label, href, className) {
    const anchor = element("a", label, className);
    anchor.href = href;
    return anchor;
  }

  function playerLink(playerName, playerId) {
    return link(playerName, "player.html?player=" + encodeURIComponent(playerId || playerName), "player-link");
  }

  function sectionLoader(containerId, label, read, render) {
    const container = document.getElementById(containerId);
    function load() {
      const message = element("p", "Loading " + label + "…", "muted");
      message.setAttribute("role", "status");
      container.replaceChildren(message);
      read().then(data => {
        container.replaceChildren(render(data));
        if (containerId === "event-content" && /^#tournament-[\w-]+$/.test(window.location.hash)) {
          document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "start" });
        }
      }).catch(() => {
        message.textContent = "Could not load " + label + ".";
        const retry = element("button", "Retry " + label, "button button-secondary");
        retry.type = "button";
        retry.addEventListener("click", load, { once: true });
        container.replaceChildren(message, retry);
      });
    }
    return load;
  }

  function score(value) {
    return value == null || value === "" ? "—" : String(value);
  }

  function renderRecentMatches(matches) {
    if (!Array.isArray(matches)) throw new Error("Invalid matches");
    if (!matches.length) return element("p", "No matches recorded yet.", "muted");
    const list = element("ul", null, "recent-match-list");
    for (const match of matches) {
      const item = element("li", null, "recent-match");
      const players = element("div", null, "recent-match-players");
      players.append(
        playerLink(match.player1, match.player1_id),
        element("span", score(match.player1_games) + "–" + score(match.player2_games), "match-score"),
        playerLink(match.player2, match.player2_id)
      );
      const details = [dateLabel(match.date), match.winner ? match.winner + " won" : "", match.competition_name,
        window.Slaps.stageLabel(match.stage)]
        .filter(Boolean).join(" · ");
      item.append(players, element("p", details, "recent-match-meta muted"));
      list.append(item);
    }
    return list;
  }

  function renderSignup(event) {
    const form = element("form", null, "event-signup");
    const label = element("label", "Your name");
    const name = element("input");
    name.type = "text";
    name.required = true;
    name.maxLength = 100;
    name.autocomplete = "name";
    label.append(name);
    const submit = element("button", "Request a place", "button button-secondary");
    submit.type = "submit";
    const status = element("p", null, "event-signup-status muted");
    status.setAttribute("role", "status");
    form.append(label, submit, status);

    form.addEventListener("submit", async submission => {
      submission.preventDefault();
      const applicant = name.value.trim();
      if (!applicant || submit.disabled) return;
      submit.disabled = true;
      status.textContent = "Sending request…";
      try {
        await window.Slaps.post("tournament_apply", { event_id: event.id, name: applicant });
        form.reset();
        status.textContent = "Request received. An organiser will review it.";
      } catch (error) {
        status.textContent = error.message || "The request could not be confirmed. Try again.";
      } finally {
        submit.disabled = false;
      }
    });
    return form;
  }

  function isoDay(value) {
    const day = String(value || "").match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    if (!day) return "";
    const stamp = Date.parse(day + "T00:00:00Z");
    return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === day ? day : "";
  }

  function monthIndex(day) {
    return Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
  }

  function eventDates(event) {
    const first = isoDay(event.minDate) || isoDay(event.date) || isoDay(event.maxDate);
    const last = isoDay(event.maxDate) || first;
    return last < first ? [last, first] : [first, last];
  }

  function eventInPeriod(dates, year, month) {
    if (!year && !month) return true;
    if (!dates[0]) return false;
    const first = monthIndex(dates[0]);
    const last = monthIndex(dates[1]);
    const lower = year ? Math.max(first, Number(year) * 12) : first;
    const upper = year ? Math.min(last, Number(year) * 12 + 11) : last;
    if (lower > upper) return false;
    return !month || lower + ((Number(month) - 1 - lower % 12 + 12) % 12) <= upper;
  }

  function renderEventCard(event, status, dates) {
    const card = element("li", null, "event-card");
    if (event.managed && event.id) card.id = "tournament-" + event.id;
    const heading = element("h4");
    const competition = "competition.html?comp=" + encodeURIComponent(event.id || event.name);
    heading.append(link(event.name, competition));
    const meta = element("p", null, "event-meta");
    const state = element("span", status, "event-status");
    state.dataset.eventStatus = status.toLowerCase();
    meta.append(state);
    for (const [index, day] of [...new Set(dates.filter(Boolean))].entries()) {
      const time = element("time", dateLabel(day));
      time.dateTime = day;
      meta.append(index ? " – " : " · ", time);
    }
    if (!dates[0]) meta.append(" · Date unavailable");
    card.append(heading, meta);
    if (event.has_league_scorecard) {
      card.append(link("League scorecard", competition + "#competition-fixtures", "link-soft"));
    }
    if (event.approved?.length) {
      const names = element("ul", null, "event-approved");
      for (const applicant of event.approved) names.append(element("li", applicant.name));
      card.append(element("p", "Approved entrants", "event-label"), names);
    }
    if (event.registration_open === true) card.append(renderSignup(event));
    return card;
  }

  function tournamentRow(event, dates) {
    const row = element("li");
    const name = link(event.name, "competition.html?comp=" + encodeURIComponent(event.id || event.name), "event-archive-link");
    const summary = element("span", null, "event-archive-details");
    summary.append(element("strong", event.name));
    const meta = element("span", null, "event-meta");
    for (const [index, day] of [...new Set(dates.filter(Boolean))].entries()) {
      if (index) meta.append(" – ");
      const time = element("time", dateLabel(day));
      time.dateTime = day;
      meta.append(time);
    }
    if (!dates[0]) meta.textContent = "Date unavailable";
    const count = Number(event.matchCount);
    if (Number.isInteger(count) && count > 0) meta.append(" · ", count + (count === 1 ? " match" : " matches"));
    if (event.status === "cancelled") meta.append(" · Cancelled");
    else if (event.status === "completed") meta.append(" · Completed");
    const arrow = element("span", "→", "event-archive-arrow");
    arrow.setAttribute("aria-hidden", "true");
    summary.append(meta);
    name.replaceChildren(summary, arrow);
    row.append(name);
    return row;
  }

  function renderArchive(events, hasLiveEvents) {
    const archive = element("section", null, "event-archive");
    archive.id = "recentCompetitions";
    archive.setAttribute("aria-labelledby", "archive-heading");
    const headingRow = element("div", null, "card-head");
    const heading = element("h3", "Past tournaments and competitions");
    heading.id = "archive-heading";
    headingRow.append(heading);
    if (hasLiveEvents) headingRow.append(link("Upcoming and ongoing →", "#active-tournaments", "link-soft"));
    archive.append(headingRow);

    const controls = element("div", null, "event-calendar-controls");
    const searchLabel = element("label", "Find a competition", "form-field event-archive-search");
    const search = element("input");
    search.type = "search";
    search.setAttribute("aria-controls", "archive-results");
    searchLabel.append(search);
    const monthLabel = element("label", "Month", "form-field");
    const yearLabel = element("label", "Year", "form-field");
    const month = element("select");
    const year = element("select");
    const previous = element("button", "←", "button button-secondary");
    const next = element("button", "→", "button button-secondary");
    previous.type = next.type = "button";
    previous.setAttribute("aria-label", "Previous month");
    next.setAttribute("aria-label", "Next month");
    const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" });
    month.add(new Option("All months", ""));
    year.add(new Option("All years", ""));
    for (let i = 0; i < 12; i++) month.add(new Option(monthFormat.format(Date.UTC(2000, i, 1)), String(i + 1)));
    monthLabel.append(month);
    yearLabel.append(year);
    const navigation = element("div", null, "event-calendar-navigation");
    navigation.append(previous, next);
    controls.append(searchLabel, monthLabel, yearLabel, navigation);

    const entries = events.map(event => ({ event, dates: eventDates(event), key: searchKey(event.name) }))
      .sort((a, b) => b.dates[1].localeCompare(a.dates[1]) || a.event.name.localeCompare(b.event.name));
    const years = entries.flatMap(entry => entry.dates.filter(Boolean).map(day => Number(day.slice(0, 4))));
    const firstYear = years.length ? Math.min(...years) : new Date().getFullYear();
    const lastYear = years.length ? Math.max(...years) : firstYear;
    for (let y = lastYear; y >= firstYear; y--) year.add(new Option(String(y), String(y)));

    const actions = element("div", null, "event-archive-actions");
    const status = element("p", null, "muted");
    status.setAttribute("role", "status");
    const clear = element("button", "Clear filters", "button button-secondary");
    clear.type = "button";
    actions.append(status, clear);
    const results = element("div");
    results.id = "archive-results";
    const more = element("button", "Show more events", "button button-secondary event-archive-more");
    more.type = "button";
    const pageSize = 8;
    let limit = pageSize;

    function display() {
      const query = searchKey(search.value);
      const filtered = entries.filter(entry => entry.key.includes(query) && eventInPeriod(entry.dates, year.value, month.value));
      const visible = filtered.slice(0, limit);
      const groups = new Map();
      for (const entry of visible) {
        const key = year.value || entry.dates[1].slice(0, 4) || "Undated";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(entry);
      }
      const list = document.createDocumentFragment();
      for (const [group, members] of groups) {
        const section = element("section", null, "event-archive-group");
        section.append(element("h4", group));
        const rows = element("ul", null, "event-archive-list");
        for (const { event, dates } of members) rows.append(tournamentRow(event, dates));
        section.append(rows);
        list.append(section);
      }
      results.replaceChildren(list);
      if (!entries.length) status.textContent = "No past events recorded.";
      else if (!filtered.length) status.textContent = "No past events match these filters.";
      else if (filtered.length > visible.length) status.textContent = "Showing " + visible.length + " of " + filtered.length + " past events";
      else status.textContent = filtered.length + (filtered.length === 1 ? " past event" : " past events");
      clear.hidden = !(query || year.value || month.value);
      more.hidden = filtered.length <= visible.length;
      const index = year.value && month.value ? Number(year.value) * 12 + Number(month.value) - 1 : null;
      navigation.hidden = index === null;
      previous.disabled = index === null || index <= firstYear * 12;
      next.disabled = index === null || index >= lastYear * 12 + 11;
    }

    function filter() {
      limit = pageSize;
      display();
    }

    function step(direction) {
      if (!year.value || !month.value) return;
      const index = Number(year.value) * 12 + Number(month.value) - 1 + direction;
      if (index < firstYear * 12 || index >= (lastYear + 1) * 12) return;
      year.value = String(Math.floor(index / 12));
      month.value = String(index % 12 + 1);
      filter();
    }

    search.addEventListener("input", filter);
    for (const select of [month, year]) select.addEventListener("change", filter);
    previous.addEventListener("click", () => step(-1));
    next.addEventListener("click", () => step(1));
    clear.addEventListener("click", () => {
      search.value = month.value = year.value = "";
      filter();
      search.focus();
    });
    more.addEventListener("click", () => {
      const offset = limit;
      limit += pageSize;
      display();
      results.querySelectorAll(".event-archive-link")[offset]?.focus();
    });
    display();
    if (entries.length) archive.append(controls);
    archive.append(actions, results, more);
    return archive;
  }

  function renderEvents(events) {
    if (!Array.isArray(events?.upcoming) || !Array.isArray(events?.past)) throw new Error("Invalid events");
    const ongoing = events.in_progress || [];
    const hasLiveEvents = !!(events.upcoming.length || ongoing.length);
    const section = element("div", null, "event-directory");
    section.append(renderArchive(events.past, hasLiveEvents));
    if (hasLiveEvents) {
      section.classList.add("event-directory-with-live");
      const active = element("section", null, "event-live");
      active.id = "active-tournaments";
      active.setAttribute("aria-labelledby", "event-live-heading");
      const title = element("h3", "Upcoming and ongoing");
      title.id = "event-live-heading";
      const list = element("ul", null, "event-calendar-list");
      for (const [status, group] of [["Ongoing", ongoing], ["Upcoming", events.upcoming]]) {
        for (const event of group) list.append(renderEventCard(event, status, eventDates(event)));
      }
      active.append(title, list);
      section.append(active);
    }
    return section;
  }

  function playerElo(player) {
    const elo = player?.elo;
    return elo == null || String(elo).trim() === "" || !Number.isFinite(Number(elo)) ? null : Number(elo);
  }

  function directoryRating(player) {
    const elo = playerElo(player);
    const games = player.games_played;
    const status = player.rank_status || (elo === null ? "unrated" :
      games != null && games !== "" && Number(games) < 5 ? "unranked" : player.inactive ? "inactive" : "ranked");
    const label = { unranked: "Unranked", inactive: "Inactive", archived: "Archived", unrated: "Unrated", unavailable: "Ranking unavailable" }[status];
    return [elo === null ? "" : elo + (player.rating_source === "recorded" ? " recorded Elo" : " Elo"), label].filter(Boolean).join(" · ") || "Elo unavailable";
  }

  function populatePredictor(players) {
    const eligible = players.filter(player => !player.archived && Number(player.games_played) >= 1 && playerElo(player) !== null);
    playerOptions = new Map(eligible.map(player => [String(player.id), player]));
    for (const select of [firstSelect, secondSelect]) {
      select.replaceChildren(new Option("Choose a player", ""));
      for (const player of eligible) select.add(new Option(player.name, player.id));
    }
  }

  function loadDirectory() {
    if (!directoryRequest) {
      directoryRequest = window.Slaps.get("player_directory").then(players => {
        if (!Array.isArray(players)) throw new Error("Invalid directory");
        const sorted = players.slice().sort((a, b) => a.name.localeCompare(b.name));
        populatePredictor(sorted);
        return sorted;
      }).catch(error => {
        directoryRequest = undefined;
        throw error;
      });
    }
    return directoryRequest;
  }

  function searchKey(value) {
    return value.trim().normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
  }

  async function searchPlayers() {
    const term = searchKey(query.value);
    playerResults.replaceChildren();
    if (!term) {
      playerStatus.textContent = "Includes inactive and unrated players.";
      return;
    }
    playerStatus.textContent = "Searching players…";
    try {
      const players = await loadDirectory();
      if (searchKey(query.value) !== term) return;
      const found = players.filter(player => [player.name, ...(player.aliases || [])].some(name => searchKey(name).includes(term)));
      playerStatus.textContent = found.length > 8
        ? "Showing 8 of " + found.length + " players. Type more to narrow the results."
        : found.length ? found.length + (found.length === 1 ? " player found." : " players found.") : "No matching players.";
      for (const player of found.slice(0, 8)) {
        const row = element("li");
        const playerCell = element("span", null, "player-cell");
        const flag = window.Slaps.flag(player.nationality || player.flag);
        if (flag) playerCell.append(flag);
        playerCell.append(playerLink(player.name, player.id));
        row.append(playerCell);
        row.append(element("span", directoryRating(player), "muted"));
        playerResults.append(row);
      }
    } catch {
      if (searchKey(query.value) !== term) return;
      playerStatus.textContent = "The player directory could not be loaded.";
      const retry = element("button", "Retry search", "button button-secondary");
      retry.type = "button";
      retry.addEventListener("click", searchPlayers, { once: true });
      const row = element("li");
      row.append(retry);
      playerResults.replaceChildren(row);
    }
  }

  async function loadPredictor() {
    if (playerOptions.size) return;
    prediction.textContent = "Loading players…";
    try {
      await loadDirectory();
      showPrediction();
    } catch {
      prediction.textContent = "Players could not be loaded. Focus a player field to try again.";
    }
  }

  function showPrediction() {
    const first = playerOptions.get(firstSelect.value);
    const second = playerOptions.get(secondSelect.value);
    const firstElo = playerElo(first);
    const secondElo = playerElo(second);
    const params = new URLSearchParams();
    if (first) params.set("player1", first.id);
    if (second && second.id !== first?.id) params.set("player2", second.id);
    const comparison = params.toString();
    predictionComparison.href = "h2h.html" + (comparison ? "?" + comparison : "");
    if (!first || !second) {
      prediction.textContent = playerOptions.size ? "Select two players to get started." : "No eligible players are available.";
    } else if (first.id === second.id) {
      prediction.textContent = "Choose two different players.";
    } else {
      const odds = 1 / (1 + 10 ** ((secondElo - firstElo) / 400));
      const firstPercent = Math.round(odds * 1000) / 10;
      prediction.replaceChildren(
        element("p", first.name + " · " + firstPercent + "%"),
        element("p", second.name + " · " + (100 - firstPercent).toFixed(1).replace(/\.0$/, "") + "%")
      );
    }
  }

  query.addEventListener("input", searchPlayers);
  for (const select of [firstSelect, secondSelect]) {
    select.addEventListener("focus", loadPredictor);
    select.addEventListener("change", showPrediction);
  }

  loadRankings("elo-top", 6);
  const lowerSections = new Map([
    [document.getElementById("matches-top"), sectionLoader("matches-top", "recent matches",
      () => window.Slaps.get("recent_matches", { limit: 10 }), renderRecentMatches)],
    [document.getElementById("event-content"), sectionLoader("event-content", "events",
      () => window.Slaps.get("events"), renderEvents)]
  ]);
  if (/^#tournament-[\w-]+$/.test(window.location.hash)) {
    const events = document.getElementById("event-content");
    lowerSections.get(events)();
    lowerSections.delete(events);
  }
  if (window.IntersectionObserver) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        lowerSections.get(entry.target)();
      }
    }, { rootMargin: "200px" });
    lowerSections.forEach((_, target) => observer.observe(target));
  } else {
    lowerSections.forEach(load => load());
  }

  for (const resource of ["ratings", "matches"]) {
    const download = document.getElementById("download-" + resource);
    if (window.API?.BASE) download.href = window.Slaps.url("download_" + resource);
    else download.closest("li").remove();
  }
})();
