# Admin on the original Slaps ledger

The Admin page uses the same Apps Script URL and spreadsheet as the public site. It reads the original `matches` and `ratings` sheets without importing or replaying history. The new public save path keeps the version 27 Elo formula and updates those same sheets. Existing clients can continue using the original handler.

## Apps Script setup

Keep a versioned copy of the untouched original deployment (version 27). Add the `.gs` files here to the same Apps Script project and enable the Google Sheets advanced service, v4. For `Code.gs`, use the following hooks in the existing handlers.

- In `doGet`, after defining `action`, return `slapsLegacyAdminStatus()` for `admin_status`.
- In `doGet`, after opening the original workbook, return `slapsLegacyPublicPlayers(ss)` for `player_details` and `slapsLegacyPublicCompetitionAliases(ss)` for `competition_aliases`.
- In `doGet`, after opening the workbook, return `slapsWorldHistoryResponse_(ss)` for `world_history`. See [World ranking history](WorldHistory.md) for the backfill, validation, scheduled refresh, and dated corrections.
- In `doGet`, after opening the workbook, return `slapsLegacyMatchRecording(ss)` for `match_recording`. For `managed_events` and `managed_competition`, return `slapsManagedTournamentGet(action, ss, e.parameter)`.
- At the beginning of `doPost`, if the request contains `admin_payload`, return `slapsLegacyAdminPost(e, openWorkbook)`. Pass a function for `openWorkbook` that opens the same spreadsheet as the original handler.
- In the same place, before acquiring the original submission lock, return `slapsLegacySubmit(e, openWorkbook)` when `e.parameter.slaps_result_api === '1'`, and `slapsManagedTournamentPost(e, openWorkbook)` when `e.parameter.slaps_tournament_api === '1'`. Both functions acquire the same script lock themselves.
- Keep the original `LockService.getScriptLock()` around the entire original public save, including its request lookup, Elo updates and row append. After opening the workbook while holding this lock, call `slapsLegacyRecordedSubmission(ss, data.request_id)` and return its response when it finds a receipt. Then call `slapsLegacyResolveSubmissionAliases(ss, data)` before handling Elo or appending the row. The receipt check covers a browser retry that reaches the old handler after the new handler committed.
- In `getNextMatchId`, include `slapsLegacyLastAssignedMatchId()` when finding the highest ID, including when there are no matches. This keeps deleted result IDs reserved.

Set the `SLAPS_ADMIN_VERIFIER` Script Property to the existing verifier format, 16 random bytes as lowercase hex, followed by `:` and the lowercase hex SHA-256 of `salt:password`. Enter the password in the admin setup helper to generate this value. Keep both the password and verifier out of Git and the Sheet. Replacing the verifier invalidates existing admin sessions.

Update the existing web app deployment to a new version. Check `?action=admin_status` for `admin_configured: true` before signing in. The existing URL stays in `js/config.js`.

Rehearse on a separate restricted copy of the original workbook and project before updating the live deployment. Point the rehearsal site's `js/config.js` at that deployment and workbook. Set `MATCH_PLAYED_DATE: true` in its `API` settings. The new save path keeps the selected calendar date in the `played_date` column alongside the original Sheets date. Rows from the old handler retain their existing public dates.

Include `Competition.gs` and `ManagedTournaments.gs` if enabling managed tournaments. Set `SLAPS_MANAGED_TOURNAMENTS=true` and set `SLAPS_MANAGED_TOURNAMENT_BOOK` to that rehearsal workbook's ID. Set `MANAGED_TOURNAMENTS: true` in the rehearsal site's `API` settings. Keep those settings off on the live project until the owner has tested the schedule, applications and fixture writes against the copy.

The `slaps_tournaments` sheet stores the schedule, approved roster and fixture results. Pending and declined applications and their decision reasons use the private `SLAPS_MANAGED_APPLICATION:*` Script Properties. Keep those properties in a private owner backup when copying or replacing the Apps Script project.

For the tournament rollout, the previous live deployment was Apps Script version 32 and the Pages commit was `bad75fc`. To pause managed scheduling and scoring, set `SLAPS_MANAGED_TOURNAMENTS` to `false`. The updated endpoint can still recognize saved submission receipts while you check any pending drafts. Keep the worksheet and its match records when restoring an earlier site version.

## Rehearsal checks

1. Confirm `match_recording` advertises the capabilities supported by the rehearsal workbook. Verify the original public match count, IDs and ratings before writing a test result.
2. Submit a rated match using the new form. Compare both saved Elo changes with the version 27 formula and check the next match ID. Repeat the same request ID and payload. The receipt, match count and both players' Elo and rated counts must remain the same. Send the original request ID through the old handler and verify it returns the same receipt. Change the score with the same ID to verify rejection, then use a new ID to record a genuine rematch.
3. Check a friendly with blank competition and a new optional nationality, plus a rated tournament result with its stage. Verify the friendly leaves ratings unchanged, a named stage stays attached to its original match ID, and the chosen day agrees across the workbook, match history and player profile.
4. Check that a signed-out request cannot read Admin data, and that logout revokes the session. Preview a correction and confirm the before-and-after Elo, downstream snapshots and audit record on a provable example. Archive and restore a player without changing the ratings or result tabs. Verify their profile link still works and that they cannot be selected for a new result while archived.
5. When managed tournaments are enabled on the copy, confirm pending names remain private, approve a roster and record a ready fixture anonymously. Verify one receipt, one ledger row, the correct Elo policy and the resulting standings or knockout changes. Check that the ordinary match form cannot bypass a managed fixture.

The new submission path stores a hashed draft ID and its receipt in `slaps_submission_receipts`. The receipt, match, rating changes and fixture link are applied in one Sheets batch. Retrying the same draft returns the saved match ID. A new draft can record a rematch with the same score. The original ledger still has no new request IDs in its public match columns. Keep the receipt tab with the workbook so retries of deleted results stay reserved.

## Corrections and recovery

An admin previews each edit or deletion before applying it. The preview lists the affected players' before-and-after Elo and any other match snapshots that will change. It expires if results or ratings change. Metadata edits preserve saved ratings. Elo changes use played date and match ID order when the affected sequence can be verified against the original saved counts and snapshots. A date move that cannot be verified leaves the saved result unchanged.

**Players** edits names and nationality, archives or restores players, and merges profiles. Archiving keeps the original ratings and matches and prevents new results for that player until restored. **Competitions** renames events or combines multiple events into one. Old names continue to work as aliases in the `slaps_directory` sheet. The player merge preview requires a choice for any duplicate or self-match and reports when the original history cannot verify the recalculated ratings. Tournament stages are editable from **Results**.

When replay cannot verify the original Elo and there are no unresolved conflicts, a merge can link the two profiles while preserving the kept player's saved Elo and rated match count. The public site groups results under that profile and keeps the original Elo chart separate. The sheet preserves the source match and rating rows. Future submissions use the kept name. The audit records the directory change as `player_link`.

In **Competitions**, choose an existing event to edit its format and assign stored results to rounds. Use the World Championship setting for events that award a world title. Placements and honours come from recorded playoff results. The directory stores competition settings alongside name aliases, and the match ledger keeps its original scores and Elo snapshots.

Sheets applies each approved correction as one batch. Previous match and rating values are saved in the hidden `slaps_admin_history` sheet alongside the affected IDs. It contains result data from the workbook and no login credentials. Keep the workbook backup and the archive when reviewing or reversing a correction.

For rollback, save the current deployment version, Pages commit and a private copy of the current workbook, including the receipt, directory and tournament tabs. Reconcile any unconfirmed drafts against the match IDs and receipts before reopening submissions. Restore the previously deployed site and Apps Script version using the same endpoint and live workbook. Keep successful results and their Elo in that workbook. If the older script lacks the receipt hook, pause submissions until unresolved retries have been checked, or retain the hook in a compatibility version. A version that rejects archived-player directory objects also needs the current directory reader, or a reviewed conversion of the affected catalogue cells back to their original alias arrays after archiving the metadata. To reverse an individual correction, review the archived values separately.
