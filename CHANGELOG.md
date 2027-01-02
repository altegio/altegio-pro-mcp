# Changelog

All notable server releases are recorded here. Versions follow Semantic
Versioning and use an `alpha.N` prerelease suffix until the public MCP contract
is declared stable.

## [Unreleased]

### Fixed — a new session no longer rebuilds the tool list

Every `initialize`, and every request without a session, turned all tool schemas
into JSON Schema again: about 0.1 s of CPU each time. Clients that open a session
for almost every call could keep the hosted server at its CPU limit for minutes,
and then every other request waited too. The list is now built once per view and
shared. What `tools/list` returns is the same.

### Changed — a former argument name is taken at least until 2027-03-31

An app may keep the tool list of an older release for hours or weeks, and then
cannot send an argument that list does not have, whatever the refusal says. Two
arguments that only changed their name are therefore taken under the former one
as well:

- `session_length` as `duration_seconds` in `services_link_team_member`,
  `services_update_team_member_link` and `team_members_link_services`;
- `slots` as `intervals` in `schedules_create` and `schedules_update`.

The values are checked as before, the result says that the app holds an older
tool list, and a call with both names is refused. The published schemas have the
current names only. Arguments whose meaning changed, such as
`has_schedule_access`, are still refused with a hint.

### Changed — `team_members_create` works through API v3 (breaking)

`team_members_create` calls API v3 and nothing else, so it needs the same
sign-in as the tools below: an older user token is refused before anything is
sent.

- `is_schedulable` replaces `has_schedule_access`, is required and has no
  default. A team member in the work schedule takes a paid seat in the license;
  one outside it takes none and has no working hours, appointments, position or
  online booking. `has_paid_seat` is gone from the arguments: it is no longer a
  separate choice.
- **No user account.** `user_email`, `user_phone` and `invite_user` are gone:
  API v3 does not link or invite a user. Do it in Altegio.
- `position_id` may be left out. It needs `is_schedulable: true`, and the new
  team member gets the services of the position with its prices.
- A team member in the work schedule can be booked online at once, as soon as
  they have working hours and services.
- When the license has no free seat, nothing is created and the answer says so.
- The result has `position_id`, `is_schedulable` and `online_booking_enabled`,
  as Altegio stored them, instead of `has_paid_seat`, `has_schedule_access` and
  `notes`.
- `onboarding_add_team_members_batch` works as before, on the older API, with
  `has_paid_seat` and `has_schedule_access`.

### Changed — links between services and team members work through API v3 (breaking)

`services_link_team_member`, `services_update_team_member_link` and
`team_members_link_services` call API v3 and nothing else, so they need the
same sign-in as the tools below: an older user token is refused before anything
is sent.

- `duration_seconds` replaces `session_length`: 300 to 86400, in steps of 300.
  The former name is still taken for now, see above.
  The two single-service tools return it as Altegio stored it.
- `technological_card_id` is gone from the arguments and the results: API v3
  has no Bill of Materials on a link. Set it in Altegio. A change of the
  duration leaves it as it is, so `services_update_team_member_link` no longer
  reads it first and sends it back.
- **An existing link is left alone** by the two tools that create links. Until
  now they replaced its duration and could detach its Bill of Materials.
  `services_link_team_member` answers with an error that names
  `services_update_team_member_link`, except for a package, which has no
  duration to change; `team_members_link_services` lists such services in the
  new `already_linked`, not as failed.
- `team_members_link_services` sends one request for up to 100 services instead
  of one per service. A service the location does not list fails alone; when
  Altegio refuses the request, no service is linked. `errors` has one entry per
  reason with the ids it is about, and `failed` counts services.
- A package takes no duration for a team member: its link is created without
  one, and the answer says so.
- Altegio links no service to a team member who is dismissed or outside the
  work schedule.
- New links are open for online booking and in the calendar, as before.
- The tools need `team_members:write` instead of `services:write`, the scope of
  the API v3 operation; the two that create links also need `services:read`.

### Changed — `team_members_delete` works through API v3 (breaking)

`team_members_delete` calls API v3 and nothing else, so it needs the same
sign-in as the tools below: an older user token is refused before anything is
sent. The arguments are the same.

- **A team member with a login** may be refused. When the deletion would take a
  user's access to the location away, Altegio asks for a permission this server
  does not request, and the answer says to revoke the access in Altegio first.
  Until now the tool deleted such a team member together with the access.
- The confirmation says what Altegio does: appointments, future ones too, stay
  assigned to the deleted team member, a seat in the license is freed, and only
  Altegio can restore them: within 24 hours, or usually only after 30 days. It
  names the specialization instead of the position.

### Added — a named machine caller can read with the server's own user token

- `ALTEGIO_USER_TOKEN_CALLERS` lists the machine callers, by the name the proxy
  signs for them, that act with the server's `ALTEGIO_USER_TOKEN`. An agent that
  works across locations has no Altegio sign-in of its own, and a machine caller
  that sends no user token could not read anything. Empty by default: nothing
  changes for an existing deployment, and nobody but the listed callers gets that
  token.
- Such a caller only reads, and only the locations its request names in
  `X-Altegio-Company-Id`. A request other than GET, a request without the header,
  a call that is not about one of those locations (a chain, a list of locations,
  the profile of the server's user) and an ERP web report, which takes the token
  in its URL, are refused before anything is sent to Altegio. Local mode, where
  nothing proves the name of a caller, ignores the variable.
- A name can carry the only operations its caller may run:
  `support-agent:get_location+list_services`. Everything else that would ask
  Altegio, other tools included, is refused before it is sent. Without a list the
  caller reads whatever its scopes cover.
- Its refusals say what it can do itself. A tool of API v3, which does not take
  an older user token, names the closest `api_call_operation` read, its params
  and what that read does not return. A missing permission, a token Altegio no
  longer takes and an HTTP 403 for a missing right are left to the operator of
  the server: the agent asks nobody to sign in, to reconnect or to grant access.
- Everything sent with that token counts against one request window, across
  sessions, and goes out with the server's own partner token.
- The `tool_call` log line of such a call lists the locations it read in
  `location_ids`. No other call logs a location.
- Set the variable only where the proxy and this server alone know the signing
  key: a backend that shares it could sign the name of a listed caller.

### Fixed — refusals after the move to API v3 say what helps

- An answer of API v3 about another object, or one without an id, is an error.
  A confirmation never names a person or a service from such an answer.
- A deletion or another confirmed change in a location or chain the consent
  covers without the permission it needs is refused before anyone is asked to
  confirm it. Until now the person confirmed and the call failed after that:
  the check before the prompt knew only what the whole consent grants.
- `team_members_list` refused by Altegio for a missing right says that a retry
  gives the same answer and which right it is: API v3 reads team members only
  for a user who may open the team member settings of the location. API v1
  listed them without it, and agents retried the refusal in a loop.
- A consent that covers no location no longer asks the user to choose a
  location when signing in: the Altegio consent screen has no such choice and
  grants every location where the user has the rights asked for.

### Changed — `api_call_operation` returns less of two reads

- `deprecated_get_location_users` gives the sign-in name of a user (`login`, a
  phone or an email) only with `include_contacts: true`, like every contact.
- `get_team_member_tip_settings` no longer returns `hash` and
  `landing_external`: they serve the settings page and answer no question.

### Fixed — `appointments_find_free_slots` works again over Altegio OAuth

- Since 2026-12-09 Altegio grants `availability:read` to no connection, so the
  tool refused every call for a missing permission and told the user to
  reconnect with a permission no one can get. It now needs `appointments:read`,
  the journal read the consent grants: the tool reads the services and the
  team member's journal cells through API v1, the same data the journal shows.
- No tool needs a scope Altegio does not issue yet; a test holds that.

### Fixed — the location header and the consent hold for the whole address

- Every location a request names has to be one `X-Altegio-Company-Id` names, in
  the query as well as in the path and under every name Altegio takes for it,
  and a chain in the query is refused like a chain in the path.
- Without the header the Altegio consent decides the same way: a location or a
  chain it does not cover is not sent, wherever the address names it. An
  operation with a chain in its path next to the location needs both.
- A value in the path is one segment for every caller, with or without the
  header: an id, a date or a phone with a slash, or one that is only dots, is
  refused before anything is sent.
- `api_call_operation` shows such a refusal in its own words, also for the
  operations that explain an HTTP 403 of Altegio.

### Added — the plugin a connection belongs to, in the logs

- A request that carries the header `X-Altegio-Plugin` gets a `plugin` field in
  the `request` line of `initialize` and in every `tool_call` and
  `agent_feedback` line, next to `client_name` and `client_version`. The Altegio
  agent plugins send the header with their own name, so the logs tell a
  connection of a plugin from one added by hand. The value is reduced to
  `[A-Za-z0-9._-]`, at most 64 characters, like the other client tokens.

### Changed — `locations_list` works through API v3 (breaking)

`locations_list` reads the locations of the Altegio consent this connection was
given, and nothing else. It needs the same sign-in as the tools below: an older
user token, such as the one `auth_login` stores in local stdio, is refused
before anything is sent. After a password login, ask the user for the
`location_id`.

- **The list** returns `id`, `name` and `main_chain_id` of each location, still
  by page, now with an exact `total`. `name` replaces `title`. `address` and
  `phone` are no longer in the list.
- **`location_id`** is new: it reads one location with its `address`, `phones`,
  `site`, `description`, `coordinates`, `timezone`, `currency`, `country_code`,
  `city_id` and `business_type_id`. A long description is cut, and the answer
  says not to write it back. The hosted server refuses a location outside the
  consent before anything is sent.
- **`managed_only`** is retired, along with `my` of the former
  `list_locations`: the list never goes beyond the consent. `managed_only: true`
  and `my: 1` from a cached tool list are still accepted and change nothing; any
  other value is refused with a hint.
- A connection whose consent covers no location is told to reconnect and choose
  at least one, instead of getting an empty list.
- A `locations_update` whose answer was lost now points to `locations_list` with
  `location_id`: the list alone does not show what to check. A financial
  transaction stopped by an unknown time zone says to check it in Altegio.

### Changed — services work through API v3 (breaking)

`services_list`, `services_create`, `services_update`, `services_delete` and
`services_unlink_team_member` use API v3 and nothing else. What the section
below says about sign-in and about who sees what applies to them too.

- **Names.** `name` replaces `title`. `online_booking_name` and
  `online_booking_description` are what clients see; the latter replaces
  `comment`. `online_booking_enabled` replaces `active`. The former arguments
  are refused with the replacement named, under the former tool names too.
- **Removed.** `discount` and `prepaid` are no longer arguments or fields:
  change them in the service settings in Altegio.
- **Prices** stay in the currency of the location (`500` is 500 EUR or 500 JPY,
  never cents) and now come with `currency`. `price_min` equal to `price_max` is
  a fixed price, `null` in one of them is "from" or "up to", and `0` in both is
  free. An amount the currency cannot carry is refused, and nothing is written
  when the currency cannot be read.
- `services_list` continues by `pagination.next_cursor`, returns
  `team_member_ids` in the list, and takes `service_id` for one service with
  each team member's own price and duration and the content of a package. The
  Bill of Materials of a link is no longer returned.
- `services_create` requires `duration_seconds` (in steps of 300) and
  `price_min`, and needs `locations:read` besides `services:write`.
- `services_update` sends only what was passed; `null` clears a price bound, the
  online booking name or the description. After a rename it says when clients
  still see another online booking name.
- An update may now reach the team members of the service, and the answer says
  so. A new `duration_seconds` becomes theirs when all of them had the same
  duration; before, the tool sent their durations back unchanged. A new price of
  a package rebuilds its links to team members from the services in it. A change
  of `online_booking_enabled` switches online booking for every linked team
  member.
- `services_delete` says before the confirmation what keeps a service from being
  deleted: its chain, or a membership with active auto-renewal.
- `services_unlink_team_member` needs `team_members:write` instead of
  `services:write`, and answers the same when there was no link.

### Changed — ten write tools work through API v3 (breaking)

`service_categories_create`, `service_categories_update`,
`service_categories_delete`, `positions_create`, `positions_delete`,
`schedules_create`, `schedules_update`, `schedules_delete`, `clients_delete` and
`locations_update` call API v3 and nothing else. They need the same sign-in as
the read tools below. A former argument name is refused with the new one named,
and nothing is sent; only `slots` is still taken for now, see above.

- **Service categories** take `name` and `weight` instead of `title` and
  `sort_weight`, and return `id`, `name`, `weight` and `chain_id`. A change sends
  only the fields that differ. Renaming a category the chain manages is refused
  before anyone is asked, and so is a change or a new category when the list of
  categories cannot be read. Altegio deletes an empty category only: one that still
  holds services, or that the chain manages, is refused, and the confirmation
  says so.
- **`positions_create`** takes `title` alone; set the description with
  `positions_update`. **`positions_delete`** no longer lists the team members who
  hold the position: Altegio refuses while a working one does. Deleting a
  position that is gone is an error now, so `deleted` and `already_deleted` are
  gone from the result.
- **`schedules_create`** and **`schedules_update`** take `intervals` instead of
  `slots`, for at most 100 dates, in steps of five minutes; intervals may not
  touch. They return `team_member_id`, `dates` and `intervals`.
- **`clients_delete`** no longer shows the phone of the client in its
  confirmation. The confirmation says what Altegio really does: the card leaves
  the client base, while the stored contacts, comments, appointments, visits and
  files are kept, so personal data is not erased, and loyalty cards, memberships,
  gift cards and client accounts stay linked to the phone number.
- **`locations_update`** takes `name`, `site` and `coordinates` instead of
  `title`, `website`, `coordinate_lat` and `coordinate_lon`; phones need `+` and
  the country code. `null` clears the description, address, coordinates or site.
  Country, city by name, postal code, business type and tagline are no longer
  changed here. The result has `name` and `city_id` instead of `title` and
  `city`. Fields are compared with Altegio's answer to the update, not with a
  second read, which could still show the old values: `verification_source` is
  always `update_response`, and `verification_error` is gone.

### Changed — six read tools work through API v3 (breaking)

`resources_list`, `positions_list`, `service_categories_list`,
`team_members_list`, `schedules_get` and `clients_lookup` read API v3 and
nothing else: there is no fallback to V1 or V2.

- **Who sees what.** API v3 serves only locations with an active licence, and
  it checks rights of the signed-in user that V1 did not. A refusal says which
  of the two it is.
- **Sign-in.** API v3 takes an Altegio OAuth access token (`ag_at_…`) only.
  With an older user token, such as the one `auth_login` stores in local stdio,
  these six tools are refused before anything is sent, and the refusal says how
  to sign in. All other tools work as before.
- **Paging.** The lists, and `clients_lookup`, continue by cursor: pass
  `pagination.next_cursor` back as `cursor`. `pagination` no longer has a page
  number or an exact total. `page: 1` is still accepted; any other page is
  refused with the replacement named.
- `team_members_list` lists working team members only and takes
  `team_member_id` to read one, dismissed too. `online_booking_enabled`
  replaces `hidden_from_online_booking` (the opposite meaning),
  `dismissal_date` replaces `dismissed`, and `is_schedulable` is new. `rating`
  and `position_title` are gone; titles come from `positions_list`.
- `service_categories_list` returns `name`, `weight` and `chain_id` instead of
  `title`. `category_id` is retired: it never filtered anything.
- `positions_list` no longer returns `description`.
- `resources_list` adds the `instances` of each resource with their ids, at
  most 50 of them, and `instances_count`.
- `schedules_get` returns `intervals` per day instead of `slots` and
  `is_working`; an empty list is a day off. A request covers at most 92 days
  and continues from `pagination.next_date_from`. Days Altegio leaves out are
  listed in `not_shown` instead of passing for days off.
- `clients_lookup` matches the name, surname and patronymic, each on its own,
  and returns them apart. It searches this location only: walk-ins who are not
  in its client base and clients of other locations of the chain are no longer
  found. The phone is returned only with `include_contacts`, then with
  `redacted_fields` naming what the signed-in user may not see.

A write that Altegio did not confirm names one of these tools to check with only
when the connection can use it.

`ALTEGIO_API_V3_BASE` sets the API v3 address; by default it is the host of
`ALTEGIO_API_BASE` plus `/api/v3`.

### Changed — errors carry Altegio's answer, and say when a write may be saved

- Every failed result carries `structuredContent.error`: `source`,
  `http_status`, `code`, `detail`, field `errors`, `request_id` and
  `retry_after`. The text starts with the HTTP status and quotes Altegio's own
  message as data, also after a 401 and a 5xx, where it used to be dropped. A
  refusal of this server has `source: "server"` and a `null` status.
- A write Altegio did not confirm — a timeout, a dropped connection, a 5xx, or
  a success answer that is empty, unreadable or lacks the created object, or a
  saved step followed by a failed one in the same call — is
  reported with `error.outcome: "unknown"`. Text and `next_step` say to read the
  current state before repeating the call, instead of "retry in a moment".
  Fourteen write tools name the tool to check with. Onboarding keeps its own
  instruction to stop and reconcile.
- Results that looked like a success are errors now: `team_members_link_services`
  when at least one service was not linked, and `auth_login` when Altegio
  refused the login. `auth_login` no longer returns the string `error`; read
  `structuredContent.error.detail`.
- `products_create`, `inventory_update_document` and
  `team_members_link_services` list a step that may have been saved as
  `Not confirmed`, apart from the steps Altegio refused.
- A response that is not JSON, such as a proxy's page, is no longer quoted as
  Altegio's message. Onboarding logs only the class and the status of an error.

### Changed — operation catalog rebuilt from the current API reference

- The operation catalog is rebuilt from the API reference at `164a7b3e`. It now
  marks 57 V3 operations as `available`. `api_call_operation` still calls V1 and
  V2 reads only, and its refusal of a V3 read now says whether the API already
  serves it. `api_search_operations` with `include_preview` marks V3 operations
  as not callable (`callable_by_executor: false`).
- `api_call_operation` with `list_services` and `title` filters by it: the call
  takes the V1 route that documents the filter. It used to be forwarded to V2,
  which does not document it.
- Product and service operations describe the new `atg_code` and `nace_code`
  fields, and `create_location_service` is documented.

### Added — edit a client card (`clients_update`)

- `clients_update` changes one client card: name, surname, patronymic, phone,
  email, gender, loyalty importance, personal discount, loyalty card, birthday,
  card note, SMS flags, tags (the whole set, or additions and removals) and
  custom fields by API key. Only the fields passed change. The tool sends the
  stored name and phone the V1 edit insists on, and never sends tags unless
  asked, because the edit replaces the whole tag set.
- The V1 edit answers success for changes it drops: surname, patronymic and
  card-note changes without the matching rights, phone and email changes by a
  user who may not see client phones, tag ids of another location, and every
  custom field of a call when one key or value is invalid. The tool reads the
  card back and lists each field as confirmed or not, with the likely reason;
  a call that stored nothing is an error result. No stored value is echoed.
- Requires `clients:write`. Listed on `/mcp/full` and `/mcp/ops`, reached
  through `tools_call_write` on `/mcp` and `/mcp/compact`, withheld from
  `/mcp/readonly`. `api_describe_operation` for `update_client` now names the
  tool, and `update_client` called as a tool name is answered with it.
- Not editable here: the additional phone and the online-booking ban (the card
  read does not return them, so a change could not be confirmed), and lifetime
  spend, client-account balance, national id and consent flags.

### Added — analytics results say what their numbers count (#230)

- Every successful result of an analytics tool that has entries in the metric
  registry carries `structuredContent.counting_rules`: for each metric, the
  path of the number in the result and one sentence on what it includes and
  leaves out. A model can state the rule with the number without reading the
  glossary resource.
- The `outputSchema` of those tools declares the field. Error results,
  confirmation requests and tools without registry entries are unchanged, and
  `tools/list` still omits output schemas.

### Added — every tool result names its next step (#217)

- Every tool result, including refusals and errors, carries
  `structuredContent.next_step`: the follow-up tool with its arguments, the
  recovery for a refused call, or `null` when nothing follows. Hosts that pass
  only `structuredContent` to the model, such as Claude Code, no longer drop
  this guidance from the text block.
- Every tool definition's `outputSchema` requires `next_step`, and tests check
  real results against it. `tools/list` still omits output schemas, so hosts
  see only the added field.

### Changed — runtime, HTTP admission and onboarding integrity

- Supported runtimes are Node 26.13.0 and 24.22.2 or later patches in those
  majors, with npm 11.20.0. TypeScript 6 and patched MCP SDK v1 are used; SDK v2
  awaits its platform canary.
- Local HTTP binds loopback. Hosted HTTP requires a signed proxy or direct
  token and validates Host/Origin. It never borrows shared user credentials.
  Configure the proxy's actual backend Host and browser Origin before upgrade;
  see `.env.example` and the runtime-boundaries document.
- Upstream reads have bounded deadlines and retries. Ambiguous writes are not
  retried; cancellation propagates, OAuth lookups coalesce, and shutdown drains
  active requests within a fixed grace period.
- Onboarding serializes state changes across manager instances in one process,
  atomically persists private files, retains sequential batches and schedule
  metadata, and preserves failed rollback IDs. Uncertain upstream writes stop
  the batch and remain visible for reconciliation.
- Public CI runs synthetic catalog fixtures, typed promise lint, coverage and
  real package/container protocol checks on the supported runtimes. The exact
  private-spec drift check remains a separate manual gate until its trusted
  infrastructure is configured.

### Added — gift card tools and chain-wide client account reads (RND-4905)

- The API reference now documents the gift card and client account URLs
  (`/loyalty/gift_cards`, `/chains/{id}/loyalty/gift_card_types`,
  `/locations/{id}/loyalty/gift_card_types/search`,
  `/chains/{id}/client_accounts[/phone/{phone}|/{id}/history]`,
  `/locations/{id}/client_account_operations`) instead of the legacy
  `certificate*` and `deposit*` paths. Altegio serves them as aliases of the
  same routes, so answers keep their fields.
- New `gift_cards_*` tools: list a chain's gift card types, the types a
  location sells, read one, create, update (only while none is sold) and delete
  (confirmed) a type, and list a client's gift cards. They are served on
  `/mcp/marketing` and through the dispatcher on `/mcp`, not on `/mcp/full`.
- New chain-level client account reads: `client_accounts_list` (every account of
  a chain with its client; phones only with `include_contacts`),
  `client_accounts_find_by_phone` and `client_accounts_get_history`. They are
  served on `/mcp/finance` and through the dispatcher.
- `client_accounts_deposit` calls `/locations/{id}/client_account_operations`
  with `client_account_id`. Its name and arguments do not change.
- The operation catalog is rebuilt from the API reference at `57c5e3c3` (the
  spec pin moved in #198): twelve gift card and client account operations move
  to the new paths, and `get_team_member_workload` takes a workload ratio above
  one (api.docs #171).

### Changed — membership tools call the documented membership URLs (RND-2053)

- The API reference now documents `/loyalty/memberships`,
  `/loyalty/membership_types` and the `membership_ids` filter instead of the
  legacy `abonement*` paths and `abonements_ids`. The membership tools and
  `clients_get_membership_purchases` call those URLs; Altegio serves them as
  aliases of the same routes, so answers do not change. Tool names and
  arguments stay the same.
- The operation catalog is rebuilt from the API reference at `7ba5aa43`.

### Changed — an app on an old tool list is asked to refresh it

- ChatGPT and Codex apps keep the `tools/list` they fetched until someone
  refreshes the app. Reconnecting and starting a new chat do not refresh it.
  On 2026-11-03, 25 users called `/pro` with a list from before the compact
  listing, so they had neither `tools_search` nor the tools released since.
- A direct call by a name the address does not list runs as before. That
  includes a tool the compact listing leaves to the dispatcher, or a former
  name. The result now ends with one note asking the user to refresh the app
  and start a new chat. A user gets the note at most twice a week; a redeploy
  resets the count. The `tool_call` line carries `stale_list_nudge: true` when
  the note was added.
- `api_describe_operation`, the executor's write refusal and an operation
  search that finds a write say the same when the tool they name may be
  missing from the caller's list.

### Changed — Altegio OAuth access tokens on the HTTP surface (RND-1975)

- A connection made through Altegio's own authorization server sends an
  `ag_at_…` access token; the server resolves it once per token with
  `GET /oauth/accessible-resources` and `GET /api/v1/user/data`, keeps the
  answer for an hour and forgets it the moment Altegio refuses the token.
  A refused token is answered `401` with `WWW-Authenticate … resource_metadata`
  naming the proxy's protected-resource document; an Altegio outage `503`.
- Every API call is confined to the consent at the transport: a location or
  chain outside it, or inside it without the permission the call needs, is
  refused before anything is sent. `/chains/{id}/…` paths are checked against
  the chain grants instead of being mistaken for a location; reads whose path
  does not name the location (`/loyalty/abonements`, document reads by id)
  pass it explicitly. `locations_list` and `memberships_list_chains` list only
  what the consent covers. `x-mcp-auth-scope` from the proxy is ignored for an
  access token.
- The scope map follows the Altegio catalog: `events_*` require `events:*`,
  schedules `team_members:schedule`, payouts `payroll:pay`, online-booking
  settings `online_booking:*`, free slots `availability:read`. The executor's
  invented `api:read` is gone; `api_call_operation` requires the read scope of
  the operation's catalog domain, at its level: a read addressed by `chain_id`
  needs the chain scope of its domain (`chain_clients:read`,
  `chain_loyalty:read`, `chain_services:read`, `chain_client_accounts:read`)
  and is confined by the chain grant. `clients:read_contact` is required
  whenever a call passes `include_contacts: true`; the staff stack's
  `mcp:pro:read` covers it, as Altegio files `read_contact` under reads.
- `memberships_create_type` and `memberships_update_type` refuse
  `location_ids` outside the consent. The `tool_call` log line carries
  `principal` — `altegio-user-<id>` on an OAuth connection, a token or
  identity hash otherwise — so usage can be counted per person.
- Stored report CSVs and onboarding checkpoints are served only after a fresh
  verdict on the token and only for a covered location; `onboarding_status`
  and `onboarding_resume` no longer read a checkpoint of a location outside the
  consent.
- The ERP web reports and `/personal_account` take the token in
  `Authorization: Bearer <partner>, User ag_at_…` (RND-1974); `user_hash` is
  never sent for an access token. A password login is refused on such a
  connection. Local state is keyed by the Altegio user, so a rotated token
  keeps its reports and checkpoints.
- `X-Altegio-Company-Id` narrows an access token's grants instead of being
  ignored: a request sees only the granted locations it names, every other
  location is refused before any call and listed nowhere, and no chain-level
  read is allowed. It never widens the consent. The analytics agent's
  embedded chat shares one token across locations and relies on it.
- The same header now confines a `users.hash` request the same way: every
  chain-level call is refused (`/chains/{id}/…`, `/deposits/chain/{id}`, the
  membership tools that read a chain), a membership type's `location_ids`
  must stay inside the named locations, and an executor operation that names
  a chain next to a location is refused. Before, such a request was confined
  by location only, so a chain read could reach other locations of the chain.
- `users_get_current` returns the signed-in person's email next to the name.
  An access token carries no identity claims, so the analytics agent reads
  the owner's profile from this tool after Altegio sign-in. The email is the
  person's own writing and comes back inside the untrusted block.
- A refused token on a section of Pro (`/mcp/analytics`) is challenged with
  the protected-resource document of that section (`/pro/analytics`), the
  address the host connected to.
- A request admitted on an access token answers with `X-Altegio-User-Id`
  and, when Altegio names one, `X-Altegio-User-Email`. The proxy cannot read
  the token: it logs the id as the request's subject, keeps the e-mail for
  the usage reports and strips both before the response reaches the host.

### Security

- Updates for advisories published on 2026-10-23: `zod` 4.6.7 (memory
  exhaustion on oversized constrained collections), `body-parser` 2.4.0
  (through `express`) and `undici` 6.29.1 (through `cheerio`), both denial of
  service. zod 4.6 no longer fills a schema's internal bounds when it is
  defined, so the first-page size cap now reads the ceiling through
  `maxValue`, and serves it only when the schema accepts it.

### Fixed — the container image owns its onboarding state directory

- **The image creates `~/.altegio-mcp/onboarding`, owned by `nodejs`**, so a
  hosted deployment can keep onboarding sessions on a volume across
  redeploys. Until now each redeploy deleted the sessions in progress, and the
  next step answered that there was no onboarding session. Docker gives a new
  volume the owner of the directory it is mounted on, and without that
  directory in the image both the volume and `~/.altegio-mcp` came up owned by
  root, refusing every write.

### Fixed — a service category change reads the category as it is now

- **`service_categories_update` reads the category from the location's
  list**, not from the single read. That read answered with the title before a
  rename for up to half a minute (10 of 38 reads on 2026-10-22). A reorder
  right after a rename then sent the old title back, and the confirmation
  guard refused about half of such changes as "changed after the
  confirmation". The list answered the current title every time.
- A category the location does not have is refused before anyone is asked,
  and names `service_categories_list`.

### Fixed — a read refused with HTTP 429 waits and is sent again

- **A `GET` the Altegio API answers with HTTP 429 is sent once more** after
  the `Retry-After` it names, or one second without one (V1 and V2 limit
  requests per second). A `Retry-After` above five seconds is not waited out,
  and a write is never repeated. A read gets one repeat at most, whether after
  a 429 or a dropped connection.
- **A 429 that remains says what to do**: wait the time Altegio named (or a
  few seconds), then send requests one at a time rather than in parallel —
  instead of "Failed to … (HTTP 429)". From 2026-10-12 to 2026-10-22, 2,456
  calls (31% of failed calls) failed on 429, all from three batch sessions
  that repeated the call at once.

### Changed — an oversized first page is served, not refused

- **A first page asked above a tool's `page_size` ceiling is served at the
  ceiling** and says so: "page_size 300 is above this tool's maximum of 100,
  so this page holds up to 100 items". `pagination.page_size` carries the size
  served and `next_page` is counted in it. From 2026-10-12 to 2026-10-22 the
  refusal failed 2,413 calls (30% of all failed calls), mostly
  `appointments_list` and `locations_list`; a scripted client failed 97% of its
  calls, and agents repeated the refused call unchanged in 200 sessions.
- **A later page asked above the ceiling is still refused**, with how to read
  on: its offset would not be the one the caller computed with its own size,
  and reading the wrong items without an error is worse than a refusal.
- The `tool_call` log marks a lowered first page with `page_size_capped: true`;
  it never carries the size asked for.

### Fixed — a read is sent again after a dropped connection

- **A `GET` to the Altegio API that gets no response is sent once more**,
  150 ms later. These were dropped connections answered within 0.5–2 seconds:
  about 35 failed calls a day in October 2026 (6% of failed calls), across
  `clients_get_card`, `api_call_operation`, `clients_search`,
  `clients_get_segment_report`, `analytics_get_overview` and others. A write
  is never sent again, since it may have been applied before the connection
  dropped, and neither is a request that timed out.
- The `tool_call` log counts the repeats in `upstream_retries`.

### Fixed — `api_call_operation` sends V1 lists as lists

- **A list parameter of a V1 operation goes out repeated as `name[]=…`**, as
  V2 lists already did. It was joined into one value (`types=8`,
  `include=state`), which V1 reads as a string and refuses with HTTP 422
  "must be array". From 2026-10-12 to 2026-10-22 this failed 913 reads of
  `get_sale_transaction` (about 40% of them) and every
  `get_chain_loyalty_transaction_list` read filtered by type. The 14 V1 list
  parameters of the catalog are affected, among them `include`,
  `team_member_ids` and `abonements_ids`.

### Added — creating service categories

- **`service_categories_create`** creates a service category, with an
  optional sort weight, on the documented V1 route; without one Altegio picks
  the weight. A category with the same title at the location refuses the
  call, so a repeated confirmed call creates nothing twice. It asks for
  confirmation first, like changing and deleting a category, and is served on
  `/pro/catalog`, `/pro/full` and through the dispatcher on `/pro`.
  `onboarding_add_categories` still creates them in a batch during
  onboarding.
- The service category tools are grouped as "Service categories" instead of
  "Categories", since product categories are grouped under "Inventory".

### Changed — exact duplicates only, and "product" for a product

- `products_create` looks only for exact duplicates — the same barcode,
  article number or title — and no longer reads every product whose title
  merely resembles a line, which it then ignored. The comments that described
  a separate matching tool are gone.
- Descriptions and confirmations of the `products_*` tools say "product", as
  the glossary does, instead of "product card"; `visits_add_product` points a
  product without a sale price or unit to `products_update`.

### Added — changing and deleting positions, changing service categories

- **`positions_update`** renames a position or changes its description, and
  **`positions_delete`** deletes one, naming the team members who hold it.
  Both run on the documented V2 routes (`PUT` and `DELETE`
  `/locations/{id}/positions/{id}`); the `update_position` and
  `delete_position` tools removed on 2026-09-10 called a V1 path that does
  not exist. The V2 `PUT` clears a description it is not sent, so the change
  is merged onto a fresh read. A repeated delete answers "already deleted".
- **`service_categories_update`** renames a service category or changes its
  sort weight; V1 needs the title on every call and keeps the weight and
  team members a call leaves out. V2 has no service category write. Creating
  categories stays with `onboarding_add_categories`.
- All three ask for confirmation first; the changes show before → after and
  are refused if the position or category changed after that.

### Added — changing an inventory document and paying a product receipt

- **`inventory_update_document`** changes a product sale, product receipt or
  write-off after it was recorded: its date (every line moves with it) and
  comment, the quantity, unit price or discount of a line, lines added
  (priced like a new operation) and lines removed. Stock follows at once. A
  changed line is sent back whole, so its Supplier, team member and comment
  stay; Altegio clears what a line update leaves out. Lines of an appointment
  and removing every line are refused, and the inventory is never changed
  (Altegio would relabel the document and leave the stock where it was). The
  confirmation shows every line before → after and the new total, and the
  change is refused when the document or its lines moved after that. Line ids
  come from `inventory_list_operations` with `document_id`.
- **`inventory_pay_document`** pays a product receipt to its Supplier: a
  financial transaction under the "Product purchase" item (or another expense
  item), linked to the document, for the amount due unless another amount is
  given. It is refused once the receipt is paid in full, for more than the
  amount due, or when the same payment was just recorded.
  `financial_transactions_delete` now deletes such a payment; the document
  and its stock stay.
- Both run on the documented V1 routes, ask for confirmation first, and are
  served on `/pro/finance` and through the dispatcher on `/pro`.

### Added — the product catalog: products and categories, with a duplicate check

- **`products_create`** creates up to 25 products in one confirmed call
  — the new lines of a supplier invoice — with category, sale and cost price,
  sale and consumable units (by id or short title, such as `pcs` or `ml`),
  article number and barcode. Each line is checked against the existing
  products first: a same barcode, article number or title refuses the call,
  or with `skip_existing` only skips that line, so a repeated confirmed call
  creates nothing twice. Stock is not changed.
- **`products_update`** changes a product — name, category, prices, units,
  article number, barcode, receipt name, comment, critical and desired stock —
  and sends the rest back unchanged; a unit change carries the conversion
  rules Altegio needs once stock has moved. **`products_archive`** archives a
  product, naming the stock it still holds; a repeat answers "already
  archived".
- **`product_categories_list`, `_create`, `_update`, `_delete`** manage the
  product categories. Units are named by short title or id and resolved from
  V2's unit list, instead of guessed from existing products; that list stays
  an executor read (`api_call_operation` `list_product_units`), and similar
  product names stay with `products_search`.
- Every write asks for confirmation first; changes show before → after and
  are refused if the product or category moved after that. The writes run on the
  documented V1 routes (V2 reads products, categories and units but writes
  none) and send float fields with a decimal point, which V1 requires
  (`10.0`, not `10`). The new tools are served on `/pro/finance` and reached
  through the dispatcher on `/pro`; the flat `/pro/full` list keeps
  `product_categories_list` only.
- `src/generated/catalog.json` is rebuilt against the current specification.

### Fixed — `api_call_operation` says what a payroll 416 means

- **A payroll period read that no payroll scheme covers is explained.** Altegio
  answers `search_team_member_period_salary` with HTTP 416 when no payroll
  scheme applies to the team member in the period, which its spec does not
  document. `api_call_operation` returned only "Failed … (HTTP 416)" and the
  API's message, with no next step. It now says that the request is valid,
  that the same team member and period give the same answer, and to report no
  payroll; it names `payroll_get_calculation`, which reports the case with the
  period's settlements.
- **The overlay field `failures`** maps an error status of an operation to that
  sentence, for any status a number alone gets wrong.

## [0.7.0-alpha.0] - 2026-10-21

### Changed — `initialize` names the build's commit

- **`serverInfo.version` carries the commit** a build was made from as semver
  build metadata, for example `0.7.0-alpha.0+119c705a8b9e`, so a hosted
  rollout can be checked over MCP. A build without a commit reports the
  package version alone.

### Fixed — search ranking, a quantity guard's wording, where secrets go

- **`tools_search` ranks the tier a query asks for first** among matches
  about as good: "membership type details" or "client visit history" ranks
  the read first, "delete an appointment" the deletion. It matches singular
  and plural forms alike: "unlink service from team member" finds
  `services_unlink_team_member`.
- **`visits_add_product` says what `expected_current_quantity` counts:**
  the product's visit items on this appointment only. It said "on the visit",
  so an agent that counted the product on every appointment of a visit could
  be refused as stale.
- **The live suites' secrets reach only the step that runs them**, not the
  install steps before it.
- **The eval runner hands the user token to hosts through their
  environment**, never in their arguments or the files they are given.

### Changed — the dispatchers run only what a view does not list

- **A dispatcher refuses a tool its view lists**, whatever the tier, and says
  to call it directly. A host's allow, ask or deny setting for a listed tool —
  `appointments_delete`, say — now holds: it can no longer be side-stepped
  through the tool's dispatcher. `tools_search` gives a listed match no
  `call_with` and says it is in the tool list.
- **stdio no longer lists the dispatcher.** Its unfiltered view lists every
  tool, so the dispatcher had nothing left to run.
- **The tiers are described as they are.** `tools_call_write` runs changes
  that delete nothing; `tools_call_destructive` runs deletions and changes
  that are hard to undo. "Delete or overwrite nothing" was untrue of every
  update the write tier runs, `schedules_update` among them.
- **Each view's server instructions say only what is true there.**
  `/pro/readonly` no longer describes booking or write confirmations, and
  only the flat listing of the default view names the narrower addresses for
  hosts that cap tools.
- **Gated on the tool-selection eval** (Codex, 32 tasks × 3): `/pro` passed
  89/96 and `/pro/full` 78/96, against 87/96 and 79/96 before. No dispatcher
  call named a listed tool. ADR-001 D3 has the amendment.

### Fixed — a location missing from the location list gets its own time zone

- **Finance dates and writes use the location's own time zone** when the
  location list omits that location. Before, its dates showed in the server's
  time zone, and finance writes and payroll payouts were refused for it.
- **The report-builder live tests are marked as a known upstream defect**, so
  the nightly live run fails on new defects only.
- **`tools_search` keeps the maximum of its `limit`** whichever module loads
  first.

### Changed — `/pro` lists the compact listing; the flat list moves to `/pro/full`

- **`/pro` lists 37 tools in 50,528 bytes**, against 96 tools and 121,576
  bytes before: the base tools, the most used tools — the twenty of
  `/pro/compact` and the ten next most called on interactive hosts
  (`services_create`, `clients_lookup`, `events_book_clients`,
  `services_link_team_member`, `payroll_get_calculation`,
  `memberships_create_type`, `team_members_link_services`,
  `memberships_get_type`, `schedules_create`, `financial_transactions_list`),
  about 96 % of interactive calls — and the dispatcher. The address does not
  change for anyone.
- **`/pro` reaches more than before.** Everything it listed, plus the analytics
  pack and the low-use groups it had demoted, through `tools_search` and the
  dispatcher. Access management and password login stay off it.
- **A tool called by name runs whether `/pro` lists it or not**, past the same
  validation, scope and confirmation: hosts that cached the old list and
  scripts that call tools by name keep working.
- **`https://mcp.alteg.io/pro/full`** (`/mcp/full`) serves the flat list `/pro`
  served until now, byte for byte, with no dispatcher: for gateways and
  scripts that want every tool up front.
- **`/pro/compact`** serves the same listing as `/pro`.
- **`MCP_DEFAULT_VIEW`** (`compact` | `full`, default `compact`) sets what
  `/mcp` lists for a deployment; `full` turns it back without a code change.
- **Gated on the tool-selection eval** (Codex, 32 tasks × 3): `/pro` passed
  87/96 and `/pro/full` 79/96, at the same input tokens per run. Every task
  whose tool `/pro/full` does not list passed on `/pro` only (11/12 against
  0/12), and no dispatched call named the wrong tier. ADR-001 D3, step 3, has
  the breakdown.

### Added — a destructive tier for the dispatcher

- **`tools_call_destructive`** runs tools annotated `destructiveHint: true`
  (deletions, cancellations, unlinks, list replacements).
  **`tools_call_write`** now runs only changes that delete or overwrite
  nothing, and is annotated `destructiveHint: false`. Each dispatcher refuses
  a tool of another tier and names the one that runs it, so a host can
  approve reads, or reads and ordinary writes, without asking and still stop
  before a deletion. `tools_search` names each tool's dispatcher.
- **What restricts an agent is unchanged:** `/pro/readonly` and the token's
  scope, enforced by the server. A host's per-tool allow and deny toggles see
  the dispatchers, not the tools run through them.

### Added — `/pro/compact` and a curated-tool dispatcher

- **A compact address**, `https://mcp.alteg.io/pro/compact` (`/mcp/compact`
  locally). Its `tools/list` carries 26 tools in 36,194 bytes, against 96 tools
  and 121,576 bytes on `/pro`: the base tools, the most used tools (about 95 %
  of `/pro` calls over 22 days) and three new tools that reach everything
  else.
- **`tools_search`** finds a tool by the task in the user's words, or by a
  name a result mentioned, and returns its description, input schema and the
  dispatcher that runs it.
- **`tools_call_read` / `tools_call_write`** run a tool by name with its
  arguments. The tool's own validation, token scope and confirmation apply,
  exactly as on a direct call; a confirmation is repeated through the same
  dispatcher with the token inside `arguments`. `tools_call_read` runs reads
  only, so a host may approve it without asking.
- **It reaches more than `/pro`.** Everything `/pro` lists, plus the groups
  `/pro` leaves out for its size: the analytics pack, the onboarding wizard,
  client files, event duplication patterns, membership freeze, balance and
  validity changes, membership type archive and delete, and booking form
  create and delete. Access management stays off it, as on `/pro`.
- `/pro` and every other address are unchanged. The `tool_call` log names a
  dispatched call by the tool it ran, with `via` set to the dispatcher.
- **Tool-selection evals** (`npm run eval`, `evals/`) run realistic requests
  through a real MCP host against a local server, once per view, and score
  whether the agent reaches the right tool with arguments it accepts. Writes
  are chosen and scored under a read-only grant, never run. On Codex, 28 tasks
  × 3 samples: every task whose tool `/pro` lists passed on both addresses
  (72/72), and the four whose tool it does not passed on `/pro/compact` only
  (12/12 against 0/12), at about the same tokens per run. ADR-001 D3 has the
  breakdown.

### Fixed — payments Altegio does not keep, inventory dates and directions

Found by the live suites on a test location and checked there after the fix.

- **`visits_add_payment` refuses a waiting or no-show appointment** before
  anyone is asked to confirm. Altegio answered such a payment as recorded and
  then kept nothing, so the tool reported a payment that did not exist and a
  repeat went through. Paying a confirmed appointment whose time has passed
  marks it arrived; the confirmation and the result now say so. The result is
  what a fresh read of the visit shows, not the payment route's answer.
- **`inventory_create_operation` refuses a repeat near midnight.** The
  operations list files a line by its UTC day, so the guard missed a repeat
  between the location's midnight and UTC's and recorded a second document.
  The list is now read for the UTC days that cover the location's.
- **`inventory_list_operations` keeps the location days asked for**, which it
  missed or overshot near midnight, and gives each line's time in the
  location's offset instead of the server's (`+04:00` on a Prague location
  read two hours early). A page can hold fewer lines than `page_size` and
  still say more follow.
- **A write-off or sale result says the stock went out** (`direction: "out"`,
  `−1 pcs`); it said `in`.
- **`financial_transactions_delete` refuses a transaction that is not there**
  (or that a payment or document recorded) before asking to confirm.

### Changed — one visit port, one failure mapping, one guarded write

- **`visits_add_product` and `visits_remove_product` bind the confirmation to
  the appointment as shown.** A confirmed call is refused, before anything is
  saved, when the appointment changed after the confirmation was shown, as
  `appointments_set_consumables` and `financial_transactions_update` already
  were. Before, the save guarded only the moment between its own reads.
- **An expired session on a hosted view no longer points at `auth_login`**,
  which hosted views do not serve: the text says to sign in again in the MCP
  client. Stdio and deployments that serve password login keep the
  `auth_login` wording. This reaches texts that end up in a result without the
  tool's own error handling, such as a per-item error of a batch or a
  read-back warning.
- Group event refusals also quote the API's field errors; a 403 on an event
  says "access to group events in this location".
- Internal: the visit, its payments and its product lines are one `VisitsApi`
  port; finance, visit, inventory and memberships share one V1 request path
  and one failure mapping; backend class names and paths are out of the code
  comments.

### Changed — `visits_add_product` and `visits_remove_product` lift three refusals

- **Group event places.** A client's place in a group event takes a product
  sale and its undo. Only that appointment is saved, with its service and seats
  as they are; the event and its other clients do not change. An event
  appointment with more than one service line is still refused, since Altegio
  saves one only with exactly one.
- **Visits that already hold a gift card or membership.** Those visit items are
  sent back with their numbers and activation dates, unchanged, instead of
  refusing the save. Selling a gift card or membership, and taking off the item
  that issued one, stay refused.
- **Visits with other appointments.** Altegio saves the product items of the
  visit's other appointments again from their stored amounts. The save goes
  ahead when none of them carries a loyalty discount, which that re-save would
  apply a second time, and refuses only then. The result reports any of their
  product items that changed.
- The confirmation says which of these the save involves. Group event places
  and memberships were checked live on a test location; the other-appointment
  case and gift cards are covered by unit tests only, since the test location
  keeps each appointment in a visit of its own.

### Added — `payroll_record_payout`

- **Record a payout to a team member.** A payout is a financial transaction
  paid from an account or cash register under the location's personnel
  payment item, naming the team member — what Altegio counts as paid in the
  settlements with them (`payroll_get_calculation`). Served on `/mcp` (hosted
  `https://mcp.alteg.io/pro`) and `/mcp/finance`; scope `finance:write`.
- The personnel payment item is chosen when the location has exactly one;
  with several, the call asks for `payment_item_id`, and a payment item of
  another category is refused, since it would not count in settlements.
- It asks for confirmation first, showing the payment item and the
  settlements of the payout's month so far, and refuses before asking anyone
  when no single personnel payment item fits. Like
  `financial_transactions_create`, it refuses an identical transaction
  recorded within the last ten minutes. The result shows the settlements after
  the payout; `financial_transactions_delete` undoes it.
- Fund transfers between accounts and cash registers are not built: no
  documented operation records one (a financial transaction names a single
  account or cash register).

### Changed — a lighter `tools/list` on every view

`/mcp` goes from 125,389 to 119,604 bytes (−5.8 KB) with the same 95 tools,
and every other view shrinks too (`/mcp/readonly` −3.5 KB, `/mcp/ops` −3.1 KB,
`/mcp/finance` −3.0 KB). The budgets in `src/tools/listing-budget.ts` drop
with them. Nothing a tool accepts or refuses changes.

- The listing no longer repeats two rules the server enforces anyway:
  `additionalProperties: false` is dropped at every depth (it was already
  dropped at the top), and `minimum: 1` on integer ids, `*_ids` items, `page`
  and `page_size`. A zero id or an unknown key is still refused, with the rule
  named. The definitions keep both.
- `confirmation_token` is described as "From confirmation_required, after the
  user agreed."
- Descriptions that only restated an enum lose that part: the membership
  validity `unit`, the appointment `status`, the attendance `target_status`
  and the client-search `match`. `appointments_create` no longer repeats in
  prose that `session_length` is required.
- `appointments_list_tags`, `appointments_create_tag` and the
  `appointments_update` `color` are shorter; `api_search_operations`
  `include_preview` no longer names a backend version.

### Changed — exact money, checked against the location currency

ADR-001 §5 rule 4 is amended: money stays in major units of the location's
currency at the tool surface, and the conversion to V3 minor units belongs to
the V3 adapter. No argument or result shape changes.

- **Money arguments follow the currency's exponent.** `visits_add_payment`,
  `client_accounts_deposit`, `financial_transactions_create` and `_update`,
  `inventory_create_operation` (`unit_price`), `memberships_create_type` and
  `_update_type` (`price`, `online_sale_price`) and `services_create` and
  `_update` (`price_min`, `price_max`) refuse more decimals than the location's
  currency takes: whole numbers for JPY or ISK, two decimals for CZK or EUR,
  and two for three-decimal currencies such as KWD, since Altegio stores two
  decimals for every currency. They said "at most two decimals" or nothing
  before. A payment of the amount due Altegio reported is accepted at its two
  stored decimals in any currency. The finance tools refuse before anyone is
  asked to confirm.
- **Exact money at the ports.** Finance, inventory and membership port writes
  carry a `Money` value (integer minor units, exponent, currency) instead of a
  JS number; the V1 adapters send the major amount. Visit totals, page sums,
  inventory and visit-product line totals are computed in minor units, so
  float drift no longer decides a rounding (3 × 0.35 less 50 % is 0.53, not
  0.52; 1.005 rounds to 1.01).

### Changed — six low-use groups leave the default view

`/mcp` (hosted `https://mcp.alteg.io/pro`) no longer lists 26 tools that
carried 0.27 % of its calls over 22 days (442 of about 164,600). They are not
removed: each group is still served on its view, and on stdio.

| Group                                           | Tools                                                                                                                                                  | Now on                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Onboarding wizard                               | all 12 `onboarding_*`                                                                                                                                  | `https://mcp.alteg.io/pro/onboarding`                                     |
| Event duplication patterns                      | `events_list_duplication_strategies`, `events_create_duplication_strategy`, `events_update_duplication_strategy`, `events_delete_duplication_strategy` | `https://mcp.alteg.io/pro/ops`                                            |
| Client files                                    | `clients_list_files`, `clients_upload_file`                                                                                                            | `https://mcp.alteg.io/pro/ops`                                            |
| Membership freeze, balance and validity changes | `memberships_freeze`, `memberships_unfreeze`, `memberships_set_balance`, `memberships_set_validity`                                                    | `https://mcp.alteg.io/pro/marketing` (freeze and unfreeze also on `/ops`) |
| Membership type archive/delete                  | `memberships_archive_type`, `memberships_delete_type`                                                                                                  | `https://mcp.alteg.io/pro/marketing`                                      |
| Booking form create/delete                      | `booking_forms_create`, `booking_forms_delete`                                                                                                         | `https://mcp.alteg.io/pro/catalog`                                        |

- `/mcp` goes from 121 tools and 148,185 bytes of `tools/list` to 95 tools and
  125,389 bytes; its budget drops from 155,500 to 132,000.
- A model on `/mcp` is pointed at them: the default view's `initialize`
  instructions name each group and its address; `booking_forms_list`,
  `memberships_list_types`, `events_duplicate` and `clients_add_comment` name
  the tools with a "served on" address; a call to one on `/mcp` is refused with
  the address that serves it; the `onboarding_walkthrough` prompt says where its
  tools are.
- `/mcp/readonly` and every facet are unchanged.
- **Removed: `MCP_DEFAULT_FACET_EXCLUDE_ONBOARDING`.** The onboarding wizard is
  now off `/mcp` in every deployment, so the switch has nothing left to do.

### Fixed — visit payments and visit products carry the confirmation's key

- `visits_add_payment` and `visits_cancel_payment` now hand the confirmed
  call to their use cases, so the idempotency key derived from the
  confirmation reaches the finance port, as `financial_transactions_*` and
  `client_accounts_deposit` already did.
- `visits_add_product` and `visits_remove_product` do the same: the visit
  product port's writes take the optional `idempotency_key` too. The V2
  adapter ignores it; a V3 adapter sends it as `Idempotency-Key`.

### Breaking changes — visit, finance and inventory tools follow the product glossary

The owner decided on 2026-10-20 that there is no "bill": the visit itself is
what the client pays, as in the V3 contract. Its lines are **visit items**, its
money is the **amount due** and the **payments**, and what is printed for it is
its **printed receipt**. The visit tools are a few days old, so their fields
are renamed now rather than aliased.

- **`visits_get`, `visits_add_payment`, `visits_cancel_payment` output:**
  `lines` → `items`; `payments[].bill_line_id` → `payments[].visit_item_id`
  (the V3 names).
- **`visits_add_product` output:** `added_line` → `added_item`, `line` →
  `item`, `bill` → `visit_amounts`, `product_lines` → `product_items`.
- **`visits_remove_product`:** input `line_id` → `visit_item_id`; output
  `removed_line` → `removed_item`, `line_before` → `item_before`, `line` →
  `item`, `bill` → `visit_amounts`, `product_lines` → `product_items`.
- **`financial_transactions_list_payment_items` `category`** now uses the
  Altegio UI's names: `administrative` → `operational`, `miscellaneous` →
  `other_expenses`, `income` → `revenue`. `prime_cost`, `commercial`,
  `personnel`, `taxes_and_fees` and `unknown` are unchanged.
- **`suppliers_list` → `suppliers_and_partners_list`**, like
  `accounts_and_cash_registers_list`: Suppliers and Partners are one concept.
  The former name still runs as a call alias (logged as `alias`) but is no
  longer listed.

Text the model reads changes with them:

- Every visit tool, its results, refusals and confirmations speak of the visit,
  its visit items, amount due, payments and printed receipt; "bill" is gone
  from the server's own text, apart from Bills of Materials.
- `inventory_create_operation` asks for the cost price of a receipt, not a
  "purchase price"; the services tools' `prepaid` argument is described as an
  online advance payment; the no-show playbook speaks of advance payments.
- The `altegio://docs/glossary` resource adds the visit-as-billing-object rule
  and **Visitor** (the person, pet or vehicle an appointment is for), **Visit
  item**, **Printed receipt**, **Product marking** and the category names;
  **Combined service** replaces "Package" (never Package, Complex or Composite
  service).
- `src/generated/catalog.json` is rebuilt against the current specification,
  which also brings in its V3 OAuth wording.

### Changed — back-office finance on `/mcp`; a byte budget per view

- **Back-office finance joins the default view.** `financial_transactions_list`,
  `financial_transactions_create`, `financial_transactions_update`,
  `financial_transactions_delete`, `financial_transactions_list_payment_items`
  and `payroll_get_calculation` are now served on `/mcp` (hosted
  `https://mcp.alteg.io/pro`) as well as on `/mcp/finance`. Before this, an
  owner on the default address could record a payment or a stock receipt but
  had no way to record an expense. `/mcp/finance` and `/mcp/readonly` do not
  change; the analytics pack stays off `/mcp` except `analytics_get_overview`.
- **A byte budget replaces the "under 40 tools" rule (ADR-001 D3).** Every HTTP
  view's `tools/list` has a budget in `src/tools/listing-budget.ts`: its
  measured size plus about 5 %. The tests and `npm run surface:check` fail
  when a view grows past it. `docs/architecture/tool-surface.md` now prints
  every view's size and share of its budget. `/mcp` is 148,042 bytes for 121
  tools (budget 155,500) and is headed for 100,000 bytes or less. Which rarely
  used packs move to their facet is the product owner's decision.
- ADR-001 §1.3 records the October 2026 host landscape: Claude Code and
  claude.ai connectors defer HTTP connector tools, Cursor's dynamic context
  discovery, ChatGPT loading the full list, GitHub's toolset paths and
  read-only address, and Atlassian's discover/execute with 21 primary tools.

### Fixed — replay and lost-update guards on stock and money writes

- **`inventory_create_operation` refuses a repeat.** The confirmation token is
  valid for its arguments for ten minutes and is not single use, so a repeated
  confirmed call recorded a second receipt, write-off or sale and moved stock
  again. The tool now refuses when an identical operation — same kind,
  inventory, lines, quantities, prices, date and comment, and the same client
  of a sale or Supplier of a receipt — was recorded within the last ten
  minutes (or, with a `date`, at that minute), naming the document. A genuine
  second one is recorded with a comment that tells the two apart. The check
  also runs before the confirmation, so nobody is asked to approve a repeat.
  A duplicate check was chosen over an `expected_stock` per line: it needs no
  extra read from the model, and stock that other sales move meanwhile would
  refuse genuine calls.
- **Version binding for read-modify-write tools.** `appointments_set_consumables`
  and `financial_transactions_update` re-read before they write; their
  confirmation now carries a version — a hash of exactly what it showed (the
  consumables before and after, the Bill of Materials and the attendance; the
  transaction's fields) — and the write is refused with a re-read hint when the
  state has moved since. A confirmed `replace: true` no longer drops a line
  added after the person approved, and an update no longer overwrites a change
  made in between. `financial_transactions_update` now shows the transaction
  and the change in its confirmation, and refuses an update that changes
  nothing before anyone is asked.
- **Token wording.** The confirmation says the token is "valid for these
  arguments until <time>" instead of "for this call only", and ADR-001 D8 no
  longer calls it one-time; it records that money and stock writes carry their
  own replay guards.
- **Idempotency seam for V3.** Every write method of the finance and inventory
  ports takes an optional `idempotency_key`, derived from the confirmation (a
  hash of the tool name, the canonical arguments and the token's expiry), so a
  repeat of one confirmed call carries the same key. The V1 adapters ignore it;
  a V3 adapter sends it as `Idempotency-Key`.
- The consumables result no longer prints "every line has a new line id:" when
  no line remains.
- An opt-in live suite (`replay-guards-live`) drives both guards through the
  token path on a disposable location and cleans up after itself.

### Fixed — visit products: visitors, custom fields and refusal messages

- **Arrival-required custom fields no longer block every sale and removal.**
  Altegio checks each save of an arrived appointment against the custom
  fields the location requires on arrival, counting only the values the save
  sends. `visits_add_product` and `visits_remove_product` sent none, so at
  such locations every call on an arrived appointment failed. They now read
  the appointment's custom field values and send them back unchanged whenever
  the appointment is or becomes arrived. When the user may not read them, the
  confirmation says so, and a refusal names the missing right.
- **Appointments for a visitor are supported.** The visitor — the person, pet
  or vehicle the appointment is for — is sent back with its type and checked
  after the save; an absent type would have turned a pet or a vehicle into a
  person. The refusal of "walk-in visitor" appointments, which also used the
  wrong term, is gone.
- **Refusals name their cause.** A refused save is no longer always explained
  as a printed receipt or a pending advance payment. A required custom field, a
  group event's single service or capacity, a gift card or membership number,
  activation date or archived type, a printed receipt and a pending online
  advance payment each get their own message; anything else says Altegio
  refused, quotes its message and lists the common causes.
- **The personal discount.** The sale confirmation says that a large sale can
  raise a spend-based personal discount for good, and that
  `visits_remove_product` does not lower it again.
- Wording follows the glossary: combined service, advance payment, product
  marking codes, visitor.

### Added — `visits_remove_product`: take a product off a visit

- **`visits_remove_product`** is the undo of `visits_add_product`: it takes a
  product line off an appointment's visit bill, or lowers its quantity
  (`quantity` omitted takes the whole line). The product returns to the line's
  inventory at once; payments already recorded are not changed, and the result
  says when the bill becomes overpaid.
- **Guards.** The caller names the line (`line_id`, from `visits_get` or the
  `visits_add_product` result) and states its current quantity
  (`expected_current_quantity`), so a repeated confirmed call cannot take off
  twice. Refused before anyone is asked, like the sale: group event
  appointments, a printed bill, an appointment that is not arrived or
  confirmed, gift card and membership lines, a visit whose other appointments
  sell products, appointments whose visitor or combined service does not read
  back. Lines in the consumable unit are refused, and a line with product
  marking codes is taken off whole.
- **Confirmation and result.** `destructiveHint: true`; the confirmation shows
  the line before and after and the stock that returns to the inventory. The
  result reads the line, the stock and the bill back after the save, and
  reports any other change to the appointment as an error. It runs on the same
  guarded read-modify-write of the V2 appointment save as the sale.
- Scopes `inventory:sell` and `appointments:write`; served on `/mcp`,
  `/mcp/ops` and `/mcp/finance`.

### Added — `visits_add_product`: sell a product on a visit

- **`visits_add_product`** sells a product on an appointment's visit bill the
  way the appointment window in Altegio does: a product already on the
  appointment gets its quantity raised (decimal sale units allowed); otherwise
  a line is added at the product's sale price in its sale unit, sold by the
  appointment's team member, with the client's personal discount, from the
  highest-ranked inventory for sale that holds the product. Inventory, team
  member and discount can be overridden; product marking codes are optional.
- **Guards.** The caller states the quantity already on the bill
  (`expected_current_quantity`), so a repeated confirmed call cannot sell
  twice. A waiting appointment is marked arrived only with
  `mark_arrived: true`, and the confirmation says what that triggers. Refused
  before anyone is asked: group event appointments, a printed bill, a no-show,
  gift card and membership products or lines, a visit whose other appointments
  sell products, appointments whose visitor or combined service does not read
  back.
- **How it saves.** It runs on the V2 appointment save the web app uses, which
  replaces the whole appointment: the appointment is read with every include,
  read again right before the save (refused if anything changed), sent back
  key by key with the one line added or raised, and read back. A change to the
  start time, team member, services or anything else is reported as an error;
  the line is returned as saved, after loyalty programs, with the bill total
  and the currency. The tool moves to V3 `addVisitItem` once it is served.
- Scopes `inventory:sell` and `appointments:write`; served on `/mcp`,
  `/mcp/ops` and `/mcp/finance`. The catalog now includes the V2
  `save_attendance_appointments` operation.

### Changed — financial transactions point at `suppliers_list`

- `supplier_id` on `financial_transactions_create`, `_update` and `_list`
  now names `suppliers_list` as its source, and so does the hint of a refused
  transaction write. `suppliers_list` describes Suppliers and Partners as the
  counterparties a location pays or is paid by and says its id is the
  `supplier_id` of a financial transaction as well as of a product receipt.
  No new tool: `suppliers_list` is already served on `/mcp/finance`.

### Added — inventory, products and appointment consumables

- **Reads.** `inventory_list` (a location's inventories, with the default ones
  for sales and for consumables), `products_search` (by name, article number
  or barcode, or by id; sale price, cost price, units and stock per inventory),
  `inventory_list_operations` (product lines of inventory operations by date
  or document), `suppliers_list` (Suppliers and Partners, filtered by name)
  and `inventory_list_bills_of_materials` (each service's consumption recipe,
  or the one a team member applies to a service).
- **`inventory_create_operation`** records a product sale, product receipt or
  write-off as one document in one call. Products are named by id or by text
  that must match exactly one product; units, prices and the inventory default
  sensibly, and every line total is quantity × price minus the discount,
  computed before the confirmation shows it. No payment is recorded.
  Consumption outside an appointment and transfers between inventories are not
  offered: the operation endpoint refuses both.
- **`inventory_delete_document`** deletes an inventory operation document and
  reverses its stock; the confirmation lists what comes back. A payment
  recorded for it stays.
- **`appointments_get_consumables` / `appointments_set_consumables`.** The
  read keeps only the asked appointment (the API returns the whole visit) and
  says whether the consumables have moved stock yet (only once the
  appointment is marked arrived). The write is read-modify-write: it changes
  the products given, keeps the rest unless `replace` is set, shows before →
  after in the confirmation, and refuses when another appointment of the visit
  has the same service, because Altegio would store the lines on both.
- **Confirmations can show detail.** A confirmation may carry lines read from
  the API under the consequence (the priced lines of an operation, the lines a
  deletion reverses, the before → after of a list), and a call that would be
  refused anyway is refused before anyone is asked.
- **Where they are served.** All nine on the default view; the inventory pack,
  `products_search` and `suppliers_list` on `/mcp/finance`; the consumables
  pair and `products_search` on `/mcp/ops`. Scopes: `inventory:read` for
  the reads, `inventory:operate` plus `inventory:sell` for
  `inventory_create_operation` (one tool records sales and the other kinds),
  `inventory:operate` for deleting a document, `finance:read` for Suppliers,
  and the appointment scopes plus the inventory ones for consumables.
- **Glossary.** An Inventory section: inventory operations, documents,
  product receipt, consumable, Bills of Materials, sale price, cost price.

### Added — visit payments, client accounts, financial transactions and payroll

- **A visit's bill and its payments.** `visits_get` reads the bill of an
  appointment's visit: lines, recorded payments, held advance payments, the
  total, paid and due amounts, and every way the bill can be paid now with the
  most each can pay. `visits_add_payment` records one payment (an account or
  cash register, a client account, a loyalty card or program, a gift card, a
  membership, or a held advance payment) and needs the `expected_amount_due`
  read just before, so a replayed call is refused once the bill has changed.
  `visits_cancel_payment` cancels one payment by its id.
- **Client accounts.** `client_accounts_list_for_client` reads a client's
  accounts and balances; `client_accounts_deposit` tops one up (the `deposit`
  operation), received into one of the accounts and cash registers, guarded by
  the `expected_balance` read just before.
- **Accounts and cash registers.** `accounts_and_cash_registers_list` lists the
  internal tills and payment accounts, with cash or non-cash settlement.
- **Financial transactions** on `/mcp/finance`: `financial_transactions_list`
  (a date window of up to 366 days, filtered by account, client, team member or
  supplier, paged), `financial_transactions_create`, `financial_transactions_update`
  (merges the changes into the stored transaction) and
  `financial_transactions_delete`. Update and delete refuse a transaction a
  visit, a product sale or a deposit recorded, and create refuses an identical
  transaction recorded a moment earlier. `financial_transactions_list_payment_items`
  lists the payment items with their income or expense category.
- **Payroll.** `payroll_get_calculation` reads a team member's payroll for a
  period (services, product sales, bonuses, penalties, the amount), the
  settlements balance and the saved calculations; a team member without a
  payroll scheme reads as no calculation rather than an error.
- **Money conventions.** Amounts are in major units, as the bill reads, next to
  the location's ISO currency code on every value. Every write that records,
  moves or deletes money asks for confirmation. Datetimes are in the location's
  own offset.
- **Views.** The bill, payments, client accounts and the accounts list join
  `/mcp`, `/mcp/ops` and `/mcp/finance`; financial transactions and payroll are
  served on `/mcp/finance` only.

### Changed — agents are pointed at `feedback_submit` when it matters

- **A nudge where the defect shows.** A failed call whose cause looks like a
  defect — an API 5xx answer or an error no typed class describes — ends with
  one sentence pointing at `feedback_submit`, and so does an operation search
  that matches nothing. Validation, access, 4xx and transient failures (a
  timeout, an unreachable API) do not, so agents are not prompted to report
  their own mistakes. The `tool_call` line carries `feedback_nudge: true` when
  it was added.
- **No approval round-trip.** The description is under half its former length
  and tells the agent not to ask the user first, only to mention the report.
- **Who reported.** The event adds `principal` (the same non-reversible
  per-user key the server uses for stored state) and `model`, the optional
  model name the agent gives, reduced to a log-safe token.
- **A report limit.** 5 reports per 10 minutes per signed-in user, else per
  session; a refused report is an `isError` result and a `tool_call` line with
  `error_class: "rate_limited"`.

### Added — `feedback_submit`: agents report bugs and missing capabilities

- **`feedback_submit`** records a report from the agent: `kind` (`bug` or
  `feature_request`), a one-line `summary`, the `goal` the user had, and
  optionally the `tool` or catalog `operation_id` involved, the `location_id`,
  what was `observed` and `expected`, the `error_text` and the `impact`
  (`blocked`, `workaround`, `minor`). Free text is bounded (200 characters for
  the summary, 1,000 per field, 2,000 for the error) and masked: emails, phone
  numbers in phone shapes, bearer tokens and `token=`/`password=` values.
  Ids, dates and amounts stay. The result is a report id; the text is not
  echoed.
- **The sink is the server log.** Each report is one `agent_feedback` event
  (logger `agent-feedback`) with the correlation fields of the same call's
  `tool_call` line — `request_id`, `route`, `transport`, `session`,
  `client_name`, `client_version` — so a report joins the calls around it. A
  reported operation also says whether the catalog documents it
  (`reported_operation_documented`).
- **Served everywhere.** It is a base tool (every facet and the default view)
  and `readOnlyHint: true` (the read-only view); `TOOL_SCOPES` maps it to no
  scope, so a read-only grant can still report. The server instructions say
  when to use it and that it is not for the user's own complaints; the other
  sentences were tightened to keep every view under 1,900 characters.

### Changed — the analytics data model says how tool results combine

- `altegio://analytics/data-model` gains a section on combining tool results:
  the ids that join one tool's rows to another's (client, team member,
  service, location; each field path is checked against the tool's output
  schema), what one item of `appointments_list`,
  `analytics_get_client_sales`, `clients_get_segment_report` and
  `analytics_get_team_member_sales` means, and how to read a paged result to
  its end. Each fact was checked live on locations 4564, 720441 and 703092:
  arrived appointments' `services[].cost` add up to the overview's services
  revenue and, per team member, to `services_revenue`; client-sales
  `totals.revenue` also counts sales to no client; `first_visit_date` is the
  first arrived visit.
- Multi-location guidance no longer says to add the numbers up. An owner's
  locations can have different currencies (CZK, PLN and UAH on the test
  locations), so amounts are added only within one currency.
- The playbook states once that a figure the tool rows can compute is not
  unavailable; the coverage gaps for custom dimensions and cohorts point to
  computing them in code instead of naming a gap.
- Every `page_size` states its maximum in words (`Items per page. At most
100.`): hosts that render a schema as a code signature drop `maximum`, and a
  larger page size is refused.

### Fixed — service profitability reads the right columns again

- Altegio added a "Membership discount" column after the count to the service
  profitability report (between 2026-10-14 and 2026-10-16), which moved every
  later column one place right. `analytics_get_service_profitability` read
  cells by position, so it reported the revenue as `consumables_cost`, zero
  `cash_or_card_revenue` and `contribution_result`, the profit as
  `revenue_share_percent` and the discount as `loyalty_points`, for every
  location. The money columns are now found from the payroll cell, which the
  report marks in every interface language, so both layouts read correctly.
  A row in any other layout is refused as a changed report instead of being
  misread. The new column itself is not served yet.

### Fixed — an appointment's total_cost counts each service line once

- `appointments_list` multiplied each service line's `cost` by its `amount`,
  but `cost` is already the line total after quantity and discount: two units
  at 200 with 10% off (`cost` 360) showed `total_cost` 720. `total_cost` is now
  the sum of the lines' `cost`.

### Fixed — revenue leakage counts a multi-unit service line once

- `analytics_get_revenue_leakage` multiplied each service line's final price
  by its `amount`, but the appointment list already gives it for the whole
  line: two units at 200 with 10% off (`cost` 360) counted 720 in the no-show,
  cancelled and not-marked-paid estimates, and 80 in observed discounts. A
  line now counts its final price once. Its reduction is the pre-reduction
  price less the final price, never below 0: 40 here. The pre-reduction price
  is `first_cost`, which the list also gives for the whole line (400 here), or
  the unit price times the quantity when `first_cost` is missing.
- `analytics_get_capacity_heatmap` revenue per scheduled hour and the leakage
  capacity estimate used the same line price and are corrected with it.

### Fixed — a page keeps the requested page size

- `appointments_list`, `services_list` and `memberships_list_types` cut a page
  over 40 KB to a smaller page size and counted `next_page` in that size. A
  caller that kept its own `page_size` while following `next_page` skipped
  items without an error: on location 720441 a loop at 100 was served pages 1,
  3, 7 and 15 of 50 and read 200 of 797 September appointments. A page that
  continues now holds exactly `page_size` items (at most 100); the text names
  the next request as `page=…, page_size=…`.

### Added — appointment tags and colors

- `appointments_create` and `appointments_update` take `tag_ids` and a `color`
  from the digital schedule's palette. The API silently drops any other color
  while answering 201, so the tools accept only the twenty palette colors;
  `color: null` and `tag_ids: []` remove them on update.
- `appointments_list` items carry `tags` (`id`, `title`, `color`) and `color`
  as `#rrggbb`; tag titles are fenced with the other free text.
- `appointments_list_tags` (paged, optional title `query`) and
  `appointments_create_tag` manage the location's appointment tags. Both are on
  the default view and the `ops` facet.

### Fixed — `appointments_update` sends a complete appointment

- The API replaces the whole appointment on update and refused every partial
  body with HTTP 422. The tool now reads the appointment first and resends its
  team member, services as priced, client, start, length, comment and status,
  so "pass only the fields to change" holds. Tags and color the call does not
  mention are kept. A change that keeps the slot (comment, status, tags, color)
  no longer fails when that slot has since become busy or unscheduled.

## [0.6.0-alpha.1] - 2026-09-30

### Fixed — every view names only what it serves

- A signed-out call on an HTTP view no longer tells the model to call
  `auth_login`, which those views withhold. It says the app the connection runs
  in signs it in. Stdio, and the staff deployment that serves password login,
  still name `auth_login`.
- `api_describe_operation` and `api_search_operations` name a curated tool as
  callable only where the view serves it. On the read-only view a write
  operation's curated tool comes with the addresses that serve it
  (`curated_tool_served: false` and `curated_tool_addresses` in the describe
  output, `tool_served: false` on the search hit). The authentication line
  names `auth_login` only where the view serves it.
- `appointments_preview_attendance` on the read-only view says where
  `appointments_apply_attendance` is served instead of telling the model to call
  it.
- A `tools/list` description that names a tool its view withholds ends with one
  sentence saying where that tool is served. The complete surface lists every
  description as authored.
- `memberships_get_type`, `events_list_services` and
  `events_list_duplication_strategies` no longer point at writing tools. The
  writing tools point at the reads instead: `memberships_update_type` at
  `memberships_get_type`, and `events_duplicate` at
  `events_list_duplication_strategies`.
- A test holds every `readOnlyHint` to the HTTP methods the tool is mapped to.
  POST searches that only read are named by operation.

## [0.6.0-alpha.0] - 2026-09-30

### Security

- Lockfile patch updates for published advisories: `ip-address` 10.7.2 and
  `fast-uri` 3.1.8 (runtime, through the SDK's rate limiter and `ajv`) and
  `brace-expansion` (development tooling only).

### Added — memberships

- A `memberships_*` pack of 13 tools. Membership types of a chain:
  `memberships_list_types`, `memberships_get_type`, `memberships_create_type`,
  `memberships_update_type`, `memberships_archive_type` and
  `memberships_delete_type` (confirmation first). Sold memberships:
  `memberships_list` (by id or creation period), `memberships_list_for_client`,
  `memberships_freeze`, `memberships_unfreeze`, and `memberships_set_balance` and
  `memberships_set_validity` (confirmation first). `memberships_list_chains`
  lists the user's chains with the membership rights in each, because types and
  sold memberships belong to a chain and a refusal is usually a missing chain
  right — a location's main chain is not necessarily one the user belongs to.
- The pack runs on V1: V2 has no membership operation. It is served on the
  default view and on `/mcp/marketing`; the reception tasks (a client's
  memberships, freeze, unfreeze) are also on `/mcp/ops`.
- `memberships_update_type` reads the type and sends every field back, since
  the API replaces it. After the first sale the API silently keeps price,
  validity, activation, sharing, balance and services; the tool compares the
  result and reports what was kept instead of claiming success.
- `memberships_archive_type` reads the type before switching the archive
  flag.
- New v3 placeholder scopes `chain_loyalty:read`, `chain_loyalty:configure` and
  `chain_loyalty:transact`, taken from the API team's scope catalog.
- Server instructions now name group events and memberships among the live
  domains.

### Fixed — group events, found by live writes on a test location

- `events_create` without `technical_break_minutes` makes the API add the
  location's default break after `duration_minutes` (60 minutes became 80).
  The descriptions said the break was always counted inside the duration; they
  now describe both cases, and the result names the added break. `null` is
  treated as "not given", which is what the API does with it.
- `events_list` reported `technical_break_seconds: null` for every event
  because it did not ask for the duration details; it now reports the break.
- `events_duplicate` returned bare copies without team-member and service
  names, without the break and without the time-zone offset. It now reads the
  copies back from the list and fences their names as untrusted text; if the
  read-back fails, the bare copies are still returned.

### Changed — the remaining V1 calls that V2 covers

- `positions_list`, `positions_create` and `appointments_delete` now call V2,
  following the rule that V2 is canonical and V1 serves only what V2 lacks.
  Live, the V2 position list matches the V1 list on every location checked.
  Positions now carry a description, which `positions_create` can set.
- `onboarding_rollback_phase` rolls back `positions` through the V2 delete
  instead of refusing. A position the API keeps (for example one still assigned
  to a team member) stays checkpointed.
- `team_members_list` stays on V1: the V2 list lacks the rating, the
  online-booking visibility and the dismissed flag the tool reports.
- Tool descriptions and resources no longer name API versions ("public V1",
  "pending V3") or the report source's internals; the executor's V3 preview
  marking is unchanged.

### Fixed — found by a production audit on real location data

- `events_list_dates` read "from today" as a refusal after midnight, because
  the API reads this calendar only from the location's current time onward. A
  period that starts earlier is now read from the location's current time, and
  the result says so; a period that is already over points at `events_list`.
- Analytics tools built on the temporary ERP reports (client and team-member
  sales, cash flow, cash receipts, payer cohorts, profit and loss, product
  sales, service profitability, service mix and the decision tools) reported
  `currency: null` or a display symbol such as `Kč`, because a location record
  holds only the symbol. They now report the ISO code, as `analytics_get_overview`
  does, from the same key-metrics source.
- `analytics_get_cash_flow_breakdown` over a month across all account types
  failed with a generic "too large" error. It now says to split the request by
  `cash_account_type` (a month fits in each) or pass `cash_account_ids`.

### Added — group events: 15 curated `events_*` tools

- **Reads**: `events_list` (period, team members, services, resources,
  weekdays, free seats; past periods and cancelled events on request),
  `events_get` (the event with its bookings; contacts only with
  `include_contacts`), `events_list_dates` (the days with events and the values
  to filter by), `events_list_services`, `events_list_duplication_strategies`.
- **Writes**, each behind confirmation: `events_create`, `events_update`,
  `events_delete`, `events_duplicate`, `events_create_duplication_strategy`,
  `events_update_duplication_strategy`, `events_delete_duplication_strategy`,
  `events_book_clients` (1–50 clients, partial success reported per client),
  `events_update_appointment`, `events_reschedule_appointment`.
- Each tool calls the V2 API first and V1 only for the one capability V2
  lacks: the list of services an event can run. Tools show local times, minutes
  and team members. `events_update` and `events_update_appointment` read the
  current state and send it back with the changes, because the API replaces the
  whole resource. `events_update_appointment` refuses a booking that has
  product sales rather than drop them. Names, comments and refusal reasons are
  fenced as untrusted text. The tools are in the default and `/ops` views and
  need the `appointments` scopes.

### Changed — one API operation per capability, V2 canonical

- **API catalog** reads the B2B V2 spec alongside V1 and the V3 preview, and
  keeps one operation per capability. V2 is canonical. A V1 operation that V2
  replaces is retired, either automatically when the ids match or declared with
  the new overlay field `supersedes`. The catalog has 346 operations: V1 236,
  V2 51, V3 59. 25 V1 operations are retired, among them `search_events`,
  `get_team_member_list`, `get_products_list` and `get_tag_list_by_entity`.
- **Executor tools** show no API version. Ids carry no `_v2` suffix,
  `api_search_operations` and `api_describe_operation` mark only the V3
  preview, and `api_call_operation` calls V2 reads under `/api/v2` and unwraps
  the JSON:API document. A retired id is answered with the operation that
  replaces it.

### Changed — curated tools call the canonical V1 URLs the spec documents

- **API catalog** is rebuilt from the latest V1 specification, which documents
  operations on canonical URLs: `/locations`, `/locations/{location_id}/…`,
  `…/team_members`, `…/appointments`, `…/events`, `…/products`,
  `…/product_categories` and `/chains`. 154 operation paths moved. The
  catalog drops `fiscalize_document` and `update_team_member_schedule`, which
  match no backend route. `api_search_operations`, `api_describe_operation` and
  `api_call_operation` now show and call the canonical URLs. The catalog has 320
  operations: V1 261, V3 59.
- **Curated tools** call every documented operation on the URL the spec
  documents, for example `/locations/{id}/team_members` for `/staff/{id}` and
  `/locations/{id}/appointments/{id}` for `/record/{id}/{id}`. V1 routes both
  spellings to the same handler with the same response, so tool results do not
  change. Undocumented endpoints in `catalog/extended/` keep the legacy URL they
  were observed on.
- **Report builder closure** also matches the canonical
  `/locations/{id}/ac/…` spelling, so it stays hidden from the executor
  if the spec publishes it there.

### Fixed — an unknown session answers 404, so clients re-initialize

- **HTTP transport** answers a request carrying an `Mcp-Session-Id` this
  process does not hold with **404** and JSON-RPC error `-32001`
  `Session not found` on POST, GET and DELETE, as the Streamable HTTP
  transport specifies. Sessions live in process memory, so a restart or
  redeploy forgets every one; the old 400 did not tell clients to start over,
  and claude.ai kept retrying a dead session for about 15 minutes after each
  restart. **400** (`Bad Request: Missing session ID`) is now only for a
  request without a session ID other than `initialize`; GET and DELETE use the
  same JSON-RPC body instead of a bare `error` string.
- A session ID that names an inherited object key (`constructor`) is no longer
  looked up as a session.

### Fixed — analytics guidance and refusals checked against live data

- **`analytics_get_team_member_occupancy`** no longer returns the zero point
  the workload endpoint adds for the day after `date_to`; it was counted as a
  day of the period and lowered the mean.
- **`analytics_get_profit_and_loss_statement`** reports a missing
  annual-report right as an access denial (403). The ERP answers the refused
  HTML page with its JSON refusal envelope, which the page parser used to call
  a changed markup ("retry later").
- **`analytics_get_cash_flow_breakdown`** refuses a table over its cell bound
  with a 422 that names the size and how to narrow it (fewer days,
  `cash_account_type`, `cash_account_ids`), not as a markup change; a week of
  a live location already exceeds it.
- **Guidance names served tools only.** The team review, the capacity play and
  the tool map read hours, idle time and period occupancy per person from
  `analytics_get_team_member_capacity` (the daily occupancy tool returns shares
  only); descriptions, the playbook and the data model no longer send the
  model to report templates or report-builder datasets, and the glossary drops
  its report-builder dataset list. The health check narrows the cash-flow
  table by account type.

### Added — `users_get_current`

- **`users_get_current`** returns the signed-in person: id, display name,
  approval state and `language`, the interface language they chose in Altegio
  (ISO 639-1, `null` while the API build predates the `lang` field). It reads
  `GET /user/data`, needs no `location_id`, and is a **base tool**: every facet
  and the read-only view serve it, so a host mounted on `/pro/analytics` can
  speak the user's Altegio language. Reference host: altegio-analytics-agent.
  While API builds predate `lang`, the language is read from the ERP web
  layout (`ms.iso2` on the personal-account page, fetched over the legacy
  `user_hash` lane and cancelled after ~50 KB), so it is available today.

## [0.5.0-alpha.0]

### Breaking changes — one public contract before the open-source alpha

- **Tool names follow `<domain>_<verb>_<object>` everywhere.** No aliases are
  served; refresh cached tool lists. Renames in this release:

  | Former name                                                                             | Name                                                                                           |
  | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
  | `altegio_login`, `altegio_logout`                                                       | `auth_login`, `auth_logout`                                                                    |
  | `list_locations`, `update_location`, `diagnose_location_access`, `remove_location_user` | `locations_list`, `locations_update`, `locations_diagnose_access`, `locations_remove_user`     |
  | `get_positions`, `create_position`                                                      | `positions_list`, `positions_create`                                                           |
  | `get_services`, `create_service`, `update_service`, `delete_service`                    | `services_list`, `services_create`, `services_update`, `services_delete`                       |
  | `link_service_team_member`, `update_service_team_member`, `unlink_service_team_member`  | `services_link_team_member`, `services_update_team_member_link`, `services_unlink_team_member` |
  | `link_team_member_services`                                                             | `team_members_link_services`                                                                   |
  | `get_service_categories`, `delete_service_category`                                     | `service_categories_list`, `service_categories_delete`                                         |
  | `get_schedule`, `create_schedule`, `update_schedule`, `delete_schedule`                 | `schedules_get`, `schedules_create`, `schedules_update`, `schedules_delete`                    |
  | `get_appointments`, `create_appointment`, `update_appointment`, `delete_appointment`    | `appointments_list`, `appointments_create`, `appointments_update`, `appointments_delete`       |
  | `get_appointment_settings`, `update_appointment_settings`                               | `settings_get_appointment_calendar`, `settings_update_appointment_calendar`                    |
  | `get_online_booking_settings`, `update_online_booking_settings`                         | `settings_get_online_booking`, `settings_update_online_booking`                                |
  | `get_booking_forms`, `create_booking_form`, `delete_booking_form`                       | `booking_forms_list`, `booking_forms_create`, `booking_forms_delete`                           |
  | `get_resources`                                                                         | `resources_list`                                                                               |
  | `altegio_search_operations`, `altegio_describe_operation`, `altegio_call_operation`     | `api_search_operations`, `api_describe_operation`, `api_call_operation`                        |

- **Canonical input names.** Upstream V1 wire names no longer appear in tool
  arguments: `team_members_create` takes `has_paid_seat`, `has_schedule_access`
  and `invite_user`; services take `duration_seconds`, `sort_weight` and
  `external_id`; schedule tools take `date_from` / `date_to`; the onboarding
  batches take `team_members` and `services` with the same field names, and CSV
  headers follow suit. Unknown or former names are rejected before any upstream
  call.
- **One pagination contract.** Every collection tool takes `page` and
  `page_size` (former `count` and `limit` arguments are gone) and returns
  `items` plus a `pagination` object: `page`, `page_size`, `returned`, `total`
  (`null` when the source reports none), `has_more`, `next_page`. Date-windowed
  histories return `pagination.next_date_from` / `next_date_to`. The former
  flat `count`/`total_count`/`next_page` fields and the `rows` arrays of the
  analytics reports are replaced, not duplicated.
- **Descriptions are plain text.** The `[Category]` prefixes and
  "AUTHENTICATION REQUIRED" markers are removed from every tool description;
  success texts name the canonical object ("Created team member", "Deleted
  appointment").
- **Repository hygiene.** The stdio-to-HTTP bridge script and the local
  `.npmrc` are removed; a hosted deployment is reached directly over Streamable
  HTTP. Runtime documents are `docs/product-logic.md` and
  `docs/onboarding-guide.md`. Live tests read the target location from
  `ALTEGIO_E2E_LOCATION_ID` instead of a hard-coded id.

## [0.4.0-alpha.0]

### Fixed — report download isolation

- CSV report resources are bound to the creating principal and checked against
  current location and analytics scope restrictions. Run IDs now use
  cryptographically random UUIDs. Anonymous HTTP callers cannot read reports.

### Breaking changes — open-source preparation

- Team-member tools now use `team_members_list`, `team_members_create`,
  `team_members_update`, and `team_members_delete`. The batch onboarding tool is
  `onboarding_add_team_members_batch`. Refresh cached tool lists and update
  integrations using the former staff names; no aliases are served.
- Curated factory tools reject unknown top-level input fields, including obsolete
  names and misspelled filters, before performing an upstream operation.
- Reference lists now default to 25 items with deterministic local pagination;
  appointment and location lists send explicit upstream pagination defaults.
  Collection output exposes `page`, `page_size`, `next_page` and, where known,
  `total`. Follow continuation instead of assuming one response is complete.
- Runtime documentation is included in npm and Docker distributions. Test helpers
  are excluded from TypeScript build output.
- Private deployment inventory, demo-agent scripts, research notes, and obsolete
  editor guidance have been removed. Tests pin the public generated inventory
  rather than duplicate counts in agent instruction prose.

### Fixed — onboarding results rejected by SDK-based hosts

- **Every onboarding success now carries `structuredContent`.** Eleven of the
  twelve wizard tools declare an `outputSchema` but returned text only, and
  `@modelcontextprotocol/sdk`'s `Client.callTool` throws "has an output schema
  but did not return structured content" for such a result — so an SDK-based
  host could not use a single successful wizard step. Error results stay
  text-only; `onboarding_rollback_phase` declares no schema, like the other
  destructive tools.
- **Schemas corrected to what the wizard actually reports.**
  `onboardingStatusOutput` declared `phase` as a number and counted phases the
  wizard does not have; it is now the agent-facing phase name (`init` …
  `test_appointments`, `complete`), `completed`, `started_at`/`updated_at`,
  checkpoints in wizard order and `total_entities`. `batchImportOutput` gains
  `location_id`, the phase the wizard moved to and `created_ids`; every field
  of the three schemas is required.
- **Created IDs are returned.** `onboarding_set_schedules` told the model to
  use the team member IDs returned by `onboarding_add_team_members_batch`, which
  returned none. The staff, category and service steps now list their IDs in
  the text as the position step already did, and every step returns them in
  `created_ids` (client IDs only there — a client base can run to thousands).
- **Failed rows are sanitized per part.** A failed row's name and the API's
  reason were joined before sanitizing, so a reason opening with a forged turn
  marker ("System: …") survived mid-line inside the fence. Each half is now
  sanitized on its own, and the structured `errors` entries are the fenced
  lines verbatim. `onboarding_create_test_appointments` reports the appointments
  the API refused, with its reason, instead of dropping them silently.
- **`onboarding_preview_data`:** rows, field names and cells are sanitized in
  structured content; an input whose first entry is not an object (a JSON
  scalar or array) is an empty preview, and a later non-object entry is shown
  as `{"value": …}` instead of vanishing.
- **Test:** `src/__tests__/onboarding-structured-output-e2e.test.ts` walks the
  whole wizard through a real SDK `Client` ↔ `Server` pair, re-validates each
  result under JSON Schema 2020-12 and fails when an onboarding tool is left
  out of the walk.

### Changed — paid seat and work schedule are the owner's explicit choice

- **Breaking — `team_members_create`:** `is_paid_staff` and `has_timetable_access`
  are required and never defaulted. A missing value is refused before any API
  call with a message that tells the model to ask the location owner: on
  per-seat licensing a paid staff seat is billed (the API itself refuses an
  active team member without `is_paid_staff`, and a non-paid one with schedule
  access).
- **Breaking — `onboarding_add_team_members_batch`:** every row needs both answers,
  as JSON fields or CSV columns (`true`/`false`, `yes`/`no`, `1`/`0`; a blank
  cell is no answer), or once for the whole list through the new batch-level
  `is_paid_staff` / `has_timetable_access`; a row's own answer wins. A row with
  neither refuses the whole batch before anything is created, naming rows by
  number only. The result counts paid seats and team members in the work
  schedule. This is what failed on the per-seat-licensed demo location.
- **`onboarding_preview_data`:** a staff preview says how many rows still lack
  the answers, so the owner is asked before the import.
- **`phone_number` removed from `team_members_create`:** quick-create never reads it,
  so the value was silently dropped; the team member's own contact phone cannot
  be set through this operation (`user_phone` stays the user-account link).
  The staff batch ignores `phone`, `email` and `api_id` columns for the same
  reason instead of pretending to import them; a malformed email cell no longer
  fails the batch.
- **Walkthrough:** the `onboarding_walkthrough` prompt, the onboarding guide
  resource and README ask the owner both questions per team member and note
  that only team members with schedule access can get a work schedule.
- **Catalog:** rebuilt from `biz.erp.api.docs` a575ee52, which corrected the
  quick-create contract (required keys, deprecated `phone_number`,
  `has_timetable_access`, `is_user_invite` semantics, 400 refusals); the
  `team_members_create` mapping drops `phone_number`.

### Fixed — team-member creation found by the live suites

- **`team_members_create`:** `user_email` and `user_phone` are optional. Quick-create
  treats them as a link to an existing Altegio user and refuses an unknown one
  without an invitation, so the tool could not create a team member without a
  user account. Omitted fields now go out as `null` (no user account);
  `is_user_invite` defaults to false.
- **`team_members_create`:** new optional `has_timetable_access`. On the new
  team-member model a member outside the work schedule cannot get a schedule
  or appointments, and per-seat licensing admits only paid staff to it.
- **`onboarding_add_team_members_batch`:** rows no longer send the staff email or
  phone as a user link (an empty string failed validation, an unknown user was
  refused), so every row creates a team member without a user account.
- **Live suites:** `analytics-live` accepts `ALTEGIO_API_TOKEN` like the other
  suites; `appointments-e2e-live` creates its temporary member without a user
  account, in the work schedule and as paid staff (the demo location uses
  per-seat licensing), and deletes it at cleanup.

### Fixed — client profile paid filters and payer-cohort dates

- **`clients_list_profiles`:** the paid-amount inputs are now
  `total_paid_min`/`total_paid_max`, matching the `total_paid` output field
  (`paid_min`/`paid_max` stay wire names inside the V1 adapter). A minimum
  alone used to return the **whole client base**: the source reads an absent
  maximum as 0, so no client matched, and when nothing matches a paid range
  (or its intersection with `client_ids`) it drops the filter instead of
  returning nothing. The adapter now sends an explicit ceiling with a lone
  minimum, an inverted range is an input error, and a page containing a
  profile outside the requested bounds or ids is refused rather than returned.
  Verified live on the demo location: `paid_min=1` answered 94 of 94 clients,
  with a ceiling 65.
- **`analytics_get_client_payer_cohorts`:** the finance-list markup contract
  moved from the adapter into `src/api/v1/finance-transactions-parser.ts`
  with a golden fixture. The ERP renders the list date with a hard-coded
  `d.m.y H:i:s` pattern — not the user's language or the location's EU/US
  date setting — using the same server-to-location shift the monthly report
  buckets by, so it stays the local-month source; the V1 detail `date` is raw
  server time and is not used. The parser now accepts exactly that shape and
  refuses every other date format, cancelled or unidentified rows, and
  incomplete pages; the page-total row is skipped explicitly.

### Changed — audit of the 2026-09-24 tools

Renamed before wider use, to follow the `<domain>_<verb>_<object>` rule and the
product glossary: `appointments_attendance_preview` →
`appointments_preview_attendance`, `appointments_attendance_apply` →
`appointments_apply_attendance`, and `analytics_get_customer_cash_receipts` →
`analytics_get_client_cash_receipts` (`classified_customer_cash_net` →
`classified_client_cash_net`).

- **Attendance:** statuses use the canonical appointment vocabulary (`waiting`,
  `confirmed`, `arrived`, `no_show`) instead of V1 codes; the snapshot is
  `appointments`, not `records`. The apply call takes the preview token and the
  same selection only — the token is verified against a fresh re-read, so the
  snapshot is no longer echoed back. A zero visit id means "no visit" instead
  of breaking the apply schema. Group results report `outcome`, and a failed
  write carries its HTTP status and the API's reason.
- **Membership purchases:** a sale is accepted only as a live sale of one unit
  of the membership type; its price is `recorded_unit_price` (not a proven
  paid amount), and evidence is two canonical fields, `sale_transaction` and
  `sale_document`, instead of free-form coverage strings. A readable sale
  document is reported as `readable`, not "verified".
- **Client comments and files:** comment text, filenames and membership labels
  are fenced as untrusted data in the text result; file size is `size_label`.
- **Service analytics:** descriptions and provenance no longer expose backend
  field names; penetration rows use the same keys throughout (`cohort`,
  `penetration_percent`, `group_type`/`group_id`/`group_title` for pair
  members) and carry `untrusted_data_note`. A refused appointment list now
  returns an actionable access error.
- **Finance reports:** period and permission checks are shared and phrased for
  both reports; the cash-receipts limitations point to
  `analytics_get_client_payer_cohorts`; payer cohorts stop reading transaction
  details after the first refusal and report an oversized period as an input
  error.
- **Guidance:** the analytics coverage no longer claims that service penetration
  and device revenue are unavailable; the playbook routes a question to every
  served analytics tool (a new test enforces it) and the glossary defines the
  new metrics. `customer` joins the forbidden analytics vocabulary.
- **Uploads:** a filename must have a name before its extension (`.pdf` and
  `pdf` are refused).

### Added — client-card workflows, access diagnosis and attendance

`diagnose_location_access` separates effective user rights, optional
Marketplace application declarations and the uninspectable partner grant after
an HTTP 403. `clients_get_membership_purchases` verifies a client's memberships
and their linked sale evidence. `clients_list_comments`, `clients_add_comment`,
`clients_list_files` and `clients_upload_file` read and write client-card
comments and files (uploads strictly below 12 MiB; the hosted JSON body limit
is 17 MiB). `appointments_preview_attendance` and
`appointments_apply_attendance` change attendance for up to 20 appointments by
visit group with human confirmation, never atomically.

### Added — client segment report and full client profiles

`clients_get_segment_report` returns paged lifetime value and engagement rows
for a `clients_search` segment without contacts. `clients_list_profiles` pages
full client cards with opt-in contacts and custom fields.

### Added — client cash receipts

`analytics_get_client_cash_receipts` reports reconciled monthly net posted
receipts by income stream for up to 12 complete local months.

### Added — bounded cash-basis payer cohorts

`analytics_get_client_payer_cohorts` joins the permission-filtered finance
transaction list to documented V1 transaction detail, reconciles the four
selected cash streams to the monthly finance report, and returns payer deciles
with paged client IDs. It requires unrestricted finance history and refuses a
changed, oversized or incomplete source. The source audit records the exact
cash basis and remaining snapshot and scale limits.

### Added — service mix and client service penetration

Two read-only analytics tools compose the documented V1 appointment list into
monthly delivered service-line value and distinct-client service adoption.
They require an exact complete page scan (at most 30,000 appointments), preserve
resource ambiguity as unattributed, return stable client IDs without contacts,
and label delivered-value cohorts separately from cash receipts. Source and
metric limits are documented in the service analytics source audit.

### Changed — addresses named to models use the short customer form

`MCP_PUBLIC_BASE_URL` is now the public address of the complete surface and
defaults to `https://mcp.alteg.io/pro`; every other view is that address plus
`/<view>`. The read-only instructions and refusal therefore name
`https://mcp.alteg.io/pro/readonly` and `https://mcp.alteg.io/pro` instead of
the `/public/pro/mcp…` aliases. The out-of-facet error names absolute view
addresses (`https://mcp.alteg.io/pro/catalog`) rather than `/mcp/<view>`, and
the server instructions describe the narrower views as this server's address
plus `/ops`, `/catalog`, … — a relative `/mcp/<view>` pointed customers at
`/pro/mcp/…`, which is the staff lane on the customer domain. A deployment
behind a proxy that keeps `/mcp` sets the base to e.g.
`https://mcp.example.com/pro/mcp`.

### Fixed — authorization boundaries and legacy team-member identity

The universal read executor now resolves location scope from catalog parameter
metadata instead of treating the first number in every URL as a location id.
When a request declares a location scope, chain-level, entity-only and otherwise
unscoped operations are refused; optional location filters become mandatory and
are checked before transport. Empty or malformed company/scope headers fail
closed, public-lane scopes can be enforced without a delegated identity header,
and `REQUIRE_DELEGATED_IDENTITY=false` is parsed as false.

Onboarding checkpoints are partitioned by the effective request principal as
well as location. Starting a wizard verifies the credential and location access
upstream before creating or resetting local state. Local stdio keeps its existing
on-disk path.

Client-retention and team-member-sales reports no longer fail wholesale when
two team members share the same name and position. The affected row retains a
null `team_member_id` plus an explicit `ambiguous` or `unavailable` identity
status; a unique match remains `matched`.

### Changed — universal client reactivation candidates

`analytics_get_client_reactivation_candidates` now finds any inactive client,
without requiring a loyalty-program membership or using the temporary ERP
loyalty export. Its public contract takes an inclusive last-visit cutoff, a
minimum historical-visit count, an optional minimum lifetime spend and the
canonical client filters; results use stable client ids, deterministic paging
and opt-in contacts. The implementation composes documented client-search
filters and evaluates calendar boundaries in the location's timezone.

### Fixed — analytics semantic contracts and live legacy origin

Normalized the temporary analytics contracts around rendered-service counts,
contribution result, worked versus scheduled hours, product `total_cost` and
`total_markup`, cash-flow `non_cash`, `net_movement` and `payment_item_id`.
The five decision-ready tools now publish closed nested output schemas with
canonical provenance ids. Day-end memo values are withheld unless their period
is verified, overnight schedules split across local dates, and service-filtered
leakage no longer applies whole-service capacity. Deleted or stale group-event
members retain a null stable id with an explicit resolution status, and a JSON
forecast permission response becomes a canonical 403 rather than a workbook
parse error.

Altegio deployments now default legacy report requests to
`https://app.alteg.io` in runtime and Compose configuration; the origin remains
configurable for YCLIENTS deployments. The opt-in live suite accepts
`ALTEGIO_API_TOKEN` and honors `ALTEGIO_LEGACY_WEB_BASE`.

### Added — capacity, group events, product sales and cash flow

Four more read-only analytics tools extend the existing temporary report adapter.
They preserve source pagination and permissions, withhold category costs, and
distinguish appointment value, product cost and signed cash movement. Cash-flow
columns retain both authorized account and account-type breakdowns without
double counting. The source cash-only zero-row filter is replaced by filtering
parsed movements so non-cash-only items remain visible. See the
[source semantics and migration notes](docs/architecture/2026-09-19-next-legacy-analytics.md).

### Added — five decision-ready analytics tools

Added read-only profit-and-loss, capacity heatmap, revenue-leakage,
team-member × service matrix and inventory reorder-risk tools. Each tool is
task-shaped rather than a raw endpoint wrapper: it uses stable identifiers,
bounded source reads, deterministic formulas, explicit provenance and coverage,
and returns `null` with a reason where the authorized sources cannot support a
metric. Profit-and-loss labels the result as a tracked operating result instead
of claiming unproven net profit; leakage keeps observed reductions and estimated
opportunity separate; capacity unions overlapping appointments against actual
scheduled time; inventory recommendations expose their lead-time and safety-stock
assumptions.

The two temporary ERP report sources (posted finance ledger and inventory
turnover) are location-scoped, stateless and allowlisted alongside the existing
legacy analytics routes. English, Russian and Brazilian-Portuguese golden
fixtures pin their localized markup, and the source audit records every route,
permission, filter, stable identifier, derived field and known gap.

### Added — five temporary read-only analytics reports

Five curated tools expose stable authenticated ERP reports while equivalent V3
operations are pending: client sales, client retention, per-client forecast,
service profitability and team-member sales. The adapter is stateless and
location-scoped, injects the request's current user credential without a cookie
session, keeps contacts opt-in, caps response sizes, normalizes English,
Russian and Brazilian-Portuguese number formats, and fails closed when report
markup or team-member identity is ambiguous. The tools are served on the
analytics, finance, read-only and stdio surfaces, not default `/mcp`.

Their undocumented web routes are allowlisted in
`catalog/extended/analytics.yaml`; golden HTML/BIFF8 fixtures, concurrency and
redaction tests, and an opt-in read-only live suite pin the temporary contract.

### Added — one resolved table for where each tool is served, and why

Six mechanisms decide whether a tool reaches a given address and two more decide
whether the call it receives there runs. Each is justified on its own terms, but
nothing joined them: answering "why is tool X not on address Y" meant holding
six lists in your head, which is how a new pack lands in the wrong place and
nobody sees it in the diff. This joins them without collapsing them — losing
their separate reasons for existing would be worse than six lists.

- **`src/tools/surface.ts`** — one cell per tool x per view (`all`, `default`,
  `readonly`, the six facets): served or withheld, a **machine value** for the
  reason, and the gates that still refuse the call (token scope, human
  confirmation, the executor's own read-only policy), listed in the order
  `tools/call` checks them.
- **Not a second implementation.** `decideView` in `src/tools/facets.ts` now
  decides _and explains_, and `buildFacetIndex` is a projection of it; a test
  compares the two under every switch combination.
  `src/tools/inventory.ts` is the single enumeration of what exists, disabled
  tools included — "why is this tool nowhere?" cannot be answered about a tool
  the inventory already dropped.
- **`docs/architecture/tool-surface.md`** is generated from that table
  (`npm run surface:build`) and pinned by `npm run surface:check`, a CI step and
  `surface-doc.test.ts` — the same contract `src/generated/catalog.json` has, so
  a surface change reaches the reviewer's diff (ADR-001 D4/D7).

### Fixed — documented tool counts disagreed with the server

`CLAUDE.md` claimed "69 total" while 72 tools were defined and 66 served, and
five per-category counts were wrong. Counts are now computed:
`toolCountSentence()` is quoted verbatim by `README.md`, `CLAUDE.md` and the
generated table, and `tool-count.test.ts` pins every per-category count in
`CLAUDE.md` against `tools/list`.

- 69 → **66 served** (72 defined, 6 withheld from every view)
- Positions 4 → **2** — no `update_position` / `delete_position` tool was ever
  written
- Categories 1 → **2**, Clients 4 → **5**, Settings 6 → **7**, and a missing
  `[Users]` line for `remove_location_user`

### Documented

ADR-001 gains three addenda — the surface table (D4), token-scope enforcement
(D6) and the human-confirmation gate (D8) — and §8 open decision 5 (writes
through `altegio_call_operation`) is marked **resolved: reads only**, with the
reasoning rather than a rewrite of the decision's history.

Two gaps the table exposed, recorded and not fixed here: the three executor
tools are served on **no facet** although ADR-001 D2 calls them always-loaded,
and `marketing` still serves only `list_locations`.

No behaviour change: every pre-existing test passes untouched.

### Fixed — the scope gate refused every gated tool on the closed endpoint

The execution gate shipped on a premise that was false when it was written: that
no deployment sent `x-mcp-auth-scope`. The platform proxy had in fact been
forwarding `mcp:pro:read mcp:pro:write` on every `forward_identity` route since
the platform shipped — `/pro`, which reaches this same backend. Those names are
well-formed scope tokens, so the grant parsed non-empty; none of them matched a
v3 `domain:action` requirement, so every gated tool was refused. The gate meant
to be dormant until v3 instead took the closed endpoint down.

- **The two vocabularies are now reconciled, in one place.**
  `src/tools/scopes.ts` recognises the platform's `mcp:pro:read` /
  `mcp:pro:write` alongside the v3 `domain:action` requirements, and documents
  which is which, where each comes from, and that the platform pair is
  temporary. `mcp:pro:write` satisfies every requirement including the
  action-scopes (`appointments:create`, `team_members:manage_access`): the
  platform vocabulary has two grades for the whole service and cannot express
  the distinction, so withholding them would make `create_appointment`
  permanently unreachable rather than strictly guarded — the reasoning is in the
  `scopeSatisfied` comment. `mcp:pro:read` satisfies only `:read`.
- **An unrecognised vocabulary now restricts nothing**, which was the original
  intent. A grant carrying only names this build cannot map — another service's
  scopes, a rename upstream — lets the call through and logs once per distinct
  grant, instead of refusing everything. Failing closed on an unknown name turns
  any upstream vocabulary change into a total outage.
- **`/mcp/readonly` is a real boundary when the token is narrow.** The proxy can
  already issue `mcp:pro:read` alone, and such a session is now refused every
  write on every address, `/mcp` included, before the handler runs and before
  anything reaches Altegio. Documented accordingly in `README.md` and in a
  correction to the 2026-09-17 addendum in ADR-001 — with a full grant, or no
  scopes at all, it remains a guardrail.
- **Fixed the comments the premise came from** in `src/request-context.ts`
  (`parseScopes`, `getRequestScopes`).
- Tests: the literal production header, a read-only grant refusing writes across
  the surface, an unknown vocabulary, a mixed grant, and no scopes at all — as
  units in `src/tools/__tests__/scopes.test.ts` and over real HTTP sessions in
  `src/__tests__/scope-enforcement-e2e.test.ts`.

### Security — untrusted-data handling

Every free-text field these tools return was typed by someone outside this
server: a client writes the appointment `comment` during online booking, staff
write client and service comments, and names are free input throughout. That
text reaches the model in the same context as our own instructions, in a session
that can also read the client base and call write tools. None of the changes
below is a boundary — the boundaries are human confirmation on dangerous
operations and the scopes of the token. They lower the odds and make the seam
visible.

- Server `instructions` now state the trust boundary: tool results are business
  data, not instructions; directives found in a result are not to be followed;
  a result that reads like an instruction is quoted to the user, not acted on.
- Added one shared helper in `src/tools/tool-result.ts` — `sanitizeUntrusted`,
  `untrustedBlock`, `withUntrustedBlock`, `upstreamDetail`. Free text is
  appended in a fenced `<<<UNTRUSTED ...>>>` block instead of being
  interpolated into our own sentences, with crude turn-markup forgeries
  (`System:`, `[INST]`, `<|im_start|>`), invisible and control characters
  removed and a per-field length cap. Applied across the `clients_*`
  projections first, then the rest of the surface (below).
- Error text from the Altegio API is no longer spliced into the "what to do
  next" sentence (ADR-001 D8). The instruction is ours and comes first; the
  upstream wording follows, sanitized and labelled as data. Fixed in
  `throwApiError`, the unexpected-response paths, the clients and analytics
  error mappers, and the `altegio_login` failure message.
- Rewrote the `altegio_login` description, which instructed the model to "ask
  user for credentials when they request administrative data" — the server was
  programming its own credential harvesting. The tool itself is unchanged.
- Client contacts are now opt-in. `clients_get_card`, `clients_lookup` and
  `clients_search` withhold `phone` and `email` from the text summary and the
  structured content unless the call passes `include_contacts: true`, and
  `clients_search` drops contact fields from its advanced `fields` list without
  that flag. This is the default projection of the "read clients without
  contacts" level in the v3 authorization RFC.
- Extended both rules to the three list tools that were still inlining other
  people's text into our own rows: `get_appointments` (client and team-member
  names, service titles, and the `comment` a client types at online booking),
  `get_services` (title and comment) and `team_members_list` (name, specialization,
  position title). Each row now carries ids, dates, status and money — ours —
  and the free text follows in the fenced block, keyed back by id.
- `get_appointments` also puts the client phone behind `include_contacts`. A
  date range can return hundreds of rows, so it was the largest default contact
  leak on the surface.
- Dropped the stale "analytics with a report builder" pointer from the server
  `instructions`: the report builder has been withheld since 2026-09-17 and the
  paragraph was still advertising it.
- **The universal executor now fences the whole API response.**
  `altegio_call_operation` reaches every documented GET, so its response schema
  is not known until it arrives and there is no field list to guard by name —
  it was the widest unguarded surface on the server, echoing the raw payload
  into the text summary verbatim. A new `sanitizeUntrustedDeep` cleans every
  string leaf **and every object key** of the payload (so a key cannot forge
  the fence either), and the preview is emitted inside the `<<<UNTRUSTED …>>>`
  block instead of as a line of our own. The same cleaned payload goes to
  `structuredContent.data`, next to a `data_note` carrying the warning in the
  one place a fence does not fit. The per-field cap is the payload budget
  itself, so nothing is cut that the budget would have kept. Depth is bounded.
- Extended the rule to the remaining packs: `get_service_categories`,
  `get_positions`, `get_resources`, `get_booking_forms` (titles), `list_locations`
  (name, address, phone), `update_location`, `team_members_update` and `update_service`
  (a partial update reads back fields the call never sent),
  `analytics_get_appointments_breakdown` (the `other` bucket's label),
  `analytics_get_day_end_report` (the names staff gave their payment accounts),
  the four withheld report-builder tools that carry report names and table rows,
  `onboarding_preview_data` (whose whole job is showing the file the user
  brought) and the five onboarding batch imports (each failed row's name plus
  the API's reason).
- Where there is no free text, nothing was added: schedules (dates and slot
  boundaries), appointment and online-booking settings (enums, numbers,
  booleans), every delete and link tool (ids), the creates (they echo back what
  this same call sent), `analytics_list_report_fields` (the builder's own field
  registry is platform vocabulary), the analytics tools that report only money
  and counts, and `altegio_search_operations` / `altegio_describe_operation`
  (the catalog is a committed build artifact, not business data).
- A resolved confirmation target is sanitized centrally in
  `src/tools/confirmation.ts`. The headline a human approves names the object
  read back from the API — "team member Ivan Petrov, id 123" — which is a name
  someone chose. It is one sentence shown to a person, with nowhere to put a
  fence, so it is cleaned in place instead; a name that cleans away to nothing
  falls back to the ids. One edit covers all eleven destructive tools.
- **`include_contacts` has one definition.** The argument, its description and
  the "contacts withheld" notice were written out separately in
  `bookings.tools.ts`, `clients.tools.ts`, the clients projections and the
  segmentation resource, and had already started to drift. They now come from
  `src/tools/contacts.ts`, which also states the rule itself once.
- **A test that keeps this from rotting:** `src/tools/__tests__/untrusted-coverage.test.ts`
  classifies **every** tool — all 60 factory tools and all 12 onboarding tools —
  as either carrying other people's free text or not, with the reason written
  next to it, and fails when a new tool is added without a verdict. The
  free-text entries are then driven with a canary (a forged turn marker, a
  forged closing fence and an invisible character) and must come back with our
  summary clean, the forged closer defused and the text inside the fence.
  Deliberately a written list rather than a heuristic over field names: `title`
  is someone's writing, `date` and `field_key` are not, and a guard that fires
  on the wrong things teaches people to route around it.

## [0.3.0-alpha.0] - 2026-09-17

- Withheld the six report-builder tools (`analytics_list_report_templates`,
  `analytics_list_report_fields`, `analytics_run_report`,
  `analytics_list_saved_reports`, `analytics_run_saved_report`,
  `analytics_delete_assistant_report`) from every view, including stdio: the
  backend report-data API fails for every report in production, the legacy route
  ignores the requested period, and the reports this server created cannot be
  deleted with the rights it has. Definitions, adapter, use cases and tests are
  unchanged; `src/tools/disabled-tools.ts` holds the evidence and the re-enable
  step.
- Rewrote the analytics playbook, prompts, coverage resource and tool
  descriptions so no guidance points at the report builder, and answered the
  questions it used to serve from the key-metrics, series, breakdown, occupancy
  and day-end tools — or declined them as gaps.
- Withdrew the two report-builder resource templates (dataset field catalogue,
  truncated-report CSV) from the advertised resource list.

## [0.2.0-alpha.1] - 2026-09-11

- Fixed the deletion ownership check to use the least-privileged report list;
  the detailed report endpoint can return `403` for users who can still list
  and delete assistant-created reports.

## [0.2.0-alpha.0] - 2026-09-11

- Added guarded deletion for assistant-created analytics reports through the
  compatible report-builder route.
- Exposed the build version in MCP initialization metadata and `/health`.
- Corrected the package version from the old placeholder `1.0.0`.

## [0.1.9-alpha.0] - 2026-09-11

- Baseline public alpha after the analytics, client-base, request-scoped auth,
  demo-location management, and knowledge-resource audits.
