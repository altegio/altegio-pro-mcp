import type { McpToolSpec } from './factory.js';
import { withNextStepSchema } from './tool-result.js';
import * as output from './output-schemas.js';
import {
  prepareConfirmation,
  CONFIRMATION_TOKEN_ARG,
  CONFIRMATION_TOKEN_SCHEMA,
  type ConfirmationSpec,
  type PreparedConfirmation,
} from './confirmation.js';

const onboardingSpecs: McpToolSpec[] = [
  {
    name: 'onboarding_start',
    description:
      'Initialize new onboarding session for a location. Creates persistent state and guides through platform setup workflow.',
    annotations: {
      title: 'Start Onboarding',
      // Resets the local wizard checkpoint file for this location; it never
      // touches business data, so it is a write, not a destructive one.
      destructiveHint: false,
      // A repeat rewrites started_at and wipes whatever progress the
      // previous session had, so it is not a no-op.
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: {
          type: 'number',
          description: 'Location ID to start onboarding for',
        },
      },
      required: ['location_id'],
    },
    outputSchema: output.onboardingStatusOutput,
  },
  {
    name: 'onboarding_resume',
    description:
      'Resume existing onboarding session and show progress. Displays completed phases and next steps.',
    annotations: {
      title: 'Resume Onboarding',
      readOnlyHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
      },
      required: ['location_id'],
    },
    outputSchema: output.onboardingStatusOutput,
  },
  {
    name: 'onboarding_status',
    description:
      'Show current onboarding status and progress. Returns phase, entity counts, and completion status.',
    annotations: {
      title: 'Onboarding Status',
      readOnlyHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
      },
      required: ['location_id'],
    },
    outputSchema: output.onboardingStatusOutput,
  },
  {
    name: 'onboarding_add_positions',
    description:
      'Bulk create positions (for example Manager, Stylist, Receptionist) from a JSON array or CSV string. Create positions before team members so each team member can reference position_id. Created IDs are checkpointed, so onboarding_rollback_phase can delete them again. Needs onboarding_start first; without it nothing is created.',
    annotations: {
      title: 'Batch Add Positions',
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        positions: {
          description:
            'JSON array of position objects or CSV string with header: title',
          oneOf: [
            {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                },
                required: ['title'],
              },
            },
            { type: 'string' },
          ],
        },
      },
      required: ['location_id', 'positions'],
    },
    outputSchema: output.batchImportOutput,
  },
  {
    name: 'onboarding_add_team_members_batch',
    description:
      'Bulk add team members from a JSON array or CSV string. Reads name, specialization, position_id, has_paid_seat and has_schedule_access. Every team member needs an explicit has_paid_seat (takes a paid seat — billed on per-seat licensing) and has_schedule_access (in the work schedule, able to have working hours and take appointments; per-seat licensing allows it only for a paid seat). Ask the location owner for both and never choose them yourself; give them per row, or once for the whole list with the batch-level fields when the owner gave one answer for everybody. A row without an answer refuses the whole batch before anything is created. Team members are created without user accounts; phone, email and external_id columns are ignored, because the create operation stores none of them (use team_members_create with user_phone or user_email to link a user). Needs onboarding_start first; without it nothing is created. Creates checkpoint for rollback.',
    annotations: {
      title: 'Batch Add Team Members',
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        team_members: {
          description:
            'JSON array of team member objects or CSV string with headers: name,specialization,position_id,has_paid_seat,has_schedule_access (CSV answers: true/false, yes/no or 1/0; a blank cell is no answer)',
          oneOf: [
            {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  specialization: { type: 'string' },
                  position_id: { type: 'number' },
                  has_paid_seat: {
                    type: 'boolean',
                    description:
                      "The owner's answer: does this team member take a paid seat? Overrides the batch-level value.",
                  },
                  has_schedule_access: {
                    type: 'boolean',
                    description:
                      "The owner's answer: should this team member be in the work schedule and take appointments? Overrides the batch-level value.",
                  },
                },
                required: ['name'],
              },
            },
            { type: 'string' },
          ],
        },
        has_paid_seat: {
          type: 'boolean',
          description:
            "The owner's one answer for every row without its own: do these team members take a paid seat? Billed on per-seat licensing. Never defaulted — omit it unless the owner answered for the whole list.",
        },
        has_schedule_access: {
          type: 'boolean',
          description:
            "The owner's one answer for every row without its own: should these team members be in the work schedule and take appointments? Per-seat licensing allows it only for a paid seat. Never defaulted — omit it unless the owner answered for the whole list.",
        },
      },
      required: ['location_id', 'team_members'],
    },
    outputSchema: output.batchImportOutput,
  },
  {
    name: 'onboarding_add_services_batch',
    description:
      'Bulk add services from a JSON array or CSV string. Accepts title, price_min, price_max, duration_seconds, category_id, external_id. Needs onboarding_start first; without it nothing is created. Creates checkpoint for rollback.',
    annotations: {
      title: 'Batch Add Services',
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        services: {
          description:
            'JSON array of service objects or CSV string with headers: title,price_min,price_max,duration_seconds,category_id,external_id',
          oneOf: [
            {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  price_min: { type: 'number' },
                  price_max: { type: 'number' },
                  duration_seconds: { type: 'number' },
                  category_id: { type: 'number' },
                  external_id: { type: 'string' },
                },
                required: ['title', 'price_min', 'duration_seconds'],
              },
            },
            { type: 'string' },
          ],
        },
      },
      required: ['location_id', 'services'],
    },
    outputSchema: output.batchImportOutput,
  },
  {
    name: 'onboarding_set_schedules',
    description:
      'Set work schedules (working hours) for team members. Accepts an array of { team_member_id, dates[], slots[{from,to}] }. Use the team member IDs returned by onboarding_add_team_members_batch. Without schedules the appointment grid stays empty. Needs onboarding_start first; without it nothing is created. Creates checkpoint for rollback.',
    annotations: {
      title: 'Set Work Schedules',
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        schedules: {
          type: 'array',
          description: 'One schedule entry per team member',
          items: {
            type: 'object',
            properties: {
              team_member_id: {
                type: 'number',
                description: 'Team member ID',
              },
              dates: {
                type: 'array',
                items: { type: 'string' },
                description: 'Dates in YYYY-MM-DD format',
              },
              slots: {
                type: 'array',
                description: 'Working time intervals for each date',
                items: {
                  type: 'object',
                  properties: {
                    from: {
                      type: 'string',
                      description: 'Start time (HH:MM)',
                    },
                    to: { type: 'string', description: 'End time (HH:MM)' },
                  },
                  required: ['from', 'to'],
                },
              },
            },
            required: ['team_member_id', 'dates', 'slots'],
          },
        },
      },
      required: ['location_id', 'schedules'],
    },
    outputSchema: output.batchImportOutput,
  },
  {
    name: 'onboarding_add_categories',
    description:
      'Create service categories from a JSON array of objects with title, external_id and sort_weight. Needs onboarding_start first; without it nothing is created. Creates checkpoint for rollback.',
    annotations: {
      title: 'Add Categories',
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        categories: {
          type: 'array',
          description: 'Array of category objects',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Category title' },
              external_id: {
                type: 'string',
                description: 'Identifier of the category in an external system',
              },
              sort_weight: {
                type: 'number',
                description: 'Display order weight; a higher value sorts first',
              },
            },
            required: ['title'],
          },
        },
      },
      required: ['location_id', 'categories'],
    },
    outputSchema: output.batchImportOutput,
  },
  {
    name: 'onboarding_import_clients',
    description:
      'Import client database from CSV string. CSV must have headers: name,phone,email,surname,comment. Either phone or email is required. Needs onboarding_start first; without it nothing is created. Creates checkpoint for rollback.',
    annotations: {
      title: 'Import Clients',
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        clients_csv: {
          type: 'string',
          description:
            'CSV string with headers: name,phone,email,surname,comment. Either phone or email required per row.',
        },
      },
      required: ['location_id', 'clients_csv'],
    },
    outputSchema: output.batchImportOutput,
  },
  {
    name: 'onboarding_create_test_appointments',
    description:
      'Generate test appointments using previously created team members and services. Distributes appointments across next 1-7 days. Marks onboarding as complete. Needs onboarding_start first; without it nothing is created.',
    annotations: {
      title: 'Create Test Appointments',
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        count: {
          type: 'number',
          description: 'Number of test appointments to create',
          minimum: 1,
          maximum: 10,
          default: 5,
        },
      },
      required: ['location_id'],
    },
    outputSchema: output.batchImportOutput,
  },
  {
    name: 'onboarding_preview_data',
    description:
      'Parse and preview CSV/data without creating entities. Shows first 5 rows, total count, and field names. Use before batch import to validate format.',
    annotations: {
      title: 'Preview Import Data',
      readOnlyHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        data_type: {
          type: 'string',
          description: 'Type of data to preview',
          enum: ['staff', 'services', 'clients', 'categories'],
        },
        raw_input: {
          type: 'string',
          description: 'CSV string or raw data to preview',
        },
      },
      required: ['data_type', 'raw_input'],
    },
    outputSchema: output.previewOutput,
  },
  {
    name: 'onboarding_rollback_phase',
    description:
      'Delete all entities from a supported onboarding phase and reset its checkpoint. Supports positions, staff, categories, services, schedules, clients, and test_appointments; roll back team members before the positions they use. Failed IDs remain checkpointed. WARNING: Destructive operation.',
    annotations: {
      title: 'Rollback Onboarding Phase',
      destructiveHint: true,
      // Not a no-op on repeat: a fully successful rollback consumes the
      // checkpoint (the next call errors), and a partial one keeps the IDs
      // the API refused, so the next call retries those deletions.
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      properties: {
        location_id: { type: 'number', description: 'Location ID' },
        phase_name: {
          type: 'string',
          description:
            'Phase to rollback (staff, categories, services, schedules, clients, test_appointments; positions is accepted only to return the public-API limitation)',
        },
        [CONFIRMATION_TOKEN_ARG]: { ...CONFIRMATION_TOKEN_SCHEMA },
      },
      required: ['location_id', 'phase_name'],
    },
  },
];

export const onboardingTools = onboardingSpecs.map((spec) => ({
  ...spec,
  outputSchema: withNextStepSchema(spec.outputSchema),
}));

// ========== destructive-operation confirmation ==========

interface RollbackInput {
  location_id: number;
  phase_name: string;
}

/**
 * The wizard keeps hand-written tool specs, so its one destructive tool
 * declares the confirmation the same way a factory tool declares `confirm` —
 * just next to the spec instead of inside it. The gate itself is enforced in
 * `./registry.ts` for every tool alike.
 */
const rollbackPhaseConfirmation: ConfirmationSpec<RollbackInput> = {
  action: 'Roll back an onboarding phase',
  target: (input) =>
    `the "${input.phase_name}" phase of onboarding at location ${input.location_id}`,
  consequence:
    'Every entity the onboarding wizard created in this phase is deleted at the location and the phase checkpoint is reset, so the wizard will ask for that data again. Entities created outside the wizard are not touched, and IDs that fail to delete stay checkpointed.',
};

/**
 * Confirmation gates for the hand-written onboarding tools, keyed by tool name
 * exactly as `./registry.ts` consumes them.
 */
export const onboardingConfirmations: Record<
  string,
  (args: unknown) => PreparedConfirmation | undefined
> = {
  onboarding_rollback_phase: prepareConfirmation(
    rollbackPhaseConfirmation,
    (args) => {
      if (!args || typeof args !== 'object') return undefined;
      const { location_id, phase_name } = args as Record<string, unknown>;
      if (typeof location_id !== 'number' || typeof phase_name !== 'string') {
        return undefined;
      }
      return { location_id, phase_name };
    }
  ),
};
