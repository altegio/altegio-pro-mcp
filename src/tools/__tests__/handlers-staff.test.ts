import { ToolHandlers } from '../handlers.js';
import { AltegioClient } from '../../providers/altegio-client.js';

jest.mock('../../providers/altegio-client.js');

describe('ToolHandlers - Staff CRUD', () => {
  let handlers: ToolHandlers;
  let mockClient: jest.Mocked<AltegioClient>;

  beforeEach(() => {
    mockClient = {
      updateStaff: jest.fn(),
      getStaff: jest.fn(),
    } as unknown as jest.Mocked<AltegioClient>;
    handlers = new ToolHandlers(mockClient);
  });

  describe('updateStaff', () => {
    it('should update staff successfully', async () => {
      const mockStaff = { id: 123, name: 'John Smith' };
      mockClient.updateStaff.mockResolvedValue(
        mockStaff as Awaited<ReturnType<AltegioClient['updateStaff']>>
      );

      const result = await handlers.updateStaff({
        location_id: 456,
        team_member_id: 123,
        name: 'John Smith',
      });

      expect(result.content[0]?.text).toContain('Updated team member');
      expect(mockClient.updateStaff).toHaveBeenCalledWith(456, 123, {
        name: 'John Smith',
      });
      expect(mockClient.getStaff).not.toHaveBeenCalled();
    });

    it('sends the stored name on a partial update (regression: 422 without name)', async () => {
      mockClient.getStaff.mockResolvedValue([
        { id: 122, name: 'Other' },
        { id: 123, name: 'John Smith', specialization: 'Stylist' },
      ] as Awaited<ReturnType<AltegioClient['getStaff']>>);
      mockClient.updateStaff.mockResolvedValue({
        id: 123,
        name: 'John Smith',
      } as Awaited<ReturnType<AltegioClient['updateStaff']>>);

      const result = await handlers.updateStaff({
        location_id: 456,
        team_member_id: 123,
        external_id: 'ext-9',
        hidden_from_online_booking: true,
      });

      expect(result.isError).toBeUndefined();
      expect(mockClient.updateStaff).toHaveBeenCalledWith(456, 123, {
        name: 'John Smith',
        api_id: 'ext-9',
        hidden: 1,
      });
    });

    it('refuses a partial update of a team member that is not at the location', async () => {
      mockClient.getStaff.mockResolvedValue([
        { id: 122, name: 'Other' },
      ] as Awaited<ReturnType<AltegioClient['getStaff']>>);

      const result = await handlers.updateStaff({
        location_id: 456,
        team_member_id: 123,
        dismissed: true,
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('not found at location 456');
      expect(mockClient.updateStaff).not.toHaveBeenCalled();
    });
  });
});
