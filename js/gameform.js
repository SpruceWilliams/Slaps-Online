(() => {
  const legacy = window.API?.LEGACY === true;
  const receiptKey = "slaps.match-receipt.v1";
  const form = document.getElementById("match-form");
  const receipt = document.getElementById("receipt-message");

  function readSession(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key));
    } catch {
      return null;
    }
  }

  function writeSession(key, value) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function describeResult(result) {
    if (result.status === "pending") {
      return "Your result is awaiting referee verification. Elo updates after approval.";
    }
    return "Your match was recorded.";
  }

  function confirmedMatchId(value) {
    const id = String(value ?? "");
    return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? id : "";
  }

  if (receipt) {
    const result = readSession(receiptKey);
    const reference = new URLSearchParams(window.location.search).get("matchId");
    if (!confirmedMatchId(result?.id) || (reference && reference !== result.id)) {
      if (confirmedMatchId(reference)) {
        document.getElementById("receipt-history").href = "matchtable.html?" + new URLSearchParams({ match: reference });
        receipt.textContent = "Find the recorded result in match history.";
      } else {
        receipt.textContent = "There is no confirmed receipt in this tab. Check match history or return to your draft.";
      }
      return;
    }
    receipt.textContent = describeResult(result);
    document.getElementById("receipt-history").href = "matchtable.html?" + new URLSearchParams({ match: result.id, fresh: "1" });
    const id = document.getElementById("receipt-id");
    id.querySelector("span").textContent = result.id;
    id.hidden = false;
    if (result.competitionId) {
      const link = document.createElement("a");
      link.className = "button button-secondary";
      link.href = competitionUrl(result.competitionId);
      link.textContent = "Return to competition";
      receipt.parentElement.querySelector(".form-actions").append(link);
    }
    return;
  }
  if (!form) return;

  const api = window.Slaps;
  const isLogger = form.hasAttribute("data-logger");
  const matchStatus = document.getElementById("match-status");
  const directoryStatus = document.getElementById("directory-status");
  const retryDirectory = document.getElementById("retry-directory");
  const submit = document.getElementById("submit-match");
  const newDraft = document.getElementById("new-draft");
  const competitionField = document.getElementById("competition-field");
  const competitionInput = form.elements.competition_name;
  const competitionFeedback = document.getElementById("competition-feedback");
  const competitionLink = document.getElementById("competition-fixtures-link");
  const retryCompetitions = document.getElementById("retry-competitions");
  const ratedFields = document.getElementById("rated-fields");
  const refereeField = document.getElementById("referee-field");
  const stageField = document.getElementById("stage-field");
  const winner = form.elements.winner_side;
  const params = new URLSearchParams(window.location.search);
  const fixtureId = params.get("fixture");
  const fixtureEventId = params.get("competition");
  const fixtureMode = params.has("fixture");
  if (legacy && !isLogger) document.getElementById("match-intro").textContent = "Record a friendly or a rated result.";
  const draftKey = (isLogger ? "slaps.logger.v1:" + window.API?.BASE : "slaps.match-draft.v1" + (legacy ? ":legacy" : "")) +
    (fixtureMode ? ":" + fixtureEventId + ":" + fixtureId : "");
  function readDraft() {
    try { return isLogger ? JSON.parse(localStorage.getItem(draftKey)) : readSession(draftKey); }
    catch { return null; }
  }
  function writeDraft(value) {
    if (!isLogger) return writeSession(draftKey, value);
    try {
      if (value === null) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, JSON.stringify(value));
      return true;
    } catch { return false; }
  }
  const savedDraft = readDraft() || {};
  let logger;
  let confirmed = savedDraft.confirmed || null;
  const pickers = [];
  let knownPlayers = [];
  let competitions = [];
  let competitionsLoading = true;
  let competitionsFailed = false;
  let confirmedNewCompetition = savedDraft.confirmedNewCompetition || "";
  const previousFixture = isLogger && savedDraft.fixture?.match?.id === fixtureId ? savedDraft.fixture : null;
  let fixture = previousFixture?.match || null;
  let fixtureEvent = previousFixture?.event || null;
  let directoryLoading = true;
  let directoryFailed = false;
  let attempt = savedDraft.attempt || null;
  let submitting = false;
  let completed = Boolean(confirmed);
  let recording = {};

  function supports(feature) {
    return !legacy || (recording.atomic_results === true && recording[feature] === true);
  }

  function retryable(payload) {
    return !legacy || payload?.slaps_result_api === 1;
  }

  async function readRecordingSupport() {
    if (!legacy) return;
    try {
      recording = await api.get("match_recording") || {};
    } catch {
      recording = {};
    }
  }

  async function loadRecordingSupport() {
    await readRecordingSupport();
    if (!attempt && !completed && !submitting) {
      updateMatchType();
      pickers.forEach(picker => picker.updateMode());
      if (isLogger && !supports("match_logger")) showStatus("Match logging is temporarily unavailable. Your draft is kept.");
    }
    updateButton();
  }

  function makeId() {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  }

  const submissionId = savedDraft.id || makeId();

  function localDate() {
    const now = new Date();
    return [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0")
    ].join("-");
  }

  function searchKey(value) {
    return value.normalize("NFKD").replace(/\p{Mark}/gu, "").toLocaleLowerCase().trim();
  }

  function competitionUrl(id) {
    return "competition.html?" + new URLSearchParams({ comp: id });
  }

  function competitionKey(value) {
    return value.trim().normalize("NFC").toLowerCase().replace(/[\p{P}\p{S}]/gu, "").replace(/\s+/g, " ").trim();
  }

  function sameName(first, second) {
    const canonical = value => value.normalize("NFKC").toLocaleLowerCase().trim().replace(/\s+/g, " ");
    return canonical(first) === canonical(second);
  }

  function storeDraft() {
    const fields = Object.fromEntries(Array.from(form.elements)
      .filter(control => control.name)
      .map(control => [control.name, control.value]));
    const fixtureDraft = isLogger && fixture && fixtureEvent ? { match: fixture, event: {
      id: fixtureEvent.id, name: fixtureEvent.name, date: fixtureEvent.date, as_of: fixtureEvent.as_of,
      format_rules: fixtureEvent.format_rules, elo_eligible: fixtureEvent.elo_eligible
    } } : null;
    return writeDraft({ id: submissionId, fields, attempt, confirmed, logger: logger?.state || savedDraft.logger,
      confirmedNewCompetition, players: pickers.map(picker => picker.snapshot()), fixture: fixtureDraft });
  }

  function showStatus(message, kind = "info", focus = false) {
    matchStatus.textContent = message;
    matchStatus.dataset.kind = kind;
    matchStatus.hidden = !message;
    if (focus && message) matchStatus.focus();
  }

  function updateButton() {
    submit.disabled = submitting || completed || (fixtureMode && !fixture && !attempt) ||
      (isLogger && !attempt && !supports("match_logger"));
    submit.textContent = submitting ? "Saving result…" : attempt && retryable(attempt) ? "Retry same result" : "Submit result";
  }

  function lockDraft(locked) {
    for (const control of form.querySelectorAll("input, select, button:not(#submit-match)")) {
      control.disabled = locked;
    }
    if (!locked) {
      updateMatchType();
      pickers.forEach(picker => picker.updateMode());
    }
  }

  function stopUnconfirmedLegacySave() {
    completed = true;
    newDraft.disabled = false;
    newDraft.hidden = false;
    document.getElementById("verify-legacy-save").hidden = false;
    showStatus("The save could not be confirmed. Check match history before starting another draft.", "error", true);
  }

  function playerLabels() {
    const names = pickers.map((picker, index) => picker.displayName() || "Player " + (index + 1));
    return names.length === 2 && sameName(names[0], names[1]) ? names.map((name, index) => `${name} · Player ${index + 1}`) : names;
  }

  function changes() {
    for (const [index, name] of playerLabels().entries()) {
      winner.options[index + 1].textContent = name;
      for (const label of form.querySelectorAll('[data-player-label="' + (index + 1) + '"]')) {
        label.textContent = name;
      }
    }
    logger?.update();
    if (isLogger || !completed) storeDraft();
  }

  function createSuggestions(search, options, getItems, choose, noMatches) {
    let matches = [];
    let active = -1;
    let blurTimer;

    function close() {
      clearTimeout(blurTimer);
      options.hidden = true;
      search.setAttribute("aria-expanded", "false");
      search.removeAttribute("aria-activedescendant");
      active = -1;
    }

    function select(item) {
      choose(item);
      search.focus();
      close();
    }

    function render() {
      const found = getItems();
      if (found === null || search.disabled || search.readOnly) {
        close();
        return;
      }
      matches = found;
      options.replaceChildren();
      close();
      for (const [index, entry] of matches.entries()) {
        const item = document.createElement("li");
        item.id = options.id + "-" + index;
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", "false");
        item.textContent = entry.label || entry.name;
        item.addEventListener("mousedown", event => event.preventDefault());
        item.addEventListener("click", () => select(entry));
        options.append(item);
      }
      if (!matches.length) {
        const item = document.createElement("li");
        item.setAttribute("role", "presentation");
        item.textContent = noMatches;
        options.append(item);
      }
      options.hidden = false;
      search.setAttribute("aria-expanded", "true");
    }

    search.addEventListener("focus", render);
    // Keep the adjacent controls in place until the tap or click has landed.
    search.addEventListener("blur", () => { blurTimer = setTimeout(close, 160); });
    search.addEventListener("keydown", event => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (options.hidden) render();
        if (options.hidden || !matches.length) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        active = active === -1 ? (step === 1 ? 0 : matches.length - 1) :
          (active + step + matches.length) % matches.length;
        Array.from(options.children).forEach((item, index) => item.setAttribute("aria-selected", String(index === active)));
        const item = options.children[active];
        search.setAttribute("aria-activedescendant", item.id);
        item.scrollIntoView({ block: "nearest" });
      } else if (event.key === "Enter" && !options.hidden && active >= 0) {
        event.preventDefault();
        select(matches[active]);
      } else if (event.key === "Escape" && !options.hidden) {
        event.preventDefault();
        close();
      }
    });
    return { render, close };
  }

  function createPicker(root, original = {}) {
    const search = root.querySelector(".player-search");
    const options = root.querySelector(".picker-results");
    const toggle = root.querySelector(".add-player");
    const fields = root.querySelector(".new-player-fields");
    const name = root.querySelector(".new-player-name");
    const nationality = root.querySelector(".new-player-nationality");
    const label = root.querySelector('label[for="' + search.id + '"]');
    const nationalityLabel = root.querySelector('label[for="' + nationality.id + '"]');
    api.populateNationalities(nationality);
    let selected = original.selected || null;
    let adding = Boolean(original.adding);
    let fixed = false;
    search.value = original.query || selected?.name || "";
    name.value = original.name || "";
    nationality.value = original.nationality || "";

    function clearError() {
      search.setCustomValidity("");
      name.setCustomValidity("");
    }

    function updateMode() {
      label.hidden = adding;
      search.hidden = adding;
      search.disabled = adding;
      search.readOnly = fixed;
      toggle.hidden = fixed;
      fields.hidden = !adding;
      name.required = adding;
      name.disabled = !adding;
      nationality.hidden = nationalityLabel.hidden = !supports("nationality");
      nationality.disabled = !adding || nationality.hidden;
      const query = searchKey(search.value);
      const matchesName = query && knownPlayers.some(player => [player.name, ...(player.aliases || [])]
        .some(value => searchKey(value) === query));
      toggle.textContent = adding ? "Choose an existing player" : matchesName ? "Not you? Add a new player" : "Add a new player";
      toggle.setAttribute("aria-expanded", String(adding));
      suggestions.close();
    }

    function choose(player) {
      selected = player;
      search.value = player.label || player.name;
      clearError();
      changes();
    }

    const suggestions = createSuggestions(search, options, () => {
      if (adding || selected || directoryLoading || directoryFailed || attempt) return null;
      const query = searchKey(search.value);
      return knownPlayers.filter(player => [player.name, player.player_code || "", player.nickname || "", ...(player.aliases || [])]
        .some(name => searchKey(name).includes(query))).slice(0, 8);
    }, choose, "No matching players");

    search.addEventListener("input", () => {
      selected = null;
      clearError();
      updateMode();
      suggestions.render();
      changes();
    });
    toggle.addEventListener("click", () => {
      adding = !adding;
      clearError();
      if (adding) name.value = selected?.name || search.value;
      updateMode();
      (adding ? name : search).focus();
      changes();
    });
    name.addEventListener("input", () => {
      clearError();
      changes();
    });
    nationality.addEventListener("change", changes);

    updateMode();
    return {
      updateMode,
      refresh() {
        if (selected && !fixed && !attempt) {
          const current = knownPlayers.find(player => player.id === selected.id || player.ledger_name === selected.id);
          if (current) {
            selected = current;
            search.value = current.label;
          }
        }
        updateMode();
        if (document.activeElement === search && !selected) suggestions.render();
      },
      lockPlayer(player) {
        fixed = true;
        adding = false;
        choose(player);
        updateMode();
      },
      displayName: () => adding ? name.value.trim() : selected?.label || selected?.name,
      snapshot: () => ({ selected, adding, query: search.value, name: name.value, nationality: nationality.value }),
      submitted() {
        if (adding) {
          if (!name.value.trim()) {
            name.setCustomValidity("Enter the new player's name.");
            name.reportValidity();
            return null;
          }
          const entered = name.value.trim();
          if (!supports("player_identities") && knownPlayers.some(player =>
            [player.name, ...(player.aliases || [])].some(existing => sameName(existing, entered)))) {
            name.setCustomValidity("This name already belongs to a player. Choose the existing player.");
            name.reportValidity();
            return null;
          }
          return { newPlayer: { name: entered, ...(supports("nationality") ? { nationality: nationality.value } : {}) } };
        }
        if (!selected) {
          search.setCustomValidity("Choose a player from the list or add a new player.");
          search.reportValidity();
          return null;
        }
        return { playerId: selected.id, playerName: selected.ledger_name || selected.name };
      }
    };
  }

  function updateMatchType() {
    const controls = form.elements;
    if (isLogger && !fixtureMode) {
      const hasReferee = Boolean(controls.referee.value.trim());
      if (!hasReferee) controls.match_type.value = "friendly";
      else if (controls.match_type.value === "friendly") controls.match_type.value = "headtohead";
      controls.match_type.querySelector('option[value="friendly"]').hidden = hasReferee;
      document.getElementById("logger-type-field").hidden = !hasReferee;
    }
    const type = controls.match_type.value;
    const manualTournament = supports("stage") && !fixtureMode && type === "tournament";
    const hasRating = fixtureMode ? !fixtureEvent || (fixtureEvent.elo_eligible ?? fixtureEvent.format_rules?.elo_eligible) !== false : type !== "friendly";
    controls.match_type.disabled = fixtureMode;
    stageField.hidden = !manualTournament;
    controls.stage.disabled = !manualTournament;
    controls.stage.required = manualTournament;
    if (fixtureMode) {
      controls.match_type.querySelector('option[value="tournament"]').textContent =
        hasRating ? "Tournament (rated)" : "Tournament (unrated)";
    }
    const needsReferee = hasRating || (fixtureMode && fixtureEvent?.format_rules?.referee_required === true);
    ratedFields.hidden = !isLogger && fixtureMode && !needsReferee;
    refereeField.hidden = !isLogger && !needsReferee;
    controls.referee.disabled = !isLogger && !needsReferee;
    controls.referee.required = isLogger && !fixtureMode ? false : needsReferee;
    const optionalReferee = document.getElementById("referee-optional");
    if (optionalReferee) optionalReferee.hidden = controls.referee.required;
    competitionField.hidden = fixtureMode;
    competitionInput.disabled = fixtureMode;
    competitionInput.required = !fixtureMode && (type !== "friendly" || !supports("blank_friendly_competition"));
    document.getElementById("competition-optional").hidden = competitionInput.required;
  }

  async function loadDirectory() {
    retryDirectory.hidden = true;
    directoryStatus.textContent = "Loading players…";
    directoryLoading = true;
    directoryFailed = false;
    try {
      const data = await api.get("player_directory");
      if (!Array.isArray(data)) throw new Error("Invalid player directory.");
      knownPlayers = data.filter(player => player.id && typeof player.name === "string" && !player.archived)
        .map(player => ({ ...player, label: [player.name, player.nickname, api.countryName(player.nationality), player.player_code]
          .filter(Boolean).join(" · ") }))
        .sort((first, second) => first.name.localeCompare(second.name));
      directoryStatus.textContent = "";
    } catch {
      directoryFailed = true;
      directoryStatus.textContent = "Player lookup is unavailable.";
      retryDirectory.hidden = false;
    } finally {
      directoryLoading = false;
      pickers.forEach(picker => picker.refresh());
      changes();
    }
  }

  function nearbyName(first, second) {
    const distance = first.length >= 9 ? 2 : 1;
    if (first.length < 5 || Math.abs(first.length - second.length) > distance) return false;
    let row = Array.from({ length: second.length + 1 }, (_, index) => index);
    for (let index = 0; index < first.length; index++) {
      const next = [index + 1];
      for (let position = 0; position < second.length; position++) {
        next.push(Math.min(next[position] + 1, row[position + 1] + 1,
          row[position] + Number(first[index] !== second[position])));
      }
      row = next;
      if (Math.min(...row) > distance) return false;
    }
    return row.at(-1) <= distance;
  }

  function competitionMatches(value) {
    const exactKey = competitionKey(value);
    if (!exactKey) return { exact: null, close: [], items: competitions.slice(0, 8) };
    const query = searchKey(exactKey);
    const direct = competitions.filter(event => sameName(event.name, value));
    const aliases = competitions.filter(event => event.aliases.some(alias => sameName(alias, value)));
    const exact = direct.length === 1 ? direct[0] : !direct.length && aliases.length === 1 ? aliases[0] : null;
    const matches = [];
    const close = [];
    for (const event of competitions) {
      if (event.searches.some(key => key.includes(query))) matches.push(event);
      else if (event.searches.some(key => nearbyName(query, key))) close.push(event);
    }
    const items = [...matches, ...close].slice(0, 8);
    if (exact && !items.includes(exact)) items.unshift(exact);
    return { exact, close: [...matches, ...close], items };
  }

  function selectedCompetition() {
    const id = form.elements.event_id.value;
    if (!id) return null;
    return competitions.find(event => String(event.id) === id) ||
      competitions.find(event => event.aliasIds.includes(id)) || null;
  }

  function updateCompetitionFeedback() {
    const selected = selectedCompetition();
    competitionLink.hidden = !selected?.managed;
    if (selected?.managed) {
      competitionLink.href = competitionUrl(selected.id);
      competitionLink.textContent = selected.accepts_results ? "Choose a fixture on the competition page" : "View the competition";
      competitionFeedback.textContent = selected.accepts_results ? "Anyone can record a scheduled result on the competition page." :
        "This competition is complete.";
    } else if (selected) {
      competitionFeedback.textContent = "Linked to the existing competition.";
    } else if (competitionsFailed) {
      competitionFeedback.textContent = "Competition lookup is unavailable.";
    } else {
      competitionFeedback.textContent = "";
    }
  }

  function chooseCompetition(event) {
    competitionInput.value = event.name;
    form.elements.event_id.value = event.id || "";
    confirmedNewCompetition = event.id ? "" : competitionKey(event.name);
    competitionInput.setCustomValidity("");
    updateCompetitionFeedback();
    storeDraft();
  }

  const competitionSuggestions = createSuggestions(competitionInput,
    document.getElementById("competition-suggestions"), () => {
      if (fixtureMode || competitionsLoading || competitionsFailed || attempt || selectedCompetition()) return null;
      const name = competitionInput.value.trim();
      const { exact, items } = competitionMatches(name);
      if (name && !exact) items.push({ name, label: 'Create “' + name + '”' });
      return items;
    }, chooseCompetition, "No existing competitions");

  async function loadCompetitions() {
    competitionsLoading = true;
    competitionsFailed = false;
    retryCompetitions.hidden = true;
    try {
      const data = await api.get("competition_options");
      if (!Array.isArray(data)) throw new Error("Invalid competition directory.");
      competitions = data.filter(event => event.id && typeof event.name === "string")
        .map(event => {
          const key = competitionKey(event.name);
          const aliases = Array.isArray(event.aliases) ? event.aliases.filter(alias => typeof alias === "string") : [];
          const aliasKeys = aliases.map(competitionKey).filter(Boolean);
          const aliasIds = Array.isArray(event.alias_ids) ? event.alias_ids.map(String) : [];
          const searches = [...new Set([key, ...aliasKeys].map(searchKey).filter(Boolean))];
          return { ...event, aliases, aliasIds, searches };
        });
      if (form.elements.event_id.value && !attempt) {
        const selected = selectedCompetition();
        if (!selected) form.elements.event_id.value = "";
        else if (form.elements.event_id.value !== String(selected.id) || competitionInput.value !== selected.name) {
          chooseCompetition(selected);
        }
      } else if (!competitionInput.value && !attempt && !fixtureMode && fixtureEventId) {
        const linked = competitions.find(event => String(event.id) === fixtureEventId || event.aliasIds.includes(fixtureEventId));
        if (linked) chooseCompetition(linked);
      }
    } catch {
      competitionsFailed = true;
      retryCompetitions.hidden = false;
    } finally {
      competitionsLoading = false;
      updateCompetitionFeedback();
      if (document.activeElement === competitionInput) competitionSuggestions.render();
    }
  }

  function showFixture(event, selected) {
    document.getElementById("fixture-context").hidden = false;
    const title = document.getElementById("fixture-title");
    const state = document.getElementById("fixture-status");
    const back = document.getElementById("back-to-competition");
    fixtureEvent = event;
    title.textContent = event.name;
    if (event.id) back.href = competitionUrl(event.id);
    const stage = selected.stage || { group: "league", knockout: "knockout", third_place: "third_place" }[selected.phase];
    const stageLabel = api.stageLabel(stage);
    const fixtureStage = document.getElementById("fixture-stage");
    if (stageLabel) {
      fixtureStage.querySelector("strong").textContent = stageLabel;
      fixtureStage.hidden = false;
    }
    if (selected.status !== "ready" || !selected.player1_id || !selected.player2_id) {
      fixture = null;
      state.textContent = attempt ? "Retry this draft to check its receipt." :
        "This fixture is closed for result entry. Check its status on the competition page.";
      return;
    }
    fixture = selected;
    state.textContent = [selected.label, selected.player1 + " vs " + selected.player2].filter(Boolean).join(" · ");
    const controls = form.elements;
    controls.match_type.value = "tournament";
    controls.event_id.value = event.id;
    if (isLogger) {
      controls.date.min = event.date || "";
      controls.date.max = event.as_of || "";
    }
    competitionInput.value = event.name;
    for (const [index, picker] of pickers.entries()) {
      const side = "player" + (index + 1);
      picker.lockPlayer({ id: selected[side + "_profile_id"] || selected[side + "_id"],
        ledger_name: selected[side], name: selected[side + "_display_name"] || selected[side],
        label: [selected[side + "_display_name"] || selected[side], selected[side + "_code"]].filter(Boolean).join(" · ") });
    }
    updateMatchType();
    if (attempt) lockDraft(true);
    form.hidden = false;
    storeDraft();
  }

  async function loadFixture() {
    document.getElementById("fixture-context").hidden = false;
    const title = document.getElementById("fixture-title");
    const state = document.getElementById("fixture-status");
    const back = document.getElementById("back-to-competition");
    if (fixtureEventId) back.href = competitionUrl(fixtureEventId);
    try {
      if (!fixtureEventId || !fixtureId) throw new Error("That fixture link is incomplete.");
      if (legacy) {
        await readRecordingSupport();
        if (!supports("fixture_scoring")) throw new Error("Fixture scoring is unavailable on the results service. Return to the competition page for its current status.");
      }
      const event = await api.get("competition", { competition: fixtureEventId });
      const selected = event?.fixtures?.find(item => String(item.id) === fixtureId);
      if (!selected) throw new Error("That fixture is unavailable. Choose a match from the competition page.");
      if (!legacy && event.format_rules?.scorecard) {
        title.textContent = event.name;
        state.textContent = event.format_rules.elo_eligible
          ? "Record this result on the public scorecard. Enter the referee’s name and Elo updates as soon as the result is saved."
          : "Record this result on the public competition scorecard.";
        back.textContent = "Open competition scorecard";
        return;
      }
      showFixture(event, selected);
    } catch (error) {
      title.textContent = fixtureEvent?.name || "Competition fixture";
      state.textContent = fixture ? "The scorecard could not refresh. You can continue scoring and reconnect before saving." : error.message;
    } finally {
      updateButton();
    }
  }

  function competitionPayload() {
    const name = competitionInput.value.trim();
    if (fixtureMode) return fixture ? { event_id: fixtureEvent.id, fixture_id: fixture.id,
      ...(legacy ? { competition_name: fixtureEvent.name } : {}) } : null;
    if (!name) {
      if (!competitionInput.required) return { event_id: "", competition_name: "" };
      showStatus("Enter a competition name for this result.", "error", true);
      competitionInput.focus();
      return null;
    }
    if (competitionsLoading) {
      showStatus("Wait for the competition lookup to finish.", "error", true);
      return null;
    }
    const suggestions = competitionMatches(name);
    const linked = selectedCompetition();
    const selected = linked || suggestions.exact;
    if (selected?.managed) {
      chooseCompetition(selected);
      showStatus(selected.accepts_results ? "Record a result against a scheduled match for this competition." :
        "This competition is complete.", "error", true);
      competitionLink.focus();
      return null;
    }
    if (selected) {
      if (!linked) chooseCompetition(selected);
      return { event_id: selected.id, competition_name: "" };
    }
    if (suggestions.close.length && confirmedNewCompetition !== competitionKey(name)) {
      showStatus("Similar competition names exist. Choose one from the list, or choose Create to add a new competition.", "error", true);
      competitionInput.focus();
      competitionSuggestions.render();
      return null;
    }
    return { event_id: "", competition_name: name };
  }

  function selectedSetup() {
    if (isLogger && fixtureMode && !fixture) return null;
    const player1 = pickers[0].submitted();
    if (!player1) return null;
    const player2 = pickers[1].submitted();
    if (!player2) return null;
    const first = player1.playerName || player1.newPlayer?.name;
    const second = player2.playerName || player2.newPlayer?.name;
    if (player1.playerId && player2.playerId ? player1.playerId === player2.playerId :
      !supports("player_identities") && sameName(first, second)) {
      showStatus("Choose two different players.", "error", true);
      return null;
    }
    const competition = competitionPayload();
    if (!competition) return null;
    return { players: [player1, player2], competition };
  }

  function newPayload() {
    const setup = selectedSetup();
    if (!setup) return null;
    const fields = form.elements;
    const matchType = fields.match_type.value;
    const payload = {
      submission_id: submissionId,
      date: fields.date.value,
      match_type: matchType,
      winner_side: Number(fields.winner_side.value),
      referee: fields.referee.disabled ? "" : fields.referee.value.trim(),
      ...setup.competition
    };
    if (legacy && supports("atomic_results")) payload.slaps_result_api = 1;
    if (legacy && supports("player_identities")) payload.slaps_player_ids = 1;
    if (isLogger) {
      payload.slaps_match_logger = true;
      if (logger.state.mode === "live") payload.duration_seconds = logger.elapsed();
    }
    if (supports("stage") && !fixtureMode && matchType === "tournament") payload.stage = fields.stage.value;
    for (const [index, player] of setup.players.entries()) {
      const side = index + 1;
      if (player.playerId) {
        const durable = /^p-[a-f0-9-]{36}$/.test(player.playerId);
        if (payload.slaps_player_ids && !durable && !fixtureMode) {
          showStatus("Choose the players again to use their current profiles.", "error", true);
          return null;
        }
        if (!payload.slaps_player_ids || durable) payload["player" + side + "_id"] = legacy && !payload.slaps_player_ids ?
          player.playerName : player.playerId;
      } else payload["new_player" + side] = player.newPlayer;
      if (legacy && fixtureMode) payload["player" + side + "_name"] = fixture["player" + side];
      for (const metric of ["games", "slaps", "yellow", "red"]) {
        const key = "player" + side + "_" + metric;
        payload[key] = Number(fields[key].value || 0);
      }
    }
    return payload;
  }

  for (const [key, value] of Object.entries(savedDraft.fields || {})) {
    if (form.elements.namedItem(key)) form.elements.namedItem(key).value = value;
  }
  if (!form.elements.date.value || (isLogger && savedDraft.logger?.step === "landing")) form.elements.date.value = localDate();
  for (const [index, element] of Array.from(form.querySelectorAll(".player-picker")).entries()) {
    pickers.push(createPicker(element, savedDraft.players?.[index]));
  }
  form.addEventListener("input", storeDraft);
  form.addEventListener("change", () => {
    if (!attempt) updateMatchType();
    storeDraft();
  });
  retryDirectory.addEventListener("click", loadDirectory);
  retryCompetitions.addEventListener("click", loadCompetitions);
  competitionInput.addEventListener("input", () => {
    form.elements.event_id.value = "";
    confirmedNewCompetition = "";
    updateCompetitionFeedback();
    competitionSuggestions.render();
  });
  newDraft.addEventListener("click", () => {
    writeDraft(null);
    window.location.reload();
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submitting || completed) return;
    if (isLogger && !attempt && (!supports("match_logger") || !logger.validateReview())) return;
    const retrying = Boolean(attempt);
    const payload = attempt || newPayload();
    if (!payload) return;

    attempt = payload;
    const saved = storeDraft();
    submitting = true;
    lockDraft(true);
    if (isLogger) logger.lock(true);
    updateButton();
    showStatus("Saving your result…");

    try {
      if (legacy && retrying) {
        await readRecordingSupport();
        if (!supports("atomic_results") || (payload.slaps_player_ids && !supports("player_identities")) ||
          (payload.fixture_id && !supports("fixture_scoring"))) {
          showStatus("Safe retry is unavailable right now. Keep this draft and retry when the results service reconnects.", "error", true);
          return;
        }
      }
      const result = await api.post("submit_match", payload);
      const matchId = confirmedMatchId(result?.match_id ?? result?.matchId);
      if (result?.success !== true || !matchId) {
        throw new Error("The server did not return a match ID.");
      }
      const resultReceipt = { id: matchId, status: result.status, competitionId: payload.fixture_id ? payload.event_id : "" };
      completed = true;
      if (isLogger) {
        confirmed = resultReceipt;
        attempt = null;
        storeDraft();
        showLoggerReceipt();
        return;
      }
      writeDraft(null);
      if (writeSession(receiptKey, resultReceipt)) {
        window.location.assign("submitted.html?" + new URLSearchParams({ v: "match-recording-1", matchId }));
      } else {
        showStatus(describeResult(resultReceipt) + " Match ID " + resultReceipt.id + ".", "success", true);
      }
    } catch (error) {
      if (error.code === "submission_conflict") {
        completed = true;
        newDraft.disabled = false;
        newDraft.hidden = false;
        if (isLogger) document.getElementById("logger-submit-actions").append(newDraft);
        document.getElementById("verify-legacy-save").hidden = false;
        showStatus("This draft already belongs to a different result. Check match history before starting again.", "error", true);
      } else if (error.code === "legacy_invalid_form" ||
        (error.details?.success === false && !["unavailable", "server_error", "save_unconfirmed"].includes(error.code))) {
        attempt = null;
        lockDraft(false);
        if (isLogger) logger.lock(false);
        showStatus(error.message, "error", true);
      } else if (!retryable(payload)) {
        stopUnconfirmedLegacySave();
      } else {
        const instruction = saved ? "Retry this same result" : "Keep this tab open and retry this same result";
        showStatus("The save could not be confirmed. " + instruction + " to check for an existing receipt.", "error", true);
      }
      storeDraft();
    } finally {
      submitting = false;
      updateButton();
    }
  });

  function showLoggerReceipt() {
    logger.receipt(confirmed, describeResult(confirmed));
    updateButton();
  }

  if (isLogger) {
    logger = window.createSlapsMatchLogger(form, savedDraft.logger, {
      change: storeDraft, status: showStatus,
      setup: () => {
        updateMatchType();
        if (!selectedSetup()) return false;
        return Array.from(form.querySelectorAll('[data-logger-step="setup"] :is(input, select)')).every(field => field.reportValidity());
      },
      playerLabel: side => playerLabels()[side - 1]
    });
    form.elements.referee.addEventListener("input", updateMatchType);
    if (confirmed) {
      showLoggerReceipt();
      return;
    }
  }
  updateMatchType();
  changes();
  if (attempt) {
    lockDraft(true);
    if (isLogger) logger.lock(true);
    if (!retryable(attempt)) stopUnconfirmedLegacySave();
    else showStatus("This draft may already be saved. Retry it to check for an existing receipt.");
  }
  updateButton();
  if (fixtureMode) {
    form.hidden = !attempt && !fixture;
    if (fixture) showFixture(fixtureEvent, fixture);
    void loadFixture();
  } else {
    void loadRecordingSupport();
    void loadDirectory();
    void loadCompetitions();
  }
  if (isLogger) window.addEventListener("online", () => {
    if (completed) return;
    if (fixtureMode) void loadFixture();
    else {
      void loadRecordingSupport();
      if (directoryFailed) void loadDirectory();
      if (competitionsFailed) void loadCompetitions();
    }
  });
})();
