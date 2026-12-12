(() => {
  const shell = document.getElementById("managed-tournament-admin");
  if (!shell) return;
  let generation = 0;

  function add(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function option(select, value, label) {
    add(select, "option", label).value = value;
  }

  function button(parent, text, action) {
    const control = add(parent, "button", text, "button button-secondary");
    control.type = "button";
    control.addEventListener("click", action);
    return control;
  }

  function field(parent, name, label, value, config = {}) {
    const wrapper = add(parent, "label", label, "form-field");
    const input = add(wrapper, config.options ? "select" : config.multiline ? "textarea" : "input");
    input.name = name;
    if (config.options) for (const [value, label] of config.options) option(input, value, label);
    if (config.multiline) input.rows = config.multiline;
    if (input.tagName === "INPUT") input.type = config.type || "text";
    if (input.type === "checkbox") input.checked = value === true;
    else input.value = value ?? "";
    if (config.required) input.required = true;
    return input;
  }

  function renderEditor(parent, event, run) {
    const form = add(parent, "form", undefined, "form-grid");
    field(form, "name", "Tournament name", event?.name, { required: true });
    field(form, "date", "Start date", event?.date, { type: "date", required: true });
    field(form, "location", "Location", event?.location);
    field(form, "format", "Format", event?.format || "round_robin", { options: [
      ["round_robin", "League"], ["groups_knockout", "League then knockout"], ["knockout", "Knockout only"]
    ] });
    field(form, "roster", "Approved roster (one player name per line, in seed order)",
      event?.view.participants.map(player => player.name).join("\n"), { multiline: 4 });
    field(form, "match_rules", "Scoring instructions", event?.match_rules, { multiline: 4 });
    field(form, "registration_open", "Accept applications", event?.registration_open ?? true, { type: "checkbox" });
    field(form, "elo_eligible", "Results count toward Elo", event?.elo_eligible ?? true, { type: "checkbox" });
    field(form, "referee_required", "Require a referee for unrated results", event?.referee_required && !event.elo_eligible, { type: "checkbox" });
    field(form, "third_place", "Hold a third-place playoff", event?.third_place ?? true, { type: "checkbox" });
    field(form, "world_championship", "Official World Championship", event?.world_championship, { type: "checkbox" });
    if (event) field(form, "cancelled", "Cancel the tournament", event.cancelled, { type: "checkbox" });

    const advanced = add(form, "details", undefined, "block");
    add(advanced, "summary", "League and bracket settings");
    const grid = add(advanced, "div", undefined, "form-grid block");
    for (const [key, label, fallback] of [
      ["group_count", "Groups", 1], ["qualify_per_group", "Qualifiers per group", 4],
      ["meetings_per_pair", "Matches per pair (1 to 3)", 1], ["win_points", "Points for a win", 1], ["loss_points", "Points for a loss", 0]
    ]) field(grid, key, label, event?.[key] ?? fallback, { type: "number" }).min = key === "group_count" || key === "meetings_per_pair" ? 1 : 0;
    field(grid, "tiebreak", "Tie-break order (comma separated)", (event?.tiebreak || ["differential"]).join(", "));
    add(grid, "p", "Choose any of differential (net rounds + net slaps), rounds, slaps and head_to_head.", "muted");
    field(grid, "seed_pairs", "Opening seed pairings (for example, 1-3, 2-4)", event?.seed_pairs.map(pair => pair.join("-")).join(", "));

    const reason = field(form, "reason", "Reason for the change", "", { required: true });
    reason.maxLength = 240;
    const save = add(form, "button", event ? "Save tournament" : "Schedule tournament", "button");
    save.type = "submit";
    function change(action, payload) {
      if (reason.reportValidity()) run(action, { ...payload, event_id: event?.id || "", revision: event?.revision, reason: reason.value });
    }
    form.addEventListener("submit", submission => {
      submission.preventDefault();
      const value = name => form.elements[name]?.value;
      const checked = name => form.elements[name]?.checked === true;
      const list = separator => name => (value(name) || "").split(separator).map(item => item.trim()).filter(Boolean);
      change("tournament_save", {
        name: value("name"), date: value("date"), location: value("location"), format: value("format"),
        match_rules: value("match_rules"), roster: list(/\r?\n/)("roster"), registration_open: checked("registration_open"),
        elo_eligible: checked("elo_eligible"), referee_required: checked("referee_required"),
        third_place: checked("third_place"), world_championship: checked("world_championship"),
        cancelled: checked("cancelled"), group_count: Number(value("group_count")), qualify_per_group: Number(value("qualify_per_group")),
        meetings_per_pair: Number(value("meetings_per_pair")), win_points: Number(value("win_points")), loss_points: Number(value("loss_points")),
        tiebreak: list(",")("tiebreak"), seed_pairs: list(",")("seed_pairs").map(pair => pair.split(/[-–]/).map(Number))
      });
    });
    if (!event) return;

    const controls = add(parent, "div", undefined, "competition-sections block");
    const publicPage = add(controls, "a", "Open public tournament");
    publicPage.href = "competition.html?" + new URLSearchParams({ comp: event.id });
    if (event.view.issues?.length) {
      const issues = add(controls, "ul", undefined, "competition-issues");
      for (const issue of event.view.issues) add(issues, "li", issue);
    }
    if (event.applications.length) {
      const section = add(controls, "section");
      add(section, "h3", "Applications");
      const list = add(section, "ul");
      for (const application of event.applications) {
        const row = add(list, "li", application.name + " · " + application.status);
        if (application.status !== "pending") continue;
        const actions = add(row, "div", undefined, "form-actions");
        for (const [status, label] of [["approved", "Approve"], ["denied", "Deny"]]) {
          button(actions, label, () => change("tournament_review", { application_id: application.id, status }));
        }
      }
    }
    if (event.view.participants.length) {
      const roster = add(controls, "section");
      add(roster, "h3", "Withdrawals");
      const select = field(roster, "withdrawal-player", "Player", "", { options: [["", "Choose an entrant"],
        ...event.view.participants.map(player => [player.id, player.name])] });
      const actions = add(roster, "div", undefined, "form-actions");
      button(actions, "Withdraw", () => select.value && change("tournament_withdraw", { player_id: select.value, withdrawn: true }));
      button(actions, "Restore entrant", () => select.value && change("tournament_withdraw", { player_id: select.value, withdrawn: false }));
    }
    const fixtures = event.view.fixtures.filter(fixture => !fixture.result && fixture.player1 && fixture.player2);
    if (fixtures.length) {
      const section = add(controls, "section");
      add(section, "h3", "Fixture cancellations");
      const select = field(section, "fixture", "Fixture", "", { options: [["", "Choose a fixture"], ...fixtures.map(fixture =>
        [fixture.id, `${fixture.label}: ${fixture.player1} vs ${fixture.player2}${fixture.status === "cancelled" ? " (cancelled)" : ""}`])] });
      const actions = add(section, "div", undefined, "form-actions");
      for (const [cancelled, label] of [[true, "Cancel fixture"], [false, "Restore fixture"]]) {
        button(actions, label, () => select.value && change("tournament_fixture", { fixture_id: select.value, cancelled }));
      }
    }
    for (const group of event.view.groups) {
      for (const tie of group.seeding_ties) {
        const section = add(controls, "section");
        add(section, "h3", `Resolve seeding tie in ${group.name}`);
        const names = tie.player_ids.map(id => [id, group.standings.find(player => player.id === id).name]);
        const order = names.map(([id], index) => field(section, `tie-${index}`, `Position ${tie.rank + index}`, id, { options: names }));
        button(section, "Save tiebreak order", () => change("tournament_tie", { group: group.name, player_ids: order.map(input => input.value) }));
      }
    }
  }

  function mount(request) {
    const current = ++generation;
    if (window.API?.MANAGED_TOURNAMENTS !== true) return;
    shell.replaceChildren();
    shell.hidden = false;
    add(shell, "h2", "Scheduled tournaments");
    const status = add(shell, "p", undefined, "muted");
    status.setAttribute("role", "status");
    const select = field(shell, "managed-tournament", "Tournament", "", { options: [["", "New tournament"]] });
    const editor = add(shell, "div", undefined, "block");
    let busy = false;
    async function load(id, saved) {
      status.textContent = "Loading tournaments…";
      const data = await request("admin_tournament_state", { event_id: id });
      if (current !== generation) return;
      select.replaceChildren();
      option(select, "", "New tournament");
      for (const event of data.events) option(select, event.id, `${event.name} · ${event.date}`);
      select.value = data.tournament?.id || "";
      editor.replaceChildren();
      renderEditor(editor, data.tournament, run);
      status.textContent = saved ? "Tournament updated." : "";
    }
    async function run(action, data) {
      if (busy) return;
      busy = true;
      select.disabled = true;
      editor.inert = true;
      try {
        if (action === "tournament_state") await load(data.event_id, false);
        else {
          status.textContent = "Saving the tournament…";
          const response = await request("admin_" + action, data);
          if (current === generation) await load(response.event_id, true);
        }
      } catch (error) {
        if (current === generation) status.textContent = error.message || "The tournament could not be updated.";
      } finally {
        busy = false;
        select.disabled = false;
        editor.inert = false;
      }
    }
    select.addEventListener("change", () => run("tournament_state", { event_id: select.value }));
    run("tournament_state", { event_id: "" });
  }

  window.SlapsTournamentAdmin = { mount, unmount() {
    generation++;
    shell.hidden = true;
    shell.replaceChildren();
  } };
})();
