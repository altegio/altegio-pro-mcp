# Altegio.Pro MCP Server

[![CI](https://github.com/altegio/altegio-pro-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/altegio/altegio-pro-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A TypeScript [Model Context Protocol](https://modelcontextprotocol.io) server for
Altegio business owners, administrators, and team members. It provides
administrative B2B operations, client workflows, onboarding, and analytics.

**182 tools served (188 defined, 6 withheld from every view)**.
See the generated [tool surface](docs/architecture/tool-surface.md) for current
counts, view membership and gates. The server includes analytics, clients,
group events, memberships, gift cards, client accounts, inventory, finance,
payroll and onboarding workflows.
The API explorer executes reads only; administrative writes use curated tools.
Unavailable report-builder tools remain withheld from every view.

## Connect

The maintained HTTP endpoint is `https://mcp.alteg.io/pro`. Add it as a remote MCP
server in your host: the host discovers Altegio's authorization server from the
address, opens the Altegio sign-in and consent screen, and from then on sends one
Altegio access token with every request. The consent names the chains and
locations the connection may touch and the permissions it holds in each; the
server enforces exactly that. Password-login tools are not served on HTTP. The
read-only endpoint is `https://mcp.alteg.io/pro/readonly`.

`/pro` lists the most used tools plus a dispatcher that reaches every other
tool a generic agent may hold. `tools_search` finds a tool by the task in the user's words and
returns its schema and the dispatcher that runs it, one per risk tier:

| Dispatcher               | Runs                                        | Annotations              |
| ------------------------ | ------------------------------------------- | ------------------------ |
| `tools_call_read`        | reads                                       | `readOnlyHint: true`     |
| `tools_call_write`       | changes that delete nothing                 | `destructiveHint: false` |
| `tools_call_destructive` | deletions and changes that are hard to undo | `destructiveHint: true`  |

Each refuses a tool of another tier and names the right one, so a host can
approve reads, or reads and ordinary writes, without asking and still stop
before a deletion. The tool's own validation, token scope and confirmation
apply exactly as on a direct call, and a tool called directly by name runs
whether `/pro` lists it or not. The same listing is served at
`https://mcp.alteg.io/pro/compact`.

`https://mcp.alteg.io/pro/full` serves a flat listing without a dispatcher, for
gateways and scripts that want tools up front. Exact counts and the groups
available through other views are in the generated inventory linked above.

**What restricts an agent.** `/pro/readonly` and the token's scope are the
boundary, enforced by the server on every call. A host's per-tool allow and
deny toggles apply to the tools it lists, so on `/pro` they see the three
dispatchers, not the tools dispatched through them: approve or block a
dispatcher to approve or block its tier. A tool `/pro` lists runs only when
called directly — its dispatcher refuses it — so a toggle for that tool holds.
To keep an agent from changing data
at all, connect it to `/pro/readonly` or give the sign-in read-only permissions.

The hosted endpoints take nothing but the Altegio sign-in. A static Altegio user
token — `POST /auth`, a Marketplace application's system-user token, sent as
`X-Altegio-User-Token` or `Authorization: Bearer` — is answered `401`, so do not
create an application or a system user to connect an agent or a script. An
unattended agent signs in once, keeps the refresh token it receives and stores
the new one after every refresh (1-hour access tokens, 30-day refresh tokens,
a 90-day sign-in). Addresses under `https://mcp.alteg.io/public/` were retired
and answer `410`.

Named views are available at `https://mcp.alteg.io/pro/<facet>`:
`ops`, `catalog`, `finance`, `marketing`, `analytics`, and `onboarding`.
Views reduce the advertised tool set; they do not grant additional permissions.
A few low-use groups are served only on their view, not on `/pro/full`: the
onboarding wizard (`onboarding`), event duplication patterns and client files
(`ops`), membership freeze, balance and validity changes and membership type
archive/delete (`marketing`), and booking form create/delete (`catalog`); `/pro`
reaches them through its dispatcher. A call to a tool outside its view is
refused with the addresses that serve it. Token scopes and upstream access
rights are enforced independently of view membership. The
[evals](evals/README.md) compare `/pro` with `/pro/full`.

## Run locally

Use Node.js 26.13.0 with npm 11.20.0; Node.js 24.22.2 is also tested. This
package is not published to npm; build from a checkout:

```sh
git clone https://github.com/altegio/altegio-pro-mcp.git
cd altegio-pro-mcp
npm ci
cp .env.example .env
# Set ALTEGIO_API_TOKEN in .env.
npm run build
npm start
```

Obtain a partner token through [Altegio developer account](https://developer.alteg.io).
Local stdio can use `ALTEGIO_USER_TOKEN` or the `auth_login` tool. Credentials
are stored in the configured credential directory. Keep `.env` and credential
files outside version control.

For a desktop host, run `node` with the absolute path to `dist/index.js` and pass
`ALTEGIO_API_TOKEN` through the host's environment configuration. Stdio exposes the
complete served tool inventory. Protocol messages use stdout; logs use stderr.
See [desktop setup](CLAUDE_DESKTOP_SETUP.md) for an example.

For local HTTP development:

```sh
npm run dev:http
curl --fail http://localhost:3000/health
```

The local MCP route is `/mcp`, with `/mcp/<facet>`, `/mcp/full`, `/mcp/readonly` and `/mcp/compact` variants.
HTTP uses the SDK's Streamable HTTP transport and session handling. All views
share `MCP_HTTP_MAX_SESSIONS` (default 512), including pending initializes. Tune
it against the container's JS heap budget; the internal 256 MiB old-space
deployment uses 256 sessions. Sessions expire after 30 idle minutes
(`MCP_HTTP_SESSION_IDLE_SECONDS`) once they have called a tool, and after 5
(`MCP_HTTP_UNUSED_SESSION_IDLE_SECONDS`) before that; active POST responses are
protected. A full budget evicts its least recently used idle session, preferring
one that never called a tool; only when every session is serving a request does
initialization return 503 with `Retry-After: 60`. Expired or evicted IDs return
404 and require reinitialization. A POST without a session ID that is not
`initialize` is served statelessly, on a server built for that request alone;
an unknown JSON-RPC method gets error -32601.

## Self-hosting and authentication

Local HTTP binds to loopback by default and cannot borrow the stdio user's
stored credentials. Pass a per-request `x-altegio-user-token` for business calls.
This applies only to a server you run yourself; the hosted
`https://mcp.alteg.io/pro` refuses a user token (see [Connect](#connect)).
`MCP_HTTP_ALLOW_SHARED_CREDENTIALS=true` is an explicit local-only legacy opt-in.

Hosted mode (`MCP_HTTP_MODE=hosted`, also inferred from a proxy signing key or
`REQUIRE_DELEGATED_IDENTITY=true`) requires a signed proxy request or a direct
Altegio token. Configure `MCP_HTTP_ALLOWED_HOSTS` for the Host actually forwarded
by the proxy and `MCP_HTTP_ALLOWED_ORIGINS` for permitted browser origins.
Both checks apply before OAuth lookup and dispatch. See the
[runtime policy](docs/architecture/2026-11-03-runtime-boundaries.md) and
[configuration example](.env.example) for defaults, deadlines and graceful shutdown.

The staged SDK v2 entry is described in [the migration guide](docs/sdk-v2-migration.md).
`MCP_PROTOCOL_MODE=legacy` remains the default until the deployed platform
canary passes; `dual` enables stateless HTTP and stdio for both protocol eras.

The HTTP backend supports a trusted proxy in front of it. It does not implement
an OAuth authorization server; Altegio's own does the sign-in and consent. Keep
the backend listener private; strip caller-supplied identity headers and
forward only what the proxy verified. Never expose a shared server token as an
unauthenticated public service.

An agent that works across locations has no Altegio sign-in of its own. In
hosted mode it can read with the server's `ALTEGIO_USER_TOKEN` when
`ALTEGIO_USER_TOKEN_CALLERS` lists it, by the machine name the proxy signs in
`x-mcp-auth-machine-name`. That token opens every location its user can open, so
such a caller is refused, before anything is sent, when:

- the call is not a read (anything but GET and HEAD);
- the request names no location in `X-Altegio-Company-Id`. Set the header in the
  agent's code, never from the model's output;
- the call is not about one location from that header: it asks for another
  location, a chain, a list of locations or the profile of the server's user;
- the data comes from an ERP web report, which takes the token in its URL;
- the caller has a list of operations and the call is not one of them.

The list follows the name after a colon:
`ALTEGIO_USER_TOKEN_CALLERS=support-agent:get_location+list_services`. Such a
caller reads only through `api_call_operation`, and only with those operation
ids; every other tool that would ask Altegio is refused. Give each caller the
list its code needs: without one, it reads everything its scopes cover.

Tools of API v3 (while the token is an older user token), client searches and
visit histories, which Altegio serves by POST, therefore do not work for it.
Neither do a client's memberships and gift cards and the partner's appointment
list: Altegio takes their location from the query. A reading tool of API v3 is
still listed; its refusal names the closest `api_call_operation` read, the params
it needs and what that read does not return. A missing permission, a token
Altegio no longer takes and an HTTP 403 for a missing right are left to the
operator: there such a caller is not told to sign in, to reconnect or to ask a
location owner, because nobody it talks to can change what the server's user may
read. A 403 with another known cause, such as a module that is off, keeps that
cause.

All requests with that token share one window of `RATE_LIMIT_REQUESTS`, across
sessions. The `tool_call` log line of such a call lists the locations it read in
`location_ids`. People, other machines and requests that carry their own user
token are not affected.

Whoever holds `MCP_PROXY_BACKEND_KEY` can sign any name. Set the variable only
where the proxy and this server alone know that key: a backend that shares it
could call as the agent.

An Altegio OAuth access token (`ag_at_…`) arrives as `x-altegio-user-token` and
is the whole credential: before the request reaches the MCP transport the
server asks `GET /oauth/accessible-resources` which chains and locations the
consent covers and which permissions the token holds in each, and
`GET /api/v1/user/data` who holds it (the answer is kept per token for an hour
and dropped the moment Altegio refuses the token). A refused token is answered
`401` with `WWW-Authenticate: Bearer … resource_metadata="…"` naming the
proxy's protected-resource document, so the host refreshes or signs in again.
Every API call is confined to the consent at the transport: a location or chain
outside it, or inside it without the permission the call needs, is refused
before anything is sent; `x-mcp-auth-scope` from the proxy is ignored for such
a token. `X-Altegio-Company-Id` can only narrow it: the request then reaches
the granted locations the header names and no chain, so one token shared
across locations (an embedded chat) is confined to the location open there.
Data the server holds locally (stored report CSVs, onboarding
checkpoints) is served only after a fresh verdict on the token. API calls go
out as `Authorization: Bearer <partner token>, User ag_at_…`, so the partner
token must be the one Altegio issued to the MCP platform; the ERP web reports
take the same header and never a `user_hash` query. Tools that work through API
v3 send `Authorization: Bearer ag_at_…` alone, to `ALTEGIO_API_V3_BASE`: by
default the host of `ALTEGIO_API_BASE` plus `/api/v3`.

These tools work through API v3 today:

- reads: `locations_list`, `resources_list`, `positions_list`,
  `service_categories_list`, `team_members_list`, `schedules_get`,
  `clients_lookup`;
- services: `services_list`, `services_create`, `services_update`,
  `services_delete`, `services_link_team_member`,
  `services_update_team_member_link`, `services_unlink_team_member`,
  `team_members_link_services`;
- writes: `locations_update`, `service_categories_create`,
  `service_categories_update`, `service_categories_delete`, `positions_create`,
  `positions_delete`, `schedules_create`, `schedules_update`,
  `schedules_delete`, `clients_delete`, `team_members_create`,
  `team_members_delete`.

They need an OAuth access token and refuse an older user token before sending
anything; there is no fallback to an older API. `auth_login` stores an older
token, so in local stdio these tools are refused after a password login: tell
the assistant your `location_id` then. `ALTEGIO_USER_TOKEN` with an `ag_at_…`
token opens them there, for the hour such a token lives. The hosted server
renews the sign-in through the app. Every other tool keeps working with the
older token.

`MCP_PUBLIC_BASE_URL` names the externally reachable full MCP endpoint in tool
hints. For a local deployment this may be `http://localhost:3000/mcp`; it does not
configure routing or authentication. `ALTEGIO_EXPOSE_PASSWORD_LOGIN` defaults to
false for HTTP. `MCP_DEFAULT_VIEW` sets what `/mcp` lists: `compact` (the
default) or `full`, the flat list `/mcp/full` serves; the address and what a
direct call reaches stay the same. `REQUIRE_DELEGATED_IDENTITY` can require
proxy identity when the chosen authentication flow supplies it.

See [.env.example](.env.example), the authoritative
[configuration schema](src/config/schema.ts), and [deployment](CI-CD.md).
The Docker image runs as a non-root user and includes the documents served as
MCP resources.

## Tool contracts

Tool input and output contracts use JSON Schema. Curated tools reject unknown
top-level arguments. Expected execution failures use MCP `isError` results.

Every tool result includes `structuredContent.next_step` as a required
`string | null`. A string names the follow-up tool and the arguments or
prerequisites needed to proceed, or explains how to recover from a refusal.
`null` means the server has no follow-up to recommend. For example, a paged
`appointments_list` result can recommend calling `appointments_list` again with
`page=2`, the returned `page_size` and the same filters. A
`confirmation_required` result uses the same field to explain how to proceed
after the user explicitly agrees.

Every `isError` result also includes `structuredContent.error`: `source`
(`altegio` when Altegio answered, `server` when this server refused the call or
got no answer), `http_status`, `code`, `detail` (Altegio's own message), field
`errors`, `request_id` and `retry_after`; what is not known is `null`. The text
block starts with the HTTP status and quotes Altegio's message as data.
`error.outcome` is `"unknown"` when a write may have been saved although Altegio
did not confirm it: a timeout, a dropped connection, a 5xx, an unusable success
answer, or a later step of the same call that failed. Read the current state before repeating such a call. The server
never repeats a write itself.

The public vocabulary is **location**, **team member**, **appointment**,
**event**, **client**, **service** and **resource**. Team-member tools are
`team_members_list`, `team_members_create`, `team_members_update`, and
`team_members_delete`; the onboarding batch is
`onboarding_add_team_members_batch`. See [CHANGELOG.md](CHANGELOG.md) for breaking
changes. Upstream wire names remain inside adapters, and so does the API
version: a tool or catalog operation is one capability whichever version serves
it. Tools move to API v3 one by one; the rest use V2 where they can and V1 only
where V2 has no equivalent.

Group events — classes, workshops and other sessions many clients book into —
are the `events_*` pack: `events_list`, `events_get` (with the bookings),
`events_list_dates`, `events_list_services`, `events_create`, `events_update`,
`events_delete`, `events_duplicate`, the duplication patterns
(`events_list_duplication_strategies`, `events_create_duplication_strategy`,
`events_update_duplication_strategy`, `events_delete_duplication_strategy`),
`events_book_clients` (one client or up to 50, partial success reported per
client), `events_update_appointment` and `events_reschedule_appointment`.

Money at the reception desk is on `/mcp` and `/mcp/ops`: `visits_get` reads a
visit (its visit items, payments, amount due and the ways it can be paid),
`visits_add_payment` and `visits_cancel_payment` record and cancel a payment,
`client_accounts_list_for_client` and `client_accounts_deposit` read and top up
a client account, and `accounts_and_cash_registers_list` lists where money is
received. Back-office money is on `/mcp` and `/mcp/finance`: `financial_transactions_list`,
`financial_transactions_create`, `financial_transactions_update`,
`financial_transactions_delete`, `financial_transactions_list_payment_items`
(payment items with their income or expense category) and
`payroll_get_calculation` (a team member's payroll and settlements for a
period). Amounts are in major units next to the location's ISO currency code,
and every write that records, moves or deletes money asks for confirmation.

Inventory is the `inventory_*` pack with `products_search`, `suppliers_and_partners_list`
and the appointment consumables pair: `inventory_list` (a location's
inventories), `products_search` (by name, article number or barcode, with the
quantity in each inventory on request), `inventory_list_operations` (product
lines by date or document), `inventory_create_operation` (a sale, product
receipt or write-off as one document), `inventory_delete_document`,
`inventory_list_bills_of_materials`, `appointments_get_consumables` and
`appointments_set_consumables` (read-modify-write of one service's
consumables, with the change shown before it is applied). Quantities carry
their unit and money carries the location's ISO currency code. Recording an
operation records no payment; consumables move stock only once the appointment
is marked arrived.

Every collection result uses one pagination contract. Inputs are `page`
(1-based) and `page_size` (default 25, maximum 300 unless a tool documents a
lower cap). Output carries the rows in `items` and a `pagination` object with
`page`, `page_size`, `returned`, `total` (exact count, or `null` when the source
does not report one), `has_more` and `next_page` (`null` on the last page).
Unpaged V1 reference lists are sorted by id and paged locally; appointments and
locations use upstream paging, so a full last page can be followed by one empty
page and no unknown total is invented. Date-windowed histories return
`pagination.next_date_from` / `next_date_to` instead of a page number. Each
request reads current data, so concurrent changes can shift page boundaries.

Client contacts are opt-in where supported: pass `include_contacts: true` when
contact details are needed. Business names and comments are untrusted data.
Destructive tools, and `inventory_create_operation`, which moves stock,
request confirmation through MCP form elicitation. The prompt
names the target and consequences; the standard `accept` action approves it,
while `decline` or `cancel` leaves everything unchanged. No extra form field is
required. Clients without form elicitation receive a `confirmation_token` and
must repeat the identical call with it after the user agrees. A read-only
annotation alone is not an authorization boundary. Report download links are
temporary, process-local, and bound to their creating principal and permitted
location.

`feedback_submit` lets an agent report a bug (a tool or operation failed or
answered wrongly) or a feature request (a capability the task needs is missing)
to the team that runs the server. Every view serves it, the read-only one
included, and no token scope gates it: it changes nothing in the location. The
report is one `agent_feedback` event in the server log, carrying the same
request, route, session and client fields as the call's `tool_call` line, plus
a hash of the signed-in user and the model the agent names, with bounded free
text in which contact details and secrets are masked. A failed call that looks
like a defect (an API 5xx answer, an untyped error) and an operation search
that matches nothing end with one sentence pointing at the tool; validation,
access and transient failures do not. Each user may file 5 reports per 10
minutes.

Failed `tool_call` events include bounded upstream diagnostics: failure kind
(`timeout`, `cancelled`, or `network`), phase (`admission`, `headers`, `body`,
or `retry_wait`), HTTP method, a fixed route template (or `other`), and request
and response counts. A body failure can therefore have a successful HTTP response;
an admission timeout can have zero requests sent. These fields never contain
URLs, query strings, arguments, response contents, or error messages. Cash-flow
structure failures add a fixed `cash_flow_parse_reason` code. These diagnostics
do not change retry policy: ambiguous writes are never replayed automatically.

## Resources and prompts

MCP resources include the product model, glossary, onboarding guide, analytics
coverage, data model, and workflow guidance. Prompts guide onboarding and
analytics workflows. Discover the current inventory using `resources/list`,
`resources/templates/list`, and `prompts/list`.

## Development

```sh
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npm run surface:check
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [TESTING.md](TESTING.md).
The generated catalog is committed so ordinary contributors do not need access
to a separate specification checkout. Set `ALTEGIO_API_DOCS` when rebuilding it;
see [OPENAPI.md](OPENAPI.md). Without a spec, the real drift check is unavailable;
public synthetic generator tests still run. Never edit generated artifacts by hand.
For verified tarballs and container archives, see [RELEASING.md](RELEASING.md).

## License and support

[MIT](LICENSE). Report reproducible problems through
[GitHub Issues](https://github.com/altegio/altegio-pro-mcp/issues). Sensitive reports
follow [SECURITY.md](SECURITY.md).

Hosted VM deployments can enable `GCP_STRUCTURED_LOGGING=true` to write bounded batches directly to Cloud Logging using their existing metadata service account. Entries expose root severity and indexed service, version, commit, request ID and outcome fields. Failed writes fall back to stderr with a 30-second retry cooldown; shutdown waits at most five seconds to flush. Local and stdio clients continue to use stderr.
