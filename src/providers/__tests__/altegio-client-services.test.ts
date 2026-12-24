import { AltegioClient } from '../altegio-client.js';
import type { AltegioConfig } from '../../types/altegio.types.js';

describe('AltegioClient - Services CRUD', () => {
  let client: AltegioClient;
  const mockConfig: AltegioConfig = {
    partnerToken: 'test-token',
    userToken: 'test-user-token',
  };

  beforeEach(() => {
    client = new AltegioClient(mockConfig, '/tmp/test-credentials');
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('createService', () => {
    it('defaults to an active service and supports an active read-back', async () => {
      const mockResponse = {
        success: true,
        data: { id: 789, title: 'Haircut', active: 1 },
        meta: {},
      };

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => mockResponse,
      });
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [{ id: 789, title: 'Haircut', active: 1, staff: [] }],
          meta: {},
        }),
      });

      const result = await client.createService(456, {
        title: 'Haircut',
        category_id: 10,
      });

      expect(result.id).toBe(789);
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/services/456'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            title: 'Haircut',
            category_id: 10,
            active: 1,
          }),
        })
      );
      const readBack = await client.getService(456, result.id);
      expect(readBack.active).toBe(1);
      expect(global.fetch).toHaveBeenLastCalledWith(
        expect.stringContaining('/services/456/789'),
        expect.any(Object)
      );
    });

    it('honors an explicit inactive draft', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          data: { id: 789, title: 'Draft', active: 0 },
          meta: {},
        }),
      });

      await client.createService(456, {
        title: 'Draft',
        category_id: 10,
        active: 0,
      });

      const [, options] = (global.fetch as jest.Mock).mock.calls[0]!;
      expect(JSON.parse(String(options.body))).toMatchObject({ active: 0 });
    });

    it('should throw error when not authenticated', async () => {
      const unauthClient = new AltegioClient(
        { partnerToken: 'test' },
        '/tmp/test'
      );

      await expect(
        unauthClient.createService(456, { title: 'Test', category_id: 1 })
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('deleteService', () => {
    it('should DELETE /services/{loc}/{service_id}', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 204,
      });

      await client.deleteService(456, 789);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/services/456/789'),
        expect.objectContaining({ method: 'DELETE' })
      );
    });

    it('should throw when not authenticated', async () => {
      const unauth = new AltegioClient({ partnerToken: 'test' }, '/tmp/test');
      await expect(unauth.deleteService(456, 789)).rejects.toThrow(
        'Not authenticated'
      );
    });
  });

  describe('assignServiceToStaff', () => {
    it('should POST the link with master_id + seance_length + null tech card', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ success: true, data: { id: 1 }, meta: {} }),
      });

      await client.assignServiceToStaff(456, 789, {
        master_id: 123,
        seance_length: 3600,
      });

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/locations/456/services/789/team_members'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            technological_card_id: null,
            master_id: 123,
            seance_length: 3600,
          }),
        })
      );
    });
  });

  describe('updateServiceStaffAssignment', () => {
    it('should PUT the link at /team_members/{team_member_id}', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { id: 1 }, meta: {} }),
      });

      await client.updateServiceStaffAssignment(456, 789, 123, {
        seance_length: 1800,
        technological_card_id: 42,
      });

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/locations/456/services/789/team_members/123'),
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({
            technological_card_id: 42,
            seance_length: 1800,
          }),
        })
      );
    });
  });

  describe('removeServiceFromStaff', () => {
    it('should DELETE the link at /team_members/{team_member_id}', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        status: 204,
      });

      await client.removeServiceFromStaff(456, 789, 123);

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/locations/456/services/789/team_members/123'),
        expect.objectContaining({ method: 'DELETE' })
      );
    });
  });
});
