# Onboarding Wizard Guide

Complete guide for using the conversational onboarding assistant to set up your Altegio business from scratch.

## Overview

The onboarding wizard is served at `https://mcp.alteg.io/pro/onboarding` (and on stdio), not on the default address `https://mcp.alteg.io/pro`.

The onboarding wizard provides **12 specialized tools** to help new users quickly configure their business platform through natural conversation or bulk data import. Perfect for first-time setup with positions, staff, services, schedules, and client databases.

**Key Features:**

- Hybrid input: conversational or CSV/JSON bulk import
- Checkpoint/resume: automatically recover from errors
- Persistent state: track progress across sessions
- Test data generation: create sample appointments
- Phase-level rollback: undo specific setup steps

**Recommended setup order:**
`positions → staff → categories → services → schedules → clients → test_appointments`

Positions come first so staff can reference `position_id`. Work schedules come after staff — without them the appointment grid stays empty and the location isn't operational. Only team members imported with `has_schedule_access: true` can get a work schedule, and each team member's paid-seat and work-schedule answers come from the owner (see step 3).

### New steps

**Add positions (before staff):**

```typescript
onboarding_add_positions({
  location_id: 123456,
  positions: [
    { title: 'Senior Stylist' },
    { title: 'Manicurist' },
    { title: 'Receptionist' },
  ],
});
// Response lists created position IDs — use them as position_id when adding staff.
// CSV form: "title\nSenior Stylist\nManicurist"
```

**Set work schedules (after staff):**

```typescript
onboarding_set_schedules({
  location_id: 123456,
  schedules: [
    {
      team_member_id: 101, // from onboarding_add_team_members_batch response
      dates: ['2026-08-01', '2026-08-02'],
      slots: [{ from: '09:00', to: '18:00' }],
    },
  ],
});
```

## Quick Start

### 1. Login and Start

```typescript
// Public HTTP is already authorized with Altegio OAuth.
// In local stdio mode only, authenticate if needed:
auth_login({
  email: 'your-email@example.com',
  password: 'your-password',
});

// Start onboarding for your location
onboarding_start({
  location_id: 123456,
});
// Response: "Onboarding session initialized for location 123456
//           State saved under the current principal and location
//           Next steps: Add service categories, then staff and services"
```

### 2. Add Service Categories

```typescript
onboarding_add_categories({
  location_id: 123456,
  categories: [
    { title: 'Hair Services', external_id: 'hair', sort_weight: 1 },
    { title: 'Nail Services', external_id: 'nails', sort_weight: 2 },
    { title: 'Spa Treatments', external_id: 'spa', sort_weight: 3 },
  ],
});
// Response: "Successfully created 3 categories
//           IDs: [501, 502, 503]
//           Checkpoint saved at phase: categories"
```

### 3. Import Staff (CSV or JSON)

**Ask the owner two questions for every team member first.** The import never
defaults them and refuses the whole batch, before creating anyone, when a team
member has no answer:

- `has_paid_seat` — does this team member take a paid seat? On per-seat
  licensing a paid seat is billed and counts against the location's team member
  limit; `false` creates a non-paid team member without a seat. Locations
  without per-seat licensing ignore it, but it is still asked.
- `has_schedule_access` — should the team member be in the work schedule, able
  to have working hours and take appointments? Anyone who gets a work schedule
  or appointments later needs `true`. Per-seat licensing allows it only on a
  paid seat (`has_paid_seat: false` with `has_schedule_access: true` is refused
  for that row).

Give the answers per team member, or once for the whole list with the
batch-level `has_paid_seat` / `has_schedule_access` when the owner gave one
answer for everybody. A row's own answer wins over the batch-level one.

**Option A: JSON Array**

```typescript
onboarding_add_team_members_batch({
  location_id: 123456,
  team_members: [
    {
      name: 'Alice Johnson',
      specialization: 'Senior Stylist',
      has_paid_seat: true,
      has_schedule_access: true,
    },
    {
      name: 'Bob Smith',
      specialization: 'Receptionist',
      has_paid_seat: false,
      has_schedule_access: false,
    },
  ],
});
```

**Option B: CSV String** (answers as `true`/`false`, `yes`/`no` or `1`/`0`)

```typescript
onboarding_add_team_members_batch({
  location_id: 123456,
  team_members: `name,specialization,has_paid_seat,has_schedule_access
Alice Johnson,Senior Stylist,yes,yes
Bob Smith,Nail Technician,yes,yes
Carol White,Massage Therapist,yes,yes`,
});

// Response: "Staff batch processing complete:
//           ✓ 3 staff members created (3 on a paid seat, 3 in the work schedule)
//           Next: Add service categories with onboarding_add_categories"
```

**Option C: one answer for the whole list**

```typescript
onboarding_add_team_members_batch({
  location_id: 123456,
  team_members: `name,specialization
Alice Johnson,Senior Stylist
Bob Smith,Nail Technician`,
  has_paid_seat: true,
  has_schedule_access: true,
});
```

**Missing answer — nothing is created:**

```typescript
onboarding_add_team_members_batch({
  location_id: 123456,
  team_members: [{ name: 'Alice Johnson' }],
});

// Response (error): "Refused: nothing was created. 1 of 1 team members have no
//           answer for the paid seat or the work schedule:
//           row 1 (has_paid_seat, has_schedule_access). Ask the location owner…"
```

Team members are created without user accounts. `phone`, `email` and `external_id`
columns are ignored: the create operation stores no contact details or external
id for a team member. To link or invite a user account, use `team_members_create` with
`user_phone` or `user_email`.

### 4. Add Services

```typescript
onboarding_add_services_batch({
  location_id: 123456,
  services: [
    {
      title: "Women's Haircut",
      price_min: 50,
      duration_seconds: 3600,
      category_id: 501, // Hair Services
    },
    {
      title: 'Hair Coloring',
      price_min: 80,
      price_max: 150,
      duration_seconds: 7200,
      category_id: 501,
    },
    {
      title: 'Manicure',
      price_min: 30,
      duration_seconds: 2700,
      category_id: 502, // Nail Services
    },
  ],
});
// Response: "Successfully created 3 services
//           Created IDs: [201, 202, 203]
//           Checkpoint saved at phase: services"
```

### 5. Import Client Database

```typescript
onboarding_import_clients({
  location_id: 123456,
  clients_csv: `name,phone,email,surname,comment
Sarah Miller,+1234560001,sarah@example.com,Miller,VIP client
John Davis,+1234560002,john@example.com,Davis,
Emma Wilson,+1234560003,,Wilson,Prefers email contact`,
});

// Response: "Successfully imported 3 clients
//           Created IDs: [1001, 1002, 1003]
//           Skipped duplicates: 0
//           Checkpoint saved at phase: clients"
```

### 6. Generate Test Appointments

```typescript
onboarding_create_test_appointments({
  location_id: 123456,
  count: 5,
});

// Response: "Successfully created 5 test appointments
//           Appointment IDs: [301, 302, 303, 304, 305]
//           Distributed across next 7 days
//           Staff used: [101, 102, 103]
//           Services used: [201, 202, 203]
//           Checkpoint saved at phase: test_appointments"
```

### 7. Check Status

```typescript
onboarding_status({
  location_id: 123456,
});

// Response: "Onboarding Status for Location 123456
//           Current phase: complete
//           Started: 2025-01-29T10:30:00.000Z
//
//           Completed Phases:
//           ✓ categories - 3 entities created (2025-01-29T10:31:15.000Z)
//           ✓ staff - 3 entities created (2025-01-29T10:32:45.000Z)
//           ✓ services - 3 entities created (2025-01-29T10:34:20.000Z)
//           ✓ clients - 3 entities created (2025-01-29T10:36:00.000Z)
//           ✓ test_appointments - 5 entities created (2025-01-29T10:37:30.000Z)
//
//           Status: Onboarding complete!"
```

## CSV Format Reference

### Staff CSV Template

```csv
name,specialization,position_id,has_paid_seat,has_schedule_access
Alice Johnson,Senior Stylist,11,yes,yes
Bob Smith,Receptionist,12,no,no
Carol White,Massage Therapist,11,yes,yes
```

**Required fields:** `name`; `has_paid_seat` and `has_schedule_access` in
every row unless passed once for the batch
**Optional fields:** `specialization`, `position_id`

**Notes:**

- Answers: `true`/`false`, `yes`/`no` or `1`/`0`, in any case. A blank cell is
  no answer, never `false`.
- `phone`, `email` and `external_id` columns are accepted and ignored — nothing
  stores them for a team member.

### Services CSV Template

```csv
title,price_min,price_max,duration_seconds,category_id,external_id
Women's Haircut,50,60,60,501,haircut-w
Men's Haircut,35,45,45,501,haircut-m
Hair Coloring,80,150,120,501,color
Manicure,30,40,45,502,manicure
Pedicure,45,60,60,502,pedicure
Swedish Massage,70,90,90,503,massage-sw
```

**Required fields:** `title`, `price_min`, `duration_seconds`
**Optional fields:** `price_max`, `category_id`, `external_id`

**Notes:**

- Prices: numeric values (no currency symbols)
- Duration: minutes as integer
- Category ID: use IDs from `onboarding_add_categories` response

### Clients CSV Template

```csv
name,phone,email,surname,comment
Sarah Miller,+1234560001,sarah@example.com,Miller,VIP client
John Davis,+1234560002,john@example.com,Davis,Prefers afternoon appointments
Emma Wilson,,emma@example.com,Wilson,Email contact only
```

**Required fields:** Either `phone` OR `email` (at least one)
**Optional fields:** `surname`, `comment`

**Notes:**

- Deduplication: automatically skips existing phone/email combinations
- Phone format: any format accepted, but international recommended
- Comment: free-text notes about client preferences

## Advanced Features

### Preview Data Before Import

Check data parsing and validation without creating entities:

```typescript
onboarding_preview_data({
  data_type: 'staff',
  raw_input: `name,specialization,has_paid_seat,has_schedule_access
Alice Johnson,Senior Stylist,yes,yes
Bob Smith,Nail Technician,,`,
});

// Response: "Preview of staff data:
//           Total rows: 2
//           Fields per row: 4
//           …
//           1 of 2 row(s) have no has_paid_seat or has_schedule_access answer.
//           Before importing, ask the location owner…
//           Proceed with onboarding_add_team_members_batch to create entities."
//           (the rows themselves follow in a fenced block)
```

### Resume After Error

If an error interrupts the onboarding process:

```typescript
// Later, in a new session (public HTTP reconnects with Altegio OAuth;
// local stdio calls auth_login first only when its session is absent)

onboarding_resume({
  location_id: 123456,
});

// Response: "Onboarding session resumed for location 123456
//           Current phase: services
//
//           Completed:
//           ✓ categories - 3 entities
//           ✓ staff - 3 entities
//
//           Next steps: Continue with onboarding_add_services_batch()
//           or onboarding_status() for full progress"
```

### Rollback Specific Phase

Undo a phase and delete created entities:

```typescript
onboarding_rollback_phase({
  location_id: 123456,
  phase_name: 'test_appointments',
});

// Response: "Rollback preview for phase: test_appointments
//           Entities to delete: 5 appointments
//           IDs: [301, 302, 303, 304, 305]
//
//           Confirm deletion? This action cannot be undone."

// After confirmation:
// "Successfully rolled back phase: test_appointments
//  Deleted 5 appointments
//  State reset to phase: test_appointments
//  You can now re-run onboarding_create_test_appointments() with different parameters"
```

**Rollback order (reverse dependency):**

1. `test_appointments` (depends on staff, services, clients) — deleted via API
2. `clients` (standalone) — deleted via API
3. `schedules` (depends on staff) — deleted via API
4. `services` (depends on categories) — deleted via API
5. `categories` (standalone) — deleted via API
6. `staff` (depends on positions) — deleted via API
7. `positions` (standalone) — deleted via API; a position still assigned to a team member may be refused and stays checkpointed

If an API deletion fails, the failed entity ID remains in the checkpoint so a
later rollback can retry it and the audit trail is not lost.

Supported `phase_name` values for `onboarding_rollback_phase`: `positions`, `staff`, `services`, `categories`, `schedules`, `clients`, `test_appointments`.

> **Note:** Pass `phase_name: "test_appointments"` to roll back test appointments. Internally the persisted phase key remains `test_bookings` (backward-compatible on-disk state under `~/.altegio-mcp/onboarding/`); the MCP maps the agent-facing name to it, so no legacy term is exposed to the agent.

## Error Handling

### Partial Success

If some entries fail during batch import:

```typescript
onboarding_add_team_members_batch({
  location_id: 123456,
  team_members: [
    {
      name: 'Alice',
      specialization: 'Stylist',
      has_paid_seat: true,
      has_schedule_access: true,
    },
    // Per-seat licensing: a non-paid team member cannot be in the work schedule
    {
      name: 'Dana',
      specialization: 'Assistant',
      has_paid_seat: false,
      has_schedule_access: true,
    },
    {
      name: 'Bob',
      specialization: 'Barber',
      has_paid_seat: true,
      has_schedule_access: true,
    },
  ],
});

// Response: "Staff batch processing complete:
//           ✓ 2 staff members created (2 on a paid seat, 2 in the work schedule)
//
//           ✗ 1 failed; each row and the reason the API gave are listed below.
//           failed row 1: Dana: Non-billable team members cannot have schedule access
//
//           Checkpoint saved with successfully created entities
//           Fix failed entries and re-run with corrected data"
```

### Network Errors

Automatic checkpoint before error, allowing safe resume:

```typescript
// During import, network timeout occurs
// System automatically saves checkpoint with created IDs before throwing error

// Resume in new session:
onboarding_resume({ location_id: 123456 });
// Response shows which entities were successfully created before error
```

### Rate Limiting

Built-in handling for API rate limits (200 req/min):

```typescript
// Server automatically pauses when rate limit approached
// Progress displayed during large imports:
// "Processing staff batch: 45/100 created (rate limit: waiting 10s...)"
```

## State Management

### State File Location

Local stdio:

```
~/.altegio-mcp/onboarding/{company_id}/state.json
```

HTTP deployments use a non-reversible principal key so two authenticated
callers onboarding the same location never share checkpoints:

```
~/.altegio-mcp/onboarding/principals/{principal_key}/{company_id}/state.json
```

### Durability and repeated batches

The file store supports **one Node.js process per onboarding directory** on a
local filesystem with atomic rename and file/directory synchronization. All
manager and handler instances in that process share a queue keyed by principal
and location. Imports, phase transitions, repeated starts and rollback hold that
queue through their API calls and state updates. Different principals and
locations remain independent. Multiple processes or replicas must use separate
directories; sharing a directory between simultaneous processes is unsupported.
A stopped or killed process can be replaced by a new process using the same
directory.

A session must exist and its state must validate and accept a checkpoint before
an import creates anything. Starting an existing session preserves its history.
Each successful row is persisted before the next row is created; completing the
batch and moving to its next phase happen in one state update. Retry only the
failed rows: successful IDs remain recorded across batches. Each checkpoint's
`entity_ids` is the distinct set still eligible for rollback, and its `batches`
retain the individual IDs, timestamps and metadata. `completed: false` marks an
interrupted batch. Batch `metadata.failed_rows` counts refused rows, while
`metadata.source: "test_appointments"` identifies explicitly created test clients.

Writes use private directories (`0700`) and unique private files (`0600`), sync
file contents, replace `state.json` atomically and sync its directory. Existing
state permissions are tightened when loading. An interruption leaves the old or
new complete JSON file; an abandoned private `.tmp` file is ignored and may be
removed while the writer is stopped.

The local file and the upstream API cannot commit one transaction together. A
crash or storage failure after an upstream mutation but before its checkpoint
may require manual reconciliation. A storage failure stops the batch immediately
and reports the known created ID; ambiguous upstream writes are never retried
automatically. Do not rerun the entire batch to resolve an uncertain outcome.
Timeouts, cancellations, network failures, malformed success responses and server
errors stop further creations and leave the batch marked interrupted. Only an
explicit 4xx refusal (except the ambiguous HTTP 408) counts as a failed row that
allows the remaining rows to proceed. Status and resume report interrupted history.
Rollback retains interrupted batch markers even after all known IDs are removed;
reconcile any unconfirmed writes before clearing that history or importing again.

Schedule batches retain their exact staff/date pairs and slots separately.
`metadata.requested_schedules` on each batch holds the original request, while
`metadata.schedules` holds only confirmed workdays and the checkpoint combines
that applied history. Each workday is written and checkpointed separately; a
refused later date retains the earlier successes and counts as a failed row. Onboarding accepts
schedules only for team members created in the session and refuses to overwrite
an existing unowned workday. A repeated batch may edit a day already recorded by
this session. Rollback deduplicates those staff/date pairs, records each confirmed
deletion, and retains only failed dates for retry. Other phases likewise retain
only IDs whose deletion has not been confirmed. A documented HTTP 404 for a
recorded ID counts as already absent. Rollback rewinds the wizard to the affected
phase, without removing any other phase's checkpoint.

Test appointments create their synthetic clients explicitly, persist their IDs
under `clients`, and disable appointment SMS. A client creation conflict is a
failed row; the wizard never looks up or substitutes an existing customer. Even
if an appointment fails, its already-created client remains available for
`clients` rollback. Roll back appointments before clients.

### Persisted format compatibility

New writes use `version: 2`. Unversioned state is accepted and its surviving
checkpoint is treated as a single `legacy-<phase>` batch. The next mutation writes
the v2 format without changing those IDs. The current reader also accepts files
without batch records. Older servers must not write v2 files: they would overwrite
batch history. Stop the writer and keep a backup before changing server versions.

History already lost by an older server cannot be reconstructed automatically.
Legacy schedule checkpoints without complete staff/date metadata, unknown format
versions, malformed files and mismatched location IDs fail closed. Reconcile or
restore such a file before importing; starting onboarding does not overwrite it.
The wizard never discovers rollback targets by listing all location objects.

**Example v2 checkpoint:**

```json
{
  "version": 2,
  "company_id": 123456,
  "phase": "categories",
  "started_at": "2026-11-03T10:30:00.000Z",
  "updated_at": "2026-11-03T10:32:45.000Z",
  "checkpoints": {
    "staff": {
      "completed": true,
      "entity_ids": [101, 102],
      "timestamp": "2026-11-03T10:32:45.000Z",
      "batches": [
        {
          "id": "6d152ad9-76ef-48b3-a229-8f40c68d87db",
          "completed": true,
          "entity_ids": [101, 102],
          "timestamp": "2026-11-03T10:32:45.000Z",
          "metadata": { "failed_rows": 0 }
        }
      ],
      "metadata": { "failed_rows": 0 }
    }
  },
  "conversation_context": {}
}
```

### Principal and Multi-Location Isolation

Each authenticated principal and location has an isolated state directory,
allowing parallel onboarding without cross-user checkpoint reads or resets:

```typescript
// Location A onboarding
onboarding_start({ location_id: 111111 })
onboarding_add_team_members_batch({ location_id: 111111, ... })

// Location B onboarding (independent)
onboarding_start({ location_id: 222222 })
onboarding_add_team_members_batch({ location_id: 222222, ... })

// Local stdio states are saved separately:
// ~/.altegio-mcp/onboarding/111111/state.json
// ~/.altegio-mcp/onboarding/222222/state.json
```

## Complete Workflow Example

Full onboarding from scratch to operational platform:

```typescript
// 1. Public HTTP: connect with Altegio OAuth.
//    Local stdio only: log in if needed.
auth_login({ email: 'owner@salon.com', password: 'secure123' });

// 2. Start onboarding
onboarding_start({ location_id: 123456 });

// 3. Create service categories
onboarding_add_categories({
  location_id: 123456,
  categories: [
    { title: 'Hair Services', sort_weight: 1 },
    { title: 'Nail Services', sort_weight: 2 },
  ],
});
// Note category IDs: [501, 502]

// 4. Import staff from CSV (paid seat and work schedule answered by the owner)
onboarding_add_team_members_batch({
  location_id: 123456,
  team_members: `name,specialization,has_paid_seat,has_schedule_access
Alice Johnson,Senior Stylist,yes,yes
Bob Smith,Nail Technician,yes,yes
Carol White,Manicurist,yes,yes`,
});
// Created staff IDs: [101, 102, 103]

// 5. Add services
onboarding_add_services_batch({
  location_id: 123456,
  services: `title,price_min,price_max,duration_seconds,category_id
Women's Haircut,50,60,60,501
Hair Coloring,80,150,120,501
Manicure,30,40,45,502
Pedicure,45,60,60,502`,
});
// Created service IDs: [201, 202, 203, 204]

// 6. Import clients
onboarding_import_clients({
  location_id: 123456,
  clients_csv: `name,phone,email,surname
Sarah Miller,+1234560001,sarah@example.com,Miller
John Davis,+1234560002,john@example.com,Davis
Emma Wilson,+1234560003,emma@example.com,Wilson`,
});
// Created client IDs: [1001, 1002, 1003]

// 7. Generate test appointments
onboarding_create_test_appointments({
  location_id: 123456,
  count: 5,
});
// Created appointment IDs: [301, 302, 303, 304, 305]

// 8. Verify completion
onboarding_status({ location_id: 123456 });
// Status: complete
// Total entities: 3 categories, 3 staff, 4 services, 3 clients, 5 appointments
```

**Time estimate:** 5-10 minutes for typical salon setup (vs 30+ minutes manual entry)

## Troubleshooting

### Error: "Authentication required"

**Solution:** reconnect public HTTP with Altegio OAuth, or run `auth_login()` in local stdio mode

### Error: "Category ID not found"

**Solution:** Run `onboarding_add_categories()` before `onboarding_add_services_batch()`

### Error: "No staff or services available for test appointments"

**Solution:** Create at least 1 staff member and 1 service before generating test appointments

### CSV parsing fails with quoted fields

**Solution:** Use double quotes for fields containing commas:

```csv
name,comment
Alice,"Specializes in coloring, cutting, and styling"
Bob,"Prefers morning shifts, available Mon-Fri"
```

### Rate limit errors during large imports

**Solution:** Import in smaller batches (50-100 rows at a time) or let the system auto-retry after delay

## API Reference

### Control Tools

**`onboarding_start(location_id)`**

- Initialize new onboarding session
- Creates state file with `phase: "init"`
- Returns: session ID and next steps

**`onboarding_resume(location_id)`**

- Load existing state from file
- Display progress summary
- Suggest next action based on current phase

**`onboarding_status(location_id)`**

- Show current phase, completed steps, entity counts
- Display checkpoint timestamps
- Read-only, no state changes

### Data Input Tools

**`onboarding_add_categories(location_id, categories)`**

- Create service category hierarchy
- Input: `[{title, external_id?, sort_weight?}, ...]`
- Returns: created category IDs

**`onboarding_add_positions(location_id, positions)`**

- Bulk create staff positions/roles from JSON array or CSV string
- Required: `title`
- Run before staff so staff can reference `position_id`

**`onboarding_add_team_members_batch(location_id, team_members, has_paid_seat?, has_schedule_access?)`**

- Bulk add staff from JSON array or CSV string
- Required: `name`, plus the owner's `has_paid_seat` and `has_schedule_access`
  answers per row or once for the batch (a missing answer refuses the batch)
- Optional: `specialization`, `position_id`
- Ignored: `phone`, `email`, `external_id`

**`onboarding_add_services_batch(location_id, services)`**

- Bulk add services from JSON array or CSV string
- Required: `title`, `price_min`, `duration_seconds`
- Optional: `price_max`, `category_id`, `external_id`

**`onboarding_set_schedules(location_id, schedules)`**

- Set work schedules (working hours) for staff members
- Each entry: `team_member_id`, `dates` (YYYY-MM-DD[]), `slots` (`[{from, to}]` in HH:MM)
- Use staff IDs returned by `onboarding_add_team_members_batch`
- Without schedules the appointment grid stays empty

**`onboarding_import_clients(location_id, clients_csv)`**

- Import client database from CSV
- Required: `name` + (`phone` OR `email`)
- Optional: `surname`, `comment`
- Deduplicates by phone/email

**`onboarding_create_test_appointments(location_id, count?)`**

- Generate sample appointments (default: 5)
- Requires: at least 1 staff + 1 service
- Distributes across next 7 days

### Utility Tools

**`onboarding_preview_data(data_type, raw_input)`**

- Parse and validate without creating entities
- Types: 'staff', 'services', 'clients', 'categories'
- Shows structured preview with validation errors

**`onboarding_rollback_phase(location_id, phase_name)`**

- Delete entities from specified phase
- Reset state to previous checkpoint
- Confirmation required for destructive action

## Best Practices

1. **Always preview large datasets** before importing:

   ```typescript
   onboarding_preview_data({ data_type: 'staff', raw_input: csv_data });
   ```

2. **Create categories first** before services (services depend on category IDs)

3. **Use meaningful external_ids** for external integrations:

   ```typescript
   { title: "Haircut", external_id: "service-haircut-001" }
   ```

4. **Check status regularly** during multi-step onboarding:

   ```typescript
   onboarding_status({ location_id: 123456 });
   ```

5. **Test with small batches** before full import (10-20 rows)

6. **Save CSV templates** for future use or additional locations

7. **Use rollback for corrections** rather than manual deletion. Roll back
   team members before the positions they use:
   ```typescript
   onboarding_rollback_phase({ location_id: 123456, phase_name: 'staff' });
   onboarding_rollback_phase({ location_id: 123456, phase_name: 'positions' });
   ```

## Next Steps

After completing onboarding:

1. **Verify data:** Use existing tools to check created entities

   ```typescript
   team_members_list({ location_id: 123456 });
   services_list({ location_id: 123456 });
   appointments_list({ location_id: 123456 });
   ```

   `team_members_list` and `services_list` need an Altegio OAuth sign-in. After
   `auth_login` in local stdio they are refused; the wizard's own steps are not
   affected.

2. **Customize settings:** Update staff schedules, service configurations

3. **Start operations:** Create real appointments using `appointments_create()`

4. **Monitor performance:** Check appointment patterns, popular services

5. **Scale as needed:** Add more staff, services, or locations using batch tools

## Support

- **Documentation:** Full MCP server docs in [README.md](../README.md)
- **API Reference:** [developer.alteg.io/api](https://developer.alteg.io/api)
- **Issues:** [GitHub Issues](https://github.com/altegio/altegio-pro-mcp/issues)
