(() => {
  const api = window.Slaps;
  const byId = id => document.getElementById(id);
  const field = (form, name) => form.elements.namedItem(name);
  const login = byId("admin-login");
  const loginButton = login.querySelector("button[type='submit']");
  const password = byId("admin-password");
  const togglePassword = byId("toggle-password");
  const loginSetup = byId("login-setup");
  const dashboard = byId("admin-dashboard");
  const status = byId("admin-status");
  const matchForm = byId("edit-match");
  const playerForm = byId("edit-player");
  const playerMergeForm = byId("merge-players");
  const playerMergeInputs = byId("player-merge-inputs");
  const playerMergeReview = byId("player-merge-preview");
  const mergeSource = field(playerMergeForm, "source");
  const mergeTarget = field(playerMergeForm, "target");
  const previewResolutions = byId("preview-player-merge-resolution");
  const confirmPlayerMerge = byId("confirm-player-merge");
  const mergedPlayerLink = byId("merged-player-link");
  const eventForm = byId("edit-event");
  const managementForm = byId("manage-competitions");
  const managementFields = byId("manage-competitions-fields");
  const [managedSource, managedAction, managedName, managedTarget] =
    ["competition", "operation", "name", "target"].map(name => field(managementForm, name));
  const managementLink = byId("manage-competitions-link");
  const managementRetry = byId("manage-competitions-retry");
  const mergePreviewSection = byId("competition-merge-preview");
  const historicalForm = byId("historical-bracket");
  const historicalCompetition = field(historicalForm, "competition");
  const historicalFields = byId("historical-bracket-matches");
  const historicalRetry = byId("retry-historical-bracket");
  const playoffFields = ["semifinal_one", "semifinal_two", "final", "third_place"].map(name => field(historicalForm, name));
  const eventPlayerFilter = byId("event-player-filter");
  const competitionControls = byId("competition-controls");
  const eventFormat = field(eventForm, "format");
  const previewSection = byId("correction-preview");
  const deleteResult = byId("preview-delete-result");
  const archiveButton = byId("archive-player");
  const resultFilter = byId("result-filter");
  const stageTemplate = byId("result-stage-template");
  const playerFilter = byId("admin-player-filter");
  const dayFields = ["date", "match_type", "player1_id", "player2_id", "winner_side", "referee",
    "event_id", "competition_name", "stage", "referee_verified", "friendly_consent", "forfeit"];
  const matchStage = field(matchForm, "stage");
  for (const [value, label] of api.tournamentStages) matchStage.add(new Option(label, value));
  const statFields = [1, 2].flatMap(side =>
    ["games", "slaps", "yellow", "red"].map(metric => "player" + side + "_" + metric)
  );
  const tiebreakChoices = [
    { id: "differential", name: "Net rounds + net slaps" },
    { id: "rounds", name: "Net rounds" },
    { id: "slaps", name: "Net slaps" },
    { id: "head_to_head", name: "Head-to-head" }
  ];
  const tiebreakControls = [];
  const eventParticipants = new Set();
  let session = null;
  let expires = null;
  let data = { matches: [], players: [], events: [], applications: [] };
  let matchEdit = null;
  let stageEditor = null;
  let playerEdit = null;
  let playerMergeDraft = null;
  let eventEdit = null;
  let preview = null;
  let matchGeneration = 0;
  let resultLimit = 40;
  let competitionChoices = [];
  let competitionManagementRequest = 0;
  let pendingMerge = null;
  let historicalRequest = 0;
  let historicalMatches = [];
  let lastHistoricalCompetition = "";
  let busy = false;
  let activePanel = "results";
  const signInEnabled = Boolean(window.API?.BASE);

  function say(message, kind = "info", focus = false) {
    status.textContent = message;
    status.dataset.kind = kind;
    status.hidden = !message;
    if (focus && message) status.focus();
  }

  function appendText(parent, tag, text, className = "") {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }

  function button(parent, text, action, accessibleLabel = "") {
    const element = appendText(parent, "button", text, "button button-secondary");
    element.type = "button";
    if (accessibleLabel) element.setAttribute("aria-label", accessibleLabel);
    element.addEventListener("click", action);
    return element;
  }

  function row(parent, title, description) {
    const item = appendText(parent, "div", "", "admin-row");
    const text = appendText(item, "div", "");
    appendText(text, "strong", title);
    if (description) appendText(text, "small", description, "muted");
    return appendText(item, "div", "", "form-actions");
  }

  function cleanText(value) {
    return String(value ?? "").trim();
  }

  function playerName(playerId) {
    return data.players.find(player => String(player.id) === String(playerId))?.name || "";
  }

  function replaceOptions(select, items, placeholder) {
    select.replaceChildren(new Option(placeholder, ""));
    for (const item of items) select.add(new Option(item.name, item.id));
  }

  function edit(form, title, focus = true) {
    form.hidden = false;
    const heading = form.querySelector("h3");
    heading.textContent = title;
    if (focus) heading.focus();
  }

  function clearPreview() {
    preview = null;
    matchGeneration++;
    previewSection.hidden = true;
    byId("preview-changes").replaceChildren();
  }

  function resetEditors() {
    clearPreview();
    closeStageEditor();
    closePlayerMerge();
    closeHistoricalBracket();
    closeCompetitionManagement();
    for (const editor of [matchForm, playerForm, eventForm]) {
      editor.reset();
      editor.hidden = true;
    }
    matchEdit = null;
    playerEdit = null;
    eventEdit = null;
    competitionControls.hidden = true;
    byId("competition-admin-list").replaceChildren();
  }

  function showPanel(name) {
    activePanel = name;
    for (const panel of dashboard.querySelectorAll("[data-admin-panel]")) panel.hidden = panel.dataset.adminPanel !== name;
    for (const trigger of dashboard.querySelectorAll("[data-open-panel]")) {
      trigger.setAttribute("aria-pressed", String(trigger.dataset.openPanel === name));
    }
  }

  function clearSession() {
    session = null;
    clearTimeout(expires);
    data = { matches: [], players: [], events: [], applications: [] };
    for (const name of ["result-list", "admin-player-list", "admin-event-list", "admin-application-list"]) {
      byId(name).replaceChildren();
    }
    resultFilter.value = "";
    playerFilter.value = "";
    lastHistoricalCompetition = "";
    resetEditors();
    dashboard.hidden = true;
    login.hidden = false;
    password.value = "";
    setPasswordVisibility(false);
    byId("admin-title").textContent = "Admin Login";
  }

  function failure(error) {
    if (error.code === "unauthorised" && session) {
      clearSession();
      say("Your admin session has ended. Sign in again.", "error", true);
      return;
    }
    say(error.message || "Unable to complete this action.", "error", true);
  }

  function setPasswordVisibility(visible) {
    password.type = visible ? "text" : "password";
    togglePassword.setAttribute("aria-label", visible ? "Hide password" : "Show password");
    byId("password-visible-slash").toggleAttribute("hidden", !visible);
  }

  function explainLoginSetup(message) {
    loginSetup.textContent = message;
    loginSetup.hidden = !message;
  }

  function signInFailure(error) {
    if (error.code === "admin_unconfigured") {
      const local = ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname);
      explainLoginSetup(local
        ? "Restart the local preview with SLAPS_PREVIEW_ADMIN set in the same terminal. Use that password to sign in."
        : "Ask the site maintainer to configure the admin password in Apps Script.");
      say("Admin sign-in is not configured for this preview.", "error", true);
      return;
    }
    if (error.code === "unauthorised") {
      say("That password was not accepted. Use the password configured for this environment.", "error", true);
      return;
    }
    if (error.code === "rate_limited") {
      say(error.message, "error", true);
      return;
    }
    say("The admin service could not be reached. Check that the preview or staging backend is running, then try again.", "error", true);
  }

  async function admin(action, payload = {}) {
    const token = session;
    if (!token) throw new Error("Sign in as an admin.");
    const response = await api.post(action, { ...payload, session: token });
    if (session !== token) throw new Error("Your admin session has ended.");
    return response;
  }

  function readMatch() {
    const typed = {};
    for (const name of [...dayFields, ...statFields]) {
      const input = field(matchForm, name);
      typed[name] = input.type === "checkbox" ? input.checked : input.value;
    }
    if (typed.match_type !== "friendly") typed.friendly_consent = false;
    if (typed.match_type !== "tournament") typed.stage = "";
    return typed;
  }

  function updateMatchFields(match = matchEdit?.match) {
    const typed = readMatch();
    const names = [playerName(typed.player1_id) || "Player 1", playerName(typed.player2_id) || "Player 2"];
    field(matchForm, "winner_side").options[1].textContent = names[0];
    field(matchForm, "winner_side").options[2].textContent = names[1];
    names.forEach((name, index) => {
      matchForm.querySelector('[data-editor-player="' + (index + 1) + '"]').textContent = name;
    });
    byId("friendly-consent").hidden = typed.match_type !== "friendly";
    byId("admin-match-stage").hidden = typed.match_type !== "tournament" && !match?.stage_from_historical_bracket;
    byId("admin-match-historical-stage").hidden = !match?.stage_from_historical_bracket;
  }

  function openMatch(match) {
    if (match.status === "void") return;
    clearPreview();
    closeStageEditor();
    matchForm.reset();
    for (const name of ["match_type", "player1_id", "player2_id", "event_id", "competition_name", "stage"]) {
      field(matchForm, name).disabled = Boolean(match.fixture_id);
    }
    if (match.stage_from_historical_bracket) matchStage.disabled = true;
    byId("scheduled-result-note").hidden = !match.fixture_id;
    for (const side of [1, 2]) {
      const existing = String(match["player" + side + "_id"]);
      const choices = data.players.filter(player => !player.archived || String(player.id) === existing);
      replaceOptions(field(matchForm, "player" + side + "_id"), choices, "Select player");
    }
    replaceOptions(field(matchForm, "event_id"), data.events, "Enter a competition name");
    for (const name of [...dayFields, ...statFields]) {
      const input = field(matchForm, name);
      if (input.type === "checkbox") input.checked = Boolean(match[name]);
      else if (name === "winner_side") {
        const side = [1, 2].find(number => String(match.winner_id) === String(match["player" + number + "_id"]));
        input.value = side || "";
      } else input.value = cleanText(match[name]);
    }
    updateMatchFields(match);
    matchEdit = { match, original: readMatch() };
    edit(matchForm, "Edit result " + match.match_id);
  }

  function closeStageEditor(refocus = false) {
    if (!stageEditor) return;
    const { form, trigger } = stageEditor;
    stageEditor = null;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    form.remove();
    if (refocus) trigger.focus();
  }

  function openStageEditor(match, trigger) {
    if (stageEditor?.trigger === trigger) {
      closeStageEditor(true);
      return;
    }
    closeStageEditor();
    const form = stageTemplate.content.firstElementChild.cloneNode(true);
    const select = field(form, "stage");
    for (const [value, label] of api.tournamentStages) select.add(new Option(label, value));
    select.value = match.stage || "";
    form.id = "stage-editor-match-" + match.match_id;
    form.setAttribute("aria-label", "Tournament stage for match " + match.match_id);
    form.querySelector("button[type='button']").addEventListener("click", () => closeStageEditor(true));
    form.addEventListener("submit", event => {
      event.preventDefault();
      void perform(async () => {
        const stage = select.value;
        select.disabled = true;
        try {
          const saved = await admin("admin_set_match_stage", { match_id: match.match_id, stage });
          if (match.stage !== saved.stage) clearPreview();
          const openResult = matchEdit?.match;
          if (openResult && String(openResult.match_id) === String(match.match_id)) {
            if (matchStage.value === (openResult.stage || "")) matchStage.value = saved.stage;
            if (openResult.match_type === "tournament") matchEdit.original.stage = saved.stage;
            openResult.stage = saved.stage;
          }
          match.stage = saved.stage;
          resultRows();
          say(saved.stage ? "Tournament stage saved." : "Tournament stage cleared.", "success", true);
        } finally {
          select.disabled = false;
        }
      });
    });
    stageEditor = { form, trigger };
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-controls", form.id);
    trigger.parentElement.append(form);
    select.focus();
  }

  function resultRows() {
    const target = byId("result-list");
    closeStageEditor();
    const query = cleanText(resultFilter.value).toLocaleLowerCase();
    const id = query.match(/^(?:match\s+|#)?(\d+)$/)?.[1];
    const matches = data.matches.filter(match =>
      id ? Number(match.match_id) === Number(id) :
        [match.date, match.player1, match.player2, match.competition_name].join(" ")
          .toLocaleLowerCase().includes(query)
    );
    target.replaceChildren();
    if (!matches.length) appendText(target, "p", "No matching results.", "muted");
    for (const match of matches.slice(0, resultLimit)) {
      const meta = [match.date, "Match " + match.match_id];
      if (match.competition_name) meta.push(match.competition_name);
      const stage = api.stageLabel(match.stage);
      if (stage) meta.push(stage);
      if (match.status === "pending") meta.push("Awaiting referee verification");
      if (match.status === "void") meta.push("Deleted · Audit record");
      const actions = row(target, match.player1 + " vs " + match.player2, meta.join(" · "));
      if (match.status === "void") continue;
      button(actions, "Edit", () => openMatch(match), "Edit match " + match.match_id);
      if (match.stage_editable === true && !match.fixture_id) {
        const label = stage ? "Edit stage" : "Set stage";
        const trigger = button(actions, label, () => openStageEditor(match, trigger), label + " for match " + match.match_id);
        trigger.setAttribute("aria-expanded", "false");
      }
    }
    byId("more-results").hidden = matches.length <= resultLimit;
  }

  function openPlayer(player) {
    closePlayerMerge();
    playerEdit = player;
    playerForm.reset();
    field(playerForm, "name").value = player.name;
    field(playerForm, "nationality").value = player.nationality || "";
    archiveButton.textContent = player.archived ? "Restore player" : "Archive player";
    edit(playerForm, "Edit " + player.name);
  }

  function playerRows() {
    const target = byId("admin-player-list");
    const query = cleanText(playerFilter.value).toLocaleLowerCase();
    target.replaceChildren();
    const players = [...data.players].sort((left, right) => left.name.localeCompare(right.name));
    for (const player of players.filter(item => item.name.toLocaleLowerCase().includes(query))) {
      const actions = row(target, player.name, player.archived ? "Archived" : "");
      button(actions, "Edit", () => openPlayer(player), "Edit " + player.name);
    }
    if (!target.children.length) appendText(target, "p", "No matching players.", "muted");
  }

  function playerMergeStatus(message, kind = "info", focus = false) {
    const status = byId("player-merge-status");
    status.textContent = message;
    status.dataset.kind = kind;
    status.hidden = !message;
    if (focus && message) status.focus();
  }

  function clearPlayerMergePreview() {
    playerMergeDraft = null;
    playerMergeReview.hidden = true;
    confirmPlayerMerge.hidden = true;
  }

  function closePlayerMerge() {
    clearPlayerMergePreview();
    playerMergeForm.hidden = true;
  }

  function playerMergeOptions() {
    const players = [...data.players].sort((first, second) => first.name.localeCompare(second.name));
    const nameCounts = new Map();
    for (const player of players) nameCounts.set(player.name, (nameCounts.get(player.name) || 0) + 1);
    return players.map(player => ({ id: String(player.id), name: [
      player.name, player.archived ? "Archived" : "", nameCounts.get(player.name) > 1 ? player.id : ""
    ].filter(Boolean).join(" · ") }));
  }

  function fillPlayerMergeTargets(selected = "") {
    const choices = playerMergeOptions().filter(player => player.id !== mergeSource.value);
    replaceOptions(mergeTarget, choices, "Choose the profile to keep");
    mergeTarget.value = choices.some(player => player.id === selected) ? selected : "";
  }

  function fillPlayerMergeOptions() {
    const source = mergeSource.value;
    const target = mergeTarget.value;
    const choices = playerMergeOptions();
    replaceOptions(mergeSource, choices, "Choose a duplicate profile");
    mergeSource.value = choices.some(player => player.id === source) ? source : "";
    fillPlayerMergeTargets(target);
    playerMergeInputs.disabled = choices.length < 2;
  }

  function openPlayerMerge() {
    if (!playerMergeForm.hidden) {
      playerMergeForm.querySelector("h3").focus();
      return;
    }
    playerForm.hidden = true;
    playerEdit = null;
    clearPlayerMergePreview();
    mergedPlayerLink.hidden = true;
    playerMergeForm.reset();
    fillPlayerMergeOptions();
    playerMergeStatus(playerMergeInputs.disabled ? "There are fewer than two player profiles available to merge." : "");
    edit(playerMergeForm, "Merge duplicate players");
  }

  function matchDetailsForMerge(match) {
    return ["Match " + match.match_id, match.date || "—", match.player1 + " vs " + match.player2,
      matchScore(match, "games"), matchScore(match, "slaps"), match.winner || "—",
      [match.competition_name, match.fixture_id ? "Scheduled fixture" : ""].filter(Boolean).join(" · ") || "—"];
  }

  function renderPlayerMergeImpact(result) {
    const target = byId("player-merge-impact");
    target.replaceChildren();
    const impact = result.affected_match_count;
    appendText(target, "p", "This merge affects " + countLabel(impact, "match result") + " and transfers " +
      countLabel(result.applications_moved, "application") + ".");
    appendText(target, "p", "Existing links to " + result.source.name + " will open " + result.target.name + " after the merge.");
    if (result.affected_matches?.length) {
      const details = appendText(target, "details", "");
      appendText(details, "summary", "View affected matches");
      summary(details, ["Match", "Played", "Players", "Rounds", "Slaps", "Winner", "Competition", "Effect"], result.affected_matches.map(match => [
        ...matchDetailsForMerge(match), match.merge_voided ? "Will be voided" : match.elo_changed ? "Elo changes" : "—"
      ]));
    }
  }

  function renderPlayerMergeConflicts(result, resolutions) {
    const target = byId("player-merge-conflicts");
    target.replaceChildren();
    if (result.blockers?.length) {
      appendText(target, "h5", "Merge blockers");
      const list = appendText(target, "ul", "");
      for (const message of result.blockers) appendText(list, "li", message);
    }
    if (result.conflicts?.length) appendText(target, "h5", "Conflicting match results");
    let hasChoices = false;
    for (const [index, conflict] of (result.conflicts || []).entries()) {
      const section = appendText(target, "div", "", "entry-section");
      if (conflict.type === "duplicate") appendText(section, "h6", "Possible duplicate results");
      if (conflict.type === "self_match") appendText(section, "h6", "Self-match");
      const description = appendText(section, "p", conflict.message);
      description.id = "player-merge-conflict-" + (index + 1);
      if (conflict.matches?.length) {
        summary(section, ["Match", "Played", "Players", "Rounds", "Slaps", "Winner", "Competition"], conflict.matches.map(matchDetailsForMerge));
      }
      if (!conflict.options?.length) continue;
      hasChoices = true;
      const label = appendText(section, "label", "Resolution", "form-field");
      const select = document.createElement("select");
      select.dataset.mergeConflict = conflict.id;
      select.setAttribute("aria-describedby", description.id);
      replaceOptions(select, conflict.options.map(option => ({ id: option.value, name: option.label })), "Choose a resolution");
      select.value = resolutions[conflict.id] || "";
      label.append(select);
    }
    previewResolutions.hidden = !hasChoices || Boolean(result.blockers?.length);
  }

  function showPlayerMergePreview(result, request) {
    if (!result?.revision || !result.source?.id || !result.target?.id) {
      throw new Error("The player merge preview was incomplete. Preview it again.");
    }
    playerMergeDraft = { ...request, revision: result.revision, ready: result.can_commit === true };
    const title = byId("player-merge-title");
    title.textContent = "Merge " + result.source.name + " into " + result.target.name;
    renderPlayerMergeImpact(result);
    renderPlayerMergeConflicts(result, request.resolutions);
    const ratings = byId("player-merge-ratings");
    ratings.replaceChildren();
    if (result.ratings?.length) {
      appendText(ratings, "h5", "Elo preview");
      summary(ratings, ["Player", "Elo before", "Elo after", "Rated matches before", "Rated matches after"], result.ratings.map(item => [
        item.name, item.before ?? "—", item.after ?? "—", item.games_before ?? "—", item.games_after ?? "—"
      ]));
    } else if (playerMergeDraft.ready) {
      appendText(ratings, "p", "This merge leaves Elo unchanged.");
    } else if (!previewResolutions.hidden) {
      appendText(ratings, "p", "Choose a resolution for each conflict, then preview the Elo changes.");
    }
    confirmPlayerMerge.hidden = !playerMergeDraft.ready;
    playerMergeReview.hidden = false;
    playerMergeStatus("");
    title.focus();
  }

  function playerMergeError(error) {
    if (error.code === "unauthorised" || !session) throw error;
    if (error.code === "stale_preview") {
      clearPlayerMergePreview();
      playerMergeStatus("Player or match data changed. Preview the merge again before confirming.", "error", true);
      return;
    }
    playerMergeStatus(error.message || "The player merge could not be completed.", "error", true);
  }

  async function requestPlayerMergePreview(resolutions = {}) {
    const source = mergeSource.value;
    const target = mergeTarget.value;
    if (!source || !target || source === target) {
      playerMergeStatus("Choose two different profiles and specify the one to keep.", "error", true);
      return;
    }
    if (playerMergeDraft) playerMergeDraft.ready = false;
    confirmPlayerMerge.hidden = true;
    playerMergeInputs.disabled = true;
    playerMergeReview.disabled = true;
    playerMergeStatus("Preparing the player merge preview…");
    try {
      const request = { source, target, resolutions };
      showPlayerMergePreview(await admin("admin_preview_player_merge", request), request);
    } catch (error) {
      playerMergeError(error);
    } finally {
      playerMergeInputs.disabled = false;
      playerMergeReview.disabled = false;
    }
  }

  async function applyPlayerMerge() {
    if (!playerMergeDraft?.ready) return;
    const { ready, ...request } = playerMergeDraft;
    playerMergeInputs.disabled = true;
    playerMergeReview.disabled = true;
    playerMergeStatus("Merging player profiles…");
    let merged = false;
    try {
      const result = await admin("admin_merge_players", request);
      merged = true;
      clearPlayerMergePreview();
      clearPreview();
      mergedPlayerLink.href = "player.html?" + new URLSearchParams({ player: result.player_id });
      mergedPlayerLink.hidden = false;
      mergeSource.value = "";
      const confirmation = "Players merged into " + result.target.name + ".";
      playerMergeStatus(confirmation, "success", true);
      try {
        await refresh();
      } catch (error) {
        if (error.code === "unauthorised" || !session) throw error;
        playerMergeStatus(confirmation + " Use Refresh lists to update the Admin results.", "success", true);
      }
    } catch (error) {
      playerMergeError(error);
    } finally {
      if (!merged) playerMergeInputs.disabled = false;
      playerMergeReview.disabled = false;
    }
  }

  function updateEventFormat() {
    const format = eventFormat.value;
    const groups = format === "groups_knockout";
    const scoring = Boolean(format) && format !== "knockout";
    const knockout = groups || format === "knockout";
    const rosterLocked = Boolean(eventEdit?.roster_locked);
    const scorecard = field(eventForm, "scorecard").checked;
    const rated = field(eventForm, "elo_eligible").checked;
    const entry = scoring ? "League scorecard" : "knockout bracket";
    const placement = scoring ? "the league standings" : "the bracket";
    const effect = rated ? "Saving with the referee’s name updates " + placement + " and Elo." :
      "Saving a result updates " + placement + ". Elo is off for this tournament.";
    byId("event-scorecard-help").textContent = scorecard
      ? "The " + entry + " opens for public result entry on the start date once the roster can fill the fixtures. " + effect
      : "Enable Public scorecard to enter results directly on the competition page.";
    eventFormat.disabled = rosterLocked;
    byId("event-configuration").hidden = !format;
    byId("event-group-format").hidden = !groups;
    byId("event-group-scoring").hidden = !scoring;
    byId("event-third-place").hidden = !knockout;
    byId("event-seed-pairs").hidden = !knockout;
    field(eventForm, "seed_pairs").disabled = !knockout || rosterLocked;
    field(eventForm, "meetings_per_pair").disabled = !scoring || rosterLocked;
    byId("event-roster-locked").hidden = !rosterLocked;
    field(eventForm, "include_approved").disabled = rosterLocked || !scorecard;
    for (const key of ["scorecard", "third_place", "elo_eligible"]) {
      field(eventForm, key).disabled = rosterLocked;
    }
    for (const key of ["group_count", "qualify_per_group"]) {
      field(eventForm, key).required = groups && !rosterLocked;
      field(eventForm, key).disabled = !groups || rosterLocked;
    }
    for (const key of ["win_points", "loss_points"]) {
      field(eventForm, key).required = scoring;
      field(eventForm, key).disabled = !scoring;
    }
  }

  function parseSeedPairs(value, entrants) {
    const input = cleanText(value);
    if (!input) return [];
    const pairs = input.split(",").map(item => {
      const match = item.trim().match(/^(\d+)\s*[-–—]\s*(\d+)$/u);
      return match ? [Number(match[1]), Number(match[2])] : [];
    });
    const seeds = pairs.flat();
    if (seeds.length !== pairs.length * 2 || seeds.some(seed => !Number.isSafeInteger(seed) || seed < 1) ||
        new Set(seeds).size !== seeds.length) {
      throw new Error("Enter distinct positive seed numbers in pairs such as 1–3, 2–4.");
    }
    const slots = entrants === null ? seeds.length :
      Number.isSafeInteger(entrants) && entrants >= 2 ? 2 ** Math.ceil(Math.log2(entrants)) : 0;
    if (!Number.isInteger(Math.log2(slots)) || slots < 2) {
      throw new Error("Choose a valid roster or number of qualifiers for this bracket.");
    }
    if (seeds.length !== slots || seeds.some(seed => seed > slots)) {
      throw new Error("Use each opening bracket slot from 1 to " + slots + " exactly once.");
    }
    return pairs;
  }

  function updateParticipantCount() {
    const label = byId("event-player-count");
    const names = Array.from(eventParticipants, playerName).filter(Boolean);
    if (eventEdit?.roster_locked) label.textContent = "Locked seed order · " + names.join(", ");
    else label.textContent = names.length ? "Selected in seed order · " + names.join(", ") :
      "Select players in seed order or include approved entrants at start.";
  }

  function renderEventPlayers() {
    const list = byId("event-player-list");
    const query = cleanText(eventPlayerFilter.value).toLocaleLowerCase();
    const allowedArchives = new Set(eventEdit?.participant_ids || []);
    const players = [...data.players].filter(player => !player.archived || allowedArchives.has(player.id))
      .sort((first, second) => first.name.localeCompare(second.name));
    list.replaceChildren();
    for (const player of players.filter(item => item.name.toLocaleLowerCase().includes(query))) {
      const label = appendText(list, "label", "", "check-field");
      const control = document.createElement("input");
      control.type = "checkbox";
      control.checked = eventParticipants.has(player.id);
      control.disabled = Boolean(eventEdit?.roster_locked);
      control.addEventListener("change", () => {
        if (control.checked) eventParticipants.add(player.id);
        else eventParticipants.delete(player.id);
        updateParticipantCount();
      });
      label.append(control, document.createTextNode(player.name + (player.archived ? " (archived)" : "")));
    }
    if (!list.children.length) appendText(list, "p", "No matching players.", "muted");
    updateParticipantCount();
  }

  function managementAction(action, eventId, fields, message, reason = field(eventForm, "reason")) {
    if (!reason.reportValidity()) return;
    void perform(async () => {
      await admin(action, { event_id: eventId, ...fields, reason: cleanText(reason.value) });
      await refresh();
      await renderCompetitionControls(eventEdit);
      reason.value = "";
      say(message, "success", true);
    });
  }

  function renderGroupTies(list, event, current) {
    const names = new Map((current.participants || []).map(player => [String(player.id), player.name]));
    for (const group of current.groups || []) {
      for (const tie of group.seeding_ties || []) {
        const form = appendText(list, "form", "", "entry-section");
        form.method = "post";
        appendText(form, "h4", "Resolve tie in " + group.name);
        appendText(form, "p", "Place the tied players in the order agreed by the organiser.", "muted");
        const choices = tie.player_ids.map(id => ({ id: String(id), name: names.get(String(id)) || playerName(id) || id }));
        const grid = appendText(form, "div", "", "form-grid");
        const selections = choices.map((_, index) => {
          const position = tie.rank ? tie.rank + index : index + 1;
          const label = appendText(grid, "label", "Position " + position, "form-field");
          const select = appendText(label, "select", "");
          select.required = true;
          replaceOptions(select, choices, "Choose player");
          return select;
        });
        const reasonLabel = appendText(form, "label", "Reason for the tie order", "form-field");
        const reason = appendText(reasonLabel, "input", "");
        reason.required = true;
        reason.maxLength = 240;
        const save = appendText(form, "button", "Save tie order", "button button-primary");
        save.type = "submit";
        form.addEventListener("submit", submission => {
          submission.preventDefault();
          const playerIds = selections.map(select => select.value);
          const duplicate = playerIds.findIndex((id, index) => playerIds.indexOf(id) !== index);
          if (duplicate >= 0) {
            say("Select each tied player exactly once.", "error");
            selections[duplicate].focus();
            return;
          }
          managementAction("admin_resolve_group_tie", event.id, { group: group.name, player_ids: playerIds },
            "Tie order saved.", reason);
        });
      }
    }
  }

  async function renderCompetitionControls(event) {
    const list = byId("competition-admin-list");
    list.replaceChildren();
    competitionControls.hidden = !event?.format;
    if (!event?.format) return;
    const loading = appendText(list, "p", "Loading fixture controls…", "muted");
    const assignedSession = session;
    try {
      const current = await api.get("competition", { competition: event.id });
      if (session !== assignedSession || eventEdit !== event || eventForm.hidden) return;
      loading.remove();
      renderGroupTies(list, event, current);
      appendText(list, "h4", "Participants");
      const withdrawn = new Set(current.withdrawn_ids || []);
      for (const player of current.participants || []) {
        const isWithdrawn = withdrawn.has(player.id);
        const controls = row(list, player.name, isWithdrawn ? "Withdrawn" : "Participating");
        const label = isWithdrawn ? "Reinstate" : "Withdraw";
        button(controls, label, () => managementAction("admin_withdraw_player", event.id,
          { player_id: player.id, withdrawn: !isWithdrawn },
          isWithdrawn ? "Participant reinstated." : "Participant withdrawn."), label + " " + player.name);
      }
      appendText(list, "h4", "Fixtures");
      for (const fixture of current.fixtures || []) {
        const caption = [fixture.player1, fixture.player2].filter(Boolean).join(" vs ") || "Players to be decided";
        const controls = row(list, fixture.label || caption, [caption, cleanText(fixture.status).replaceAll("_", " ")].join(" · "));
        if (["complete", "bye", "conflict"].includes(fixture.status)) continue;
        const cancelled = fixture.status === "cancelled";
        const label = cancelled ? "Reopen" : "Cancel";
        button(controls, label, () => managementAction("admin_manage_fixture", event.id,
          { fixture_id: fixture.id, cancelled: !cancelled }, cancelled ? "Fixture reopened." : "Fixture cancelled."),
        label + " fixture " + (fixture.label || caption));
      }
    } catch {
      if (session === assignedSession && eventEdit === event) {
        loading.textContent = "Fixture controls could not be loaded. Reopen the tournament to retry.";
      }
    }
  }

  function openEvent(event) {
    closeHistoricalBracket();
    closeCompetitionManagement();
    eventEdit = event;
    eventForm.reset();
    eventParticipants.clear();
    for (const id of event?.participant_ids || []) eventParticipants.add(id);
    eventPlayerFilter.value = "";
    field(eventForm, "name").value = event?.name || "";
    field(eventForm, "date").value = event?.date || "";
    field(eventForm, "location").value = event?.location || "";
    eventFormat.options[0].disabled = Boolean(event?.format);
    eventFormat.value = event ? event.format || "" : "round_robin";
    field(eventForm, "group_count").value = event?.group_count || "1";
    field(eventForm, "qualify_per_group").value = event?.qualify_per_group || "4";
    field(eventForm, "win_points").value = event?.win_points ?? 1;
    field(eventForm, "loss_points").value = event?.loss_points ?? 0;
    field(eventForm, "match_rules").value = event?.match_rules || "";
    field(eventForm, "third_place").checked = Boolean(event?.third_place);
    field(eventForm, "world_championship").checked = event?.world_championship === true;
    for (const key of ["elo_eligible", "scorecard", "include_approved"]) {
      field(eventForm, key).checked = event?.[key] ?? !event?.format;
    }
    field(eventForm, "meetings_per_pair").value = event?.meetings_per_pair ?? 1;
    field(eventForm, "seed_pairs").value = (event?.seed_pairs || []).map(pair => pair.join("–")).join(", ");
    for (const [index, control] of tiebreakControls.entries()) {
      control.value = (event?.tiebreak ?? ["differential"])[index] || "";
      control.setCustomValidity("");
    }
    updateEventFormat();
    renderEventPlayers();
    edit(eventForm, event ? "Edit tournament" : "Add upcoming tournament");
    void renderCompetitionControls(event);
  }

  function historicalStatus(message, kind = "info") {
    const target = byId("historical-bracket-status");
    target.textContent = message;
    target.dataset.kind = kind;
    target.hidden = !message;
  }

  function closeHistoricalBracket() {
    historicalRequest++;
    historicalMatches = [];
    historicalForm.hidden = true;
  }

  async function openHistoricalBracket() {
    closeCompetitionManagement();
    eventEdit = null;
    eventForm.hidden = true;
    competitionControls.hidden = true;
    edit(historicalForm, "Edit historical bracket");
    historicalCompetition.disabled = true;
    historicalFields.disabled = true;
    historicalFields.hidden = true;
    historicalRetry.hidden = true;
    const request = ++historicalRequest;
    historicalStatus("Loading past competitions…");
    try {
      const competitions = await api.get("competition_options");
      if (request !== historicalRequest) return;
      const choices = competitions.filter(item => item.historical_bracket_eligible === true && !item.managed)
        .map(item => ({ id: item.id, name: [item.name, item.date].filter(Boolean).join(" · ") }));
      replaceOptions(historicalCompetition, choices, "Choose a past competition");
      historicalCompetition.disabled = !choices.length;
      historicalStatus(choices.length ? "" : "No past competitions with saved matches are available.");
      historicalCompetition.value = choices.some(item => item.id === lastHistoricalCompetition) ? lastHistoricalCompetition : "";
      if (historicalCompetition.value) void loadHistoricalCompetition();
    } catch {
      if (request !== historicalRequest) return;
      historicalStatus("Could not load past competitions. Retry the lookup.", "error");
      historicalRetry.hidden = false;
    }
  }

  function matchScore(match, metric) {
    const scores = [match["player1_" + metric], match["player2_" + metric]];
    return scores.every(score => score !== "" && score != null) ? scores.join("–") : "—";
  }

  function updateHistoricalGroup() {
    const selected = new Set(playoffFields.map(control => control.value).filter(Boolean));
    for (const control of playoffFields) {
      for (const option of control.options) option.disabled = option.value !== control.value && selected.has(option.value);
    }
    const group = historicalMatches.filter(match => !selected.has(String(match.match_id)) &&
      (!api.stageLabel(match.stage) || match.stage === "league"));
    const count = group.length;
    byId("historical-group-heading").textContent = "Group-stage matches (" + count + ")";
    const target = byId("historical-group-matches");
    target.replaceChildren();
    if (!count) {
      appendText(target, "p", "No group-stage results to display.", "muted");
      return;
    }
    summary(target, ["Match", "Players", "Rounds", "Winner"], group.map(match => [
      match.date + " · #" + match.match_id, match.player1 + " vs " + match.player2, matchScore(match, "games"), match.winner
    ]));
  }

  async function loadHistoricalCompetition() {
    const competition = historicalCompetition.value;
    lastHistoricalCompetition = competition;
    const request = ++historicalRequest;
    historicalFields.hidden = true;
    historicalFields.disabled = true;
    historicalRetry.hidden = true;
    historicalStatus(competition ? "Loading saved results…" : "");
    if (!competition) return;
    try {
      const [details, matches] = await Promise.all([
        api.get("competition", { competition }), api.get("matches", { competition })
      ]);
      if (request !== historicalRequest) return;
      if (!details || !Array.isArray(matches)) throw new Error("Historical competition details are unavailable.");
      historicalMatches = matches;
      const choices = matches.map(match => ({ id: match.match_id, name: [
        match.player1 + " vs " + match.player2, "#" + match.match_id, match.date,
        matchScore(match, "games") + " rounds", match.winner ? "Winner " + match.winner : ""
      ].filter(Boolean).join(" · ") }));
      const stored = data.historical_brackets?.find(config => String(config.competition) === competition);
      const bracket = details.historical_bracket;
      const tagged = stage => matches.filter(match => match.stage === stage).map(match => match.match_id);
      const taggedSemis = tagged("semi_final");
      const semifinalIds = bracket?.semifinals?.map(match => match.match_id) || stored?.semifinal_ids ||
        (taggedSemis.length <= 2 ? taggedSemis : []);
      const taggedSingle = stage => {
        const ids = tagged(stage);
        return ids.length === 1 ? ids[0] : "";
      };
      let thirdPlaceId = taggedSingle("third_place");
      if (stored) thirdPlaceId = stored.third_place_id ?? "";
      if (bracket) thirdPlaceId = bracket.third_place?.match_id ?? "";
      const chosen = [semifinalIds[0], semifinalIds[1], bracket?.final?.match_id ?? stored?.final_id ?? taggedSingle("final"), thirdPlaceId];
      for (const [index, control] of playoffFields.entries()) {
        replaceOptions(control, choices, index === 3 ? "No third-place playoff" : "Choose a saved match");
        control.value = chosen[index] ?? "";
      }
      field(historicalForm, "world_championship").checked = (bracket?.world_championship ?? stored?.world_championship) === true;
      byId("historical-bracket-link").href = "competition.html?" + new URLSearchParams({ comp: competition });
      historicalStatus(matches.length < 3 ? "This competition needs at least three saved results to make a playoff bracket." :
        stored && !bracket ? "Review the saved bracket. Match the final to the semi-final winners and any third-place playoff to the semi-final losers." : "");
      updateHistoricalGroup();
      historicalFields.hidden = false;
      historicalFields.disabled = matches.length < 3;
    } catch {
      if (request !== historicalRequest) return;
      historicalStatus("Could not load this competition’s saved matches. Retry the lookup.", "error");
      historicalRetry.hidden = false;
    }
  }

  async function saveHistoricalBracket() {
    const [first, second, final, third] = playoffFields.map(control => control.value);
    const selected = [first, second, final, third].filter(Boolean);
    if (!first || !second || !final || new Set(selected).size !== selected.length) {
      historicalStatus("Choose two semi-finals and a final. Use a different saved match for each playoff slot.", "error");
      return;
    }
    const config = { competition: historicalCompetition.value, semifinal_ids: [first, second], final_id: final,
      third_place_id: third, world_championship: field(historicalForm, "world_championship").checked };
    historicalCompetition.disabled = true;
    historicalFields.disabled = true;
    historicalStatus("Saving historical bracket…");
    try {
      await admin("admin_save_historical_bracket", config);
      data.historical_brackets = [...(data.historical_brackets || []).filter(item => String(item.competition) !== config.competition), config];
      clearPreview();
      historicalStatus("Historical bracket saved. Open the competition to see its playoffs and placements.", "success");
      try {
        await refresh();
      } catch (error) {
        if (error.code === "unauthorised" || !session) throw error;
        historicalStatus("Historical bracket saved. Use Refresh lists to update the Admin results.", "success");
      }
    } catch (error) {
      if (error.code === "unauthorised" || !session) throw error;
      historicalStatus(error.message || "Could not save the bracket. Review the playoff matches and try again.", "error");
    } finally {
      historicalCompetition.disabled = false;
      historicalFields.disabled = false;
    }
  }

  function managementStatus(message, kind = "info", focus = false) {
    const target = byId("manage-competitions-status");
    target.textContent = message;
    target.dataset.kind = kind;
    target.hidden = !message;
    if (focus && message) target.focus();
  }

  function clearMergePreview() {
    pendingMerge = null;
    mergePreviewSection.hidden = true;
  }

  function closeCompetitionManagement() {
    competitionManagementRequest++;
    clearMergePreview();
    managementForm.hidden = true;
  }

  function managementOptions(choices) {
    return choices.map(item => ({ id: item.id, name: [item.name, item.date].filter(Boolean).join(" · ") }));
  }

  function updateManagementFields(resetName = false) {
    const merge = managedAction.value === "merge";
    const target = managedTarget.value;
    const otherChoices = competitionChoices.filter(item => item.id !== managedSource.value);
    replaceOptions(managedTarget, managementOptions(otherChoices), "Choose the competition to keep");
    managedTarget.value = otherChoices.some(item => item.id === target) ? target : "";
    byId("manage-competitions-source-label").querySelector("span").textContent = merge ? "Competition to merge" : "Competition";
    byId("manage-competitions-name").hidden = merge;
    byId("manage-competitions-target").hidden = !merge;
    managedName.disabled = merge;
    managedName.required = !merge;
    managedTarget.disabled = !merge;
    managedTarget.required = merge;
    byId("manage-competitions-submit").textContent = merge ? "Preview merge" : "Save name";
    if (resetName) managedName.value = competitionChoices.find(item => item.id === managedSource.value)?.name || "";
  }

  async function loadCompetitionManagement(selected = "", confirmation = "") {
    const request = ++competitionManagementRequest;
    clearMergePreview();
    managementFields.disabled = true;
    managementRetry.hidden = true;
    managementStatus(confirmation || "Loading competitions…", confirmation ? "success" : "info");
    try {
      const options = await api.get("competition_options");
      if (request !== competitionManagementRequest) return false;
      const unique = new Map(options.filter(item => item.id && cleanText(item.name)).map(item => [String(item.id), item]));
      competitionChoices = [...unique].map(([id, item]) => ({ ...item, id }));
      replaceOptions(managedSource, managementOptions(competitionChoices), "Choose a competition");
      managedSource.value = unique.has(String(selected)) ? String(selected) : "";
      managedAction.options[1].disabled = competitionChoices.length < 2;
      if (competitionChoices.length < 2) managedAction.value = "rename";
      updateManagementFields(true);
      managementFields.disabled = !competitionChoices.length;
      managementStatus(confirmation || (competitionChoices.length ? "" : "There are no competitions to manage."),
        confirmation ? "success" : "info");
      return true;
    } catch {
      if (request !== competitionManagementRequest) return false;
      managementRetry.hidden = false;
      managementStatus(confirmation ? confirmation + " Retry the lookup to update these choices." : "Could not load competitions. Retry the lookup.",
        confirmation ? "success" : "error");
      return false;
    }
  }

  function openCompetitionManagement() {
    if (!managementForm.hidden) {
      managementForm.querySelector("h3").focus();
      return;
    }
    closeHistoricalBracket();
    eventEdit = null;
    eventForm.hidden = true;
    competitionControls.hidden = true;
    clearMergePreview();
    managementForm.reset();
    managementLink.hidden = true;
    edit(managementForm, "Rename or merge competitions");
    void loadCompetitionManagement();
  }

  function countLabel(number, singular) {
    return number + " " + singular + (number === 1 ? "" : "s");
  }

  function showMergePreview(result) {
    if (!result?.revision || !result.source?.id || !result.target?.id) {
      throw new Error("The merge preview was incomplete. Preview the merge again.");
    }
    pendingMerge = { source: result.source.id, target: result.target.id, revision: result.revision };
    byId("competition-merge-direction").textContent = "Merge " + result.source.name + " into " + result.target.name +
      ". The combined competition will be listed as " + result.target.name + ".";
    const impact = byId("competition-merge-impact");
    impact.replaceChildren();
    appendText(impact, "li", countLabel(result.matches_moved, "match result") + " to move");
    appendText(impact, "li", countLabel(result.combined_match_count, "match result") + " in the combined competition");
    appendText(impact, "li", countLabel(result.applications_moved, "application") + " to move");
    if (result.resulting_date) appendText(impact, "li", "Competition date after the merge is " + result.resulting_date);
    if (result.retained_schedule) appendText(impact, "li", "Fixture schedule from " + result[result.retained_schedule].name + " will be kept");
    if (result.retained_historical_bracket) appendText(impact, "li",
      "Historical bracket from " + result[result.retained_historical_bracket].name + " will be kept");
    mergePreviewSection.hidden = false;
    byId("competition-merge-title").focus();
    managementStatus("");
  }

  async function refreshCompetitionManagement(result, operation) {
    clearMergePreview();
    clearPreview();
    managedAction.value = "rename";
    const id = String(result.competition_id);
    managementLink.href = "competition.html?" + new URLSearchParams({ comp: id });
    managementLink.hidden = false;
    const confirmation = operation === "merge" ? "Competitions merged." :
      result.unchanged ? "The competition already uses that name." : "Competition renamed.";
    const lists = refresh().catch(error => {
      if (error.code === "unauthorised" || !session) throw error;
      return false;
    });
    const [loaded, refreshed] = await Promise.all([loadCompetitionManagement(id, confirmation), lists]);
    if (loaded && refreshed === false) managementStatus(confirmation + " Use Refresh lists to update the Admin results.", "success");
  }

  function managementError(error) {
    if (error.code === "unauthorised" || !session) throw error;
    if (error.code === "stale_preview") {
      clearMergePreview();
      managementStatus("The competition data changed. Preview the merge again and review the impact.", "error", true);
      return;
    }
    managementStatus(error.message || "The competition change could not be saved.", "error", true);
  }

  function managementInputsChanged() {
    clearMergePreview();
    managementLink.hidden = true;
    managementStatus("");
  }

  async function submitCompetitionManagement() {
    const source = managedSource.value;
    const target = managedTarget.value;
    const name = cleanText(managedName.value);
    const merge = managedAction.value === "merge";
    if (!source || (merge ? !target || source === target : !name)) {
      managementStatus(merge ? "Choose two different competitions and specify the one to keep." : "Choose a competition and enter its name.", "error", true);
      return;
    }
    clearMergePreview();
    managementFields.disabled = true;
    managementStatus(merge ? "Reviewing the merge…" : "Saving the competition name…");
    try {
      if (merge) {
        showMergePreview(await admin("admin_preview_competition_merge", { source, target }));
      } else {
        const result = await admin("admin_rename_competition", { competition: source, name });
        if (lastHistoricalCompetition === source) lastHistoricalCompetition = String(result.competition_id);
        await refreshCompetitionManagement(result, "rename");
        return;
      }
    } catch (error) {
      managementError(error);
    }
    managementFields.disabled = false;
  }

  async function confirmCompetitionMerge() {
    if (!pendingMerge) return;
    const merge = pendingMerge;
    managementFields.disabled = true;
    managementStatus("Merging competitions…");
    try {
      const result = await admin("admin_merge_competitions", merge);
      if (lastHistoricalCompetition === String(merge.source)) lastHistoricalCompetition = String(result.competition_id);
      await refreshCompetitionManagement(result, "merge");
    } catch (error) {
      managementError(error);
      managementFields.disabled = false;
    }
  }

  function tournamentRows() {
    const events = byId("admin-event-list");
    const applications = byId("admin-application-list");
    events.replaceChildren();
    applications.replaceChildren();
    for (const event of data.events) {
      const description = event.roster_locked ? event.date + " · Roster locked" : event.date;
      const actions = row(events, event.name, description);
      button(actions, "Edit", () => openEvent(event), "Edit " + event.name);
      if (event.format && event.scorecard) {
        const link = appendText(actions, "a", "Open public scorecard", "link-soft");
        const section = event.format === "knockout" ? "competition-bracket" : "competition-fixtures";
        link.href = "competition.html?" + new URLSearchParams({ comp: event.id }) + "#" + section;
        link.setAttribute("aria-label", "Open public scorecard for " + event.name);
      }
    }
    if (!events.children.length) appendText(events, "p", "No tournaments yet.", "muted");
    const eventNames = new Map(data.events.map(event => [event.id, event.name]));
    for (const application of data.applications) {
      const tournament = eventNames.get(application.event_id) || "Tournament";
      const actions = row(applications, application.name, tournament + " · " + application.status);
      for (const [next, label] of [["approved", "Approve"], ["denied", "Deny"]]) {
        if (application.status === next) continue;
        button(actions, label, () => perform(async () => {
          await admin("admin_review_application", {
            application_id: application.id,
            status: next,
            reason: label + " tournament application"
          });
          await refresh();
          say(next === "approved" ? "Application approved." : "Application denied.", "success", true);
        }));
      }
    }
    if (!applications.children.length) appendText(applications, "p", "No applications yet.", "muted");
  }

  async function refresh() {
    const result = await admin("admin_state");
    data = result;
    const openResult = matchEdit?.match.match_id;
    if (openResult != null && data.matches.some(match => String(match.match_id) === String(openResult) && match.status === "void")) {
      clearPreview();
      matchForm.hidden = true;
      matchEdit = null;
    }
    resultRows();
    playerRows();
    tournamentRows();
    if (!playerMergeForm.hidden) {
      clearPlayerMergePreview();
      fillPlayerMergeOptions();
    }
  }

  function setBusy(value) {
    busy = value;
    for (const control of dashboard.querySelectorAll("button")) control.disabled = value;
    loginButton.disabled = value || !signInEnabled;
  }

  async function perform(action) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  }

  function summary(parent, labels, rows) {
    const wrap = appendText(parent, "div", "", "table-wrap");
    const table = appendText(wrap, "table", "", "table");
    const head = table.createTHead().insertRow();
    for (const label of labels) {
      const cell = appendText(head, "th", label);
      cell.scope = "col";
    }
    const body = table.createTBody();
    for (const values of rows) {
      const line = body.insertRow();
      for (const value of values) appendText(line, "td", value);
    }
  }

  function showPreview(result, payload) {
    const removing = payload.remove === true;
    if (removing && (result.removing !== true || !result.revision)) throw new Error("This backend did not generate a deletion preview.");
    preview = { ...payload, revision: result.revision };
    const target = byId("preview-changes");
    target.replaceChildren();
    const conflicts = result.competition_conflicts || [];
    const historical = result.historical_brackets_affected || [];
    const needsKnockoutResolution = Boolean(conflicts.length && !payload.resolve_conflicts);
    const needsHistoricalResolution = Boolean(!removing && historical.length && !payload.resolve_historical_brackets);
    const needsResolution = needsKnockoutResolution || needsHistoricalResolution;
    byId("preview-title").textContent = removing ? "Deletion preview" : "Correction preview";
    byId("conflict-resolution").hidden = !needsResolution;
    byId("knockout-resolution").hidden = !needsKnockoutResolution;
    byId("historical-resolution").hidden = !needsHistoricalResolution;
    byId("confirm-conflicts").checked = false;
    byId("confirm-historical-brackets").checked = false;
    const commit = byId("commit-correction");
    commit.textContent = removing ? "Confirm deletion" : "Apply correction";
    commit.hidden = needsResolution;
    if (removing) {
      appendText(target, "p", "Match " + payload.match_id + " will be removed from public results and kept here as a voided record.");
      if (matchEdit?.match.fixture_id) {
        appendText(target, "p", "The saved fixture score will be removed. Tournament standings and fixture status will reflect the remaining results.");
      }
    }
    if (historical.length) {
      appendText(target, "h5", "Affected historical brackets");
      appendText(target, "p", "Saving this change will unpublish the listed brackets and their profile honours.");
      const list = appendText(target, "ul", "");
      for (const event of historical) appendText(list, "li", event.name || event.id);
    }
    if (conflicts.length) {
      appendText(target, "h5", "Affected knockout results");
      appendText(target, "p", needsKnockoutResolution
        ? "This change affects already played knockout fixtures. Review the results before authorising a resolution."
        : "Applying this resolution will void the listed results, retain their audit records and update the affected ratings.");
      summary(target, ["Fixture", "Match", "Reason"], conflicts.map(item => [item.label, item.match_id, item.reason]));
    }
    if (!needsResolution && !result.changes.length && !result.ratings.length) {
      appendText(target, "p", "No Elo changes.");
    }
    if (result.ratings.length) {
      appendText(target, "h5", "Current ratings");
      summary(target, ["Player", "Before", "After"], result.ratings.map(item =>
        [item.name, item.previous ?? "Unrated", item.next ?? "Unrated"]
      ));
    }
    if (result.changes.length) {
      appendText(target, "h5", "Affected matches");
      summary(target, ["Match", "Previous Elo changes", "Updated Elo changes"], result.changes.map(item =>
        ["Match " + item.match_id + " · " + item.player1 + " vs " + item.player2,
          item.previous.map(value => value ?? "—").join(" / "), item.next.map(value => value ?? "—").join(" / ")]
      ));
    }
    previewSection.hidden = false;
    byId("preview-title").focus();
  }

  async function requestMatchPreview(payload) {
    const generation = matchGeneration;
    try {
      const result = await admin("admin_preview_match", payload);
      if (generation === matchGeneration) showPreview(result, payload);
    } catch (error) {
      if (!payload.remove || error.code !== "unverified_history") throw error;
      if (generation !== matchGeneration) return;
      clearPreview();
      const heading = byId("preview-title");
      heading.textContent = "Deletion unavailable";
      appendText(byId("preview-changes"), "p", error.message, "status-message").dataset.kind = "error";
      byId("conflict-resolution").hidden = true;
      byId("commit-correction").hidden = true;
      previewSection.hidden = false;
      heading.focus();
    }
  }

  login.addEventListener("submit", event => {
    event.preventDefault();
    if (!signInEnabled) return;
    void perform(async () => {
      const secret = password.value;
      password.value = "";
      setPasswordVisibility(false);
      say("Signing in…");
      let result;
      try {
        result = await api.post("admin_login", { password: secret });
        if (typeof result.session !== "string" || !result.session || !Number.isFinite(Number(result.expires_at))) {
          throw new Error("The server did not return a valid admin session.");
        }
      } catch (error) {
        signInFailure(error);
        return;
      }
      explainLoginSetup("");
      session = result.session;
      expires = setTimeout(() => {
        clearSession();
        say("Your admin session has ended. Sign in again.", "error", true);
      }, Math.max(0, Number(result.expires_at) - Date.now()));
      login.hidden = true;
      dashboard.hidden = false;
      byId("admin-title").textContent = "Admin";
      showPanel("results");
      await refresh();
      say("Signed in.", "success");
      dashboard.querySelector('[data-open-panel="results"]').focus();
    });
  });
  togglePassword.addEventListener("click", () => setPasswordVisibility(password.type === "password"));

  byId("admin-logout").addEventListener("click", () => void perform(async () => {
    const token = session;
    clearSession();
    say("Signed out.", "success", true);
    if (token) await api.post("admin_logout", { session: token });
  }));
  byId("admin-refresh").addEventListener("click", () => void perform(async () => {
    await refresh();
    if (!managementForm.hidden) {
      const selected = managedSource.value;
      const nameDraft = managedName.value;
      const originalName = competitionChoices.find(item => item.id === selected)?.name;
      if (await loadCompetitionManagement(selected) && managedSource.value === selected && nameDraft !== originalName) {
        managedName.value = nameDraft;
      }
    }
    say("Lists refreshed.", "success");
  }));
  dashboard.addEventListener("click", event => {
    const tab = event.target.closest("[data-open-panel]");
    if (tab && activePanel !== tab.dataset.openPanel) showPanel(tab.dataset.openPanel);
    const cancel = event.target.closest("[data-cancel-editor]");
    if (cancel) {
      byId(cancel.dataset.cancelEditor).hidden = true;
      if (cancel.dataset.cancelEditor === "edit-match") clearPreview();
      if (cancel.dataset.cancelEditor === "edit-event") {
        eventEdit = null;
        competitionControls.hidden = true;
      }
      if (cancel.dataset.cancelEditor === "historical-bracket") {
        closeHistoricalBracket();
        byId("edit-historical-bracket").focus();
      }
      if (cancel.dataset.cancelEditor === "manage-competitions") {
        closeCompetitionManagement();
        byId("manage-competitions-button").focus();
      }
      if (cancel.dataset.cancelEditor === "merge-players") {
        closePlayerMerge();
        byId("merge-players-button").focus();
      }
    }
  });
  resultFilter.addEventListener("input", () => {
    resultLimit = 40;
    resultRows();
  });
  byId("more-results").addEventListener("click", () => {
    resultLimit += 40;
    resultRows();
  });
  playerFilter.addEventListener("input", playerRows);
  byId("merge-players-button").addEventListener("click", openPlayerMerge);
  mergeSource.addEventListener("change", () => {
    clearPlayerMergePreview();
    fillPlayerMergeTargets();
    playerMergeStatus("");
    mergedPlayerLink.hidden = true;
  });
  mergeTarget.addEventListener("change", () => {
    clearPlayerMergePreview();
    playerMergeStatus("");
    mergedPlayerLink.hidden = true;
  });
  playerMergeForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!playerMergeInputs.disabled) void perform(requestPlayerMergePreview);
  });
  playerMergeReview.addEventListener("change", event => {
    if (playerMergeDraft && event.target.dataset.mergeConflict) {
      playerMergeDraft.ready = false;
      confirmPlayerMerge.hidden = true;
    }
  });
  previewResolutions.addEventListener("click", () => {
    if (!playerMergeDraft || previewResolutions.hidden) return;
    const choices = [...playerMergeReview.querySelectorAll("[data-merge-conflict]")];
    const unresolved = choices.find(select => !select.value);
    if (unresolved) {
      playerMergeStatus("Choose a resolution for every conflict before previewing again.", "error");
      unresolved.focus();
      return;
    }
    const resolutions = Object.fromEntries(choices.map(select => [select.dataset.mergeConflict, select.value]));
    void perform(() => requestPlayerMergePreview({ ...playerMergeDraft.resolutions, ...resolutions }));
  });
  confirmPlayerMerge.addEventListener("click", () => void perform(applyPlayerMerge));
  byId("add-event").addEventListener("click", () => openEvent(null));
  byId("manage-competitions-button").addEventListener("click", openCompetitionManagement);
  managementRetry.addEventListener("click", () => void loadCompetitionManagement(managedSource.value));
  managedSource.addEventListener("change", () => {
    managementInputsChanged();
    managedTarget.value = "";
    updateManagementFields(true);
  });
  managedAction.addEventListener("change", () => {
    managementInputsChanged();
    updateManagementFields();
  });
  managedTarget.addEventListener("change", managementInputsChanged);
  managedName.addEventListener("input", managementInputsChanged);
  managementForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!managementFields.disabled) void perform(submitCompetitionManagement);
  });
  byId("confirm-competition-merge").addEventListener("click", () => void perform(confirmCompetitionMerge));
  byId("edit-historical-bracket").addEventListener("click", () => void openHistoricalBracket());
  historicalCompetition.addEventListener("change", () => void loadHistoricalCompetition());
  historicalRetry.addEventListener("click", () => {
    if (historicalCompetition.disabled) void openHistoricalBracket();
    else void loadHistoricalCompetition();
  });
  for (const control of playoffFields) control.addEventListener("change", updateHistoricalGroup);
  historicalForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!historicalFields.disabled) void perform(saveHistoricalBracket);
  });
  eventFormat.addEventListener("change", updateEventFormat);
  for (const key of ["scorecard", "elo_eligible"]) field(eventForm, key).addEventListener("change", updateEventFormat);
  eventPlayerFilter.addEventListener("input", renderEventPlayers);

  matchForm.addEventListener("input", event => {
    if (previewSection.contains(event.target)) return;
    clearPreview();
    updateMatchFields();
  });
  matchForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!matchEdit) return;
    void perform(async () => {
      clearPreview();
      const typed = readMatch();
      const changes = {};
      for (const [key, value] of Object.entries(typed)) {
        if (value === matchEdit.original[key]) continue;
        changes[key] = statFields.includes(key) && value !== "" ? Number(value) : value;
      }
      if (changes.player1_id || changes.player2_id) changes.winner_side = Number(typed.winner_side);
      if (typed.match_type === "friendly" && typed.friendly_consent !== matchEdit.original.friendly_consent) {
        changes.rated = typed.friendly_consent;
      }
      if (!Object.keys(changes).length) throw new Error("Make a correction before previewing.");
      const payload = {
        match_id: matchEdit.match.match_id,
        reason: cleanText(field(matchForm, "reason").value),
        changes
      };
      await requestMatchPreview(payload);
    });
  });
  deleteResult.addEventListener("click", () => {
    if (!matchEdit || matchEdit.match.status === "void") return;
    clearPreview();
    const input = field(matchForm, "reason");
    const reason = cleanText(input.value);
    if (!reason) {
      say("Enter a reason for the deletion.", "error");
      input.focus();
      return;
    }
    const payload = { match_id: matchEdit.match.match_id, reason, changes: {}, remove: true };
    void perform(() => requestMatchPreview(payload));
  });
  byId("preview-conflict-resolution").addEventListener("click", () => {
    const knockout = !byId("knockout-resolution").hidden;
    const historical = !byId("historical-resolution").hidden;
    if (!preview || (!knockout && !historical)) return;
    if (knockout && !byId("confirm-conflicts").checked) {
      say("Confirm which played results will be voided before previewing the resolution.", "error", true);
      return;
    }
    if (historical && !byId("confirm-historical-brackets").checked) {
      say("Confirm which historical brackets will be unpublished before previewing the resolution.", "error", true);
      return;
    }
    const { revision, ...fields } = preview;
    if (knockout) fields.resolve_conflicts = true;
    if (historical) fields.resolve_historical_brackets = true;
    void perform(() => requestMatchPreview(fields));
  });
  byId("commit-correction").addEventListener("click", () => {
    if (!preview || byId("commit-correction").hidden) return;
    const payload = preview;
    void perform(async () => {
      try {
        await admin("admin_commit_match", payload);
      } catch (error) {
        if (error.code === "stale_preview") clearPreview();
        throw error;
      }
      resetEditors();
      await refresh();
      say(payload.remove ? "Result deleted." : "Correction saved.", "success", true);
    });
  });
  playerForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!playerEdit) return;
    void perform(async () => {
      await admin("admin_update_player", {
        player_id: playerEdit.id,
        name: cleanText(field(playerForm, "name").value),
        nationality: field(playerForm, "nationality").value,
        reason: cleanText(field(playerForm, "reason").value)
      });
      resetEditors();
      await refresh();
      say("Player details saved.", "success", true);
    });
  });
  archiveButton.addEventListener("click", () => {
    if (!playerEdit) return;
    const reasonField = field(playerForm, "reason");
    if (!reasonField.reportValidity()) return;
    void perform(async () => {
      const archive = !playerEdit.archived;
      await admin("admin_archive_player", {
        player_id: playerEdit.id,
        archived: archive,
        reason: cleanText(reasonField.value)
      });
      resetEditors();
      await refresh();
      say(archive ? "Player archived. Their match history is preserved." : "Player restored.", "success", true);
    });
  });
  eventForm.addEventListener("submit", event => {
    event.preventDefault();
    const format = eventFormat.value;
    const needsGroups = format === "groups_knockout";
    const knockout = needsGroups || format === "knockout";
    const locked = Boolean(eventEdit?.roster_locked);
    const scorecard = field(eventForm, "scorecard").checked;
    const includeApproved = scorecard && field(eventForm, "include_approved").checked;
    const groupCount = needsGroups ? Number(field(eventForm, "group_count").value) : 1;
    const qualifiers = needsGroups ? Number(field(eventForm, "qualify_per_group").value) : 0;
    const tiebreak = format === "knockout" ? [] : tiebreakControls.map(input => input.value).filter(Boolean);
    if (new Set(tiebreak).size !== tiebreak.length) {
      say("Choose a different rule for each tie-break.", "error", true);
      return;
    }
    let seedPairs;
    if (knockout && !locked) {
      try {
        const entrantCount = needsGroups ? groupCount * qualifiers : includeApproved ? null : eventParticipants.size;
        seedPairs = parseSeedPairs(field(eventForm, "seed_pairs").value, entrantCount);
      } catch (error) {
        say(error.message, "error", true);
        return;
      }
    }
    const structure = locked ? { participant_ids: eventEdit.participant_ids } : {
      format,
      participant_ids: [...eventParticipants],
      include_approved: includeApproved,
      group_count: groupCount,
      qualify_per_group: qualifiers,
      third_place: knockout && field(eventForm, "third_place").checked,
      elo_eligible: field(eventForm, "elo_eligible").checked,
      scorecard,
      meetings_per_pair: format === "knockout" ? 1 : Number(field(eventForm, "meetings_per_pair").value),
      ...(seedPairs && (seedPairs.length || eventEdit?.seed_pairs?.length) ? { seed_pairs: seedPairs } : {})
    };
    const details = format ? {
      ...structure,
      world_championship: field(eventForm, "world_championship").checked,
      win_points: format === "knockout" ? 1 : Number(field(eventForm, "win_points").value),
      loss_points: format === "knockout" ? 0 : Number(field(eventForm, "loss_points").value),
      tiebreak,
      match_rules: cleanText(field(eventForm, "match_rules").value).replace(/\s+/g, " ")
    } : {};
    void perform(async () => {
      await admin("admin_save_event", {
        event_id: eventEdit?.id || "",
        name: cleanText(field(eventForm, "name").value),
        date: field(eventForm, "date").value,
        location: cleanText(field(eventForm, "location").value),
        reason: cleanText(field(eventForm, "reason").value),
        ...details
      });
      resetEditors();
      await refresh();
      say("Tournament saved.", "success", true);
    });
  });

  for (let index = 0; index < tiebreakChoices.length; index++) {
    const label = appendText(byId("event-tiebreaks"), "label", "Tie-break " + (index + 1), "form-field");
    const control = document.createElement("select");
    replaceOptions(control, tiebreakChoices, "None");
    label.append(control);
    tiebreakControls.push(control);
  }
  api.populateNationalities(field(playerForm, "nationality"));
  if (!signInEnabled) {
    explainLoginSetup("This static branch preview has no admin backend. Open the local test preview or connect an approved staging Apps Script endpoint to use admin.");
    password.disabled = true;
    togglePassword.disabled = true;
  }
  loginButton.disabled = !signInEnabled;
})();
