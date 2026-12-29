import { z } from 'zod';
import {
  createTeamMember,
  deleteTeamMember,
  getTeamMember,
  listTeamMembers,
} from '../../api/v3/team-members.js';
import { defineTool } from '../factory.js';
import {
  withUntrustedBlock,
  sanitizeUntrusted,
  type UntrustedField,
} from '../tool-result.js';
import {
  staffEntityOutput,
  staffListOutput,
  teamMemberCreateOutput,
} from '../output-schemas.js';
import { ToolInputError } from '../../utils/errors.js';
import {
  cursorInput,
  cursorPagination,
  emptyPageText,
  onlyItem,
  pageHeading,
  refuseCursorWithId,
} from '../pagination.js';
import { schedulableChoice } from '../staff-seat-choice.js';

export const getStaffTool = defineTool({
  name: 'team_members_list',
  category: 'Team members',
  description:
    'Working team members of a location: specialization, position_id (titles: positions_list), online booking, work schedule. Dismissed team members are not listed; read one by team_member_id. Paged by id: follow pagination.next_cursor.',
  annotations: {
    title: 'List Team Members',
    readOnlyHint: true,
    openWorldHint: true,
  },
  input: z.object({
    location_id: z
      .number()
      .int()
      .positive()
      .describe('ID of the location to list team members for'),
    team_member_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Read this one only, dismissed too.'),
    ...cursorInput,
  }),
  outputSchema: staffListOutput,
  handler: async ({ input, client }) => {
    const { location_id, team_member_id } = input;
    refuseCursorWithId(input, 'team_member_id');
    const page =
      team_member_id === undefined
        ? await listTeamMembers(client, location_id, input)
        : onlyItem(await getTeamMember(client, location_id, team_member_id));
    const structuredContent = {
      items: page.data.map((member) => ({
        id: member.id,
        name: sanitizeUntrusted(member.name) ?? undefined,
        specialization: sanitizeUntrusted(member.specialization) ?? undefined,
        position_id: member.position_id,
        online_booking_enabled: member.online_booking_enabled,
        is_schedulable: member.is_schedulable,
        dismissal_date: member.dismissal_date,
      })),
      pagination: cursorPagination(input.page_size, page),
    };
    if (page.data.length === 0) {
      return {
        text: emptyPageText(
          'No working team members found for this location.',
          page,
          input.cursor
        ),
        structuredContent,
      };
    }

    const lines = [
      pageHeading('team member(s)', page, input.cursor),
      ...page.data.map((member) =>
        [
          `- Team member ${member.id}`,
          ...(member.position_id === null
            ? []
            : [`position id ${member.position_id}`]),
          `online booking ${member.online_booking_enabled ? 'on' : 'off'}`,
          `${member.is_schedulable ? '' : 'not '}in the work schedule`,
          ...(member.dismissal_date === null
            ? []
            : [`last working day ${member.dismissal_date}`]),
        ].join(' · ')
      ),
    ];
    // Names and specializations are free input typed at the location, so they
    // are fenced and keyed back by team-member id.
    const untrusted: UntrustedField[] = page.data.flatMap((member) => [
      { label: `team member ${member.id} name`, value: member.name },
      {
        label: `team member ${member.id} specialization`,
        value: member.specialization,
      },
    ]);

    return {
      text: withUntrustedBlock(lines.join('\n'), untrusted, { maxChars: 200 }),
      structuredContent,
    };
  },
});

const userRemoved = 'Removed: link or invite the user in Altegio.';

export const createStaffTool = defineTool({
  name: 'team_members_create',
  category: 'Team members',
  description:
    'Create a team member. Ask the owner for is_schedulable, never choose it: true puts them in the work schedule, which takes a paid seat in the license and allows working hours, appointments and online booking; false gives none of these. A user account is linked or invited in Altegio.',
  annotations: {
    title: 'Create Team Member',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: false,
  },
  verifyWith: 'team_members_list',
  retired: {
    has_schedule_access:
      'Pass is_schedulable instead. true takes a paid seat in the license, so ask the location owner first.',
    has_paid_seat:
      'Removed: a team member in the work schedule takes a seat in the license, any other takes none.',
    user_email: userRemoved,
    user_phone: userRemoved,
    invite_user: userRemoved,
  },
  harmless: { user_email: null, user_phone: null, invite_user: false },
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    name: z.string().trim().min(1).max(255).describe('Team member name'),
    specialization: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .describe('Specialization, e.g. Stylist'),
    position_id: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .describe('Position ID; only with is_schedulable=true.'),
    is_schedulable: schedulableChoice.describe(
      "Owner's answer: in the work schedule, with a paid seat. Never defaulted."
    ),
  }),
  outputSchema: teamMemberCreateOutput,
  handler: async ({ input, client }) => {
    const { location_id, name, specialization, is_schedulable } = input;
    const position_id = input.position_id ?? undefined;
    if (position_id !== undefined && !is_schedulable) {
      throw new ToolInputError(
        'Nothing was created: a position needs is_schedulable=true. Ask the location owner whether this team member should be in the work schedule, or leave position_id out.'
      );
    }
    const member = await createTeamMember(client, location_id, {
      name,
      specialization,
      is_schedulable,
      ...(position_id === undefined ? {} : { position_id }),
    });
    return {
      text: withUntrustedBlock(
        `Created team member ${member.id}: ${member.is_schedulable ? '' : 'not '}in the work schedule, online booking ${member.online_booking_enabled ? 'on' : 'off'}.`,
        [
          { label: 'name', value: member.name },
          { label: 'specialization', value: member.specialization },
        ]
      ),
      structuredContent: {
        id: member.id,
        name: sanitizeUntrusted(member.name) ?? '',
        specialization: sanitizeUntrusted(member.specialization) ?? '',
        position_id: member.position_id,
        is_schedulable: member.is_schedulable,
        online_booking_enabled: member.online_booking_enabled,
      },
    };
  },
});

export const updateStaffTool = defineTool({
  name: 'team_members_update',
  category: 'Team members',
  description:
    'Update a team member: name, specialization, profile, order, online-booking visibility, dismissal, external id or user. Pass only changes.',
  annotations: {
    title: 'Update Team Member',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: true,
  },
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    name: z.string().min(1).optional().describe('Team member name'),
    specialization: z.string().optional().describe('Specialization'),
    sort_weight: z.number().optional().describe('Sort weight, higher first.'),
    information: z
      .string()
      .optional()
      .describe('Online booking profile (HTML).'),
    external_id: z.string().optional().describe('External system id.'),
    hidden_from_online_booking: z
      .boolean()
      .optional()
      .describe('Hide the team member from online booking'),
    dismissed: z
      .boolean()
      .optional()
      .describe('Dismissed (no longer working here).'),
    user_id: z
      .number()
      .int()
      .optional()
      .describe('Altegio user id; 0 unlinks.'),
  }),
  outputSchema: staffEntityOutput,
  handler: async ({ input, client }) => {
    const {
      location_id,
      team_member_id,
      sort_weight,
      external_id,
      hidden_from_online_booking,
      dismissed,
      ...updateData
    } = input;
    // The v1 endpoint refuses any update without `name` (422), although it
    // keeps every other omitted field. Send the stored name so a partial update
    // stays partial.
    if (updateData.name === undefined) {
      const current = (await client.getStaff(location_id)).find(
        (member) => member.id === team_member_id
      );
      if (!current?.name) {
        throw new Error(
          `Team member ${team_member_id} was not found at location ${location_id}; check the id with team_members_list, or pass name.`
        );
      }
      updateData.name = current.name;
    }
    // Canonical names at the boundary; V1 field names and 0/1 flags on the wire.
    const staff = await client.updateStaff(location_id, team_member_id, {
      ...updateData,
      ...(sort_weight !== undefined ? { weight: sort_weight } : {}),
      ...(external_id !== undefined ? { api_id: external_id } : {}),
      ...(hidden_from_online_booking !== undefined
        ? { hidden: hidden_from_online_booking ? 1 : 0 }
        : {}),
      ...(dismissed !== undefined ? { fired: dismissed ? 1 : 0 } : {}),
    });
    return {
      // A partial update reads back fields this call never sent, so the name
      // and specialization here may be someone else's text, not the caller's.
      text: withUntrustedBlock(
        `Updated team member ${team_member_id}. Name and specialization as stored are below.`,
        [
          { label: 'name', value: staff.name },
          { label: 'specialization', value: staff.specialization },
        ],
        { maxChars: 200 }
      ),
      structuredContent: {
        id: staff.id,
        name: sanitizeUntrusted(staff.name) ?? undefined,
        specialization: sanitizeUntrusted(staff.specialization) ?? undefined,
      },
    };
  },
});

export const deleteStaffTool = defineTool({
  name: 'team_members_delete',
  category: 'Team members',
  description:
    'Remove a team member from the location. Appointments stay assigned to them. Altegio may refuse one with a login until their access is revoked. Asks for confirmation first.',
  annotations: {
    title: 'Delete Team Member',
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  verifyWith: 'team_members_list',
  // The plain list leaves dismissed team members out.
  verifyArgument: 'team_member_id',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    team_member_id: z
      .number()
      .int()
      .positive()
      .describe('Team member ID to delete'),
  }),
  confirm: {
    action: 'Delete team member',
    target: (input) =>
      `team member ${input.team_member_id} at location ${input.location_id}`,
    resolve: async (input, client) => {
      const { name, specialization } = await getTeamMember(
        client,
        input.location_id,
        input.team_member_id
      );
      return `team member ${input.team_member_id} at location ${input.location_id}: "${name}"${specialization ? `, ${specialization}` : ''}`;
    },
    consequence:
      'They can no longer be booked, and their seat in the license, if they hold one, is freed. Appointments, future ones too, stay assigned to them: move those first. They can be restored only in Altegio: within 24 hours, or usually only after 30 days. If they have a login, Altegio may refuse until their access is revoked.',
  },
  handler: async ({ input, client }) => {
    await deleteTeamMember(client, input.location_id, input.team_member_id);
    return {
      text: `Deleted team member ${input.team_member_id} from location ${input.location_id}.`,
    };
  },
});
