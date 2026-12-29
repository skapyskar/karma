# Fam administration coverage reconciliation

Manual actions verified in `src/app/fam/famApi.ts`:

| Action | Existing manual interface | Assistant gap | Required execution boundary |
| --- | --- | --- | --- |
| Remove member | `kickMember(famId, userId)` → POST `/api/fam/{famId}/kick` | `propose_fam_member_removal` plus visible confirmation and existing kick endpoint | Resolve exact Fam and member; recheck current role and membership; explicit confirmation; reconcile membership after uncertain response |
| Leave Fam | `leaveFam(famId)` → POST `/api/fam/{famId}/leave` | `propose_fam_leave` prepares a current-membership preview; explicit UI confirmation uses the existing leave endpoint | Resolve exact Fam; enforce owner restrictions in existing route; explicit confirmation; reconcile own membership |
| Transfer ownership | `transferOwnership(famId, newOwnerId)` → POST `/api/fam/{famId}/transfer-ownership` | No reviewed ownership-transfer primitive | Ownership is an authorization/security change and stays outside general AI execution under the goal's security exclusion |
| Delete Fam | `deleteFam(famId)` → DELETE `/api/fam/{famId}/delete` | `propose_fam_delete` with visible destructive confirmation and current-owner recheck | Exact Fam; owner authorization; destructive confirmation; reconcile exact Fam status; never automatic replay |

Ownership transfer remains manual and excluded from general AI execution. Deletion now has a reviewed proposal and destructive confirmation; live acceptance remains unverified. Member removal now has a reviewed proposal and confirmation; live acceptance remains unverified. Leaving now has a reviewed assistant proposal and explicit confirmation; live acceptance remains unverified. All require online authenticated server authorization. No offline/background assistant support is established. Existing invitation, goal and challenge proposals do not establish administration coverage.

The manual achievement cabinet now has the shared `fam.achievements.read` primitive. It resolves one exact current membership and reuses the same read mapper as the Fam page API. It is online-only and does not unlock achievements or write state.

The latest 30 Fam activity entries now use `fam.activity.read`, sharing the same bounded projection with the manual activity API. The primary Fam dashboard rank tile uses the weighted-rank service through `fam.rank.read`; `fam.rankings.read` uses the same leaderboard service as the manual global/monthly/all-time browser and returns pages of at most 20. Actor identifiers are omitted from assistant results because the visible feed only renders message and time. Older activity pagination and offline Fam reads remain uncovered.

Graph discovery was provisional for call relationships: index generation 2026-12-27T07:38:12Z reports unresolved calls in `famApi.ts`; the interfaces and endpoint strings above were checked directly against source. Route authorization and transaction behavior still require inspection before implementing mutation proposals.

## Verified route constraints

The leave, kick and delete routes use `withFamMembershipTransaction`: active-device write fencing, a shared Fam row lock, and ReadCommitted transaction isolation. Authorization is rechecked after acquiring the lock. Leave rejects the owner; kick requires OWNER/ADMIN and rejects self, owner and equal/higher roles; deletion checks both OWNER membership and the authoritative owner ID. Each returns a success receipt only after its transaction completes. Repeating an already applied request returns missing membership/Fam rather than a replay receipt, so assistant retries must reconcile first.

The three mutations now reject a supplied `X-Karma-Account` header that differs from the authenticated account, matching the existing detail-read boundary. Header omission retains current manual-client compatibility. Assistant callers must supply the account header.

Exact Fam GET cannot alone prove deletion: loss of membership produces an authorization failure too. A future deletion proposal must not describe a 403 or generic missing response as a confirmed deletion receipt.
