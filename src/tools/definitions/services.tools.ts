import { openWriteStep } from '../../utils/tool-call-observation.js';
import {
  createServiceV3,
  deleteServiceV3,
  getServiceV3,
  listServicesV3,
  projectServiceDetailsV3,
  projectServiceV3,
  updateServiceV3,
  type ServiceFields,
  type ServiceView,
} from '../../api/v3/services.js';
import {
  getTeamMember,
  unlinkServiceFromTeamMember,
} from '../../api/v3/team-members.js';
import {
  cursorInput,
  cursorPagination,
  emptyPageText,
  onlyItem,
  pageHeading,
  refuseCursorWithId,
} from '../pagination.js';
import { z } from 'zod';
import { defineTool } from '../factory.js';
import { callToolInstruction } from '../serving-view.js';
import {
  withUntrustedBlock,
  type UntrustedField,
  notConfirmedLine,
  notConfirmedReason,
} from '../tool-result.js';
import { servicesOutput, serviceEntityOutput } from '../output-schemas.js';
import type { AltegioClient } from '../../providers/altegio-client.js';
import {
  failureOfResponse,
  failureText,
  withFailure,
  type ApiFailure,
} from '../../api/failure.js';
import {
  AltegioApiError,
  failureOf,
  ToolInputError,
} from '../../utils/errors.js';

const seanceLengthSchema = z
  .number()
  .int()
  .min(300)
  .max(86100)
  .describe('Session length for this team member, seconds (300–86100).');

const locationIdArg = z.number().int().positive().describe('Location ID');
const serviceIdArg = z.number().int().positive().describe('Service ID');
const nameArg = z
  .string()
  .min(1)
  .describe('Internal name, without links or emoji.');
const categoryIdArg = z
  .number()
  .int()
  .positive()
  .describe('From service_categories_list.');
const durationSecondsArg = z.number().int().min(0).max(86400).multipleOf(300);
const priceArg = z.number().nonnegative().nullable();
/** Shared by create and update; null clears one that is stored. */
const onlineBookingTexts = {
  online_booking_name: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe('What clients see; null: name.'),
  online_booking_description: z
    .string()
    .nullable()
    .optional()
    .describe('Clients see it. Plain text.'),
};

const REMOVED = 'Removed: change it in the service settings in Altegio.';
/** Arguments of the v1 tools. */
const retiredServiceArgs = {
  title: 'Pass name instead.',
  comment: 'Pass online_booking_description instead; clients see it.',
  active: 'Pass online_booking_enabled instead.',
  discount: REMOVED,
  prepaid: REMOVED,
};

// ========== team member link details ==========

function positiveInt(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * The Bill of Materials of each team member's link to the service: team
 * member id → its id, or null. API v3 does not have it.
 */
async function readLinkDetails(
  client: AltegioClient,
  locationId: number,
  serviceId: number
): Promise<Map<number, number | null>> {
  const response = await client.apiRequest(
    `/locations/${locationId}/services/${serviceId}`
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const failure = failureOfResponse(response, body);
    throw withFailure(
      new AltegioApiError(
        failureText(
          `Could not read the team member links of service ${serviceId} at location ${locationId} (HTTP ${response.status}).`,
          failure
        ),
        response.status,
        body
      ),
      failure
    );
  }
  // Documented as one service; a list of them is accepted as well.
  const data = [(body as { data?: unknown } | undefined)?.data].flat();
  const service = data.find(
    (item): item is { staff?: unknown } =>
      positiveInt((item as { id?: unknown } | null | undefined)?.id) ===
      serviceId
  );
  const links = new Map<number, number | null>();
  for (const raw of Array.isArray(service?.staff) ? service.staff : []) {
    const link = (raw ?? {}) as Record<string, unknown>;
    const memberId = positiveInt(link.id);
    if (memberId === null) continue;
    links.set(memberId, positiveInt(link.technological_card_id));
  }
  return links;
}

function minutes(seconds: number): string {
  return `${Math.round(seconds / 60)} min`;
}

/** At most this many linked team member ids on one text line. */
const LINKED_IDS_SHOWN = 10;

/** `10 EUR`, `10–20 EUR`, `from 10 EUR`, `up to 20 EUR`, or null without a price. */
function priceRange(
  min: number | null,
  max: number | null,
  currency: string
): string | null {
  if (min === null) return max === null ? null : `up to ${max} ${currency}`;
  if (max === null) return `from ${min} ${currency}`;
  return min === max ? `${min} ${currency}` : `${min}–${max} ${currency}`;
}

function priceText({ price_min, price_max, currency }: ServiceView): string {
  if (price_min === 0 && price_max === 0) return 'free';
  const range = priceRange(price_min, price_max, currency);
  return range === null ? 'price not set' : `price ${range}`;
}

function onlineBookingText(enabled: boolean): string {
  return `online booking ${enabled ? 'on' : 'off'}`;
}

/** The service in one line of ours; what people typed goes to `serviceTexts`. */
function serviceRow(service: ServiceView): string {
  const ids = service.team_member_ids;
  return [
    `- ${service.id}`,
    ...(service.type === 'package' ? ['package'] : []),
    ...(service.category_id === null
      ? []
      : [`category ${service.category_id}`]),
    priceText(service),
    service.duration_seconds > 0
      ? minutes(service.duration_seconds)
      : 'no duration',
    onlineBookingText(service.online_booking_enabled),
    ids.length === 0
      ? 'no team members linked'
      : `team members ${ids.slice(0, LINKED_IDS_SHOWN).join(', ')}` +
        (ids.length > LINKED_IDS_SHOWN
          ? ` +${ids.length - LINKED_IDS_SHOWN} more`
          : ''),
    ...(service.chain_id === null
      ? []
      : [`managed by chain ${service.chain_id}`]),
  ].join(' · ');
}

/** Names and the description, typed by the location's staff. */
function serviceTexts(service: ServiceView): UntrustedField[] {
  return [
    { label: `service ${service.id} name`, value: service.name },
    ...(service.online_booking_name === service.name
      ? []
      : [
          {
            label: `service ${service.id} online booking name`,
            value: service.online_booking_name,
          },
        ]),
    {
      label: `service ${service.id} online booking description`,
      value: service.online_booking_description,
    },
  ];
}

/** What only a read of one service adds, under its line. */
function detailRows(
  details: ReturnType<typeof projectServiceDetailsV3>,
  currency: string
): string[] {
  const components = details.package?.components ?? [];
  return [
    ...(components.length === 0
      ? []
      : [
          `  - package of services ${components.map((c) => c.service_id).join(', ')}`,
        ]),
    ...details.team_members.map((member) => {
      const price = priceRange(member.price_min, member.price_max, currency);
      return [
        `  - team member ${member.team_member_id}`,
        price === null ? 'no price of their own' : `price ${price}`,
        member.duration_seconds === null
          ? 'service duration'
          : minutes(member.duration_seconds),
        onlineBookingText(member.online_booking_enabled),
      ].join(' · ');
    }),
  ];
}

export const getServicesTool = defineTool({
  name: 'services_list',
  category: 'Services',
  description:
    'Services of a location: price_min and price_max in currency (not cents), duration, category, online booking, team_member_ids. With service_id: one service with each team member’s own price and duration, and the content of a package. Paged by id: follow pagination.next_cursor.',
  annotations: {
    title: 'Get Services',
    readOnlyHint: true,
    openWorldHint: true,
  },
  input: z.object({
    location_id: z
      .number()
      .int()
      .positive()
      .describe('ID of the location to get services for'),
    service_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Read this one only, in detail.'),
    ...cursorInput,
  }),
  outputSchema: servicesOutput,
  handler: async ({ input, client }) => {
    const { location_id, service_id } = input;
    refuseCursorWithId(input, 'service_id');
    const page =
      service_id === undefined
        ? await listServicesV3(client, location_id, input)
        : onlyItem(
            await getServiceV3(client, location_id, service_id, 'team_members')
          );
    const rows = page.data.map((service) => ({
      view: projectServiceV3(service),
      details:
        service_id === undefined ? undefined : projectServiceDetailsV3(service),
    }));
    const structuredContent = {
      items: rows.map(({ view, details }) => ({ ...view, ...details })),
      pagination: cursorPagination(input.page_size, page),
    };
    if (rows.length === 0) {
      return {
        text: emptyPageText(
          'No services found for this location.',
          page,
          input.cursor
        ),
        structuredContent,
      };
    }
    const lines = [
      pageHeading('service(s)', page, input.cursor),
      ...rows.flatMap(({ view, details }) => [
        serviceRow(view),
        ...(details ? detailRows(details, view.currency) : []),
      ]),
    ];
    return {
      text: withUntrustedBlock(
        lines.join('\n'),
        rows.flatMap(({ view }) => serviceTexts(view)),
        {
          maxChars: 200,
        }
      ),
      structuredContent,
    };
  },
});

/** A written service as Altegio now has it; `notes` is what else to know. */
function writtenService(
  done: string,
  service: ServiceView,
  notes: readonly string[] = []
) {
  return {
    text: withUntrustedBlock(
      [done, serviceRow(service), ...notes].join('\n'),
      serviceTexts(service),
      { maxChars: 200 }
    ),
    structuredContent: service,
  };
}

/**
 * What an update may have done to the team members of the service. Said in the
 * answer, not only in the description: an app may keep an older tool list. The
 * answer of the write cannot tell whether a duration was carried over.
 */
function teamMemberEffects(
  locationId: number,
  service: ServiceView,
  passed: ServiceFields
): string[] {
  const linked = service.team_member_ids.length > 0;
  const priced =
    passed.price_min !== undefined || passed.price_max !== undefined;
  const notes: string[] = [];
  if (linked && passed.online_booking_enabled !== undefined) {
    notes.push(
      'A change of online_booking_enabled also switches online booking of this service for every linked team member.'
    );
  }
  if (linked && passed.duration_seconds !== undefined) {
    notes.push(
      `If all linked team members had the same duration, theirs changed too, provided the signed-in user may edit it; different durations stay as they were. To check: ${callToolInstruction('services_list', `with location_id=${locationId} and service_id=${service.id}`)} Right after a change it may still show the old state.`
    );
  }
  // Also with nobody linked now: the rebuild may have removed the last link.
  // Altegio does not rebuild the links of a package its chain manages.
  if (priced && service.type === 'package' && service.chain_id === null) {
    notes.push(
      'A new price of a package also rebuilds its links to team members from the services in it: team_member_ids is the list after the change.'
    );
  }
  return notes;
}

export const createServiceTool = defineTool({
  name: 'services_create',
  category: 'Services',
  description:
    'Create a simple service, open for online booking unless online_booking_enabled=false. Link a team member (services_link_team_member) before booking.',
  annotations: {
    title: 'Create Service',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: false,
  },
  verifyWith: 'services_list',
  retired: retiredServiceArgs,
  input: z.object({
    location_id: locationIdArg,
    name: nameArg,
    category_id: categoryIdArg,
    duration_seconds: durationSecondsArg,
    price_min: priceArg.describe(
      'In the location currency, not in cents. 0: free; null: "up to price_max".'
    ),
    price_max: priceArg
      .optional()
      .describe('Omit for a fixed price; null: "from price_min".'),
    ...onlineBookingTexts,
    online_booking_enabled: z.boolean().default(true),
  }),
  outputSchema: serviceEntityOutput,
  handler: async ({ input, client }) => {
    const { location_id, ...fields } = input;
    const service = projectServiceV3(
      await createServiceV3(client, location_id, fields)
    );
    return {
      ...writtenService(`Created service ${service.id}:`, service),
      nextStep: service.online_booking_enabled
        ? null
        : `Clients cannot book this service online. Ask the user to review it. If they want to open it, use the following call. ${callToolInstruction('services_update', `with location_id=${location_id}, service_id=${service.id}, and online_booking_enabled=true`)}`,
    };
  },
});

export const updateServiceTool = defineTool({
  name: 'services_update',
  category: 'Services',
  description:
    'Update a service: pass only changes. online_booking_enabled switches online booking for every linked team member; duration_seconds may change their durations too. A new price of a package relinks its team members.',
  annotations: {
    title: 'Update Service',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: true,
  },
  verifyWith: 'services_list',
  retired: retiredServiceArgs,
  input: z.object({
    location_id: locationIdArg,
    service_id: serviceIdArg,
    name: nameArg.optional(),
    category_id: categoryIdArg.optional(),
    duration_seconds: durationSecondsArg.optional(),
    price_min: priceArg
      .optional()
      .describe(
        'In the location currency, not in cents. Alone it changes a fixed price, but only the lower bound of a range; null: "up to price_max".'
      ),
    price_max: priceArg.optional().describe('null: "from price_min".'),
    ...onlineBookingTexts,
    online_booking_enabled: z.boolean().optional(),
  }),
  outputSchema: serviceEntityOutput,
  handler: async ({ input, client }) => {
    const { location_id, service_id, ...fields } = input;
    if (Object.values(fields).every((value) => value === undefined)) {
      throw new ToolInputError(
        'Nothing to change: pass at least one field besides location_id and service_id.'
      );
    }
    const service = projectServiceV3(
      await updateServiceV3(client, location_id, service_id, fields)
    );
    const hiddenRename =
      fields.name !== undefined &&
      fields.online_booking_name === undefined &&
      service.online_booking_name !== service.name;
    return writtenService(`Updated service ${service.id}:`, service, [
      ...(hiddenRename
        ? [
            'Clients still see the online booking name below, not the new name. To change that, pass online_booking_name, or online_booking_name=null to show the name.',
          ]
        : []),
      ...teamMemberEffects(location_id, service, fields),
    ]);
  },
});

export const deleteServiceTool = defineTool({
  name: 'services_delete',
  category: 'Services',
  description:
    'Delete a service; to hide it from online booking use services_update with online_booking_enabled=false.',
  annotations: {
    title: 'Delete Service',
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  verifyWith: 'services_list',
  input: z.object({
    location_id: locationIdArg,
    service_id: serviceIdArg,
  }),
  confirm: {
    action: 'Delete service',
    target: (input) =>
      `service ${input.service_id} at location ${input.location_id}`,
    resolve: async (input, client) => {
      const service = await getServiceV3(
        client,
        input.location_id,
        input.service_id
      );
      // The ids come first: a long name is cut at the end.
      return `service ${input.service_id} at location ${input.location_id}, linked to ${service.team_member_ids.length} team member(s): "${service.name}"`;
    },
    consequence:
      'The service is removed from the location with every team-member link, and it leaves the packages that include it; they keep their price until someone edits them. Altegio refuses to delete a service managed by the chain or included in a membership with active auto-renewal. Appointments already booked are kept. To only take it off online booking, cancel here and call services_update with online_booking_enabled=false.',
  },
  handler: async ({ input, client }) => {
    await deleteServiceV3(client, input.location_id, input.service_id);
    return {
      text: `Deleted service ${input.service_id} from location ${input.location_id}.`,
    };
  },
});

// ========== Service ↔ Team Member Links ==========

export const linkServiceTeamMemberTool = defineTool({
  name: 'services_link_team_member',
  category: 'Services',
  description:
    'Link a team member to a service, which booking requires (otherwise HTTP 400). To change a link use services_update_team_member_link.',
  annotations: {
    title: 'Link Team Member to Service',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: false,
  },
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    service_id: z.number().int().positive().describe('Service ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    session_length: seanceLengthSchema,
    technological_card_id: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .describe('Tech card id or null.'),
  }),
  handler: async ({ input, client }) => {
    await client.assignServiceToStaff(input.location_id, input.service_id, {
      master_id: input.team_member_id,
      seance_length: input.session_length,
      technological_card_id: input.technological_card_id ?? null,
    });
    return {
      text: `Linked team member ${input.team_member_id} to service ${input.service_id} (${input.session_length}s per session)`,
      structuredContent: {
        service_id: input.service_id,
        team_member_id: input.team_member_id,
        session_length: input.session_length,
      },
    };
  },
});

export const updateServiceTeamMemberTool = defineTool({
  name: 'services_update_team_member_link',
  category: 'Services',
  description:
    'Change a team member ↔ service link (session length, tech card); create it with services_link_team_member.',
  annotations: {
    title: 'Update Team Member Service Link',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: true,
  },
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    service_id: z.number().int().positive().describe('Service ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    session_length: seanceLengthSchema,
    technological_card_id: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .describe(
        'Bill of Materials (tech card) id; null detaches it. Omitted: the current one stays.'
      ),
  }),
  handler: async ({ input, client }) => {
    // Altegio replaces the Bill of Materials on every link update and detaches
    // it when none is sent, so an omitted one is read and sent back.
    let technologicalCardId = input.technological_card_id;
    if (technologicalCardId === undefined) {
      const links = await readLinkDetails(
        client,
        input.location_id,
        input.service_id
      ).catch((error: unknown) => {
        const refusal = new AltegioApiError(
          `Nothing was changed: the current Bill of Materials of team member ${input.team_member_id} for service ${input.service_id} could not be read, and Altegio would detach it. Pass technological_card_id (null to detach). ${error instanceof Error ? error.message : ''}`.trim(),
          error instanceof AltegioApiError ? error.statusCode : 502
        );
        refusal.cause = error;
        throw refusal;
      });
      const billOfMaterials = links.get(input.team_member_id);
      if (billOfMaterials === undefined) {
        throw new AltegioApiError(
          `Nothing was changed: team member ${input.team_member_id} is not linked to service ${input.service_id} at location ${input.location_id}; link them with services_link_team_member.`,
          404
        );
      }
      technologicalCardId = billOfMaterials;
    }
    const saved = await client.updateServiceStaffAssignment(
      input.location_id,
      input.service_id,
      input.team_member_id,
      {
        seance_length: input.session_length,
        technological_card_id: technologicalCardId ?? null,
      }
    );
    const storedLength = positiveInt(saved?.length ?? saved?.seance_length);
    const storedCard =
      saved && 'technological_card_id' in saved
        ? positiveInt(saved.technological_card_id)
        : (technologicalCardId ?? null);
    return {
      text:
        `Updated link of team member ${input.team_member_id} to service ${input.service_id} (${storedLength ?? input.session_length}s per session` +
        `, ${storedCard ? `Bill of Materials ${storedCard}` : 'no Bill of Materials'}).`,
      structuredContent: {
        service_id: input.service_id,
        team_member_id: input.team_member_id,
        session_length: storedLength ?? input.session_length,
        technological_card_id: storedCard,
      },
    };
  },
});

export const unlinkServiceTeamMemberTool = defineTool({
  name: 'services_unlink_team_member',
  category: 'Services',
  description:
    'Remove the link between a team member and a service (they stop offering it).',
  annotations: {
    title: 'Unlink Team Member from Service',
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  verifyWith: 'services_list',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    service_id: z.number().int().positive().describe('Service ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
  }),
  confirm: {
    action: 'Unlink team member from service',
    target: (input) =>
      `team member ${input.team_member_id} from service ${input.service_id} at location ${input.location_id}`,
    resolve: async (input, client) => {
      const [service, member] = await Promise.all([
        getServiceV3(client, input.location_id, input.service_id),
        getTeamMember(client, input.location_id, input.team_member_id),
      ]);
      // The ids come first: a long name is cut at the end.
      return `team member ${input.team_member_id} from service ${input.service_id} at location ${input.location_id}: ${member.name}, "${service.name}"`;
    },
    consequence:
      'They stop offering this service: the pair disappears from online booking and appointments_create rejects it with HTTP 400 "team member does not provide the selected services". Appointments already booked for the pair are kept.',
  },
  handler: async ({ input, client }) => {
    await unlinkServiceFromTeamMember(
      client,
      input.location_id,
      input.team_member_id,
      input.service_id
    );
    return {
      text: `Team member ${input.team_member_id} is not linked to service ${input.service_id} now.`,
    };
  },
});

export const linkTeamMemberServicesTool = defineTool({
  name: 'team_members_link_services',
  category: 'Services',
  description:
    'Link one team member to many services with one session_length; reports each service (already linked fails alone).',
  annotations: {
    title: 'Link Team Member to Multiple Services',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: false,
  },
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    service_ids: z
      .array(z.number().int().positive())
      .min(1)
      .describe('Service IDs to link this team member to'),
    session_length: seanceLengthSchema,
    technological_card_id: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .describe('Bill-of-materials (tech card) ID, or null'),
  }),
  handler: async ({ input, client }) => {
    const linked: number[] = [];
    const errors: string[] = [];
    const refused: string[] = [];
    const unconfirmed: string[] = [];
    let failure: ApiFailure | undefined;
    for (const serviceId of input.service_ids) {
      const mayBeSaved = openWriteStep();
      try {
        await client.assignServiceToStaff(input.location_id, serviceId, {
          master_id: input.team_member_id,
          seance_length: input.session_length,
          technological_card_id: input.technological_card_id ?? null,
        });
        linked.push(serviceId);
      } catch (error) {
        if (mayBeSaved()) {
          // The step to act on: its answer wins over an earlier refusal.
          if (unconfirmed.length === 0) failure = failureOf(error);
          unconfirmed.push(
            notConfirmedLine(`service ${serviceId}`, failureOf(error))
          );
          errors.push(`service ${serviceId}: ${notConfirmedReason(error)}`);
          continue;
        }
        if (unconfirmed.length === 0) failure ??= failureOf(error);
        const reason = `service ${serviceId}: ${error instanceof Error ? error.message : 'unknown error'}`;
        refused.push(reason);
        errors.push(reason);
      }
    }
    const summary = `Linked team member ${input.team_member_id} to ${linked.length}/${input.service_ids.length} service(s).`;
    return {
      text:
        summary +
        (linked.length > 0 ? `\nLinked: ${linked.join(', ')}` : '') +
        (refused.length > 0 ? `\nFailed:\n  ${refused.join('\n  ')}` : '') +
        unconfirmed.map((line) => `\n${line}`).join(''),
      structuredContent: {
        team_member_id: input.team_member_id,
        linked,
        failed: errors.length,
        errors,
      },
      ...(errors.length > 0 ? { isError: true, failure } : {}),
    };
  },
});
