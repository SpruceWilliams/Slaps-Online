# Admin on the original Slaps ledger

The Admin page uses the same Apps Script URL and spreadsheet as the public site. It reads the live `matches` and `ratings` sheets without importing or replaying history. The original submission and rating functions continue to handle new public results.

## Apps Script setup

Keep a versioned copy of the untouched original deployment (version 27). Add the `.gs` files here to the same Apps Script project and enable the Google Sheets advanced service, v4. For `Code.gs`, use the following hooks in the existing handlers.

- In `doGet`, after defining `action`, return `slapsLegacyAdminStatus()` for `admin_status`.
- In `doGet`, after opening the original workbook, return `slapsLegacyPublicPlayers(ss)` for `player_details` and `slapsLegacyPublicCompetitionAliases(ss)` for `competition_aliases`.
- At the beginning of `doPost`, if the request contains `admin_payload`, return `slapsLegacyAdminPost(e, openWorkbook)`. Pass a function for `openWorkbook` that opens the same spreadsheet as the original handler.
- In the public submission path of `doPost`, call `slapsLegacyResolveSubmissionAliases(ss, data)` after opening the original workbook and before handling Elo or appending the row.
- In `getNextMatchId`, include `slapsLegacyLastAssignedMatchId()` when finding the highest ID, including when there are no matches. This keeps deleted result IDs reserved.

Set the `SLAPS_ADMIN_VERIFIER` Script Property to the existing verifier format, 16 random bytes as lowercase hex, followed by `:` and the lowercase hex SHA-256 of `salt:password`. Enter the password in the admin setup helper to generate this value. Keep both the password and verifier out of Git and the Sheet. Replacing the verifier invalidates existing admin sessions.

Update the existing web app deployment to a new version. Check `?action=admin_status` for `admin_configured: true` before signing in. The existing URL stays in `js/config.js`.

## Corrections and recovery

An admin previews each edit or deletion before applying it. The preview expires if results or ratings change. Metadata edits preserve saved ratings. Changes that affect ratings are allowed when the affected sequence can be verified against the original ledger. A date move that would reorder a player's rated matches is held for manual review.

**Players** edits names and nationality or merges two profiles. **Competitions** renames events or combines multiple events into one. Old names continue to work as aliases in the `slaps_directory` sheet. The player merge preview requires a choice for any duplicate or self-match and reports when the original history cannot verify the recalculated ratings. Tournament stages are editable from **Results**.

When replay cannot verify the original Elo and there are no unresolved conflicts, a merge can link the two profiles while preserving the kept player's saved Elo and rated match count. The public site groups results under that profile and keeps the original Elo chart separate. The sheet preserves the source match and rating rows. Future submissions use the kept name. The audit records the directory change as `player_link`.

In **Competitions**, choose an existing event to edit its format and assign stored results to rounds. Use the World Championship setting for events that award a world title. Placements and honours come from recorded playoff results. The directory stores competition settings alongside name aliases, and the match ledger keeps its original scores and Elo snapshots.

Sheets applies each approved correction as one batch. Previous match and rating values are saved in the hidden `slaps_admin_history` sheet alongside the affected IDs. It contains result data from the workbook and no login credentials. Keep the workbook backup and the archive when reviewing or reversing a correction.

To roll back the feature, restore version 27 in the same Apps Script deployment and revert the Admin site commit. To reverse a match correction, use the workbook's history or its archived values separately.
