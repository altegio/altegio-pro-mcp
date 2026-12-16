import { z } from 'zod';
import {
  getTeamMemberSchedule,
  MAX_SCHEDULE_DAYS,
} from '../../api/v3/team-members.js';
import { addDays } from '../../capabilities/analytics/cash-flow.js';
import { ToolInputError } from '../../utils/errors.js';
import { defineTool } from '../factory.js';
import { scheduleOutput, scheduleWriteOutput } from '../output-schemas.js';
import { fitPrefixToBudget, windowPagination } from '../pagination.js';
import type { AltegioScheduleEntry } from '../../types/altegio.types.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A date the window arithmetic below can count from: not February 31. */
const calendarDate = dateSchema.refine(
  (date) =>
    !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && addDays(date, 0) === date,
  'Not a calendar date'
);

interface DateRange {
  date_from: string;
  date_to: string;
}

/** The days of `range` that `shown`, in date order, does not hold. */
function missingDays(range: DateRange, shown: readonly string[]): DateRange[] {
  const gaps: DateRange[] = [];
  let expected = range.date_from;
  for (const date of [...shown, addDays(range.date_to, 1)]) {
    if (expected < date) {
      gaps.push({ date_from: expected, date_to: addDays(date, -1) });
    }
    expected = addDays(date, 1);
  }
  return gaps;
}

const rangeText = ({ date_from, date_to }: DateRange): string =>
  date_from === date_to ? date_from : `${date_from} to ${date_to}`;

function projectEntry(entry: AltegioScheduleEntry) {
  const slots = entry.slots ?? [];
  return {
    date: entry.date,
    slots,
    is_working:
      entry.is_working === undefined
        ? slots.length > 0
        : Boolean(entry.is_working),
  };
}

const slotSchema = z.object({
  from: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .describe('Start, HH:MM.'),
  to: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .describe('End, HH:MM.'),
});

export const getScheduleTool = defineTool({
  name: 'schedules_get',
  category: 'Schedule',
  description:
    "A team member's working hours per day for a date range, in local time of the location; appointments are not subtracted. A long range is read in parts: continue from pagination.next_date_from.",
  annotations: {
    title: 'Get Schedule',
    readOnlyHint: true,
    openWorldHint: true,
  },
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    date_from: calendarDate.describe('First day of the range, YYYY-MM-DD'),
    date_to: calendarDate.describe('Last day of the range, YYYY-MM-DD'),
  }),
  outputSchema: scheduleOutput,
  handler: async ({ input, client }) => {
    const { location_id, team_member_id, date_from, date_to } = input;
    if (date_to < date_from) {
      throw new ToolInputError('date_to must not be earlier than date_from.');
    }
    const lastOfWindow = addDays(date_from, MAX_SCHEDULE_DAYS - 1);
    const window = {
      date_from,
      date_to: lastOfWindow < date_to ? lastOfWindow : date_to,
    };
    const days = (
      await getTeamMemberSchedule(client, location_id, team_member_id, window)
    ).map(({ date, intervals }) => ({
      date,
      intervals: intervals.map(({ from, to }) => ({ from, to })),
    }));

    return fitPrefixToBudget({
      items: days,
      render: (served, cutAt) => {
        // The first day this answer says nothing about.
        const next =
          (cutAt === undefined ? undefined : days[cutAt]?.date) ??
          addDays(window.date_to, 1);
        const more = next <= date_to;
        const not_shown = missingDays(
          { date_from, date_to: addDays(next, -1) },
          served.map((day) => day.date)
        );
        const lines = [
          `${served.length} schedule ${served.length === 1 ? 'day' : 'days'} for team member ${team_member_id}, ${date_from} to ${date_to}, local time of the location` +
            (more
              ? `; the range is read in parts — continue with date_from=${next}.`
              : '.'),
          ...served.map(
            ({ date, intervals }) =>
              `${date}: ${intervals.map(({ from, to }) => `${from}-${to}`).join(', ') || 'day off'}`
          ),
          ...(not_shown.length > 0
            ? [
                `Not shown by Altegio: ${not_shown.map(rangeText).join(', ')}. The signed-in user cannot look back that far, so whether the team member works then is unknown.`,
              ]
            : []),
        ];
        return {
          text: lines.join('\n'),
          structuredContent: {
            team_member_id,
            date_from,
            date_to,
            items: served,
            not_shown,
            pagination: windowPagination({
              returned: served.length,
              has_more: more,
              next_date_from: next,
              next_date_to: date_to,
            }),
          },
        };
      },
    });
  },
});

export const createScheduleTool = defineTool({
  name: 'schedules_create',
  category: 'Schedule',
  description:
    "Set a team member's working hours: the given intervals apply to every listed date, replacing the hours a date already has. Use it to open the booking grid for new dates.",
  annotations: {
    title: 'Create Schedule',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: false,
  },
  verifyWith: 'schedules_get',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    dates: z.array(dateSchema).min(1).describe('Dates (YYYY-MM-DD) to set.'),
    slots: z
      .array(slotSchema)
      .min(1)
      .describe('Working time intervals for each date'),
  }),
  outputSchema: scheduleWriteOutput,
  handler: async ({ input, client }) => {
    const schedule = await client.setSchedule(input.location_id, {
      schedules_to_set: [
        {
          team_member_id: input.team_member_id,
          dates: input.dates,
          slots: input.slots,
        },
      ],
    });
    const entries = schedule.map(projectEntry);
    const slotsStr = input.slots.map((s) => `${s.from}-${s.to}`).join(', ');
    return {
      text: `Set the schedule of team member ${input.team_member_id} on ${input.dates.join(', ')} to ${slotsStr}; ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} returned.`,
      structuredContent: {
        team_member_id: input.team_member_id,
        dates: input.dates,
        slots: input.slots,
        entries,
      },
    };
  },
});

export const updateScheduleTool = defineTool({
  name: 'schedules_update',
  category: 'Schedule',
  description:
    "Replace a team member's working hours on the given dates with new intervals.",
  annotations: {
    title: 'Update Schedule',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: true,
  },
  verifyWith: 'schedules_get',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    dates: z.array(dateSchema).min(1).describe('Dates (YYYY-MM-DD) to change.'),
    slots: z
      .array(slotSchema)
      .min(1)
      .describe('New working time intervals for each date'),
  }),
  outputSchema: scheduleWriteOutput,
  handler: async ({ input, client }) => {
    const schedule = await client.setSchedule(input.location_id, {
      schedules_to_set: [
        {
          team_member_id: input.team_member_id,
          dates: input.dates,
          slots: input.slots,
        },
      ],
    });
    const entries = schedule.map(projectEntry);
    return {
      text: `Updated the schedule of team member ${input.team_member_id} on ${input.dates.join(', ')}; ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} returned.`,
      structuredContent: {
        team_member_id: input.team_member_id,
        dates: input.dates,
        slots: input.slots,
        entries,
      },
    };
  },
});

export const deleteScheduleTool = defineTool({
  name: 'schedules_delete',
  category: 'Schedule',
  description:
    'Make the given dates non-working days for a team member by deleting their schedule there. Asks for confirmation first.',
  annotations: {
    title: 'Delete Schedule',
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  verifyWith: 'schedules_get',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    team_member_id: z.number().int().positive().describe('Team member ID'),
    dates: z.array(dateSchema).min(1).describe('Dates (YYYY-MM-DD) to clear.'),
  }),
  confirm: {
    action: 'Delete work schedule',
    target: (input) =>
      `${input.dates.length} day(s) (${input.dates.join(', ')}) for team member ${input.team_member_id} at location ${input.location_id}`,
    resolve: async (input, client) => {
      const member = (await client.getStaff(input.location_id)).find(
        (candidate) => candidate.id === input.team_member_id
      );
      if (!member) return undefined;
      return `${input.dates.length} day(s) (${input.dates.join(', ')}) for ${member.name}, id ${member.id}, at location ${input.location_id}`;
    },
    consequence:
      'Those dates become non-working days: the slots stop being offered for booking, online and in the calendar. Appointments already booked on them are not deleted and stay in the calendar without a matching shift.',
  },
  handler: async ({ input, client }) => {
    await client.setSchedule(input.location_id, {
      schedules_to_delete: [
        {
          team_member_id: input.team_member_id,
          dates: input.dates,
        },
      ],
    });

    return {
      text: `Deleted the schedule of team member ${input.team_member_id} on ${input.dates.join(', ')}.`,
    };
  },
});
