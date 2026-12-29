/**
 * The choice about the license and the work schedule for a new team member,
 * which this server never makes: a default would either spend the owner's
 * money or silently keep someone off the schedule.
 *
 * `team_members_create` works through API v3, where it is one switch:
 * `is_schedulable` puts the team member in the work schedule and takes a seat
 * in the license. `onboarding_add_team_members_batch` still uses the quick
 * create of API v1 with two: `has_paid_seat` and `has_schedule_access`. On
 * per-seat licensing that one refuses an active team member without a paid
 * seat and a non-paid one with schedule access; elsewhere it ignores
 * `has_paid_seat` and leaves schedule access off. Both tools refuse a missing
 * answer.
 */
import { z } from 'zod';

/** A required `is_schedulable` whose absence tells the model to ask. */
export const schedulableChoice = z.boolean({
  // Our message for an absent value; zod's own for a wrong type.
  error: (issue) =>
    issue.input === undefined
      ? 'Missing. Ask the location owner whether this team member should be in the work schedule, able to have working hours and take appointments — it takes a paid seat in the license, so never choose it for them — then pass true or false.'
      : undefined,
});

export interface MissingSeatChoice {
  /** 1-based position in the batch, as the owner would count the rows. */
  row: number;
  fields: Array<'has_paid_seat' | 'has_schedule_access'>;
}

/**
 * The refusal for a batch with unanswered rows. Row numbers only: names come
 * from the owner's file and are not echoed into our own text.
 */
export function seatChoiceRefusal(
  missing: readonly MissingSeatChoice[],
  total: number
): string {
  const rows = missing
    .map(({ row, fields }) => `row ${row} (${fields.join(', ')})`)
    .join('; ');
  return (
    `Refused: nothing was created. ${missing.length} of ${total} team members have no answer for the paid seat or the work schedule: ${rows}.\n\n` +
    'Ask the location owner, for each of them, and never choose for them:\n' +
    '- has_paid_seat: does this team member take a paid seat? On per-seat licensing a paid seat is billed.\n' +
    '- has_schedule_access: should they be in the work schedule, able to have working hours and take appointments? On per-seat licensing only a paid team member can.\n\n' +
    'Then call onboarding_add_team_members_batch again with the answers per team member (JSON fields or CSV columns has_paid_seat and has_schedule_access), ' +
    'or once for the whole list with the batch-level has_paid_seat and has_schedule_access if the owner gave one answer for everybody.'
  );
}
