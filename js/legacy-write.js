(() => {
  const validTypes = new Set(["friendly", "headtohead", "tournament"]);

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
    if (payload.fixture_id || payload.stage || payload.new_player1?.nationality || payload.new_player2?.nationality) {
      throw invalidForm("Use the public match form to record a result without a fixture, stage or nationality.");
    }
    const names = [1, 2].map(side => {
      const id = payload[`player${side}_id`];
      return plainText(id ? resolvePlayer(id) : payload[`new_player${side}`]?.name, 80);
    });
    const nameKey = value => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
    if (names.some(name => !name) || nameKey(names[0]) === nameKey(names[1])) {
      throw invalidForm("Choose two different players.");
    }
    if (![1, 2].includes(payload.winner_side)) throw invalidForm("Choose the match winner.");
    if (!validTypes.has(payload.match_type)) throw invalidForm("Choose the match type.");
    const date = plainText(payload.date, 10);
    const instant = Date.parse(date + "T00:00:00Z");
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== date) {
      throw invalidForm("Choose the date the match was played.");
    }
    const competition = plainText(payload.event_id ? resolveCompetition(payload.event_id) : payload.competition_name, 120);
    if (!competition) throw invalidForm("Enter a competition name for this result.");
    const referee = payload.match_type === "friendly" ? "NA" : plainText(payload.referee, 80);
    if (!referee) throw invalidForm("Enter the referee’s name for this result.");
    const requestId = plainText(payload.submission_id, 100);
    if (!requestId) throw invalidForm("The draft ID is unavailable. Start another draft.");

    const form = new FormData();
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
    } catch {
      throw unconfirmed();
    }
    const id = result?.matchId;
    if (result?.success !== true || !["number", "string"].includes(typeof id) ||
        !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id))) throw unconfirmed();
    return { success: true, matchId: Number(id) };
  }

  window.submitSlapsLegacyMatch = submitSlapsLegacyMatch;
})();
