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
    const saved = aliasesJson ? JSON.parse(aliasesJson) : [];
    const aliases = Array.isArray(saved) ? saved : saved?.aliases;
    const settings = Array.isArray(saved) ? {} : kind === 'player' ? slapsLegacyPlayerSettings_(saved) :
      slapsLegacyCompetitionSettings_(saved);
    if (!name || !['player', 'competition'].includes(kind) || entries.has(key) || !Array.isArray(aliases) ||
        !aliases.every(alias => typeof alias === 'string') || (!Array.isArray(saved) &&
          (kind === 'competition' ? !settings.format : typeof saved.archived !== 'boolean' && !settings.player_id))) {
      throw new Error('Invalid Slaps directory row.');
    }
    entries.set(key, { index: offset + 1, row: { kind, name, nationality, aliases, ...settings } });
  }
  return { sheet, entries };
}

function slapsLegacyCatalogueKey_(kind, name) {
  return kind + ':' + slapsLegacyEloKey(name);
}

function slapsLegacyCompetitionSettings_(row) {
  if (!['league', 'league_knockout'].includes(row?.format) || typeof row.world_championship !== 'boolean' ||
      (row.format === 'league' && row.world_championship)) return {};
  return { format: row.format, world_championship: row.world_championship };
}

function slapsLegacyPlayerSettings_(row) {
  return { ...(row?.archived === true ? { archived: true } : {}), ...slapsLegacyIdentitySettings_(row) };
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
  const linkedNames = new Set([...catalogue.entries.values()].flatMap(({ row }) =>
    row.kind === 'player' ? row.aliases.map(slapsLegacyEloKey) : []));
  function addPlayer(name, rating) {
    const key = slapsLegacyEloKey(name);
    if (!key || linkedNames.has(key) || players.has(key)) return;
    const details = catalogue.entries.get(slapsLegacyCatalogueKey_('player', name))?.row;
    players.set(key, { player_name: String(name).trim(), aliases: details?.aliases || [],
      nationality: details?.nationality ?? slapsLegacyNationality_(rating?.flag),
      ...slapsLegacyPlayerSettings_(details),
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
    else {
      const stored = catalogue.entries.get(slapsLegacyCatalogueKey_('competition', name))?.row;
      competitions.set(key, { name, match_count: 1, ...slapsLegacyCompetitionSettings_(stored) });
    }
  }
  for (const { row } of catalogue.entries.values()) if (row.kind === 'player') addPlayer(row.name);
  return { players: [...players.values()].sort((a, b) => a.player_name.localeCompare(b.player_name)),
    competitions: [...competitions.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

function slapsLegacyPublicPlayers(workbook) {
  const catalogue = slapsLegacyCatalogue_(workbook);
  const ratings = slapsLegacyAdminTable_(workbook, 'ratings', 'player_name');
  const localPlayers = [...catalogue.entries.values()].map(entry => entry.row).filter(row => row.kind === 'player')
    .map(row => ({ player1: row.name }));
  const { players } = slapsLegacyAdminLists_(localPlayers, ratings.rows, catalogue);
  return slapsLegacyAdminJson_(players);
}

function slapsLegacyPublicCompetitionAliases(workbook) {
  const catalogue = slapsLegacyCatalogue_(workbook);
  return slapsLegacyAdminJson_([...catalogue.entries.values()].map(entry => entry.row)
    .filter(row => row.kind === 'competition' && (row.aliases.length || row.format))
    .map(row => ({ name: row.name, aliases: row.aliases, ...slapsLegacyCompetitionSettings_(row) })));
}

// Keep old player and competition names usable in a form opened before a rename or merge.
function slapsLegacyResolveSubmissionAliases(workbook, data, catalogue = slapsLegacyCatalogue_(workbook), allowFixture = false) {
  const aliases = new Map();
  for (const { row } of catalogue.entries.values()) {
    for (const name of [row.name, ...row.aliases]) aliases.set(slapsLegacyCatalogueKey_(row.kind, name), row.name);
  }
  for (const field of ['player1', 'player2', 'winnername', 'refname', 'competitionname']) {
    if (data.identity_api && ['player1', 'player2', 'winnername'].includes(field)) continue;
    const kind = field === 'competitionname' ? 'competition' : 'player';
    const name = aliases.get(slapsLegacyCatalogueKey_(kind, data[field]));
    if (name) data[field] = name;
  }
  if (!data.identity_api && slapsLegacyEloKey(data.player1) && slapsLegacyEloKey(data.player1) === slapsLegacyEloKey(data.player2)) {
    slapsLegacyAdminFail_('Choose two different players. One of the names may have been merged.', 'invalid_request');
  }
  for (const field of ['player1', 'player2']) {
    if (data.identity_api) continue;
    if (catalogue.entries.get(slapsLegacyCatalogueKey_('player', data[field]))?.row.archived) {
      slapsLegacyAdminFail_(data[field] + ' is archived. Choose another player or contact an admin.', 'archived_player');
    }
  }
  if ((!allowFixture || !data.fixture_id) && typeof slapsManagedTournamentEnabled_ === 'function' &&
      slapsManagedTournamentEnabled_(workbook) && slapsManagedFind_(slapsManagedRead_(workbook), data.competitionname)) {
    slapsLegacyAdminFail_('Record this result from the tournament scorecard.', 'fixture_required');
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

function slapsLegacyCatalogueChanges_(catalogue, kind, sources, target, nationality, profile) {
  const beforeKeys = new Set(sources.map(name => slapsLegacyCatalogueKey_(kind, name)));
  const afterKey = slapsLegacyCatalogueKey_(kind, target);
  const after = catalogue.entries.get(afterKey)?.row;
  for (const [key, { row }] of catalogue.entries) {
    if (row.kind !== kind || beforeKeys.has(key) || key === afterKey) continue;
    if (row.aliases.some(alias => slapsLegacyCatalogueKey_(kind, alias) === afterKey)) {
      slapsLegacyAdminFail_('That name is already an alias of ' + row.name + '.', 'invalid_request');
    }
  }
  const oldAliases = [...beforeKeys].flatMap(key => catalogue.entries.get(key)?.row.aliases || []);
  const inherited = kind === 'competition' ? [after, ...[...beforeKeys].map(key => catalogue.entries.get(key)?.row)]
    .filter(row => row?.format) : [];
  const settings = kind === 'player' ? slapsLegacyPlayerSettings_(profile) : slapsLegacyCompetitionSettings_(after?.format ? after :
    inherited.find(row => row.world_championship) || inherited.find(row => row.format === 'league_knockout') || inherited[0]);
  return [{ key: afterKey, row: { kind, name: target, nationality: nationality || '',
    aliases: slapsLegacyAliases_([...(after?.aliases || []), ...oldAliases, ...sources], target), ...settings } },
    ...[...beforeKeys].filter(key => key !== afterKey && catalogue.entries.has(key)).map(key => ({ key, row: null }))];
}

function slapsLegacyAdminManagePlan_(change, matches, ratings, catalogue) {
  const operation = change?.kind;
  const competing = ['competition_merge', 'competition_rename', 'competition_edit'].includes(operation);
  const merging = operation === 'competition_merge' || operation === 'player_merge';
  if (!competing && !['player_edit', 'player_merge', 'player_archive'].includes(operation)) {
    slapsLegacyAdminFail_('Choose a player or competition change.', 'invalid_request');
  }
  const lists = slapsLegacyAdminLists_(matches, ratings, catalogue);
  const items = competing ? lists.competitions : lists.players;
  const field = competing ? 'name' : 'player_name';
  const names = new Map(items.map(item => [slapsLegacyEloKey(item[field]), item]));
  const rawSources = operation === 'competition_merge' && change.sources !== undefined ? change.sources : [change.source || change.player_name];
  if (!Array.isArray(rawSources) || !rawSources.length || rawSources.length > items.length || !rawSources.every(name => typeof name === 'string')) {
    slapsLegacyAdminFail_(competing ? 'Select the competitions to combine.' : 'Select a player.', 'invalid_request');
  }
  const sourceKeys = new Set(rawSources.map(slapsLegacyEloKey));
  if (sourceKeys.size !== rawSources.length) slapsLegacyAdminFail_('Select each competition once.', 'invalid_request');
  const sources = [...sourceKeys].map(key => names.get(key));
  if (sources.some(item => !item)) slapsLegacyAdminFail_(competing ? 'A selected competition could not be found.' : 'The player could not be found.', 'not_found');
  const source = sources[0];
  if (operation === 'player_archive') {
    if (typeof change.archived !== 'boolean' || change.archived === Boolean(source.archived)) {
      slapsLegacyAdminFail_('Choose a different archive status for this player.', 'invalid_request');
    }
    const { player_name: name, nationality, aliases } = source;
    const key = slapsLegacyCatalogueKey_('player', name);
    return { operation, canCommit: true, matchUpdates: [], removedMatchIds: [], ratingUpdates: [],
      matchCount: 0, ratingsChanged: 0, catalogueChanges: [{ key, row: { kind: 'player', name, nationality, aliases,
        ...slapsLegacyPlayerSettings_({ ...source, archived: change.archived }) } }],
      message: change.archived ? 'The player’s ratings and match history will be kept. New results can be recorded after restoration.' :
        'The player can be selected for new results again.' };
  }
  if (operation === 'competition_edit') {
    const key = slapsLegacyCatalogueKey_('competition', source.name);
    const previous = catalogue.entries.get(key)?.row;
    const edit = slapsPlanLegacyCompetitionEdit_(change, matches, source, previous);
    return { operation, canCommit: true, matchUpdates: edit.matchUpdates, removedMatchIds: [], ratingUpdates: [],
      affectedMatches: edit.affectedMatches.map(slapsLegacyMatchForPreview_), ratingsChanged: 0, message: edit.message,
      catalogueChanges: [{ key, row: { kind: 'competition', name: source.name, nationality: '', aliases: previous?.aliases || [],
        ...edit.details } }] };
  }
  const requestedName = slapsLegacyValidateName_(change.target ?? change.new_name, competing ? 120 : 80,
    competing ? 'Enter a valid competition name.' : 'Enter a valid player name.');
  const targetItem = names.get(slapsLegacyEloKey(requestedName));
  if (merging && (!targetItem || sources.includes(targetItem))) {
    slapsLegacyAdminFail_(competing ? 'Choose a competition to keep that is outside the merge selection.' :
      'Choose two different existing players.', 'invalid_request');
  }
  if (!merging && targetItem && targetItem !== source) {
    slapsLegacyAdminFail_('That name is already in use. Use the merge option to combine these records.', 'invalid_request');
  }
  const from = source[field];
  const to = merging ? targetItem[field] : requestedName;
  if (competing) {
    if (!slapsLegacyCompetitionName_(to) || from === to) slapsLegacyAdminFail_('Enter a different competition name.', 'invalid_request');
    const affected = matches.filter(row => sourceKeys.has(slapsLegacyEloKey(row.competition_name)) && row.competition_name !== to);
    const matchUpdates = affected.map(row => ({ match_id: row.match_id, changes: { competition_name: to,
      ...(row.competition_id ? { competition_id: to } : {}) } }));
    return { operation, canCommit: true, matchUpdates, removedMatchIds: [], ratingUpdates: [],
      affectedMatches: affected.map(slapsLegacyMatchForPreview_),
      catalogueChanges: slapsLegacyCatalogueChanges_(catalogue, 'competition', sources.map(item => item.name), to, ''), ratingsChanged: 0,
      message: 'The selected results will appear under ' + to + '. Saved Elo and stage tags stay with each match.' };
  }

  const nationality = merging ? targetItem.nationality || source.nationality : String(change.nationality || '').trim().toUpperCase();
  if (nationality && !/^[A-Z]{2}$/.test(nationality)) slapsLegacyAdminFail_('Select a valid nationality.', 'invalid_request');
  if (!merging && from === to && nationality === source.nationality) slapsLegacyAdminFail_('Change the name or nationality first.', 'invalid_request');
  const profile = merging ? { ...targetItem, previous_ids: [...new Set([...(targetItem.previous_ids || []),
    ...(source.previous_ids || []), source.player_id].filter(Boolean))] } :
    { ...source, ...(from === to ? {} : { display_name: to }) };
  const catalogueChanges = slapsLegacyCatalogueChanges_(catalogue, 'player', [from], to, nationality, profile);
  const plan = from === to ? { can_commit: true, ratings: [], matchUpdates: [], removedMatchIds: [] } :
    slapsPlanLegacyPlayerChange({ mode: merging ? 'merge' : 'rename', matches, ratings,
      players: lists.players, source: from, target: to, resolutions: change.resolutions,
      preserveElo: merging ? (change.preserve_elo === undefined ? false : change.preserve_elo) : false });
  const affectedMatches = (plan.affected_matches || []).map(slapsLegacyMatchForPreview_);
  if (!plan.can_commit) return { operation, canCommit: false, conflicts: plan.conflicts, blocked: plan.blocked,
    canPreserveElo: plan.canPreserveElo, preservedElo: plan.preservedElo,
    affectedMatches, matchCount: affectedMatches.length, message: plan.blocked || 'Resolve these match conflicts and preview the merge again.' };
  if (plan.preservingElo) return { operation: 'player_link', canCommit: true, matchUpdates: [], removedMatchIds: [],
    ratingUpdates: [], catalogueChanges, affectedMatches, matchCount: affectedMatches.length,
    ratingsChanged: 0, preservedElo: plan.preservedElo,
    message: 'Results under ' + from + ' will appear on ' + to + '’s profile. Historical Elo stays with the name it was recorded under.' };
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

function slapsLegacyMatchForPreview_({ match_id, date, player1, player2, winner, competition_name, stage, previous_stage }) {
  return { match_id, date, player1, player2, winner, competition_name, stage, previous_stage };
}
