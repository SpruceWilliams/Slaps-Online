(() => {
  const byId = id => document.getElementById(id);
  const login = byId("admin-login");
  const password = byId("admin-password");
  const togglePassword = byId("toggle-password");
  const signIn = byId("admin-sign-in");
  const retryStatus = byId("retry-admin-status");
  const dashboard = byId("admin-dashboard");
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
  let ready = false;
  let busy = false;
  let token = "";
  let matches = [];
  let page = 0;
  let selected = null;
  let preview = null;
  let openedFrom = null;
  let refreshRequired = false;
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
        match.competition_name, types[matchType(match.match_type)], stageLabel(match.stage)].join(" "));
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
      meta.textContent = ["#" + match.match_id, day(match), match.competition_name, match.winner && "Winner: " + match.winner]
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
    const players = [...new Set(matches.flatMap(match => [clean(match.player1), clean(match.player2)]).filter(Boolean))];
    players.sort((a, b) => a.localeCompare(b));
    byId("result-players").replaceChildren(...players.map(name => new Option(name, name)));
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
    token = "";
    matches = [];
    page = 0;
    refreshRequired = false;
    search.value = "";
    closeEditor();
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
    const originalStage = clean(match.stage);
    stage.replaceChildren(new Option("Stage not recorded", ""), ...stageChoices.map(([value, label]) => new Option(label, value)));
    if (originalStage && !stageLabel(originalStage)) stage.add(new Option(originalStage, originalStage));
    stage.value = originalStage;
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
    const ratings = Number(result.ratingsChanged);
    const effect = result.ratingsChanged == null || !Number.isSafeInteger(ratings) || ratings < 0 ? "" :
      ratings ? ` ${ratings} player ${ratings === 1 ? "rating" : "ratings"} will change.` : " No player ratings will change.";
    byId("preview-summary").textContent = (remove ? `Delete result #${match.match_id}, ${match.player1} vs ${match.player2}.` :
      `Save changes to result #${match.match_id}.`) + effect;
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
    const message = byId("preview-message");
    message.textContent = clean(result.message);
    message.hidden = !message.textContent;
    confirmApply.textContent = remove ? "Delete result" : "Save changes";
    matchPreview.hidden = false;
    say("");
    previewTitle.focus();
  }

  async function applyPreview() {
    if (!preview) return;
    const change = preview;
    say("Saving result…");
    try {
      await protectedRequest("admin_apply", change);
    } catch (error) {
      clearPreview();
      if (error.uncertain && token) {
        closeEditor();
        refreshRequired = true;
        throw new Error("The service could not confirm the change. Refresh results and check the match before trying again.");
      }
      throw error;
    }
    closeEditor();
    refreshRequired = true;
    try {
      await refreshResults();
    } catch (error) {
      if (!token) throw error;
      throw new Error("The change was saved. Refresh results to see the updated list.");
    }
    say(change.remove ? "Result deleted." : "Result updated.", "success", true);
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
    await refreshResults();
    say("Results refreshed.", "success");
  }));
  search.addEventListener("input", () => { page = 0; renderResults(); });
  previous.addEventListener("click", () => { page--; renderResults(); if (previous.disabled) next.focus(); });
  next.addEventListener("click", () => { page++; renderResults(); if (next.disabled) previous.focus(); });
  editor.addEventListener("input", () => { clearPreview(); updatePlayerNames(); });
  editor.addEventListener("submit", event => { event.preventDefault(); void perform(() => previewChange(false)); });
  byId("preview-removal").addEventListener("click", () => void perform(() => previewChange(true)));
  byId("cancel-edit").addEventListener("click", () => closeEditor(true));
  byId("cancel-preview").addEventListener("click", () => { clearPreview(); byId("preview-edit").focus(); });
  confirmApply.addEventListener("click", () => void perform(applyPreview));
  void perform(checkConnection);
})();
