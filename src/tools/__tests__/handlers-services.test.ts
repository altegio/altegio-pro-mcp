import { ToolHandlers } from '../handlers.js';
import { AltegioClient } from '../../providers/altegio-client.js';
import { AuthenticationError } from '../../utils/errors.js';
import { clearCurrencyCache } from '../../api/v1/location-currency.js';
import { updateServiceTeamMemberTool } from '../definitions/services.tools.js';

jest.mock('../../providers/altegio-client.js');

describe('ToolHandlers - Services CRUD', () => {
  let handlers: ToolHandlers;
  let mockClient: jest.Mocked<AltegioClient>;

  beforeEach(() => {
    mockClient = {
      createService: jest.fn(),
      updateService: jest.fn(),
    } as unknown as jest.Mocked<AltegioClient>;
    handlers = new ToolHandlers(mockClient);
  });

  describe('createService', () => {
    it('should create service successfully', async () => {
      const mockService = { id: 789, title: 'Haircut', category_id: 10 };
      mockClient.createService.mockResolvedValue(
        mockService as Awaited<ReturnType<AltegioClient['createService']>>
      );

      const result = await handlers.createService({
        location_id: 456,
        title: 'Haircut',
        category_id: 10,
      });

      expect(result.content[0]?.text).toContain('Created service');
      expect(result.content[0]?.text).toContain('Haircut');
      expect(mockClient.createService).toHaveBeenCalledWith(456, {
        title: 'Haircut',
        category_id: 10,
        active: 1,
      });
    });

    it('should handle errors', async () => {
      mockClient.createService.mockRejectedValue(
        new AuthenticationError('Not authenticated. Call auth_login first.')
      );

      const result = await handlers.createService({
        location_id: 456,
        title: 'Test',
        category_id: 1,
      });

      expect(result.content[0]?.text).toContain('Authentication required');
    });

    it('returns the publication step for a hidden service draft', async () => {
      mockClient.createService.mockResolvedValue({
        id: 789,
        title: 'Haircut',
        category_id: 10,
        active: 0,
      } as Awaited<ReturnType<AltegioClient['createService']>>);

      const result = await handlers.createService({
        location_id: 456,
        title: 'Haircut',
        category_id: 10,
        active: false,
      });

      expect(result.structuredContent).toMatchObject({
        id: 789,
        next_step: expect.stringContaining(
          'Call services_update with location_id=456, service_id=789, and active=true'
        ),
      });
    });
  });

  describe('prices with decimals', () => {
    const currency = (iso: string) =>
      jest.fn(
        async () =>
          new Response(
            JSON.stringify({
              success: true,
              data: { income_total_stats: { currency: { iso } } },
            }),
            { status: 200 }
          )
      );
    beforeEach(() => clearCurrencyCache());

    it('refuses a price the location currency cannot carry', async () => {
      Object.assign(mockClient, {
        apiRequest: currency('JPY'),
        isAuthenticated: () => true,
      });
      const result = await handlers.createService({
        location_id: 456,
        title: 'Haircut',
        category_id: 10,
        price_min: 1500.5,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(
        'price_min 1500.5 has 1 decimal, but JPY amounts are written in whole numbers; round it.'
      );
      expect(mockClient.createService).not.toHaveBeenCalled();
    });

    it('writes it when the currency carries it, and reads no currency for whole prices', async () => {
      const apiRequest = currency('CZK');
      Object.assign(mockClient, { apiRequest, isAuthenticated: () => true });
      mockClient.updateService.mockResolvedValue({ id: 789 } as Awaited<
        ReturnType<AltegioClient['updateService']>
      >);
      await handlers.updateService({
        location_id: 456,
        service_id: 789,
        price_min: 99.5,
      });
      expect(mockClient.updateService).toHaveBeenCalledWith(456, 789, {
        price_min: 99.5,
      });
      expect(apiRequest).toHaveBeenCalledTimes(1);
      await handlers.updateService({
        location_id: 456,
        service_id: 789,
        price_max: 120,
      });
      expect(apiRequest).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateService', () => {
    it('should update service successfully', async () => {
      const mockService = { id: 789, title: 'New Haircut' };
      mockClient.updateService.mockResolvedValue(
        mockService as Awaited<ReturnType<AltegioClient['updateService']>>
      );

      const result = await handlers.updateService({
        location_id: 456,
        service_id: 789,
        title: 'New Haircut',
      });

      expect(result.content[0]?.text).toContain('Successfully updated service');
      expect(mockClient.updateService).toHaveBeenCalledWith(456, 789, {
        title: 'New Haircut',
      });
    });

    it('reports a title Altegio kept on a chain service as not applied (regression)', async () => {
      mockClient.updateService.mockResolvedValue({
        id: 789,
        title: 'Old title',
        category_id: 10,
      } as Awaited<ReturnType<AltegioClient['updateService']>>);

      const result = await handlers.updateService({
        location_id: 456,
        service_id: 789,
        title: 'New title',
        price_min: 50,
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(
        'Service 789 was saved, but Altegio kept its title'
      );
      expect(result.structuredContent).toMatchObject({
        not_applied: ['title'],
      });
    });
  });
});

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
