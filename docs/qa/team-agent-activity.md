# Team map and Agent activity: what to verify

A member can ask **“Which Agents belonging to these teammates can I see, and what is visible in a group we share?”** This is not an inventory of every Agent the company owns. Two colleagues can legitimately see different maps. A missing Agent is not proof it does not exist.

## Terms used here

**Team** means the Team Edition boundary that owns directory membership. **Owner** is the explicit identity relation between a person and an Agent, not a reporting manager. A **visible group** is an active, non-hidden group whose roster includes the viewer; Team administrators get no cross-group override. **Agent activity** means timestamps and task statuses visible within one such group, never private content or organization-wide presence.

## Data boundaries

| Question | Authority | What the answer does **not** establish |
|---|---|---|
| Is the viewer a current Team Edition member? | The [team session](../../apps/desktop/src/features/team/replicas.ts) checks signed-in identity, team ID, membership ID, state, role and revision against the server profile. | A personal account in the same chat is not a team member. An admin's role does not grant access to other people's chats. |
| Which people belong on the current page? | The existing account-scoped directory query: team, membership revision, role, search and cursor; 50 rows per page. | Loading the first page is not loading the organization. Directory rows need not have reporting lines or departments. |
| Which Agents and groups can the viewer see? | Join **explicit** Agent ownership to returned team identities and the viewer's visible group membership. Do not join on names. | A room shared with a team member is not automatically a team-owned room. A DM, archived group or unknown owner is not a shortcut. |
| What happened in a selected group? | Use group-scoped metadata for that group and Agent, not account-wide presence. | A task update is not necessarily an action performed by the Agent. A last-active timestamp is not a heartbeat or proof that it is working now. |

[AIHelms](https://github.com/beizhu-1209/AIHelms) is a useful comparison for **who can see and manage what**. Its gateway, token allocation, pricing and cost attribution are separate product responsibilities. Do not imply this map implements those controls, or turn the map into access to prompts and transcripts. Neither the directory nor user-uploaded media should confer additional membership.

## How this fits existing Team Edition work

Reuse the existing Team settings cards, administrator actions, and account-scoped directory from [#4170](https://github.com/GUYI-AI/gugu/pull/4170), and the separate sign-in and selection flow from [#4237](https://github.com/GUYI-AI/gugu/pull/4237). Keep this map as a read-only action on the Members card with its own components and translation namespace.

The device uploader and disclosure controls in [draft #4425](https://github.com/GUYI-AI/gugu/pull/4425) solve a different problem: sharing allowlisted device activity with oneself, team administrators or the team. The map does not call that reader, change a person's sharing setting, or require the uploader, local migration or disclosure card. If both ship, label the settings separately and preserve each audience boundary. Never use device activity to fill an empty or denied group read. Cross-member disclosure across historical and new records, including who may change a setting, is a release gate for the uploader/disclosure work, not evidence this map can broaden visibility.

## Acceptance with synthetic accounts

Use development fixtures or an isolated test tenant; do not inspect customer chats. Prepare team A with ordinary members Ada and Bo and an administrator; team B has Cy. Ada owns Agent P. Put Ada, Bo and P in shared group G; put Ada and P in a private group H. Give both rooms a task and a different timestamp. Put another Agent with the same display name in team B.

| As / action | Expected observation |
|---|---|
| Bo views Ada | P appears once under Ada. Only G is available. Nothing (including counts or apparent “online now” state) reveals H, its activity or the same-name Agent in B. |
| Administrator not in G | The management role does not reveal G or its activity. The ordinary map does not render billing, email, tokens, paths, prompts, messages or tool arguments. |
| Bo opens G, then a different room | Group and Agent must match before rows appear. An owned task shows its recorded status/time, not its title, scheduler summary or reviewer-only tasks. Old rows cannot flash under the new selection. |
| Bo selects P after many newer updates from a different Agent | P's own recent records remain discoverable. Limit after constraining the group and selected Agent, not before applying a client-side Agent filter. |
| Switch Bo → Cy with the old request in flight | No team A row, timestamp, group name or selection survives in team B. A late completion from A cannot update B. |
| Remove Bo from G or disable Bo's team membership | On receiving the authority change, stop displaying the affected records. A rejected refresh must not pass the previous snapshot off as fresh or count “0 activity” as a successful read. After verified removal, regranting access does not reuse the old selection or start a group read until the viewer selects again. |
| Load a second directory page; search; return to first page | Next-page members are reachable, counts state what was loaded, search resets old cursors. Identities and groups stay distinct even when labels collide. |
| No owned Agents; no shared groups; no recorded updates; request failure | These are different outcomes. The empty state is scoped to what the viewer can see; a failure is identified and retryable. |
| Open and close using only the keyboard; narrow the window | Focus reaches selection, room and pagination controls, Escape closes the dialog, focus returns to its opener. Long names do not hide controls or overlap status text. With 101 matching groups, search or advance to the last one; filtering alone must not select or read it. |

## Performance and release gates

* **Map first paint:** observe local projection and directory traffic separately. An ordinary first directory page has a limit of 50; do not request a roster per person, Agent, group or subsequent page automatically. Record request count before and after opening the map. Directory background refresh is expected; it is not map-induced fan-out.
* **One selected group:** the [metadata reader](../../apps/desktop/src/features/team/teamGroupActivityRead.ts) selects up to 24 non-null last-active records and 24 owned task updates, by group and descending timestamp with a stable ID tiebreaker. It then requests only roster IDs for those actors plus the viewer (at most 49). This is two parallel table reads followed by one filtered read of the active-members view; authorization/account checks are additional. The group overview applies its recent window **before** matching the current directory page, so “no recent updates” need not mean there are no older updates. In an Agent drill-down, both reads constrain the selected Agent before sorting and limiting; unrelated updates do not displace that Agent’s records. Measure response bytes and database plans on a large isolated fixture; payload limits do not prove an index is being used. The [full room reader](../../apps/desktop/src/lib/chat.ts), which also selects task titles and summaries, is not required by this map.
* **Refresh:** the existing [room authority listener](../../apps/desktop/src/hooks/useRoomAuthorityRevision.ts) coalesces matching events for 300 ms. With the map closed or no room selected, the map should not start a room subscription. Reopening a room rechecks current membership using the same account-scoped read model. There is no listener per Agent.
* **Rollout evidence:** record fixture size, account/role, cold or warm cache, renderer build and scope of each measurement. Keep latency and request counts separate; do not label a projection microbenchmark a production latency measurement. Run the existing [team browser cases](../../apps/desktop/src/session/renderer/tests/browser/team-edition.test.tsx) as well as the feature's focused tests. Verify removal and an account switch with two real test accounts before broad rollout.
* **Stop/roll back** if a second identity can see the first identity's data, if denied access shows as fresh or empty, or if opening the map starts a number of remote reads proportional to the visible Agent count. Disable the surface or revert the feature; do not disable authorization to restore availability.

### Local projection measurement (not an end-to-end result)

Node 24.22.3 on the development cloud computer; synthetic in-memory input, production [projection functions](../../apps/desktop/src/features/team/teamAgentDirectory.ts), no React, network, database or customer data. A warm run of 75 calls per function after 12 warm-ups gave:

| Owners / Agents / groups / roster references | Map p50 / p95 | Selected group projection p50 / p95 |
|---|---:|---:|
| 50 / 200 / 100 / 2,100 | 0.50 / 1.00 ms | 0.04 / 0.09 ms |
| 50 loaded of 1,000 / 4,000 / 2,000 / 42,000 | 3.81 / 6.25 ms | 0.03 / 0.06 ms |
| 1,000 / 4,000 / 2,000 / 42,000 (stress input, not a directory page) | 9.39 / 39.36 ms | 0.13 / 0.27 ms |

Fixture shape: four Agents per owner; group `i` contains the viewer and 20 Agents with indices `(19*i+j) % agentCount` for `j=0…19`; activity uses the first group and 24 task rows. Inputs stay fixed between iterations. Timing is host- and GC-dependent, not a release SLA. Separate assertions covered same-name Agents with different owners, duplicate edges, hidden/archived/DM groups, removed/archived Agents, missing viewer or Agent in the fresh roster, metadata-only output, sorting, and the 24-row cap.

A separate in-memory query fixture exercised the actual metadata reader and activity projection with two groups, each with 30 Agents and 30 tasks. It returned 24 signals, 24 tasks and 25 distinct roster IDs for the chosen group. Selecting one Agent still returned its activity despite 29 newer records by other Agents. An admin absent from the group was refused, as were mismatched accounts before and at the end of the read. This verifies client behavior with a query test double, not live database permissions or query plans.

A targeted run on the repository-pinned Node 24.14.0 passed the team API, directory projection, activity reader and six [Team map renderer cases](../../tests/unit/team-map-ui.test.tsx). The latter include revoke/rejoin without reselection, account switch with activity in flight, bounded group options, and handling a synthetic native-back event with focus restoration. These are not a packaged desktop/mobile run.

A complete department/reporting tree or a tenant-wide activity timeline needs an explicit backend model with audience, indexes, stable cursor, retention and revocation. It cannot be reconstructed from chat membership. Do not label this client view an audit log.
