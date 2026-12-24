import { z } from 'zod';
import {
  getTeamMember,
  getTeamMemberSchedule,
  MAX_SCHEDULE_CHANGES,
  MAX_SCHEDULE_DAYS,
  updateTeamMemberSchedule,
} from '../../api/v3/team-members.js';
import { addDays } from '../../capabilities/analytics/cash-flow.js';
import { ToolInputError } from '../../utils/errors.js';
import type { AltegioClient } from '../../providers/altegio-client.js';
import { defineTool } from '../factory.js';
import { scheduleOutput, scheduleWriteOutput } from '../output-schemas.js';
import { fitPrefixToBudget, windowPagination } from '../pagination.js';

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

/** The dates of a write; format and number are in the schema itself. */
const datesInput = z.array(calendarDate).min(1).max(MAX_SCHEDULE_CHANGES);

const intervalsInput = z
  .array(
    z.object({
      from: z.string().regex(/^([01]\d|2[0-3]):[0-5][05]$/),
      to: z.string().regex(/^(([01]\d|2[0-3]):[0-5][05]|24:00)$/),
    })
  )
  .min(1)
  .describe(
    'Local hours in 5-minute steps, up to 24:00. They replace the whole day and may not overlap or touch: 09:00-18:00, not 09:00-13:00 and 13:00-18:00.'
  );

const RETIRED_SLOTS = { slots: 'Pass intervals instead.' };

/** A date is a key of the request, so one sent twice counts once. */
const unique = (dates: readonly string[]): string[] => [...new Set(dates)];

interface ScheduleWriteInput {
  location_id: number;
  team_member_id: number;
  dates: string[];
  intervals: Array<{ from: string; to: string }>;
}

/** Give every date the same hours; v3 confirms without a body. */
async function setHours(
  client: AltegioClient,
  { location_id, team_member_id, dates, intervals }: ScheduleWriteInput
) {
  const written = unique(dates);
  await updateTeamMemberSchedule(
    client,
    location_id,
    team_member_id,
    Object.fromEntries(written.map((date) => [date, { intervals }]))
  );
  const hours = intervals.map(({ from, to }) => `${from}-${to}`).join(', ');
  return {
    text: `Set the schedule of team member ${team_member_id} on ${written.join(', ')} to ${hours}, local time of the location.`,
    structuredContent: { team_member_id, dates: written, intervals },
  };
}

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
    "Set a team member's working hours on the given dates, e.g. to open the booking grid; replaces the hours a date already has, other dates stay.",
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
    dates: datesInput,
    intervals: intervalsInput,
  }),
  retired: RETIRED_SLOTS,
  outputSchema: scheduleWriteOutput,
  handler: async ({ input, client }) => setHours(client, input),
});

export const updateScheduleTool = defineTool({
  name: 'schedules_update',
  category: 'Schedule',
  description:
    "Replace a team member's working hours on the given dates with new intervals; other dates stay.",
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
    dates: datesInput,
    intervals: intervalsInput,
  }),
  retired: RETIRED_SLOTS,
  outputSchema: scheduleWriteOutput,
  handler: async ({ input, client }) => setHours(client, input),
});

/** Dates per line of a confirmation: a line is cut at 240 characters. */
const DATES_PER_LINE = 10;

export const deleteScheduleTool = defineTool({
  name: 'schedules_delete',
  category: 'Schedule',
  description:
    "Delete a team member's schedule on the given dates, making them days off; other dates stay. Asks for confirmation first.",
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
    dates: datesInput,
  }),
  confirm: {
    action: 'Delete work schedule',
    target: (input) =>
      `${unique(input.dates).length} day(s) of team member ${input.team_member_id} at location ${input.location_id}`,
    resolve: async (input, client) => {
      const member = await getTeamMember(
        client,
        input.location_id,
        input.team_member_id
      );
      return `${unique(input.dates).length} day(s) of team member ${input.team_member_id} at location ${input.location_id}: "${member.name}"`;
    },
    consequence:
      'Those dates become non-working days: the slots stop being offered for booking, online and in the calendar. Appointments already booked on them are not deleted and stay in the calendar without a matching shift.',
    // Under the headline, which is cut short: a long list would hide whose
    // schedule it is.
    detail: (input) => {
      const dates = unique(input.dates);
      const lines: string[] = [];
      for (let i = 0; i < dates.length; i += DATES_PER_LINE) {
        lines.push(dates.slice(i, i + DATES_PER_LINE).join(', '));
      }
      return Promise.resolve(`Dates: ${lines.join(',\n')}.`);
    },
  },
  handler: async ({ input, client }) => {
    const dates = unique(input.dates);
    await updateTeamMemberSchedule(
      client,
      input.location_id,
      input.team_member_id,
      Object.fromEntries(dates.map((date) => [date, null]))
    );
    return {
      text: `Deleted the schedule of team member ${input.team_member_id} on ${dates.join(', ')}.`,
    };
  },
});
