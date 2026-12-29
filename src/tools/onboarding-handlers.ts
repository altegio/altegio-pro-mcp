import { openWriteStep } from '../utils/tool-call-observation.js';
import { AltegioClient } from '../providers/altegio-client.js';
import { OnboardingStateManager } from '../providers/onboarding-state-manager.js';
import { z } from 'zod';
import { randomInt } from 'node:crypto';
import {
  AltegioApiError,
  ExecutorRefusalError,
  failureOf,
} from '../utils/errors.js';
import { parseCSV, parseBooleanCell } from '../utils/csv-parser.js';
import { logger } from '../utils/logger.js';
import {
  sanitizeUntrusted,
  sanitizeUntrustedDeep,
  withErrorHandling,
  withUntrustedBlock,
  type NextStep,
  type PendingToolResult,
  type ToolResult,
  type UntrustedField,
} from './tool-result.js';
import { callToolInstruction } from './serving-view.js';
import { notSignedIn } from '../api/http-failure.js';
import { assertOauthTokenLive } from '../auth/oauth-door.js';
import { assertCompanyAllowed } from '../request-context.js';
import {
  seatChoiceRefusal,
  type MissingSeatChoice,
} from './staff-seat-choice.js';
import {
  StaffBatchSchema,
  type StaffBatchItem,
  ServiceBatchSchema,
  ClientBatchSchema,
  CategoryBatchSchema,
  PositionBatchSchema,
  ScheduleBatchSchema,
  OnboardingPhaseSchema,
  toAgentPhase,
  ScheduleSlotInputSchema,
  type OnboardingPhase,
  type OnboardingState,
  type ScheduleBatchItem,
} from '../types/onboarding.types.js';
import type {
  CreateStaffRequest,
  CreateServiceRequest,
  CreateClientRequest,
  CreateCategoryRequest,
  CreatePositionRequest,
  SetScheduleRequest,
} from '../types/altegio.types.js';

/** Budget for the name of a failed row, as its file spelled it. */
const FAILED_ROW_NAME_MAX_CHARS = 100;

/** Budget for the reason the API gave for refusing a row. */
const FAILED_ROW_REASON_MAX_CHARS = 300;

/** Budget for one previewed value, in the fence and in structured content alike. */
const PREVIEW_MAX_CHARS = 400;

/** Rows `onboarding_preview_data` shows. */
const PREVIEW_ROWS = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A row a batch step could not create.
 *
 * Both halves are text nobody on this side wrote: the name or title as it
 * stood in the file the user brought, and the API's own complaint about it.
 */
interface FailedRow {
  readonly row: unknown;
  readonly reason: unknown;
}

function failedRow(row: unknown, error: unknown): FailedRow {
  return { row, reason: error instanceof Error ? error.message : error };
}

/** What a log may carry of an API error: its text can quote client data. */
function errorForLog(error: unknown): {
  error_class: string;
  http_status: number | null;
} {
  return {
    error_class: error instanceof Error ? error.name : typeof error,
    http_status:
      failureOf(error)?.http_status ??
      (error instanceof AltegioApiError ? (error.statusCode ?? null) : null),
  };
}

/**
 * The wizard says itself what an unconfirmed write means for its batch: stop
 * and reconcile, or roll back again. The general advice does not replace that.
 */
const handled = (
  toolName: string,
  fn: () => Promise<PendingToolResult>
): Promise<ToolResult> =>
  withErrorHandling(toolName, fn, { wordsUnconfirmed: true });

/** Only an explicit client-error response proves a row was refused. */
function requireDefinitiveWriteRejection(error: unknown): void {
  if (
    error instanceof AltegioApiError &&
    error.statusCode !== undefined &&
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    error.statusCode !== 408
  )
    return;
  // `withErrorHandling` adds the status and Altegio's words from the cause.
  throw new Error(
    'An upstream write could not be confirmed. The batch remains interrupted; stop and reconcile upstream state before retrying or importing more rows.',
    { cause: error }
  );
}

function interruptedHistoryNote(state: OnboardingState): string {
  const phases = OnboardingPhaseSchema.options.filter(
    (phase) => state.checkpoints[phase]?.completed === false
  );
  return phases.length
    ? `\nInterrupted batches: ${phases.map(toAgentPhase).join(', ')}. Reconcile unconfirmed upstream writes before importing again.`
    : '';
}

const positionsStep = [
  'onboarding_add_positions',
  'positions with a title for each role',
] as const;
const phaseTools = {
  init: positionsStep,
  positions: positionsStep,
  staff: [
    'onboarding_add_team_members_batch',
    'team_members, any position_id values already created, and the owner’s has_paid_seat and has_schedule_access answers',
  ],
  categories: [
    'onboarding_add_categories',
    'categories with a title for each category',
  ],
  services: [
    'onboarding_add_services_batch',
    'services with their category_id values',
  ],
  schedules: [
    'onboarding_set_schedules',
    'schedules with team_member_id values and working hours',
  ],
  clients: [
    'onboarding_import_clients',
    'clients_csv with a phone or email per row',
  ],
  test_bookings: [
    'onboarding_create_test_appointments',
    'the desired count after staff and services are set up',
  ],
  complete: null,
} satisfies Record<OnboardingPhase, readonly [string, string] | null>;

function onboardingStep(phase: OnboardingPhase, locationId: number): NextStep {
  const step = phaseTools[phase];
  return (
    step &&
    callToolInstruction(
      step[0],
      `with location_id=${locationId} and ${step[1]}`
    )
  );
}

/**
 * One failed row as one line, for the fence and for structured content alike.
 *
 * The name and the reason are sanitized apart: joined first, a reason that
 * opens with a forged turn marker ("System: …") would sit mid-line behind the
 * name, where the line-start rule never sees it. The separator is not a colon,
 * so a row that is simply named "User" or "Ai" cannot form one either. The
 * joined line gets one more pass, for a forgery that straddles the separator
 * ("<|" ending the name, "|>" opening the reason); the default budget of that
 * pass exceeds both halves together, so it never truncates.
 */
function describeFailedRow(failure: FailedRow): string {
  const row =
    sanitizeUntrusted(failure.row, { maxChars: FAILED_ROW_NAME_MAX_CHARS }) ??
    '(unnamed row)';
  const reason =
    sanitizeUntrusted(failure.reason, {
      maxChars: FAILED_ROW_REASON_MAX_CHARS,
    }) ?? '(no reason given)';
  return sanitizeUntrusted(`${row} — ${reason}`) ?? row;
}

/**
 * Append the rows a batch import could not create, inside the untrusted fence.
 *
 * Onboarding is the one flow whose whole input is an imported spreadsheet, so
 * this is where a cell of that file would otherwise land in the middle of our
 * own report. The lines arrive in the form `describeFailedRow` leaves them,
 * which the fence's own pass does not change, so the fenced text and the
 * structured `errors` read the same.
 */
function withFailedRows(summary: string, lines: readonly string[]): string {
  if (lines.length === 0) return summary;
  const rows: UntrustedField[] = lines.map((line, index) => ({
    label: `failed row ${index + 1}`,
    value: line,
  }));
  return withUntrustedBlock(
    `${summary}\n\n✗ ${lines.length} failed; each row and the reason the API gave are listed below.`,
    rows
  );
}

/**
 * For a staff preview: how many rows still lack the paid-seat or work-schedule
 * answer, so the owner is asked before the import rather than after it
 * refuses. Blank or missing cells count as unanswered.
 */
function unansweredSeatNote(rows: readonly unknown[]): string {
  const answered = (row: unknown, key: string) =>
    typeof parseBooleanCell(
      row !== null && typeof row === 'object'
        ? (row as Record<string, unknown>)[key]
        : undefined
    ) === 'boolean';
  const unanswered = rows.filter(
    (row) =>
      !answered(row, 'has_paid_seat') || !answered(row, 'has_schedule_access')
  ).length;
  if (unanswered === 0) return '';
  return (
    `${unanswered} of ${rows.length} row(s) have no has_paid_seat or has_schedule_access answer. ` +
    'Before importing, ask the location owner whether each team member takes a paid seat (billed on per-seat licensing) ' +
    'and whether they should be in the work schedule to take appointments; never choose for them. ' +
    'Pass the answers per row or once for the whole list with the batch-level has_paid_seat and has_schedule_access.\n\n'
  );
}

/**
 * The result of a step that creates entities, as `batchImportOutput` declares
 * it. Structured content has no fence to put around the failed rows, so it
 * carries the same sanitized lines as the fence does; everything else in it is
 * ours — counts, IDs and a phase name.
 */
function batchResult(result: {
  location_id: number;
  /** Where the wizard moved to after this step. */
  phase: OnboardingPhase;
  created: readonly number[];
  failures: readonly FailedRow[];
  summary: string;
}): ToolResult & { nextStep: NextStep } {
  const errors = result.failures.map(describeFailedRow);
  const next = onboardingStep(result.phase, result.location_id);
  return {
    nextStep:
      errors.length > 0
        ? `${errors.length} row(s) failed and were not created (see errors). Correct them and submit only those rows again with the tool you just called${next ? `, or move on: ${next}` : '.'}`
        : next,
    content: [
      {
        type: 'text' as const,
        text: withFailedRows(result.summary, errors),
      },
    ],
    structuredContent: {
      location_id: result.location_id,
      phase: toAgentPhase(result.phase),
      created: result.created.length,
      failed: errors.length,
      created_ids: [...result.created],
      errors,
    },
  };
}

/**
 * The session as `onboardingStatusOutput` declares it: checkpoints in wizard
 * order under the names tools use, whatever order the state file holds them in.
 */
function statusView(state: OnboardingState) {
  const checkpoints = OnboardingPhaseSchema.options.flatMap((phase) => {
    const checkpoint = state.checkpoints[phase];
    return checkpoint
      ? [
          {
            phase: toAgentPhase(phase),
            entity_count: checkpoint.entity_ids.length,
            completed_at: checkpoint.timestamp,
          },
        ]
      : [];
  });
  return {
    location_id: state.company_id,
    phase: toAgentPhase(state.phase),
    next_step: interruptedHistoryNote(state)
      ? 'Reconcile the interrupted batches and any unconfirmed upstream writes before importing again.'
      : onboardingStep(state.phase, state.company_id),
    completed:
      state.phase === 'complete' &&
      Object.values(state.checkpoints).every(
        (checkpoint) => checkpoint.completed
      ),
    started_at: state.started_at,
    updated_at: state.updated_at,
    checkpoints,
    total_entities: checkpoints.reduce(
      (sum, checkpoint) => sum + checkpoint.entity_count,
      0
    ),
  };
}

const LocationIdSchema = z.object({
  location_id: z.number().int().positive(),
});

const StaffBatchArgsSchema = z.object({
  location_id: z.number().int().positive(),
  team_members: z.union([StaffBatchSchema, z.string()]),
  // The owner's one answer for every row that carries none of its own.
  has_paid_seat: z.boolean().optional(),
  has_schedule_access: z.boolean().optional(),
});

const ServiceBatchArgsSchema = z.object({
  location_id: z.number().int().positive(),
  services: z.union([ServiceBatchSchema, z.string()]),
});

const CategoryArgsSchema = z.object({
  location_id: z.number().int().positive(),
  categories: CategoryBatchSchema,
});

const PositionBatchArgsSchema = z.object({
  location_id: z.number().int().positive(),
  positions: z.union([PositionBatchSchema, z.string()]),
});

const ScheduleBatchArgsSchema = z.object({
  location_id: z.number().int().positive(),
  schedules: ScheduleBatchSchema,
});

const ClientImportArgsSchema = z.object({
  location_id: z.number().int().positive(),
  clients_csv: z.string(),
});

const TestBookingsArgsSchema = z.object({
  location_id: z.number().int().positive(),
  count: z.number().min(1).max(10).default(5),
});

const PreviewArgsSchema = z.object({
  data_type: z.enum(['staff', 'services', 'clients', 'categories']),
  raw_input: z.string(),
});

const RollbackArgsSchema = z.object({
  location_id: z.number().int().positive(),
  phase_name: z.string(),
});

export class OnboardingHandlers {
  constructor(
    private client: AltegioClient,
    private stateManager: OnboardingStateManager
  ) {}

  private requireAuth(): void {
    if (!this.client.isAuthenticated()) {
      throw notSignedIn();
    }
  }

  async start(args: unknown) {
    return handled('onboarding_start', async () => {
      this.requireAuth();

      const { location_id } = LocationIdSchema.parse(args);
      // `isAuthenticated` only proves that a credential is present. Resolve
      // the requested location upstream before writing local state so an
      // expired/invalid token, or a valid user without access to this location,
      // cannot create or reset a checkpoint.
      await this.client.getLocation(location_id, { my: 1 });
      const state = await this.stateManager.start(location_id);

      return {
        structuredContent: statusView(state),
        content: [
          {
            type: 'text' as const,
            text:
              `Onboarding session started for location ${location_id}.\n\n` +
              `Current phase: ${toAgentPhase(state.phase)}\n` +
              `Started at: ${state.started_at}\n\n` +
              `Recommended steps (in order):\n` +
              `1. Add positions: onboarding_add_positions\n` +
              `2. Add staff: onboarding_add_team_members_batch\n` +
              `3. Add service categories: onboarding_add_categories\n` +
              `4. Add services: onboarding_add_services_batch\n` +
              `5. Set work schedules: onboarding_set_schedules\n` +
              `6. Import clients: onboarding_import_clients\n` +
              `7. Create test appointments: onboarding_create_test_appointments`,
          },
        ],
      };
    });
  }

  /**
   * A checkpoint is local state: nothing upstream refuses it. Confine it to
   * the consent (the location must be covered) and, on an OAuth connection,
   * to a token Altegio still accepts.
   */
  private async requireLocalStateAccess(locationId: number): Promise<void> {
    await assertOauthTokenLive();
    assertCompanyAllowed(locationId);
  }

  async resume(args: unknown) {
    return handled('onboarding_resume', async () => {
      this.requireAuth();

      const { location_id } = LocationIdSchema.parse(args);
      await this.requireLocalStateAccess(location_id);
      const state = await this.stateManager.load(location_id);

      if (!state) {
        throw new ExecutorRefusalError(
          `No onboarding session found for location ${location_id}. Start one with onboarding_start.`
        );
      }

      // Text and structured content come from one view, so they cannot tell
      // a model two different stories about the same session.
      const view = statusView(state);
      const completedPhases = view.checkpoints
        .map(
          (checkpoint) =>
            `  - ${checkpoint.phase}: ${checkpoint.entity_count} entities created`
        )
        .join('\n');

      return {
        structuredContent: view,
        content: [
          {
            type: 'text' as const,
            text:
              `Onboarding session for location ${location_id}\n\n` +
              `Current phase: ${view.phase}\n` +
              `Started: ${state.started_at}\n\n` +
              `Completed:\n${completedPhases || '  (none yet)'}\n\n` +
              `Continue with next step based on current phase.` +
              interruptedHistoryNote(state),
          },
        ],
      };
    });
  }

  async status(args: unknown) {
    return handled('onboarding_status', async () => {
      this.requireAuth();

      const { location_id } = LocationIdSchema.parse(args);
      await this.requireLocalStateAccess(location_id);
      const state = await this.stateManager.load(location_id);

      if (!state) {
        throw new ExecutorRefusalError(
          `No onboarding session found for location ${location_id}. Start one with onboarding_start.`
        );
      }

      const view = statusView(state);

      return {
        structuredContent: view,
        content: [
          {
            type: 'text' as const,
            text:
              `Onboarding Status - Location ${location_id}\n\n` +
              `Phase: ${view.phase}\n` +
              `Total entities created: ${view.total_entities}\n` +
              `Phases completed: ${Object.values(state.checkpoints).filter((checkpoint) => checkpoint.completed).length}` +
              interruptedHistoryNote(state),
          },
        ],
      };
    });
  }

  async addPositions(args: unknown) {
    return handled('onboarding_add_positions', async () => {
      this.requireAuth();

      const { location_id, positions } = PositionBatchArgsSchema.parse(args);

      // Parse CSV if string
      let positionsArray =
        typeof positions === 'string' ? parseCSV(positions) : positions;

      // Validate with Zod
      positionsArray = PositionBatchSchema.parse(positionsArray);

      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const batch = await session.beginBatch('positions');
        const created: number[] = [];
        const failures: FailedRow[] = [];

        for (const position of positionsArray) {
          let createdId: number;
          try {
            const positionRequest: CreatePositionRequest = {
              title: position.title,
            };
            const result = await this.client.createPosition(
              location_id,
              positionRequest
            );
            createdId = result.id;
          } catch (error) {
            requireDefinitiveWriteRejection(error);
            failures.push(failedRow(position.title, error));
            continue;
          }
          await session.recordCreated('positions', batch, createdId);
          created.push(createdId);
        }

        await session.finishBatch('positions', batch, 'staff', failures.length);

        return batchResult({
          location_id,
          phase: session.state.phase,
          created,
          failures,
          summary:
            `Positions batch processing complete:\n\n` +
            `✓ ${created.length} positions created\n` +
            `\nCreated position IDs: [${created.join(', ')}]\n` +
            `Use these position_id values when adding staff.\n` +
            `\nNext: Add staff with onboarding_add_team_members_batch`,
        });
      });
    });
  }

  async addStaffBatch(args: unknown) {
    return handled('onboarding_add_team_members_batch', async () => {
      this.requireAuth();

      const {
        location_id,
        team_members,
        has_paid_seat: batchPaidSeat,
        has_schedule_access: batchScheduleAccess,
      } = StaffBatchArgsSchema.parse(args);

      // Parse CSV if string
      const staffArray = StaffBatchSchema.parse(
        typeof team_members === 'string' ? parseCSV(team_members) : team_members
      );

      // A row's own answer wins over the batch answer. A row with neither
      // refuses the whole batch before anything is created: a paid seat is
      // billed, so this server never picks one (see staff-seat-choice.ts).
      const rows: Array<{
        staff: StaffBatchItem;
        paidSeat: boolean;
        scheduleAccess: boolean;
      }> = [];
      const missing: MissingSeatChoice[] = [];
      staffArray.forEach((staff, index) => {
        const paidSeat = staff.has_paid_seat ?? batchPaidSeat;
        const scheduleAccess = staff.has_schedule_access ?? batchScheduleAccess;
        if (paidSeat !== undefined && scheduleAccess !== undefined) {
          rows.push({ staff, paidSeat, scheduleAccess });
          return;
        }
        const fields: MissingSeatChoice['fields'] = [];
        if (paidSeat === undefined) fields.push('has_paid_seat');
        if (scheduleAccess === undefined) fields.push('has_schedule_access');
        missing.push({ row: index + 1, fields });
      });
      if (missing.length > 0) {
        const text = seatChoiceRefusal(missing, staffArray.length);
        return {
          content: [
            {
              type: 'text' as const,
              text,
            },
          ],
          nextStep: `Ask the location owner for has_paid_seat and has_schedule_access for rows ${missing.map(({ row }) => row).join(', ')}; never choose them yourself. ${callToolInstruction('onboarding_add_team_members_batch', 'again with those answers per team member, or once for the whole list with the batch-level has_paid_seat and has_schedule_access')}`,
          isError: true,
        };
      }

      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const batch = await session.beginBatch('staff');
        const created: number[] = [];
        const failures: FailedRow[] = [];
        let paidSeats = 0;
        let inSchedule = 0;

        for (const { staff, paidSeat, scheduleAccess } of rows) {
          let createdId: number;
          try {
            const staffRequest: CreateStaffRequest = {
              name: staff.name,
              specialization: staff.specialization || '',
              position_id: staff.position_id || null,
              // Quick-create treats these as a link to an existing user and
              // refuses an unknown one without an invitation (an empty string
              // fails validation), so batch rows create team members only.
              user_email: null,
              user_phone: null,
              is_user_invite: false,
              is_paid_staff: paidSeat,
              has_timetable_access: scheduleAccess,
            };
            const result = await this.client.createStaff(
              location_id,
              staffRequest
            );
            createdId = result.id;
          } catch (error) {
            requireDefinitiveWriteRejection(error);
            failures.push(failedRow(staff.name, error));
            continue;
          }
          await session.recordCreated('staff', batch, createdId);
          created.push(createdId);
          if (paidSeat) paidSeats++;
          if (scheduleAccess) inSchedule++;
        }

        await session.finishBatch(
          'staff',
          batch,
          'categories',
          failures.length
        );

        return batchResult({
          location_id,
          phase: session.state.phase,
          created,
          failures,
          summary:
            `Team member batch complete:\n\n` +
            `✓ ${created.length} team members created ` +
            `(${paidSeats} on a paid seat, ${inSchedule} in the work schedule)\n` +
            `\nCreated team member IDs: [${created.join(', ')}]\n` +
            `Use these team_member_id values in onboarding_set_schedules.\n` +
            `\nNext: Add service categories with onboarding_add_categories`,
        });
      });
    });
  }

  async addCategories(args: unknown) {
    return handled('onboarding_add_categories', async () => {
      this.requireAuth();

      const { location_id, categories } = CategoryArgsSchema.parse(args);

      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const batch = await session.beginBatch('categories');
        const created: number[] = [];
        const failures: FailedRow[] = [];

        for (const category of categories) {
          let createdId: number;
          try {
            const categoryRequest: CreateCategoryRequest = {
              title: category.title,
              api_id: category.external_id,
              weight: category.sort_weight,
            };
            const result = await this.client.createServiceCategory(
              location_id,
              categoryRequest
            );
            createdId = result.id;
          } catch (error) {
            requireDefinitiveWriteRejection(error);
            failures.push(failedRow(category.title, error));
            continue;
          }
          await session.recordCreated('categories', batch, createdId);
          created.push(createdId);
        }

        await session.finishBatch(
          'categories',
          batch,
          'services',
          failures.length
        );

        return batchResult({
          location_id,
          phase: session.state.phase,
          created,
          failures,
          summary:
            `Categories batch processing complete:\n\n` +
            `✓ ${created.length} categories created\n` +
            `\nCreated category IDs: [${created.join(', ')}]\n` +
            `Use these category_id values when adding services.\n` +
            `\nNext: Add services with onboarding_add_services_batch`,
        });
      });
    });
  }

  async addServicesBatch(args: unknown) {
    return handled('onboarding_add_services_batch', async () => {
      this.requireAuth();

      const { location_id, services } = ServiceBatchArgsSchema.parse(args);

      // Parse CSV if string
      let servicesArray =
        typeof services === 'string' ? parseCSV(services) : services;

      // Validate with Zod
      servicesArray = ServiceBatchSchema.parse(servicesArray);

      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const batch = await session.beginBatch('services');
        const created: number[] = [];
        const failures: FailedRow[] = [];

        for (const service of servicesArray) {
          let createdId: number;
          try {
            const serviceRequest: CreateServiceRequest = {
              title: service.title,
              category_id: service.category_id || 0,
              price_min: service.price_min,
              price_max: service.price_max,
              duration: service.duration_seconds,
            };
            const result = await this.client.createService(
              location_id,
              serviceRequest
            );
            createdId = result.id;
          } catch (error) {
            requireDefinitiveWriteRejection(error);
            failures.push(failedRow(service.title, error));
            continue;
          }
          await session.recordCreated('services', batch, createdId);
          created.push(createdId);
        }

        await session.finishBatch(
          'services',
          batch,
          'schedules',
          failures.length
        );

        return batchResult({
          location_id,
          phase: session.state.phase,
          created,
          failures,
          summary:
            `Services batch processing complete:\n\n` +
            `✓ ${created.length} services created\n` +
            `\nCreated service IDs: [${created.join(', ')}]\n` +
            `\nNext: Set work schedules with onboarding_set_schedules`,
        });
      });
    });
  }

  async setSchedules(args: unknown) {
    return handled('onboarding_set_schedules', async () => {
      this.requireAuth();

      const { location_id, schedules } = ScheduleBatchArgsSchema.parse(args);

      if (schedules.length === 0) {
        throw new Error('No schedules provided.');
      }

      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const ownedStaff = session.state.checkpoints.staff?.entity_ids ?? [];
        if (schedules.some((s) => !ownedStaff.includes(s.team_member_id))) {
          throw new Error(
            'Onboarding schedules require team members created in this session.'
          );
        }
        // Only new staff/date pairs can be deleted safely by onboarding rollback.
        // A repeated batch may edit a date already owned by this session.
        const priorSchedules = (session.state.checkpoints.schedules?.metadata
          ?.schedules ?? []) as Array<{
          team_member_id: number;
          dates: string[];
        }>;
        for (const staffId of new Set(schedules.map((s) => s.team_member_id))) {
          const dates = schedules
            .filter((s) => s.team_member_id === staffId)
            .flatMap((s) => s.dates)
            .sort();
          const existing = z
            .array(
              z
                .object({
                  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
                  slots: z.array(ScheduleSlotInputSchema).optional(),
                  is_working: z.union([z.literal(0), z.literal(1)]).optional(),
                })
                .refine(
                  (day) =>
                    day.slots !== undefined || day.is_working !== undefined
                )
            )
            .parse(
              await this.client.getSchedule(
                location_id,
                staffId,
                dates[0]!,
                dates.at(-1)!
              )
            );
          const ownedDates = new Set(
            priorSchedules
              .filter((s) => s.team_member_id === staffId)
              .flatMap((s) => s.dates)
          );
          for (const day of existing) {
            if (
              dates.includes(day.date) &&
              !ownedDates.has(day.date) &&
              ((day.slots?.length ?? 0) > 0 || day.is_working === 1)
            ) {
              throw new Error(
                'An onboarding schedule would overwrite an existing workday. Use the regular schedule tools.'
              );
            }
          }
        }
        const batch = await session.beginBatch('schedules', {
          schedules: [],
          requested_schedules: schedules,
        });
        const appliedSchedules: ScheduleBatchItem[] = [];
        const failures: FailedRow[] = [];
        // Persist each confirmed workday before writing another one. A refused
        // day must not discard earlier successes from this schedule batch.
        for (const schedule of schedules) {
          for (const date of schedule.dates) {
            const day = { ...schedule, dates: [date] };
            const request: SetScheduleRequest = { schedules_to_set: [day] };
            try {
              await this.client.setSchedule(location_id, request);
            } catch (error) {
              requireDefinitiveWriteRejection(error);
              failures.push(
                failedRow(
                  `team member ${schedule.team_member_id} on ${date}`,
                  error
                )
              );
              continue;
            }
            appliedSchedules.push(day);
            await session.recordSchedules(batch, appliedSchedules);
          }
        }
        const staffIds = [
          ...new Set(appliedSchedules.map((s) => s.team_member_id)),
        ];
        await session.finishBatch(
          'schedules',
          batch,
          'clients',
          failures.length
        );

        const summary = appliedSchedules
          .map(
            (s) =>
              `  - team member ${s.team_member_id}: ${s.dates.length} day(s), ${s.slots
                .map((sl) => `${sl.from}-${sl.to}`)
                .join(', ')}`
          )
          .join('\n');

        return batchResult({
          location_id,
          phase: session.state.phase,
          created: staffIds,
          failures,
          summary:
            `Work schedules set for ${staffIds.length} staff member(s):\n\n` +
            `${summary}\n\n` +
            `Next: Import clients with onboarding_import_clients`,
        });
      });
    });
  }

  async importClients(args: unknown) {
    return handled('onboarding_import_clients', async () => {
      this.requireAuth();

      const { location_id, clients_csv } = ClientImportArgsSchema.parse(args);

      // Parse CSV
      const parsedClients = parseCSV(clients_csv);

      // Validate with Zod
      const clientsArray = ClientBatchSchema.parse(parsedClients);

      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const batch = await session.beginBatch('clients');
        const created: number[] = [];
        const failures: FailedRow[] = [];

        for (const client of clientsArray) {
          let createdId: number;
          try {
            const clientRequest: CreateClientRequest = {
              name: client.name,
              phone: client.phone,
              email: client.email,
              surname: client.surname,
              comment: client.comment,
            };
            const result = await this.client.createClient(
              location_id,
              clientRequest
            );
            createdId = result.id;
          } catch (error) {
            requireDefinitiveWriteRejection(error);
            failures.push(failedRow(client.name, error));
            continue;
          }
          await session.recordCreated('clients', batch, createdId);
          created.push(createdId);
        }

        await session.finishBatch(
          'clients',
          batch,
          'test_bookings',
          failures.length
        );

        // A client base can run to thousands of rows and no later step takes a
        // client ID, so the IDs stay in structured content, not in the text.
        return batchResult({
          location_id,
          phase: session.state.phase,
          created,
          failures,
          summary:
            `Client import complete:\n\n` +
            `✓ ${created.length} clients imported\n` +
            `\nNext: Create test appointments with onboarding_create_test_appointments`,
        });
      });
    });
  }

  async createTestBookings(args: unknown) {
    return handled('onboarding_create_test_appointments', async () => {
      this.requireAuth();

      const { location_id, count } = TestBookingsArgsSchema.parse(args);
      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const state = session.state;

        const staffIds = state.checkpoints['staff']?.entity_ids || [];
        const serviceIds = state.checkpoints['services']?.entity_ids || [];

        if (staffIds.length === 0 || serviceIds.length === 0) {
          throw new Error(
            'No staff or services found. Complete previous steps first.'
          );
        }

        const clientBatch = await session.beginBatch('clients', {
          source: 'test_appointments',
        });
        const batch = await session.beginBatch('test_bookings');
        const created: number[] = [];
        const failures: FailedRow[] = [];
        let failedClients = 0;

        for (let i = 0; i < count; i++) {
          const staffId = staffIds[i % staffIds.length]!;
          const serviceId = serviceIds[i % serviceIds.length]!;

          // Generate appointment 1-7 days in future
          const daysAhead = 1 + (i % 7);
          const date = new Date();
          date.setDate(date.getDate() + daysAhead);
          const datetime = date.toISOString().split('T')[0] + ' 10:00:00';

          const client = {
            name: `Test Client ${i + 1}`,
            phone: `+1000${randomInt(1000000, 10000000)}`,
          };
          let clientId: number;
          try {
            // The create endpoint must create a new client. A conflict is a
            // failed row; never look up or substitute an existing customer ID.
            const createdClient = await this.client.createClient(
              location_id,
              client
            );
            clientId = createdClient.id;
          } catch (error) {
            requireDefinitiveWriteRejection(error);
            failedClients++;
            failures.push(failedRow(`test client ${i + 1}`, error));
            continue;
          }
          await session.recordCreated('clients', clientBatch, clientId);
          let createdId: number;
          try {
            const appointment = await this.client.createBooking(location_id, {
              staff_id: staffId,
              services: [{ id: serviceId }],
              datetime,
              // seance_length is required by the API; save_if_busy lets the
              // sample bookings land even if the test staff has no schedule.
              seance_length: 3600,
              save_if_busy: true,
              client: { ...client, id: clientId },
              send_sms: 0,
            });
            createdId = appointment.id;
          } catch (error) {
            requireDefinitiveWriteRejection(error);
            logger.warn(
              errorForLog(error),
              'Failed to create test appointment'
            );
            failures.push(
              failedRow(`test appointment ${i + 1} at ${datetime}`, error)
            );
            continue;
          }
          await session.recordCreated('test_bookings', batch, createdId);
          created.push(createdId);
        }

        await session.finishBatch(
          'clients',
          clientBatch,
          state.phase,
          failedClients
        );
        await session.finishBatch(
          'test_bookings',
          batch,
          'complete',
          failures.length
        );

        return batchResult({
          location_id,
          phase: session.state.phase,
          created,
          failures,
          summary:
            `Test appointments created: ${created.length}\n` +
            `Test clients created: ${clientBatch.entity_ids.length}; roll back test appointments before clients.\n\n` +
            `Onboarding complete! ✓\n\n` +
            `Summary:\n` +
            `  - Staff: ${staffIds.length}\n` +
            `  - Services: ${serviceIds.length}\n` +
            `  - Test appointments: ${created.length}\n\n` +
            `Your platform is ready to use!`,
        });
      });
    });
  }

  async previewData(args: unknown) {
    return handled('onboarding_preview_data', async () => {
      const { data_type, raw_input } = PreviewArgsSchema.parse(args);

      // Try to parse as JSON first, fall back to CSV
      let parsed;
      try {
        // Attempt JSON parse
        const jsonData = JSON.parse(raw_input);
        parsed = Array.isArray(jsonData) ? jsonData : [jsonData];
      } catch {
        // Fall back to CSV parsing
        parsed = parseCSV(raw_input);
      }

      // Every import tool takes rows of fields, so a first entry that is not
      // an object (a JSON scalar or array) is as unusable as no rows at all.
      const first: unknown = parsed[0];
      if (!isRecord(first)) {
        return {
          content: [
            {
              type: 'text' as const,
              text: 'No data parsed. Check CSV format or JSON structure.',
            },
          ],
          structuredContent: { total: 0, fields: [], preview: [] },
          nextStep: callToolInstruction(
            'onboarding_preview_data',
            'with the same data_type and raw_input containing CSV with a header row or a JSON array of objects'
          ),
        };
      }

      // A later entry that is not an object is still shown, under one field,
      // so the preview never hides a row the import would then reject.
      const rows: Record<string, unknown>[] = parsed
        .slice(0, PREVIEW_ROWS)
        .map((row: unknown) => (isRecord(row) ? row : { value: row }));
      const fields = Object.keys(first);

      // This tool exists to show data the user brought from somewhere else:
      // every cell of it is free text written outside this server, and the
      // field names are whatever their file called them. All of it goes in the
      // fenced block, one field per row — and, sanitized, in structured content.
      const preview: UntrustedField[] = rows.map((row, idx) => ({
        label: `row ${idx + 1}`,
        value: Object.entries(row)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', '),
      }));

      const fieldCount = fields.length;
      const seatNote = data_type === 'staff' ? unansweredSeatNote(parsed) : '';
      const importTool = {
        staff: 'onboarding_add_team_members_batch',
        services: 'onboarding_add_services_batch',
        clients: 'onboarding_import_clients',
        categories: 'onboarding_add_categories',
      }[data_type];
      const importArgument = {
        staff: 'team_members',
        services: 'services',
        clients: 'clients_csv in CSV format with a phone or email per row',
        categories: 'categories',
      }[data_type];

      return {
        content: [
          {
            type: 'text' as const,
            text: withUntrustedBlock(
              `Preview of ${data_type} data:\n\n` +
                `Total rows: ${parsed.length}\n` +
                `Fields per row: ${fieldCount}\n` +
                `Showing the first ${rows.length} row(s) below, with the field names as the file spells them.\n\n` +
                seatNote +
                `Proceed with ${importTool} to create entities.`,
              [
                {
                  label: 'field names',
                  value: fields.join(', '),
                },
                ...preview,
              ],
              { maxChars: PREVIEW_MAX_CHARS }
            ),
          },
        ],
        structuredContent: sanitizeUntrustedDeep(
          { total: parsed.length, fields, preview: rows },
          { maxChars: PREVIEW_MAX_CHARS }
        ),
        nextStep:
          (seatNote ? seatNote.trim() + ' ' : '') +
          callToolInstruction(
            importTool,
            `with location_id and the reviewed rows as ${importArgument} after onboarding_start`
          ),
      };
    });
  }

  async rollbackPhase(args: unknown) {
    return handled('onboarding_rollback_phase', async () => {
      this.requireAuth();

      const { location_id, phase_name: requestedPhase } =
        RollbackArgsSchema.parse(args);
      // Agent-facing "test_appointments" maps to the internal persisted phase key.
      const phaseKey =
        requestedPhase === 'test_appointments'
          ? 'test_bookings'
          : requestedPhase;
      const phase_name = OnboardingPhaseSchema.parse(phaseKey);
      await this.requireLocalStateAccess(location_id);
      return this.stateManager.withSession(location_id, async (session) => {
        const checkpoint = session.state.checkpoints[phase_name];
        if (!checkpoint) {
          throw new Error(
            `No checkpoint found for phase: ${toAgentPhase(requestedPhase)}`
          );
        }
        // Copy targets: every confirmed deletion updates the live checkpoint.
        const targets =
          phase_name === 'schedules'
            ? [
                ...new Map(
                  (
                    checkpoint.metadata?.schedules as Array<{
                      team_member_id: number;
                      dates: string[];
                    }>
                  ).flatMap((s) =>
                    s.dates.map(
                      (date) =>
                        [
                          `${s.team_member_id}/${date}`,
                          { id: s.team_member_id, date },
                        ] as const
                    )
                  )
                ).values(),
              ]
            : checkpoint.entity_ids.map((id) => ({ id, date: undefined }));
        const deletedCount = { success: 0, failed: 0 };
        const unconfirmed = new Set<number>();
        for (const { id, date } of targets) {
          const mayBeDeleted = openWriteStep();
          try {
            switch (phase_name) {
              case 'staff':
                await this.client.deleteStaff(location_id, id);
                break;
              case 'schedules':
                await this.client.setSchedule(location_id, {
                  schedules_to_delete: [{ team_member_id: id, dates: [date!] }],
                });
                break;
              case 'test_bookings':
                await this.client.deleteBooking(location_id, id);
                break;
              case 'services':
                await this.client.deleteService(location_id, id);
                break;
              case 'categories':
                await this.client.deleteServiceCategory(location_id, id);
                break;
              case 'clients':
                await this.client.deleteClient(location_id, id);
                break;
              case 'positions':
                await this.client.deletePosition(location_id, id);
                break;
              default:
                throw new Error('This phase has no rollback operation');
            }
          } catch (error) {
            // A recorded ID already absent after a crash needs no further delete.
            if (!(
              error instanceof AltegioApiError && error.statusCode === 404
            )) {
              logger.warn(
                { ...errorForLog(error), id, phase_name },
                'Failed to delete onboarding entity'
              );
              deletedCount.failed++;
              if (mayBeDeleted()) unconfirmed.add(id);
              continue;
            }
          }
          // Persistence errors abort here, outside the API failure catch. Do not
          // delete more objects after losing the ability to record progress.
          await session.removeCreated(phase_name, id, date);
          deletedCount.success++;
        }
        const failedIds =
          session.state.checkpoints[phase_name]?.entity_ids ?? [];
        await session.clearEmptyCheckpoint(phase_name);
        const interrupted =
          session.state.checkpoints[phase_name]?.completed === false;
        return {
          nextStep: interrupted
            ? 'Reconcile any unconfirmed upstream writes before importing again.'
            : callToolInstruction(
                'onboarding_status',
                `with location_id=${location_id} to see the current checkpoint and next phase`
              ),
          content: [
            {
              type: 'text' as const,
              text:
                `Rolled back ${toAgentPhase(requestedPhase)}: processed ${targets.length} entities\n` +
                `✓ Successfully handled: ${deletedCount.success}\n` +
                (deletedCount.failed > 0
                  ? `✗ Failed: ${deletedCount.failed}; checkpoint retained for IDs [${failedIds.join(', ')}]\n`
                  : '') +
                (unconfirmed.size > 0
                  ? `Not confirmed: the deletion of IDs [${[...unconfirmed].join(', ')}] may have gone through. Rolling back again is safe: an ID that is already gone counts as deleted.\n`
                  : '') +
                (interrupted
                  ? 'Interrupted batch history retained. Reconcile any unconfirmed upstream writes before importing again.\n'
                  : ''),
            },
          ],
        };
      });
    });
  }
}
