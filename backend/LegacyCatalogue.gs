const SLAPS_LEGACY_CATALOGUE = 'slaps_directory';
const SLAPS_LEGACY_CATALOGUE_COLUMNS = ['kind', 'name', 'nationality', 'aliases'];

function slapsLegacyCatalogue_(workbook) {
  const sheet = workbook.getSheetByName(SLAPS_LEGACY_CATALOGUE);
  const entries = new Map();
  if (!sheet) return { sheet, entries };
  const [headers, ...rows] = sheet.getDataRange().getValues();
  if (JSON.stringify(headers.slice(0, 4)) !== JSON.stringify(SLAPS_LEGACY_CATALOGUE_COLUMNS)) {
    throw new Error('Unexpected Slaps directory columns.');
  }
  for (const [offset, cells] of rows.entries()) {
    const [kind, name, nationality, aliasesJson] = cells;
    if (!name && !kind) continue;
    const key = slapsLegacyCatalogueKey_(kind, name);
    const aliases = aliasesJson ? JSON.parse(aliasesJson) : [];
    if (!name || !['player', 'competition'].includes(kind) || entries.has(key) || !Array.isArray(aliases) ||
        !aliases.every(alias => typeof alias === 'string')) throw new Error('Invalid Slaps directory row.');
    entries.set(key, { index: offset + 1, row: { kind, name, nationality, aliases } });
  }
  return { sheet, entries };
}

function slapsLegacyCatalogueKey_(kind, name) {
  return kind + ':' + slapsLegacyEloKey(name);
}

function slapsLegacyNationality_(value) {
  const code = String(value || '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(code)) return code === 'UK' ? 'GB' : code;
  const symbols = Array.from(code, letter => letter.codePointAt(0));
  return symbols.length === 2 && symbols.every(symbol => symbol >= 0x1f1e6 && symbol <= 0x1f1ff)
    ? String.fromCharCode(...symbols.map(symbol => symbol - 0x1f1e6 + 65)) : '';
}

function slapsLegacyCompetitionName_(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return ['', '-', 'n/a', 'n.a.', 'na', 'none', 'not applicable', 'unknown'].includes(slapsLegacyEloKey(name)) ? '' : name;
}

function slapsLegacyAdminLists_(matchRows, ratingRows, catalogue) {
  const players = new Map();
  const competitions = new Map();
  function addPlayer(name, rating) {
    const key = slapsLegacyEloKey(name);
    if (!key || players.has(key)) return;
    const details = catalogue.entries.get(slapsLegacyCatalogueKey_('player', name))?.row;
    players.set(key, { player_name: String(name).trim(), aliases: details?.aliases || [],
      nationality: details?.nationality ?? slapsLegacyNationality_(rating?.flag),
      ...(rating ? { elo: rating.elo, games_played: rating.games_played } : {}) });
  }
  for (const row of ratingRows) addPlayer(row.player_name, row);
  for (const row of matchRows) {
    addPlayer(row.player1);
    addPlayer(row.player2);
    const name = slapsLegacyCompetitionName_(row.competition_name);
    if (!name) continue;
    const key = slapsLegacyEloKey(name);
    const existing = competitions.get(key);
    if (existing) existing.match_count++;
    else competitions.set(key, { name, match_count: 1 });
  }
  return { players: [...players.values()].sort((a, b) => a.player_name.localeCompare(b.player_name)),
    competitions: [...competitions.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

function slapsLegacyPublicPlayers(workbook) {
  const catalogue = slapsLegacyCatalogue_(workbook);
  const ratings = slapsLegacyAdminTable_(workbook, 'ratings', 'player_name');
  const localPlayers = [...catalogue.entries.values()].map(entry => entry.row).filter(row => row.kind === 'player')
    .map(row => ({ player1: row.name }));
  const { players } = slapsLegacyAdminLists_(localPlayers, ratings.rows, catalogue);
  return slapsLegacyAdminJson_(players.map(({ player_name, nationality, aliases }) => ({ player_name, nationality, aliases })));
}

function slapsLegacyPublicCompetitionAliases(workbook) {
  const catalogue = slapsLegacyCatalogue_(workbook);
  return slapsLegacyAdminJson_([...catalogue.entries.values()].map(entry => entry.row)
    .filter(row => row.kind === 'competition' && row.aliases.length).map(({ name, aliases }) => ({ name, aliases })));
}

// Keep old player and competition names usable in a form opened before a rename or merge.
function slapsLegacyResolveSubmissionAliases(workbook, data) {
  const catalogue = slapsLegacyCatalogue_(workbook);
  if (!catalogue.entries.size) return;
  const aliases = new Map();
  for (const { row } of catalogue.entries.values()) {
    for (const name of [row.name, ...row.aliases]) aliases.set(slapsLegacyCatalogueKey_(row.kind, name), row.name);
  }
  for (const field of ['player1', 'player2', 'winnername', 'refname', 'competitionname']) {
    const kind = field === 'competitionname' ? 'competition' : 'player';
    const name = aliases.get(slapsLegacyCatalogueKey_(kind, data[field]));
    if (name) data[field] = name;
  }
  if (slapsLegacyEloKey(data.player1) && slapsLegacyEloKey(data.player1) === slapsLegacyEloKey(data.player2)) {
    throw new Error('Choose two different players. One of the names may have been merged.');
  }
}

function slapsLegacyValidateName_(value, limit, message) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
    slapsLegacyAdminFail_(message, 'invalid_request');
  }
  return value.trim().replace(/ +/g, ' ');
}

function slapsLegacyAliases_(values, canonical) {
  const unique = new Map();
  const canonicalKey = slapsLegacyEloKey(canonical);
  for (const value of values) {
    const key = slapsLegacyEloKey(value);
    if (key && key !== canonicalKey && !unique.has(key)) unique.set(key, value);
  }
  return [...unique.values()];
}

function slapsLegacyCatalogueChanges_(catalogue, kind, source, target, nationality) {
  const beforeKey = slapsLegacyCatalogueKey_(kind, source);
  const afterKey = slapsLegacyCatalogueKey_(kind, target);
  const before = catalogue.entries.get(beforeKey)?.row;
  const after = catalogue.entries.get(afterKey)?.row;
  for (const [key, { row }] of catalogue.entries) {
    if (row.kind !== kind || key === beforeKey || key === afterKey) continue;
    if (row.aliases.some(alias => slapsLegacyCatalogueKey_(kind, alias) === afterKey)) {
      slapsLegacyAdminFail_('That name is already an alias of ' + row.name + '.', 'invalid_request');
    }
  }
  return [{ key: afterKey, row: { kind, name: target, nationality: nationality || '',
    aliases: slapsLegacyAliases_([...(after?.aliases || []), ...(before?.aliases || []), source], target) } },
    ...(beforeKey !== afterKey && before ? [{ key: beforeKey, row: null }] : [])];
}

function slapsLegacyAdminManagePlan_(change, matches, ratings, catalogue) {
  const operation = change?.kind;
  const competing = ['competition_merge', 'competition_rename'].includes(operation);
  const merging = operation === 'competition_merge' || operation === 'player_merge';
  if (!competing && !['player_edit', 'player_merge'].includes(operation)) {
    slapsLegacyAdminFail_('Choose a player or competition change.', 'invalid_request');
  }
  const lists = slapsLegacyAdminLists_(matches, ratings, catalogue);
  const items = competing ? lists.competitions : lists.players;
  const field = competing ? 'name' : 'player_name';
  const source = items.find(item => slapsLegacyEloKey(item[field]) === slapsLegacyEloKey(change.source || change.player_name));
  if (!source) slapsLegacyAdminFail_(competing ? 'The competition could not be found.' : 'The player could not be found.', 'not_found');
  const requestedName = slapsLegacyValidateName_(change.target ?? change.new_name, competing ? 120 : 80,
    competing ? 'Enter a valid competition name.' : 'Enter a valid player name.');
  const targetItem = items.find(item => slapsLegacyEloKey(item[field]) === slapsLegacyEloKey(requestedName));
  if (merging && (!targetItem || targetItem === source)) {
    slapsLegacyAdminFail_('Choose two different existing ' + (competing ? 'competitions.' : 'players.'), 'invalid_request');
  }
  if (!merging && targetItem && targetItem !== source) {
    slapsLegacyAdminFail_('That name is already in use. Use the merge option to combine these records.', 'invalid_request');
  }
  const from = source[field];
  const to = merging ? targetItem[field] : requestedName;
  if (competing) {
    if (!slapsLegacyCompetitionName_(to) || from === to) slapsLegacyAdminFail_('Enter a different competition name.', 'invalid_request');
    const affected = matches.filter(row => slapsLegacyEloKey(row.competition_name) === slapsLegacyEloKey(from) && row.competition_name !== to);
    const matchUpdates = affected.map(row => ({ match_id: row.match_id, changes: { competition_name: to } }));
    return { operation, canCommit: true, matchUpdates, removedMatchIds: [], ratingUpdates: [],
      affectedMatches: affected.map(slapsLegacyMatchForPreview_),
      catalogueChanges: slapsLegacyCatalogueChanges_(catalogue, 'competition', from, to, ''), ratingsChanged: 0,
      message: 'The selected results will appear under ' + to + '. Saved Elo and stage tags stay with each match.' };
  }

  const nationality = merging ? targetItem.nationality || source.nationality : String(change.nationality || '').trim().toUpperCase();
  if (nationality && !/^[A-Z]{2}$/.test(nationality)) slapsLegacyAdminFail_('Select a valid nationality.', 'invalid_request');
  if (!merging && from === to && nationality === source.nationality) slapsLegacyAdminFail_('Change the name or nationality first.', 'invalid_request');
  const catalogueChanges = slapsLegacyCatalogueChanges_(catalogue, 'player', from, to, nationality);
  const plan = from === to ? { can_commit: true, ratings: [], matchUpdates: [], removedMatchIds: [] } :
    slapsPlanLegacyPlayerChange({ mode: merging ? 'merge' : 'rename', matches, ratings,
      players: lists.players, source: from, target: to, resolutions: change.resolutions });
  const affectedMatches = (plan.affected_matches || []).map(slapsLegacyMatchForPreview_);
  if (!plan.can_commit) return { operation, canCommit: false, conflicts: plan.conflicts, blocked: plan.blocked,
    affectedMatches, matchCount: affectedMatches.length, message: plan.blocked || 'Resolve these match conflicts and preview the merge again.' };
  const ratingUpdates = plan.ratings.map(row => ({ ...row, after: row.after && { ...row.after } }));
  const targetKey = slapsLegacyEloKey(to);
  const destination = ratingUpdates.find(row => row.after && slapsLegacyEloKey(row.after.player_name || row.player_name) === targetKey);
  if (destination) destination.after.flag = nationality;
  else if (ratings.some(row => slapsLegacyEloKey(row.player_name) === targetKey)) {
    ratingUpdates.push({ player_name: to, after: { flag: nationality } });
  }
  const ratingChanges = plan.changesElo ? plan.ratings.filter(row => !row.before || !row.after ||
    ('elo' in row.after && (row.before.elo !== row.after.elo || row.before.games_played !== row.after.games_played)))
    .map(({ player_name, before, after }) => ({ player_name, before,
      after: after && { elo: after.elo, games_played: after.games_played } })) : [];
  return { operation, canCommit: true, matchUpdates: plan.matchUpdates, removedMatchIds: plan.removedMatchIds,
    ratingUpdates, catalogueChanges, ratingChanges, ratingsChanged: ratingChanges.length, affectedMatches,
    message: merging ? 'The results will be combined under ' + to + '. Review the affected match and Elo totals before saving.' :
      'The player details will be updated. The player’s saved Elo stays the same.' };
}

function slapsLegacyMatchForPreview_({ match_id, date, player1, player2, winner, competition_name }) {
  return { match_id, date, player1, player2, winner, competition_name };
}
