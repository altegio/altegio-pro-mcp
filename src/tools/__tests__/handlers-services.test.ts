import { AltegioClient } from '../../providers/altegio-client.js';
import { updateServiceTeamMemberTool } from '../definitions/services.tools.js';

jest.mock('../../providers/altegio-client.js');

/** A fake `apiRequest` answering the location's services read. */
function servicesRead(body: unknown, status = 200) {
  return jest.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
  );
}

describe('services_update_team_member_link (regression: an omitted Bill of Materials was detached)', () => {
  const run = (client: AltegioClient, args: unknown) =>
    updateServiceTeamMemberTool.createHandler(client)(args);

  it('sends the current Bill of Materials back when none is given', async () => {
    const updateServiceStaffAssignment = jest.fn().mockResolvedValue({
      length: 7200,
      technological_card_id: 449598,
    });
    const apiRequest = servicesRead({
      success: true,
      data: {
        id: 13945130,
        staff: [{ id: 5, seance_length: 3600, technological_card_id: 449598 }],
      },
    });
    const client = {
      apiRequest,
      updateServiceStaffAssignment,
    } as unknown as AltegioClient;

    const result = await run(client, {
      location_id: 456,
      service_id: 13945130,
      team_member_id: 5,
      session_length: 7200,
    });

    expect(apiRequest).toHaveBeenCalledWith('/locations/456/services/13945130');
    expect(updateServiceStaffAssignment).toHaveBeenCalledWith(
      456,
      13945130,
      5,
      { seance_length: 7200, technological_card_id: 449598 }
    );
    expect(result.structuredContent).toEqual({
      service_id: 13945130,
      next_step: null,
      team_member_id: 5,
      session_length: 7200,
      technological_card_id: 449598,
    });
  });

  it('finds the link when Altegio answers with a list of services', async () => {
    const updateServiceStaffAssignment = jest.fn().mockResolvedValue({});
    const client = {
      apiRequest: servicesRead({
        success: true,
        data: [
          { id: 8, staff: [{ id: 5, technological_card_id: 1 }] },
          { id: 7, staff: [{ id: 5, technological_card_id: 449598 }] },
        ],
      }),
      updateServiceStaffAssignment,
    } as unknown as AltegioClient;

    await run(client, {
      location_id: 456,
      service_id: 7,
      team_member_id: 5,
      session_length: 7200,
    });

    expect(updateServiceStaffAssignment).toHaveBeenCalledWith(456, 7, 5, {
      seance_length: 7200,
      technological_card_id: 449598,
    });
  });

  it('detaches only on an explicit null, without reading', async () => {
    const updateServiceStaffAssignment = jest
      .fn()
      .mockResolvedValue({ length: 3600, technological_card_id: 0 });
    const apiRequest = jest.fn();
    const client = {
      apiRequest,
      updateServiceStaffAssignment,
    } as unknown as AltegioClient;

    const result = await run(client, {
      location_id: 456,
      service_id: 1,
      team_member_id: 5,
      session_length: 3600,
      technological_card_id: null,
    });

    expect(apiRequest).not.toHaveBeenCalled();
    expect(updateServiceStaffAssignment.mock.calls[0]?.[3]).toEqual({
      seance_length: 3600,
      technological_card_id: null,
    });
    expect(result.structuredContent).toMatchObject({
      technological_card_id: null,
    });
  });

  it('changes nothing when the current Bill of Materials cannot be read', async () => {
    const updateServiceStaffAssignment = jest.fn();
    const client = {
      apiRequest: servicesRead({ success: false }, 500),
      updateServiceStaffAssignment,
    } as unknown as AltegioClient;

    const result = await run(client, {
      location_id: 456,
      service_id: 1,
      team_member_id: 5,
      session_length: 3600,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('Nothing was changed');
    expect(updateServiceStaffAssignment).not.toHaveBeenCalled();
  });
});
