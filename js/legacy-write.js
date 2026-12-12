(() => {
  const validTypes = new Set(["friendly", "headtohead", "tournament"]);
  const validStages = new Set(["league", "knockout", "quarter_final", "semi_final", "final", "third_place"]);

  function invalidForm(message) {
    return Object.assign(new Error(message), { code: "legacy_invalid_form" });
  }

  function unconfirmed() {
    return Object.assign(new Error("The match save could not be confirmed."), { code: "legacy_save_unconfirmed" });
  }

  function plainText(value, maxLength) {
    if (typeof value !== "string") return "";
    const text = value.trim();
    return text.length <= maxLength && !/[\x00-\x1f\x7f]/.test(text) ? text : "";
  }

  async function submitSlapsLegacyMatch(endpoint, payload, { request, resolvePlayer, resolveCompetition }) {
    const atomic = payload.slaps_result_api === 1;
    const identities = atomic && payload.slaps_player_ids === 1;
    if (!atomic && (payload.fixture_id || payload.stage || payload.new_player1?.nationality || payload.new_player2?.nationality)) {
      throw invalidForm("Use the public match form to record a result without a fixture, stage or nationality.");
    }
    const fixture = plainText(String(payload.fixture_id ?? ""), 160);
    const fixtureEvent = fixture ? plainText(String(payload.event_id ?? ""), 160) : "";
    if (payload.fixture_id && (!fixture || !fixtureEvent || payload.match_type !== "tournament")) {
      throw invalidForm("Choose a tournament fixture from the competition page.");
    }
    const names = [1, 2].map(side => {
      const id = payload[`player${side}_id`];
      const recorded = fixture && payload[`player${side}_name`];
      if (identities && id) return plainText(recorded, 100);
      return plainText(recorded || (id ? resolvePlayer(id) : payload[`new_player${side}`]?.name), fixture ? 100 : 80);
    });
    const nameKey = value => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
    const playerIds = [payload.player1_id, payload.player2_id];
    if (names.some((name, i) => !name && !(identities && playerIds[i])) ||
        (!identities && nameKey(names[0]) === nameKey(names[1])) || (playerIds[0] && playerIds[0] === playerIds[1])) {
      throw invalidForm("Choose two different players.");
    }
    if (![1, 2].includes(payload.winner_side)) throw invalidForm("Choose the match winner.");
    if (!validTypes.has(payload.match_type)) throw invalidForm("Choose the match type.");
    const date = plainText(payload.date, 10);
    const instant = Date.parse(date + "T00:00:00Z");
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== date) {
      throw invalidForm("Choose the date the match was played.");
    }
    const competitionName = fixture ? payload.competition_name ?? "" :
      payload.event_id ? resolveCompetition(payload.event_id) : payload.competition_name ?? "";
    const competition = plainText(competitionName, 120);
    const blankFriendly = atomic && payload.match_type === "friendly" && !payload.event_id &&
      typeof competitionName === "string" && !competitionName.trim();
    if (!fixture && !competition && !blankFriendly) {
      throw invalidForm("Enter a valid competition name for this result.");
    }
    const referee = payload.match_type === "friendly" ? "NA" : plainText(payload.referee, 80);
    if (!fixture && !referee) throw invalidForm("Enter the referee’s name for this result.");
    const requestId = plainText(payload.submission_id, 100);
    if (!requestId) throw invalidForm("The draft ID is unavailable. Start another draft.");

    const form = new FormData();
    if (atomic) {
      form.append("slaps_result_api", "1");
      if (identities) {
        form.append("slaps_player_ids", "1");
        form.append("winner_side", String(payload.winner_side));
        if (payload.slaps_match_logger) form.append("slaps_match_logger", "1");
        if (payload.event_id && !fixture) form.append("competition_id", String(payload.event_id));
        if (payload.duration_seconds != null) {
          if (!Number.isSafeInteger(payload.duration_seconds) || payload.duration_seconds < 0) throw invalidForm("Enter a valid match duration.");
          form.append("duration_seconds", String(payload.duration_seconds));
        }
        for (const side of [1, 2]) {
          if (payload[`player${side}_id`]) form.append(`player${side}_id`, payload[`player${side}_id`]);
          if (payload[`new_player${side}`]) form.append(`player${side}_new`, "1");
        }
      }
      if (fixture) {
        form.append("event_id", fixtureEvent);
        form.append("fixture_id", fixture);
      }
      if (payload.stage) {
        if (payload.match_type !== "tournament" || !validStages.has(payload.stage)) throw invalidForm("Choose the tournament stage.");
        form.append("stage", payload.stage);
      }
      for (const side of [1, 2]) {
        const nationality = payload[`new_player${side}`]?.nationality;
        if (!nationality) continue;
        if (!/^[A-Z]{2}$/.test(nationality) || payload[`player${side}_id`]) throw invalidForm("Choose a valid nationality for the new player.");
        form.append(`player${side}nationality`, nationality);
      }
    }
    form.append("date", date);
    form.append("player1", names[0]);
    form.append("player2", names[1]);
    form.append("winnername", names[payload.winner_side - 1]);
    for (const metric of ["games", "slaps", "yellow", "red"]) {
      for (const side of [1, 2]) {
        const score = payload[`player${side}_${metric}`];
        if (!Number.isSafeInteger(score) || score < 0 || score > 10000) {
          throw invalidForm("Enter whole numbers from 0 to 10000 for scores and cards.");
        }
        form.append(`player${side}${metric}`, String(score));
      }
    }
    form.append("refname", referee);
    form.append("matchtype", payload.match_type);
    form.append("competitionname", competition);
    form.append("request_id", requestId);

    let result;
    try {
      result = await request(endpoint, { method: "POST", body: form });
    } catch (error) {
      if (atomic && error.details?.success === false) throw error;
      throw unconfirmed();
    }
    const id = result?.matchId ?? result?.match_id;
    if (result?.success !== true || !["number", "string"].includes(typeof id) ||
        !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id)) ||
        (atomic && typeof result.replayed !== "boolean")) throw unconfirmed();
    const pending = ["pending", "awaiting_verification", "awaiting_referee_verification"].includes(result.status);
    return { success: true, matchId: Number(id), status: pending ? "pending" : result.status,
      ...(atomic ? { elo_applied: result.elo_applied, replayed: result.replayed } : {}) };
  }

  window.submitSlapsLegacyMatch = submitSlapsLegacyMatch;
})();
