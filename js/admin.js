(() => {
  const byId = id => document.getElementById(id);
  const login = byId("admin-login");
  const password = byId("admin-password");
  const togglePassword = byId("toggle-password");
  const signIn = byId("admin-sign-in");
  const retryStatus = byId("retry-admin-status");
  const dashboard = byId("admin-dashboard");
  const panelButtons = byId("admin-tabs").querySelectorAll("button");
  const resultHeading = byId("results-heading");
  const resultList = byId("result-list");
  const search = byId("result-filter");
  const previous = byId("result-previous");
  const next = byId("result-next");
  const editor = byId("edit-match");
  const formFields = byId("edit-fields");
  const matchPreview = byId("match-preview");
  const previewTitle = byId("preview-title");
  const confirmApply = byId("apply-match");
  const management = byId("manage-preview");
  const manageTitle = byId("manage-preview-title");
  const manageApply = byId("apply-management");
  const preserveElo = byId("preview-preserve-elo");
  const profilePicker = byId("manage-player");
  const archivePlayer = byId("preview-player-archive");
  const profileName = byId("manage-player-name");
  const nationality = byId("manage-player-nationality");
  const playerChoosers = [profilePicker, byId("merge-player-source"), byId("merge-player-target")];
  const competitionRename = byId("rename-competition-source");
  const competitionTarget = byId("merge-competition-target");
  const competitionFilter = byId("merge-competition-filter");
  const competitionSources = byId("merge-competition-sources");
  const historicalCompetition = byId("edit-competition-source");
  const historicalFormat = byId("edit-competition-format");
  const worldChampionship = byId("edit-world-championship");
  const historicalFilter = byId("competition-history-filter");
  const historicalPrevious = byId("competition-history-previous");
  const historicalNext = byId("competition-history-next");
  window.Slaps?.populateNationalities?.(nationality);
  const status = byId("admin-status");
  const fields = editor.elements;
  const getField = name => fields.namedItem(name);
  const labels = {
    date: "Date played", player1: "Player 1", player2: "Player 2", winner: "Winner",
    referee: "Referee", competition_name: "Competition", stage: "Tournament stage",
    player1_games: "Player 1 rounds", player2_games: "Player 2 rounds", player1_slaps: "Player 1 slaps", player2_slaps: "Player 2 slaps",
    player1_yellow: "Player 1 yellow cards", player2_yellow: "Player 2 yellow cards", player1_red: "Player 1 red cards", player2_red: "Player 2 red cards"
  };
  const scores = Object.keys(labels).filter(name => /^player[12]_/.test(name));
  const types = { friendly: "Friendly", headtohead: "Head-to-head", tournament: "Tournament" };
  const stageChoices = window.Slaps?.tournamentStages || [];
  const stageLabel = value => window.Slaps?.stageLabel(value) || "";
  const stage = getField("stage");
  const pageSize = 30;
  const competitionFormats = new Map([["league", "League"], ["league_knockout", "League and knockout rounds"]]);
  let ready = false;
  let busy = false;
  let token = "";
  let matches = [];
  let players = new Map();
  let competitions = new Map();
  let archiveSupported = false;
  let managedMounted = false;
  let competitionSourceRows = [];
  let historicalPage = 0;
  const historicalStages = new Map();
  let activePanel = "results";
  let page = 0;
  let selected = null;
  let preview = null;
  let openedFrom = null;
  let refreshRequired = false;
  let managementPreview = null;
  let manageOpener = null;
  let resolutionFields = [];
  let endpoint;
  try {
    const configured = new URL(window.API?.BASE);
    if (configured.origin === "https://script.google.com" && !configured.username && !configured.password &&
      /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(configured.pathname)) {
      endpoint = new URL(configured.pathname, configured.origin);
    }
  } catch { /* Leave sign-in disabled without an approved endpoint. */ }

  function say(message, kind = "", focus = false) {
    status.textContent = message;
    status.dataset.kind = kind;
    if (focus) status.focus();
  }

  function passwordVisible(visible) {
    password.type = visible ? "text" : "password";
    togglePassword.setAttribute("aria-label", visible ? "Hide password" : "Show password");
    byId("password-visible-slash").hidden = !visible;
  }

  function updateControls() {
    const noLogin = busy || !ready;
    signIn.disabled = password.disabled = togglePassword.disabled = noLogin;
    retryStatus.disabled = busy;
    byId("admin-refresh").disabled = byId("admin-logout").disabled = busy;
    formFields.disabled = busy || refreshRequired;
    for (const button of panelButtons) button.disabled = busy;
    const manageLocked = busy || refreshRequired;
    byId("player-edit-controls").disabled = manageLocked || players.size === 0;
    byId("player-merge-controls").disabled = manageLocked || players.size < 2;
    byId("competition-rename-controls").disabled = manageLocked || competitions.size === 0;
    byId("competition-edit-controls").disabled = manageLocked || competitions.size === 0;
    byId("competition-merge-controls").disabled = manageLocked || competitions.size < 2;
    byId("manage-resolution-controls").disabled = manageLocked;
    manageApply.disabled = manageLocked;
    preserveElo.disabled = manageLocked;
    byId("cancel-management").disabled = busy;
    byId("preview-player-edit").disabled = !players.has(profilePicker.value);
    archivePlayer.disabled = manageLocked || !players.has(profilePicker.value);
    for (const edit of resultList.querySelectorAll("button")) edit.disabled = busy || refreshRequired;
    for (const id of ["preview-edit", "preview-removal", "cancel-edit", "cancel-preview", "apply-match"]) {
      byId(id).disabled = busy || refreshRequired;
    }
  }

  async function request(action, body) {
    const url = new URL(endpoint);
    const options = { credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" };
    if (body === undefined) url.searchParams.set("action", action);
    else {
      options.method = "POST";
      options.body = new URLSearchParams({ admin_payload: JSON.stringify({ action, ...body }) });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    options.signal = controller.signal;
    let payload;
    try {
      const response = await fetch(url, options);
      if (!response.ok) throw new Error("Unexpected service response.");
      payload = await response.json();
    } catch {
      const failure = new Error("The admin service did not respond. Try again shortly.");
      failure.uncertain = true;
      throw failure;
    } finally {
      clearTimeout(timer);
    }
    if (body !== undefined && payload?.ok !== true) {
      const error = new Error(payload?.error || "The admin service did not confirm the request.");
      error.code = payload?.code;
      error.uncertain = payload?.ok !== false;
      throw error;
    }
    return payload;
  }

  async function checkConnection() {
    ready = false;
    retryStatus.hidden = true;
    say("Checking admin access…");
    try {
      if (!endpoint || (await request("admin_status"))?.admin_configured !== true) {
        say("Admin sign-in is not enabled on the live results service yet.");
        retryStatus.hidden = false;
        return;
      }
      ready = true;
      say("");
    } catch (error) {
      say(error.message, "error");
      retryStatus.hidden = false;
    }
  }

  async function protectedRequest(action, body = {}) {
    try {
      return await request(action, { ...body, token });
    } catch (error) {
      if (["unauthorised", "unauthorized", "session_expired"].includes(String(error.code).toLowerCase()) ||
        /sign in again|session (?:has )?(?:ended|expired)|not signed in/i.test(error.message)) {
        clearSession();
        throw new Error("Your admin session has ended. Sign in again.");
      }
      throw error;
    }
  }

  async function perform(run) {
    if (busy) return;
    busy = true;
    updateControls();
    try {
      await run();
    } catch (error) {
      say(error.message, "error", true);
    } finally {
      busy = false;
      updateControls();
    }
  }

  const clean = value => String(value ?? "").trim();
  const key = value => clean(value).normalize("NFC").toLowerCase().replace(/\s+/g, " ");
  const day = match => /^\d{4}-\d{2}-\d{2}/.exec(clean(match.played_date || match.date))?.[0] || "";
  const matchType = value => key(value).replace(/[- ]/g, "");

  function renderResults() {
    const terms = key(search.value).split(" ").filter(Boolean);
    const found = matches.filter(match => {
      const text = key(["#" + match.match_id, day(match), match.player1, match.player2, match.winner, match.referee,
        match.competition_name, types[matchType(match.match_type)], stageLabel(match.stage) || match.stage].join(" "));
      return terms.every(term => text.includes(term));
    });
    page = Math.min(page, Math.max(0, Math.ceil(found.length / pageSize) - 1));
    const start = page * pageSize;
    const end = Math.min(start + pageSize, found.length);
    const fragment = document.createDocumentFragment();
    for (const match of found.slice(start, end)) {
      const row = document.createElement("article");
      row.className = "admin-row";
      const details = document.createElement("div");
      const players = document.createElement("strong");
      players.textContent = `${match.player1} vs ${match.player2}`;
      const meta = document.createElement("small");
      meta.className = "muted";
      meta.textContent = ["#" + match.match_id, day(match), match.competition_name, stageLabel(match.stage) || match.stage,
        match.winner && "Winner: " + match.winner]
        .filter(Boolean).join(" · ");
      details.append(players, meta);
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit result";
      edit.disabled = busy || refreshRequired;
      edit.setAttribute("aria-label", `Edit result ${match.match_id}, ${players.textContent}`);
      edit.addEventListener("click", () => { if (!busy && !refreshRequired) openEditor(match, edit); });
      row.append(details, edit);
      fragment.append(row);
    }
    if (!found.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = search.value ? "No results match your search." : "There are no results to display.";
      fragment.append(empty);
    }
    resultList.replaceChildren(fragment);
    byId("result-pages").hidden = found.length <= pageSize;
    byId("result-range").textContent = found.length ? `Showing ${start + 1}–${end} of ${found.length}` : "";
    previous.disabled = start === 0;
    next.disabled = end === found.length;
  }

  async function refreshResults() {
    const result = await protectedRequest("admin_state");
    if (!Array.isArray(result.matches)) throw new Error("The live service did not return the result list.");
    matches = result.matches.slice().sort((a, b) => day(b).localeCompare(day(a)) || Number(b.match_id) - Number(a.match_id));
    const recordedNames = [...new Set(matches.flatMap(match => [clean(match.player1), clean(match.player2)]).filter(Boolean))];
    recordedNames.sort((a, b) => a.localeCompare(b));
    byId("result-players").replaceChildren(...recordedNames.map(name => new Option(name, name)));
    players = new Map((Array.isArray(result.players) ? result.players : []).filter(player => clean(player?.player_name))
      .map(player => [player.player_name, player]).sort(([a], [b]) => a.localeCompare(b)));
    competitions = new Map((Array.isArray(result.competitions) ? result.competitions : []).filter(item => clean(item?.name))
      .map(item => [item.name, item]).sort(([a], [b]) => a.localeCompare(b)));
    archiveSupported = result.archive_players === true;
    if (result.managed_tournaments === true && !managedMounted && window.SlapsTournamentAdmin) {
      window.SlapsTournamentAdmin.mount(protectedRequest);
      managedMounted = true;
    }
    fillManagement(result);
    refreshRequired = false;
    renderResults();
  }

  function clearPreview() {
    preview = null;
    matchPreview.hidden = true;
  }

  function closeEditor(restoreFocus = false) {
    selected = null;
    editor.hidden = true;
    clearPreview();
    if (restoreFocus) (openedFrom?.isConnected ? openedFrom : resultHeading).focus();
    openedFrom = null;
  }

  function clearSession() {
    if (managedMounted) window.SlapsTournamentAdmin?.unmount();
    managedMounted = false;
    archiveSupported = false;
    token = "";
    matches = [];
    players = new Map();
    competitions = new Map();
    page = 0;
    refreshRequired = false;
    search.value = "";
    competitionFilter.value = "";
    closeEditor();
    clearManagementPreview();
    fillManagement({});
    showPanel("results");
    resultList.replaceChildren();
    byId("result-players").replaceChildren();
    dashboard.hidden = true;
    login.hidden = false;
    byId("admin-title").textContent = "Admin Login";
    password.value = "";
    passwordVisible(false);
  }

  function updatePlayerNames() {
    const winner = getField("winner");
    for (const side of [1, 2]) {
      const name = clean(getField("player" + side).value) || "Player " + side;
      winner.options[side].textContent = name;
      byId("score-player" + side).textContent = name;
    }
    const competition = matchType(selected?.match_type) === "tournament" || clean(selected?.stage) || clean(getField("competition_name").value);
    byId("admin-match-stage").hidden = !competition;
    stage.disabled = !competition;
  }

  function openEditor(match, opener) {
    clearPreview();
    selected = match;
    openedFrom = opener;
    const kind = matchType(match.match_type);
    fillStages(stage, clean(match.stage));
    byId("edit-match-type").textContent = types[kind] || match.match_type || "Unspecified";
    getField("date").value = day(match);
    for (const field of ["player1", "player2", "referee", "competition_name", ...scores]) getField(field).value = clean(match[field]);
    getField("winner").value = key(match.winner) === key(match.player1) ? "1" : key(match.winner) === key(match.player2) ? "2" : "";
    const rated = match.elo_applied === true || key(match.elo_applied) === "true";
    byId("edit-rating-status").textContent = rated ? "This result counted toward Elo." : "This result did not count toward Elo.";
    updatePlayerNames();
    editor.hidden = false;
    const title = byId("edit-match-title");
    title.textContent = "Edit result #" + match.match_id;
    title.focus();
    say("");
  }

  function changesToSave() {
    const values = {};
    for (const name of ["date", "player1", "player2", "referee", "competition_name"]) values[name] = clean(getField(name).value);
    const winnerSide = getField("winner").value;
    if (!values.player1 || !values.player2 || key(values.player1) === key(values.player2)) throw new Error("Choose two different players.");
    if (!winnerSide) throw new Error("Choose which player won.");
    values.winner = values["player" + winnerSide];
    if (!stage.disabled) values.stage = stage.value;
    const original = { ...selected, date: day(selected) };
    const changes = Object.fromEntries(Object.entries(values).filter(([name, value]) => value !== clean(original[name])));
    for (const name of scores) {
      const input = clean(getField(name).value);
      const prior = clean(original[name]);
      if (input === prior || (input !== "" && prior !== "" && Number(input) === Number(prior))) continue;
      const score = input === "" ? "" : Number(input);
      if (score !== "" && (!Number.isSafeInteger(score) || score < 0)) throw new Error(labels[name] + " must be a whole number of zero or more.");
      changes[name] = score;
    }
    if (!Object.keys(changes).length) throw new Error("Make a change before requesting a preview.");
    return changes;
  }

  function displayValue(name, value) {
    if (name === "stage") return stageLabel(value) || clean(value) || "Blank";
    return clean(value) || "Blank";
  }

  function showPanel(name, focus = false) {
    activePanel = name;
    for (const button of panelButtons) {
      const active = button.dataset.panel === name;
      byId("admin-" + button.dataset.panel).hidden = !active;
      button.setAttribute("aria-pressed", String(active));
    }
    if (focus) byId(name + "-heading").focus();
  }

  function fillPicker(picker, options, placeholder) {
    const preferred = picker.value;
    picker.replaceChildren(new Option(placeholder, ""), ...options.map(([value, label]) => new Option(label, value)));
    picker.value = options.some(([value]) => value === preferred) ? preferred : "";
  }

  function fillStages(select, original) {
    select.replaceChildren(new Option("Stage not recorded", ""), ...stageChoices.map(([value, label]) => new Option(label, value)));
    if (original && !stageChoices.some(([value]) => value === original)) select.add(new Option(original, original));
    select.value = original;
  }

  function showHistoricalChanges() {
    const saved = competitions.get(historicalCompetition.value);
    worldChampionship.disabled = !saved || historicalFormat.value !== "league_knockout";
    if (worldChampionship.disabled) worldChampionship.checked = false;
    const count = historicalStages.size;
    const hasChanges = count > 0 || historicalFormat.value !== clean(saved?.format) || worldChampionship.checked !== (saved?.world_championship === true);
    byId("competition-stage-count").textContent = count ? `${count} ${count === 1 ? "stage change" : "stage changes"}` : "";
    byId("preview-competition-edit").disabled = !saved || !competitionFormats.has(historicalFormat.value) || !hasChanges;
  }

  function renderHistoricalMatches() {
    const source = key(historicalCompetition.value);
    const term = key(historicalFilter.value);
    const found = source ? matches.filter(match => key(match.competition_name) === source &&
      key(["#" + match.match_id, day(match), match.player1, match.player2, match.winner, stageLabel(match.stage) || match.stage].join(" ")).includes(term)) : [];
    historicalPage = Math.min(historicalPage, Math.max(0, Math.ceil(found.length / pageSize) - 1));
    const start = historicalPage * pageSize;
    const end = Math.min(start + pageSize, found.length);
    const rows = found.slice(start, end).map(match => {
      const row = document.createElement("div");
      row.className = "admin-row";
      const details = document.createElement("div");
      const names = document.createElement("strong");
      names.textContent = `${match.player1} vs ${match.player2}`;
      const context = document.createElement("small");
      context.className = "muted";
      context.textContent = ["#" + match.match_id, day(match), match.winner && "Winner: " + match.winner].filter(Boolean).join(" · ");
      details.append(names, context);
      const label = document.createElement("label");
      label.className = "form-field";
      label.textContent = "Stage";
      const select = document.createElement("select");
      select.setAttribute("aria-label", `Stage for match ${match.match_id}, ${names.textContent}`);
      const original = clean(match.stage);
      fillStages(select, original);
      const id = String(match.match_id);
      if (historicalStages.has(id)) select.value = historicalStages.get(id).stage;
      select.addEventListener("change", () => {
        if (select.value === original) historicalStages.delete(id);
        else historicalStages.set(id, { match_id: match.match_id, stage: select.value });
        showHistoricalChanges();
      });
      label.append(select);
      row.append(details, label);
      return row;
    });
    if (!rows.length) {
      const message = document.createElement("p");
      message.className = "muted";
      message.textContent = term ? "No recorded matches match your search." : "No matches are recorded for this competition.";
      rows.push(message);
    }
    byId("competition-history-list").replaceChildren(...rows);
    byId("competition-history-pages").hidden = found.length <= pageSize;
    byId("competition-history-range").textContent = found.length ? `Showing ${start + 1}–${end} of ${found.length}` : "";
    historicalPrevious.disabled = start === 0;
    historicalNext.disabled = end === found.length;
  }

  function loadHistoricalCompetition() {
    const saved = competitions.get(historicalCompetition.value);
    historicalStages.clear();
    historicalPage = 0;
    historicalFilter.value = "";
    historicalFormat.value = competitionFormats.has(saved?.format) ? saved.format : "";
    worldChampionship.checked = saved?.world_championship === true;
    historicalFormat.disabled = !saved;
    byId("competition-history").hidden = !saved;
    renderHistoricalMatches();
    showHistoricalChanges();
  }

  function selectedCompetitions() {
    return competitionSourceRows.filter(({ checkbox }) => checkbox.checked).map(({ checkbox }) => checkbox.value);
  }

  function updateCompetitionSources() {
    const term = key(competitionFilter.value);
    const target = competitionTarget.value;
    let visible = false;
    for (const { checkbox, label } of competitionSourceRows) {
      checkbox.disabled = checkbox.value === target;
      if (checkbox.disabled) checkbox.checked = false;
      label.hidden = checkbox.disabled || !key(checkbox.value).includes(term);
      visible ||= !label.hidden;
    }
    const count = selectedCompetitions().length;
    byId("merge-competition-empty").hidden = visible || !competitionSourceRows.length;
    byId("merge-competition-count").textContent = count ? `${count} ${count === 1 ? "competition" : "competitions"} selected` : "Choose competitions to merge.";
    byId("preview-competition-merge").disabled = !target || !count;
  }

  function fillCompetitionSources(options) {
    const checked = new Set(selectedCompetitions());
    competitionSourceRows = options.map(([value, title]) => {
      const label = document.createElement("label");
      label.className = "check-field";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = value;
      checkbox.checked = checked.has(value);
      checkbox.addEventListener("change", updateCompetitionSources);
      const text = document.createElement("span");
      text.textContent = title;
      label.append(checkbox, text);
      return { checkbox, label };
    });
    competitionSources.replaceChildren(...competitionSourceRows.map(({ label }) => label));
    updateCompetitionSources();
  }

  function playerNationality(player) {
    const current = clean(player?.nationality);
    if (/^[a-z]{2}$/i.test(current)) {
      const code = current.toUpperCase();
      return code === "UK" ? "GB" : code === "EL" ? "GR" : code;
    }
    const symbols = [...current].map(symbol => symbol.codePointAt(0));
    if (symbols.length === 2 && symbols.every(symbol => symbol >= 0x1f1e6 && symbol <= 0x1f1ff)) {
      return String.fromCharCode(...symbols.map(symbol => 65 + symbol - 0x1f1e6));
    }
    return current;
  }

  function loadPlayerDetails() {
    const player = players.get(profilePicker.value);
    const current = playerNationality(player);
    nationality.querySelector("[data-original-nationality]")?.remove();
    if (current && !Array.from(nationality.options).some(option => option.value === current)) {
      const option = new Option(current, current);
      option.dataset.originalNationality = "";
      nationality.add(option);
    }
    profileName.value = player?.player_name || "";
    nationality.value = current;
    profileName.disabled = nationality.disabled = !player;
    byId("preview-player-edit").disabled = !player;
    archivePlayer.hidden = !archiveSupported || !player;
    archivePlayer.disabled = busy || refreshRequired || !player;
    archivePlayer.textContent = player?.archived ? "Preview restoration" : "Preview archive";
    const summary = byId("manage-player-summary");
    summary.textContent = [clean(player?.elo) && player.elo + " Elo",
      clean(player?.games_played) && player.games_played + (Number(player.games_played) === 1 ? " rated match" : " rated matches"),
      player?.archived ? "Archived" : ""]
      .filter(Boolean).join(" · ");
    summary.hidden = !summary.textContent;
  }

  function fillManagement(result) {
    const names = [...players.values()].map(player => [player.player_name,
      player.player_name + (player.archived ? " (archived)" : "")]);
    const competitionsWithCounts = [...competitions.values()].map(({ name, match_count }) => {
      const count = Number(match_count);
      const suffix = match_count != null && Number.isInteger(count) && count >= 0 ? ` (${count} ${count === 1 ? "match" : "matches"})` : "";
      return [name, name + suffix];
    });
    for (const picker of playerChoosers) fillPicker(picker, names, "Choose a player");
    for (const picker of [competitionRename, competitionTarget, historicalCompetition]) fillPicker(picker, competitionsWithCounts, "Choose a competition");
    fillCompetitionSources(competitionsWithCounts);
    for (const [id, supported, size, singular] of [
      ["player-management-status", Array.isArray(result.players), players.size, "player"],
      ["competition-management-status", Array.isArray(result.competitions), competitions.size, "competition"]
    ]) {
      const message = byId(id);
      message.textContent = supported ? size ? "" : `No ${singular} records are available.` :
        `The live service did not provide ${singular} management data.`;
      message.hidden = !message.textContent;
    }
    byId("rename-competition-name").value = competitionRename.value;
    loadHistoricalCompetition();
    loadPlayerDetails();
  }

  function clearManagementPreview(restoreFocus = false) {
    managementPreview = null;
    resolutionFields = [];
    management.hidden = true;
    if (restoreFocus) (manageOpener?.isConnected ? manageOpener : byId(activePanel + "-heading")).focus();
    manageOpener = null;
  }

  function ratingsEffect(value) {
    const ratings = Number(value);
    if (value == null || value === "" || !Number.isSafeInteger(ratings) || ratings < 0) return "";
    return ratings ? `${ratings} player ${ratings === 1 ? "rating" : "ratings"} will change.` : "No player ratings will change.";
  }

  function description(change) {
    if (change.kind === "player_archive") {
      return change.archived ? `Archive ${change.player_name}.` : `Restore ${change.player_name}.`;
    }
    if (change.kind === "player_edit") {
      const summary = change.player_name === change.new_name ? `Update ${change.new_name}.` : `Rename ${change.player_name} to ${change.new_name}.`;
      const oldCountry = playerNationality(players.get(change.player_name));
      if (oldCountry === change.nationality) return summary;
      const country = window.Slaps?.countryName?.(change.nationality) || change.nationality;
      return summary + (country ? ` Set nationality to ${country}.` : " Clear the recorded nationality.");
    }
    if (change.kind === "competition_merge") {
      const count = change.sources.length;
      const names = change.sources.join(" · ");
      return `Merge ${count} ${count === 1 ? "competition" : "competitions"} into ${change.target}. ` +
        (count <= 3 && names.length <= 120 ? `Selected competitions · ${names}.` : `${change.target} will remain.`);
    }
    if (change.kind === "competition_edit") {
      const count = change.stages.length;
      return [`Set ${change.source} to ${competitionFormats.get(change.format)}.`,
        change.world_championship ? "Mark as the World Championship." : "World Championship designation off.",
        count ? `${count} match ${count === 1 ? "stage" : "stages"} will be updated.` : ""].filter(Boolean).join(" ");
    }
    return change.kind === "competition_rename" ? `Rename ${change.source} to ${change.target}.` :
      `Merge ${change.source} into ${change.target}. ${change.target} will remain.`;
  }

  function renderManagementDetails(result, change) {
    const affected = new Map((Array.isArray(result.affectedMatches) ? result.affectedMatches : []).map(match => [String(match.match_id), match]));
    const stageEdits = new Map(change.kind === "competition_edit" ? change.stages.map(item => [String(item.match_id), item.stage]) : []);
    const savedStages = new Map();
    if (stageEdits.size) {
      for (const match of matches) {
        const id = String(match.match_id);
        if (!stageEdits.has(id)) continue;
        savedStages.set(id, match.stage);
        if (!affected.has(id)) affected.set(id, match);
      }
    }
    const removals = Array.isArray(result.removedMatchIds) ? [...new Set(result.removedMatchIds.map(clean).filter(Boolean))] : [];
    const ratings = Array.isArray(result.ratingChanges) ? result.ratingChanges : [];
    for (const [name, rows, label] of [
      ["match", [...affected.values()], "Affected matches"], ["removal", removals, "Matches to remove"], ["rating", ratings, "Elo changes"]
    ]) {
      const details = byId(`manage-${name}-details`);
      details.hidden = !rows.length;
      details.open = false;
      byId(`manage-${name}-details-label`).textContent = `${label} (${rows.length})`;
    }
    byId("manage-match-list").replaceChildren(...[...affected.values()].map(match => {
      const item = document.createElement("li");
      const id = clean(match.match_id);
      const participants = [clean(match.player1), clean(match.player2)].filter(Boolean).join(" vs ");
      const before = Object.hasOwn(match, "previous_stage") ? match.previous_stage : savedStages.get(id);
      const after = Object.hasOwn(match, "previous_stage") && Object.hasOwn(match, "stage") ? match.stage : stageEdits.get(id);
      const stageChange = stageEdits.has(id) ? `Stage ${displayValue("stage", before)} → ${displayValue("stage", after)}` : "";
      item.textContent = [id && "#" + id, day(match), participants, clean(match.winner) && "Winner: " + match.winner,
        clean(match.competition_name), stageChange].filter(Boolean).join(" · ");
      return item;
    }));
    byId("manage-removal-list").textContent = removals.map(id => "#" + id).join(", ");
    renderRatingRows("manage-rating-list", ratings);
  }

  function renderRatingRows(containerId, ratings) {
    byId(containerId).replaceChildren(...ratings.map(({ player_name, before, after }) => {
      const row = document.createElement("tr");
      for (const value of [player_name, before?.elo, after?.elo, before?.games_played, after?.games_played]) {
        const cell = document.createElement("td");
        cell.textContent = clean(value) || "—";
        row.append(cell);
      }
      return row;
    }));
  }

  async function previewManagement(change, opener = manageOpener) {
    clearManagementPreview();
    say("Preparing preview…");
    const result = await protectedRequest("admin_manage_preview", { change });
    const playerMerge = change.kind === "player_merge";
    const keepElo = playerMerge && change.preserve_elo === true;
    const standing = result.preservedElo;
    const savedElo = clean(standing?.elo);
    const savedGames = clean(standing?.games_played);
    const validStanding = savedElo && Number.isFinite(Number(savedElo)) && /^\d+$/.test(savedGames);
    const confirmation = typeof result.confirmation === "string" && !result.blocked && (!keepElo || validStanding) ? result.confirmation : "";
    const offerPreserve = playerMerge && !keepElo && !confirmation && result.canPreserveElo === true && validStanding;
    managementPreview = { change, confirmation, offerPreserve };
    manageOpener = opener;
    const titles = { player_edit: "Review player changes", player_merge: "Review player merge", player_archive: "Review archive status",
      competition_rename: "Review competition rename", competition_merge: "Review competition merge", competition_edit: "Review competition changes" };
    manageTitle.textContent = keepElo ? "Review merge keeping saved Elo" : titles[change.kind];
    byId("manage-preview-summary").textContent = description(change);
    const count = Number(result.matchCount);
    const matchesAffected = result.matchCount != null && result.matchCount !== "" && Number.isSafeInteger(count) && count >= 0 ?
      `${count} ${count === 1 ? "match" : "matches"} affected.` : "";
    byId("manage-preview-impact").textContent = [matchesAffected, keepElo ? "" : ratingsEffect(result.ratingsChanged)].filter(Boolean).join(" ");
    renderManagementDetails(result, change);
    const conflicts = byId("manage-conflicts");
    conflicts.replaceChildren();
    let anyConflict = false;
    if (!confirmation && playerMerge && Array.isArray(result.conflicts)) {
      for (const conflict of result.conflicts) {
        const options = Array.isArray(conflict.options) ? conflict.options : [];
        const label = document.createElement(options.length ? "label" : "p");
        const ids = Array.isArray(conflict.match_ids) ? conflict.match_ids.map(id => "#" + id).join(", ") : "";
        const isSelfMatch = /self/i.test(conflict.type);
        label.textContent = [clean(conflict.message) || (isSelfMatch ? "Match between the two profiles" : "Possible duplicate result"), ids]
          .filter(Boolean).join(" · ");
        if (options.length) {
          label.className = "form-field";
          const select = document.createElement("select");
          select.required = true;
          select.add(new Option("Choose a resolution", ""));
          for (const option of options) select.add(new Option(option.label, option.value));
          resolutionFields.push([conflict.id, select]);
          label.append(select);
        }
        anyConflict = true;
        conflicts.append(label);
      }
    }
    byId("resolve-management").hidden = !anyConflict;
    byId("preview-resolved-management").hidden = !resolutionFields.length;
    const message = byId("manage-preview-message");
    message.textContent = clean(result.message) || (confirmation ? "" : resolutionFields.length ?
      "Choose how to handle these results, then request a new preview." : "The service could not verify this change. Refresh the lists before trying again.");
    message.hidden = !message.textContent;
    const warning = byId("preserve-elo-warning");
    warning.hidden = !(keepElo || offerPreserve);
    warning.textContent = validStanding ? `The combined results will appear on ${change.target}’s profile. ` +
      `${change.target} keeps ${savedElo} Elo and ${savedGames} rated ${Number(savedGames) === 1 ? "match" : "matches"}. ` +
      "Each retained match keeps its recorded Elo snapshot." : "The kept profile’s saved Elo and rated match count could not be verified.";
    preserveElo.hidden = !offerPreserve;
    manageApply.hidden = !confirmation;
    manageApply.textContent = keepElo ? "Merge and keep saved Elo" : change.kind.endsWith("merge") ? "Merge" : "Save changes";
    management.hidden = false;
    say("");
    manageTitle.focus();
  }

  async function previewChange(remove) {
    if (!selected) return;
    clearPreview();
    const match = selected;
    const details = remove ? { remove: true } : { changes: changesToSave() };
    const payload = { match_id: match.match_id, ...details };
    say("Preparing preview…");
    const result = await protectedRequest("admin_preview", payload);
    if (typeof result.confirmation !== "string" || !result.confirmation) {
      throw new Error(result.message || "The service could not verify this change. No result was changed.");
    }
    preview = { ...payload, confirmation: result.confirmation };
    previewTitle.textContent = remove ? "Review deletion" : "Review changes";
    const summary = remove ? `Delete result #${match.match_id}, ${match.player1} vs ${match.player2}.` : `Save changes to result #${match.match_id}.`;
    byId("preview-summary").textContent = [summary, ratingsEffect(result.ratingsChanged)].filter(Boolean).join(" ");
    const list = byId("preview-fields");
    list.replaceChildren();
    if (!remove) {
      for (const [name, value] of Object.entries(details.changes)) {
        const term = document.createElement("dt");
        term.textContent = labels[name];
        const description = document.createElement("dd");
        const before = name === "date" ? day(match) : match[name];
        description.textContent = displayValue(name, before) + " → " + displayValue(name, value);
        list.append(term, description);
      }
    }
    list.hidden = remove;
    const ratingChanges = Array.isArray(result.ratingChanges) ? result.ratingChanges : [];
    const ratingDetails = byId("preview-rating-details");
    ratingDetails.hidden = !ratingChanges.length;
    ratingDetails.open = Boolean(ratingChanges.length);
    renderRatingRows("preview-rating-list", ratingChanges);
    const affected = Array.isArray(result.affectedMatches) ? result.affectedMatches : [];
    const affectedDetails = byId("preview-affected-details");
    affectedDetails.hidden = !affected.length;
    affectedDetails.open = false;
    byId("preview-affected-list").replaceChildren(...affected.map(row => {
      const item = document.createElement("li");
      item.textContent = [`#${row.match_id}`, day(row), `${row.player1} vs ${row.player2}`].filter(Boolean).join(" · ");
      return item;
    }));
    const message = byId("preview-message");
    message.textContent = clean(result.message);
    message.hidden = !message.textContent;
    confirmApply.textContent = remove ? "Delete result" : "Save changes";
    matchPreview.hidden = false;
    say("");
    previewTitle.focus();
  }

  async function invalidatePublicResults() {
    try { await window.Slaps?.invalidateReads?.(); }
    catch { /* Cache refresh must not mask the ledger response. */ }
  }

  async function applyConfirmed(action, payload, success) {
    clearPreview();
    clearManagementPreview();
    say("Saving changes…");
    try {
      await protectedRequest(action, payload);
    } catch (error) {
      if (error.uncertain && token) {
        await invalidatePublicResults();
        closeEditor();
        refreshRequired = true;
        throw new Error("The service could not confirm the change. Refresh lists and check the current record before trying again.");
      }
      throw error;
    }
    await invalidatePublicResults();
    closeEditor();
    refreshRequired = true;
    try {
      await refreshResults();
    } catch (error) {
      if (!token) throw error;
      throw new Error("The change was saved. Refresh lists to see the updated records.");
    }
    say(success, "success", true);
  }

  function readManagement(kind) {
    if (kind === "player_edit") {
      const player = players.get(profilePicker.value);
      const name = clean(profileName.value);
      if (!player || !name) throw new Error("Choose a player and enter a name.");
      if (name === player.player_name && nationality.value === playerNationality(player)) {
        throw new Error("Change the name or nationality before requesting a preview.");
      }
      return { kind, player_name: player.player_name, new_name: name, nationality: nationality.value };
    }
    if (kind === "competition_edit") {
      const source = historicalCompetition.value;
      const format = historicalFormat.value;
      if (!competitions.has(source) || !competitionFormats.has(format)) throw new Error("Choose a competition and its format.");
      return { kind, source, format, world_championship: format === "league_knockout" && worldChampionship.checked,
        stages: [...historicalStages.values()] };
    }
    if (kind === "competition_merge") {
      const target = competitionTarget.value;
      const sources = selectedCompetitions().filter(name => name !== target && competitions.has(name));
      if (!competitions.has(target) || !sources.length) throw new Error("Choose a competition to keep and at least one other competition to merge.");
      return { kind, sources, target };
    }
    const playerMerge = kind === "player_merge";
    const rename = kind === "competition_rename";
    const choices = playerMerge ? players : competitions;
    const [source, target] = rename ? [competitionRename.value, clean(byId("rename-competition-name").value)] :
      playerChoosers.slice(1).map(picker => picker.value);
    if (!choices.has(source) || !target || (!rename && !choices.has(target))) {
      throw new Error(rename ? "Choose a competition and enter its new name." : "Choose both records before requesting a merge preview.");
    }
    if (source === target) throw new Error(rename ? "Enter a different name." : "Choose two different records to merge.");
    return { kind, source, target };
  }

  login.addEventListener("submit", event => {
    event.preventDefault();
    if (!ready) return;
    void perform(async () => {
      const secret = password.value;
      password.value = "";
      passwordVisible(false);
      say("Signing in…");
      const result = await request("admin_login", { password: secret });
      if (typeof result.token !== "string" || !result.token) throw new Error("The service did not return an admin session.");
      token = result.token;
      login.hidden = true;
      dashboard.hidden = false;
      byId("admin-title").textContent = "Admin";
      await refreshResults();
      say("");
      resultHeading.focus();
    });
  });
  togglePassword.addEventListener("click", () => passwordVisible(password.type === "password"));
  retryStatus.addEventListener("click", () => void perform(checkConnection));
  byId("admin-logout").addEventListener("click", () => void perform(async () => {
    const active = token;
    clearSession();
    if (active) await request("admin_logout", { token: active });
    say("Signed out.", "success", true);
  }));
  byId("admin-refresh").addEventListener("click", () => void perform(async () => {
    closeEditor();
    clearManagementPreview();
    await refreshResults();
    say("Lists refreshed.", "success");
  }));
  for (const button of panelButtons) {
    button.addEventListener("click", () => {
      if (activePanel === button.dataset.panel) return;
      closeEditor();
      clearManagementPreview();
      showPanel(button.dataset.panel, true);
    });
  }
  search.addEventListener("input", () => { page = 0; renderResults(); });
  previous.addEventListener("click", () => { page--; renderResults(); if (previous.disabled) next.focus(); });
  next.addEventListener("click", () => { page++; renderResults(); if (next.disabled) previous.focus(); });
  editor.addEventListener("input", () => { clearPreview(); updatePlayerNames(); });
  editor.addEventListener("submit", event => { event.preventDefault(); void perform(() => previewChange(false)); });
  byId("preview-removal").addEventListener("click", () => void perform(() => previewChange(true)));
  byId("cancel-edit").addEventListener("click", () => closeEditor(true));
  byId("cancel-preview").addEventListener("click", () => { clearPreview(); byId("preview-edit").focus(); });
  confirmApply.addEventListener("click", () => {
    if (preview) void perform(() => applyConfirmed("admin_apply", preview, preview.remove ? "Result deleted." : "Result updated."));
  });
  profilePicker.addEventListener("change", loadPlayerDetails);
  archivePlayer.addEventListener("click", () => {
    const player = players.get(profilePicker.value);
    if (archiveSupported && player && !refreshRequired) void perform(() => previewManagement(
      { kind: "player_archive", player_name: player.player_name, archived: player.archived !== true }, archivePlayer));
  });
  competitionRename.addEventListener("change", () => { byId("rename-competition-name").value = competitionRename.value; });
  competitionFilter.addEventListener("input", updateCompetitionSources);
  competitionTarget.addEventListener("change", updateCompetitionSources);
  historicalCompetition.addEventListener("change", loadHistoricalCompetition);
  historicalFormat.addEventListener("change", showHistoricalChanges);
  worldChampionship.addEventListener("change", showHistoricalChanges);
  historicalFilter.addEventListener("input", () => { historicalPage = 0; renderHistoricalMatches(); });
  historicalPrevious.addEventListener("click", () => { historicalPage--; renderHistoricalMatches(); if (historicalPrevious.disabled) historicalNext.focus(); });
  historicalNext.addEventListener("click", () => { historicalPage++; renderHistoricalMatches(); if (historicalNext.disabled) historicalPrevious.focus(); });
  for (const kind of ["player_edit", "player_merge", "competition_edit", "competition_rename", "competition_merge"]) {
    const form = byId(kind.replace("_", "-"));
    const clearOnEdit = event => { if (event.target !== competitionFilter && event.target !== historicalFilter) clearManagementPreview(); };
    form.addEventListener("input", clearOnEdit);
    form.addEventListener("change", clearOnEdit);
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (!refreshRequired) void perform(() => previewManagement(readManagement(kind), event.submitter));
    });
  }
  byId("resolve-management").addEventListener("submit", event => {
    event.preventDefault();
    if (!managementPreview || !resolutionFields.length || resolutionFields.some(([, select]) => !select.value)) return;
    const change = managementPreview.change;
    const resolutions = Object.fromEntries(resolutionFields.map(([id, select]) => [id, select.value]));
    void perform(() => previewManagement({ ...change, resolutions: { ...change.resolutions, ...resolutions } }));
  });
  preserveElo.addEventListener("click", () => {
    if (managementPreview?.offerPreserve) {
      const change = { ...managementPreview.change, preserve_elo: true };
      void perform(() => previewManagement(change));
    }
  });
  manageApply.addEventListener("click", () => {
    if (managementPreview?.confirmation) {
      const { change, confirmation } = managementPreview;
      const success = { player_edit: "Player updated.", player_archive: change.archived ? "Player archived." : "Player restored.",
        player_merge: change.preserve_elo ? "Player profiles merged with saved Elo retained." : "Player profiles merged.",
        competition_edit: "Competition updated.", competition_rename: "Competition renamed.", competition_merge: "Competitions merged." }[change.kind];
      void perform(() => applyConfirmed("admin_manage_apply", { change, confirmation }, success));
    }
  });
  byId("cancel-management").addEventListener("click", () => clearManagementPreview(true));
  void perform(checkConnection);
})();
