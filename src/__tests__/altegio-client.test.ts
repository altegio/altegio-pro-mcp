import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { AltegioClient } from '../providers/altegio-client.js';
import { AuthenticationError, AltegioApiError } from '../utils/errors.js';
import { CredentialManager } from '../providers/credential-manager.js';
import {
  runAsOperation,
  runWithIdentity,
  runWithContext,
  type RequestIdentity,
} from '../request-context.js';
import { ToolHandlers } from '../tools/handlers.js';
import { tmpdir } from 'os';
import { join } from 'path';
import { promises as fs } from 'fs';

// Mock fetch globally
global.fetch = jest.fn() as jest.MockedFunction<typeof fetch>;

describe('AltegioClient', () => {
  let client: AltegioClient;
  let testDir: string;
  const mockConfig = {
    apiUrl: 'https://api.altegio.com',
    partnerToken: 'test-partner-token',
  };

  beforeEach(() => {
    testDir = join(tmpdir(), `altegio-client-test-${Date.now()}`);
    client = new AltegioClient(mockConfig, testDir);
    (fetch as jest.MockedFunction<typeof fetch>).mockClear();
  });

  afterEach(async () => {
    try {
      await fs.rm(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe('login', () => {
    it('should login successfully with correct credentials', async () => {
      const mockResponse = {
        success: true,
        data: { user_token: 'test-user-token' },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await client.login('test@example.com', 'password123');

      expect(fetch).toHaveBeenCalledWith('https://api.alteg.io/api/v1/auth', {
        method: 'POST',
        signal: expect.any(AbortSignal),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/vnd.api.v2+json',
          Authorization: 'Bearer test-partner-token',
        },
        body: JSON.stringify({
          login: 'test@example.com',
          password: 'password123',
        }),
      });

      expect(result).toEqual({
        success: true,
        user_token: 'test-user-token',
      });
    });

    it('should handle HTTP errors', async () => {
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
      } as Response);

      const result = await client.login('test@example.com', 'wrong-password');

      expect(result).toMatchObject({
        success: false,
        error: 'HTTP 401: Unauthorized',
        failure: { source: 'altegio', http_status: 401, detail: null },
      });
    });

    it('should handle API error responses', async () => {
      const mockResponse = {
        success: false,
        data: {},
        meta: { message: 'Invalid credentials' },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockResponse,
      } as Response);

      const result = await client.login('test@example.com', 'wrong-password');

      expect(result).toMatchObject({
        success: false,
        error: 'Invalid credentials',
        failure: { http_status: 200, detail: 'Invalid credentials' },
      });
    });

    it('should handle network errors', async () => {
      (fetch as jest.MockedFunction<typeof fetch>).mockRejectedValueOnce(
        new Error('Network error')
      );

      const result = await client.login('test@example.com', 'password123');

      expect(result).toEqual({
        success: false,
        error: 'Network error',
      });
    });
  });

  describe('logout', () => {
    it('should logout successfully', async () => {
      const result = await client.logout();
      expect(result).toEqual({ success: true });
    });
  });

  describe('error handling', () => {
    describe('authentication errors', () => {
      it('should throw AuthenticationError when not authenticated', async () => {
        await expect(client.getCompanies()).rejects.toThrow(
          AuthenticationError
        );
        await expect(client.getCompanies()).rejects.toThrow(
          'Not authenticated. Call auth_login first.'
        );
      });

      it('should throw AuthenticationError on 401 response', async () => {
        // Login first
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { user_token: 'test-token' },
          }),
        } as Response);
        await client.login('test@example.com', 'password123');

        // Mock 401 response
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          json: async () => ({ meta: { message: 'Token expired' } }),
        } as unknown as Response);

        await expect(client.getCompanies()).rejects.toThrow(
          AuthenticationError
        );
        // Re-mock for second assertion
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          json: async () => ({ meta: { message: 'Token expired' } }),
        } as unknown as Response);
        await expect(client.getCompanies()).rejects.toThrow(/auth_login/);
      });

      it('should throw AltegioApiError on 404 response', async () => {
        // Login first
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { user_token: 'test-token' },
          }),
        } as Response);
        await client.login('test@example.com', 'password123');

        // Mock 404 response
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 404,
          statusText: 'Not Found',
          json: async () => ({ meta: { message: 'Not found' } }),
        } as unknown as Response);

        await expect(client.getCompanies()).rejects.toThrow(AltegioApiError);
        // Re-mock
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 404,
          statusText: 'Not Found',
          json: async () => ({ meta: { message: 'Not found' } }),
        } as unknown as Response);
        await expect(client.getCompanies()).rejects.toThrow(/Verify the ID/);
      });

      it('should throw AltegioApiError on 500 response with meta.message', async () => {
        // Login first
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { user_token: 'test-token' },
          }),
        } as Response);
        await client.login('test@example.com', 'password123');

        // Mock 500 with JSON body
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          json: async () => ({
            meta: { message: 'Database connection failed' },
          }),
        } as unknown as Response);

        await expect(client.getCompanies()).rejects.toThrow(AltegioApiError);
        // Re-mock
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          json: async () => ({
            meta: { message: 'Database connection failed' },
          }),
        } as unknown as Response);
        await expect(client.getCompanies()).rejects.toThrow(
          /Database connection failed/
        );
      });

      it('should handle non-JSON error responses gracefully', async () => {
        // Login first
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { user_token: 'test-token' },
          }),
        } as Response);
        await client.login('test@example.com', 'password123');

        // Mock 500 with non-JSON body
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
          json: async () => {
            throw new Error('not json');
          },
          text: async () => 'nginx gateway timeout',
        } as unknown as Response);

        // A page a proxy answered with says nothing about the call.
        const error = await client.getCompanies().catch((e: unknown) => e);
        expect(error).toMatchObject({
          statusCode: 500,
          message: 'Failed to fetch locations (HTTP 500).',
          failure: { http_status: 500, detail: null },
        });
      });

      it('should throw AltegioApiError when success is false', async () => {
        // Login first
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { user_token: 'test-token' },
          }),
        } as Response);
        await client.login('test@example.com', 'password123');

        // Mock 200 but success: false
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: false,
            meta: { message: 'Invalid filter parameter' },
          }),
        } as unknown as Response);

        await expect(client.getCompanies()).rejects.toThrow(AltegioApiError);
        // Re-mock
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: false,
            meta: { message: 'Invalid filter parameter' },
          }),
        } as unknown as Response);
        await expect(client.getCompanies()).rejects.toThrow(
          'Invalid filter parameter'
        );
      });
    });

    describe('void response methods', () => {
      it('should throw AuthenticationError on delete when not authenticated', async () => {
        const unauthClient = new AltegioClient(
          { partnerToken: 'test', userToken: undefined },
          testDir
        );
        await expect(unauthClient.deleteStaff(1, 1)).rejects.toThrow(
          AuthenticationError
        );
      });

      it('should throw AltegioApiError on delete 404', async () => {
        const authClient = new AltegioClient(
          {
            apiBase: 'https://api.alteg.io/api/v1',
            partnerToken: 'test',
            userToken: 'token',
          },
          testDir
        );

        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: false,
          status: 404,
          statusText: 'Not Found',
          json: async () => ({ meta: { message: 'Staff not found' } }),
        } as unknown as Response);

        await expect(authClient.deleteStaff(1, 999)).rejects.toThrow(
          AltegioApiError
        );
      });
    });
  });

  describe('getCurrentUser', () => {
    it('should throw AuthenticationError when not authenticated', async () => {
      await expect(client.getCurrentUser()).rejects.toThrow(
        'Not authenticated. Call auth_login first.'
      );
    });

    it('reads the signed-in profile with the user credential', async () => {
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { user_token: 'test-user-token' },
        }),
      } as Response);
      await client.login('test@example.com', 'password123');

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { id: 42, name: 'Owner', lang: 'hu', is_approved: true },
        }),
      } as Response);

      const user = await client.getCurrentUser();

      expect(user).toEqual({
        id: 42,
        name: 'Owner',
        lang: 'hu',
        is_approved: true,
      });
      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/user/data',
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          headers: expect.objectContaining({
            Authorization: 'Bearer test-partner-token, User test-user-token',
          }),
        })
      );
    });
  });

  describe('getCompanies', () => {
    it('should throw AuthenticationError when not authenticated', async () => {
      await expect(client.getCompanies()).rejects.toThrow(
        'Not authenticated. Call auth_login first.'
      );
    });

    it('should fetch companies successfully when authenticated', async () => {
      // First login
      const loginResponse = {
        success: true,
        data: { user_token: 'test-user-token' },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => loginResponse,
      } as Response);

      await client.login('test@example.com', 'password123');

      // Then fetch companies
      const mockCompanies = [
        {
          id: 1,
          title: 'Company 1',
          address: '123 Main St',
          phone: '555-0001',
        },
        {
          id: 2,
          title: 'Company 2',
          address: '456 Oak Ave',
          phone: '555-0002',
        },
      ];

      const companiesResponse = {
        success: true,
        data: mockCompanies,
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => companiesResponse,
      } as Response);

      const companies = await client.getCompanies();

      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations?my=1',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User test-user-token',
          },
        }
      );

      expect(companies).toEqual(mockCompanies);
    });

    it('should fetch only user companies when my=1', async () => {
      // Login first
      const loginResponse = {
        success: true,
        data: { user_token: 'test-user-token', id: 123 },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => loginResponse,
      } as Response);

      await client.login('test@example.com', 'password123');

      // Fetch companies with my=1
      const mockCompanies = [
        {
          id: 1,
          title: 'My Company 1',
          address: '123 Main St',
          phone: '555-0001',
        },
      ];

      const companiesResponse = {
        success: true,
        data: mockCompanies,
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => companiesResponse,
      } as Response);

      const companies = await client.getCompanies({ my: 1 });

      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations?my=1',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User test-user-token',
          },
        }
      );

      expect(companies).toEqual(mockCompanies);
    });

    it('should fetch companies with pagination parameters', async () => {
      // Login first
      const loginResponse = {
        success: true,
        data: { user_token: 'test-user-token', id: 123 },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => loginResponse,
      } as Response);

      await client.login('test@example.com', 'password123');

      // Fetch companies with pagination
      const mockCompanies = [
        {
          id: 1,
          title: 'Company 1',
          address: '123 Main St',
          phone: '555-0001',
        },
      ];

      const companiesResponse = {
        success: true,
        data: mockCompanies,
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => companiesResponse,
      } as Response);

      const companies = await client.getCompanies({ page: 1, count: 10 });

      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations?page=1&count=10&my=1',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User test-user-token',
          },
        }
      );

      expect(companies).toEqual(mockCompanies);
    });

    it('should throw AltegioApiError on API errors', async () => {
      // Login first
      const loginResponse = {
        success: true,
        data: { user_token: 'test-user-token' },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => loginResponse,
      } as Response);

      await client.login('test@example.com', 'password123');

      // Mock failed response
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: async () => ({
          meta: { message: 'Internal Server Error' },
        }),
      } as unknown as Response);

      await expect(client.getCompanies()).rejects.toThrow(AltegioApiError);
      // Re-mock
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: async () => ({
          meta: { message: 'Internal Server Error' },
        }),
      } as unknown as Response);
      await expect(client.getCompanies()).rejects.toThrow(/HTTP 500/);
    });
  });

  describe('getBookings', () => {
    it('should throw AuthenticationError when not authenticated', async () => {
      await expect(client.getBookings(1)).rejects.toThrow(
        'Not authenticated. Call auth_login first.'
      );
    });

    it('should fetch bookings successfully when authenticated', async () => {
      // First login
      const loginResponse = {
        success: true,
        data: { user_token: 'test-user-token' },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => loginResponse,
      } as Response);

      await client.login('test@example.com', 'password123');

      // Then fetch bookings
      const mockBookings = [
        {
          id: 1,
          datetime: '2025-10-25T10:00:00Z',
          client: { name: 'John Doe', phone: '555-1234' },
          services: [{ id: 1, title: 'Haircut', cost: 50 }],
          staff: { id: 1, name: 'Jane Smith' },
        },
      ];

      const bookingsResponse = {
        success: true,
        data: mockBookings,
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => bookingsResponse,
      } as Response);

      const bookings = await client.getBookings(1);

      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations/1/appointments',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User test-user-token',
          },
        }
      );

      expect(bookings).toEqual(mockBookings);
    });

    it('should throw AltegioApiError on API errors', async () => {
      // Login first
      const loginResponse = {
        success: true,
        data: { user_token: 'test-user-token' },
      };

      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: true,
        json: async () => loginResponse,
      } as Response);

      await client.login('test@example.com', 'password123');

      // Mock failed response
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({ meta: { message: 'Not found' } }),
      } as unknown as Response);

      await expect(client.getBookings(999)).rejects.toThrow(AltegioApiError);
    });
  });

  describe('Public API methods (no user auth)', () => {
    describe('getStaff', () => {
      it('should fetch staff list with user token', async () => {
        const mockStaff = [
          {
            id: 1,
            name: 'John Doe',
            specialization: 'Hair Stylist',
            rating: 4.8,
            avatar: 'https://example.com/avatar1.jpg',
            position: {
              id: 10,
              title: 'Senior Stylist',
            },
          },
          {
            id: 2,
            name: 'Jane Smith',
            specialization: 'Makeup Artist',
            rating: 4.9,
          },
        ];

        const staffResponse = {
          success: true,
          data: mockStaff,
        };

        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => staffResponse,
        } as Response);

        const authenticatedClient = new AltegioClient(
          {
            apiBase: 'https://api.alteg.io/api/v1',
            partnerToken: 'test-partner-token',
            userToken: 'test-user-token',
          },
          testDir
        );

        const staff = await authenticatedClient.getStaff(4564);

        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/locations/4564/team_members',
          {
            signal: expect.any(AbortSignal),
            headers: {
              Accept: 'application/vnd.api.v2+json',
              Authorization: 'Bearer test-partner-token, User test-user-token',
            },
          }
        );

        expect(staff).toEqual(mockStaff);
      });
    });

    describe('getStaff B2B', () => {
      it('should require user token', async () => {
        const client = new AltegioClient(
          {
            apiBase: 'https://api.altegio.com',
            partnerToken: 'partner123',
            userToken: undefined,
          },
          testDir
        );

        await expect(client.getStaff(4564)).rejects.toThrow(
          'Not authenticated. Call auth_login first.'
        );
      });

      it('should include user token in auth header', async () => {
        const mockStaff = [
          {
            id: 1,
            name: 'John Doe',
            specialization: 'Hair Stylist',
          },
        ];

        const staffResponse = {
          success: true,
          data: mockStaff,
        };

        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => staffResponse,
        } as Response);

        const authenticatedClient = new AltegioClient(
          {
            apiBase: 'https://api.alteg.io/api/v1',
            partnerToken: 'partner123',
            userToken: 'user456',
          },
          testDir
        );

        await authenticatedClient.getStaff(4564);

        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/locations/4564/team_members',
          {
            signal: expect.any(AbortSignal),
            headers: {
              Accept: 'application/vnd.api.v2+json',
              Authorization: 'Bearer partner123, User user456',
            },
          }
        );
      });
    });

    describe('getServices', () => {
      it('should fetch services list with user authentication', async () => {
        const mockServices = [
          {
            id: 100,
            title: 'Haircut',
            cost: 1500,
            duration: 60,
            category_id: 5,
          },
          {
            id: 101,
            title: 'Hair Coloring',
            cost: 3000,
            duration: 120,
            category_id: 5,
          },
        ];

        const servicesResponse = {
          success: true,
          data: mockServices,
        };

        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => servicesResponse,
        } as Response);

        const authenticatedClient = new AltegioClient(
          {
            apiBase: 'https://api.alteg.io/api/v1',
            partnerToken: 'test-partner-token',
            userToken: 'test-token-123',
          },
          testDir
        );

        const services = await authenticatedClient.getServices(4564);

        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/services/4564',
          {
            signal: expect.any(AbortSignal),
            headers: {
              Accept: 'application/vnd.api.v2+json',
              Authorization: 'Bearer test-partner-token, User test-token-123',
            },
          }
        );

        expect(services).toEqual(mockServices);
      });
    });

    describe('getServices B2B', () => {
      it('should require user token', async () => {
        const client = new AltegioClient(
          {
            apiBase: 'https://api.altegio.com',
            partnerToken: 'partner123',
            userToken: undefined,
          },
          testDir
        );

        await expect(client.getServices(4564)).rejects.toThrow(
          'Not authenticated. Call auth_login first.'
        );
      });

      it('should use company admin endpoint', async () => {
        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => ({ success: true, data: [] }),
        } as Response);

        const client = new AltegioClient({
          apiBase: 'https://api.alteg.io/api/v1',
          partnerToken: 'partner123',
          userToken: 'user456',
        });

        await client.getServices(4564);

        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/services/4564',
          expect.any(Object)
        );
      });
    });

    describe('getServiceCategories', () => {
      it('should fetch service categories with only partner token', async () => {
        const mockCategories = [
          {
            id: 5,
            title: 'Hair Services',
            services: [{ id: 100, title: 'Haircut', cost: 1500 }],
          },
          {
            id: 6,
            title: 'Nail Services',
          },
        ];

        const categoriesResponse = {
          success: true,
          data: mockCategories,
        };

        (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
          ok: true,
          json: async () => categoriesResponse,
        } as Response);

        const categories = await client.getServiceCategories(4564);

        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/service_categories/4564/0',
          {
            signal: expect.any(AbortSignal),
            headers: {
              Accept: 'application/vnd.api.v2+json',
              Authorization: 'Bearer test-partner-token',
            },
          }
        );

        expect(categories).toEqual(mockCategories);
      });
    });
  });

  describe('request-scoped delegated identity', () => {
    const idA: RequestIdentity = { kind: 'user', email: 'a@example.com' };
    const idB: RequestIdentity = { kind: 'user', email: 'b@example.com' };

    const mockOnce = (body: unknown, ok = true): void => {
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok,
        json: async () => body,
      } as Response);
    };
    const mockLogin = (token: string): void =>
      mockOnce({ success: true, data: { user_token: token, id: 1 } });
    const mockEmptyCompanies = (): void =>
      mockOnce({ success: true, data: [] });

    it('never lets identity B act with identity A token, even right after A login', async () => {
      mockLogin('token-A');
      const login = await runWithIdentity(idA, () =>
        client.login('a@example.com', 'password123')
      );
      expect(login.success).toBe(true);

      // Identity B has never logged in — it must not inherit A's token.
      await expect(
        runWithIdentity(idB, () => client.getCompanies())
      ).rejects.toThrow(AuthenticationError);
      expect(runWithIdentity(idB, () => client.isAuthenticated())).toBe(false);

      // Identity A is still authorized and its request carries A's token.
      mockEmptyCompanies();
      await runWithIdentity(idA, () => client.getCompanies());
      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations?my=1',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User token-A',
          },
        }
      );
    });

    it('logout clears only the caller identity token', async () => {
      mockLogin('token-A');
      await runWithIdentity(idA, () => client.login('a@example.com', 'pw'));
      mockLogin('token-B');
      await runWithIdentity(idB, () => client.login('b@example.com', 'pw'));

      await runWithIdentity(idA, () => client.logout());

      expect(runWithIdentity(idA, () => client.isAuthenticated())).toBe(false);
      expect(runWithIdentity(idB, () => client.isAuthenticated())).toBe(true);
    });

    it('does not leak the token value in login/logout tool responses', async () => {
      const secret = 'super-secret-user-token';
      const handlers = new ToolHandlers(client);

      mockLogin(secret);
      const loginRes = await runWithIdentity(idA, () =>
        handlers.login({ email: 'a@example.com', password: 'pw' })
      );
      expect(JSON.stringify(loginRes)).toContain('Successfully logged in');
      expect(JSON.stringify(loginRes)).not.toContain(secret);

      const logoutRes = await runWithIdentity(idA, () => handlers.logout());
      expect(JSON.stringify(logoutRes)).not.toContain(secret);
    });

    it('stdio (no request context) still loads the legacy credentials.json', async () => {
      // Simulate a token persisted by a previous stdio session.
      const legacyStore = new CredentialManager(testDir);
      await legacyStore.save({
        user_token: 'legacy-token',
        user_id: 7,
        updated_at: new Date().toISOString(),
      });

      const stdioClient = new AltegioClient(
        {
          apiBase: 'https://api.alteg.io/api/v1',
          partnerToken: 'test-partner-token',
        },
        testDir
      );

      expect(stdioClient.isAuthenticated()).toBe(true);

      mockEmptyCompanies();
      await stdioClient.getCompanies();
      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations?my=1',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User legacy-token',
          },
        }
      );
    });

    it('REQUIRE_DELEGATED_IDENTITY + anonymous request: no token, login refused', async () => {
      const secured = new AltegioClient(
        {
          apiBase: 'https://api.alteg.io/api/v1',
          partnerToken: 'test-partner-token',
        },
        testDir,
        { requireDelegatedIdentity: true }
      );

      // Anonymous HTTP request (null identity) is unauthenticated.
      expect(runWithIdentity(null, () => secured.isAuthenticated())).toBe(
        false
      );
      await expect(
        runWithIdentity(null, () => secured.getCompanies())
      ).rejects.toThrow(AuthenticationError);

      // ...and login is refused without ever calling the upstream /auth endpoint.
      const res = await runWithIdentity(null, () =>
        secured.login('a@example.com', 'pw')
      );
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/proxy-verified identity/);
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe('direct request user token (X-Altegio-User-Token)', () => {
    const idA: RequestIdentity = { kind: 'user', email: 'a@example.com' };

    const mockOnce = (body: unknown, ok = true): void => {
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok,
        json: async () => body,
      } as Response);
    };

    it('uses the direct token as the User part of the Authorization header', async () => {
      mockOnce({ success: true, data: [] });
      await runWithContext({ identity: null, userToken: 'client-token' }, () =>
        client.getCompanies()
      );
      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations?my=1',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User client-token',
          },
        }
      );
    });

    it('authenticates a client with no login and no stored identity token', () => {
      expect(
        runWithContext({ identity: null, userToken: 'client-token' }, () =>
          client.isAuthenticated()
        )
      ).toBe(true);
    });

    it('takes precedence over a logged-in identity token', async () => {
      mockOnce({
        success: true,
        data: { user_token: 'identity-token', id: 1 },
      });
      await runWithIdentity(idA, () => client.login('a@example.com', 'pw'));

      // Same identity, but this request names a different client via the header.
      mockOnce({ success: true, data: [] });
      await runWithContext({ identity: idA, userToken: 'header-token' }, () =>
        client.getCompanies()
      );
      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations?my=1',
        {
          signal: expect.any(AbortSignal),
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User header-token',
          },
        }
      );
    });

    it('is honored even when delegated identity is required', () => {
      const secured = new AltegioClient(mockConfig, testDir, {
        requireDelegatedIdentity: true,
      });
      expect(
        runWithContext({ identity: null, userToken: 'client-token' }, () =>
          secured.isAuthenticated()
        )
      ).toBe(true);
    });
  });

  // A deployment can name machine callers that act with the server's own user
  // token (`ALTEGIO_USER_TOKEN_CALLERS`). That token may open every location its
  // user can open, so each rule here is about what never reaches Altegio.
  describe('machine callers acting with the server token', () => {
    const agent: RequestIdentity = { kind: 'machine', machineName: 'agent' };
    const named = { identity: agent, companyIds: new Set([4564]) };
    const fetchMock = () => fetch as jest.MockedFunction<typeof fetch>;
    let server: AltegioClient;

    beforeEach(() => {
      server = new AltegioClient(
        { ...mockConfig, userToken: 'server-user-token' },
        testDir,
        { requireDelegatedIdentity: true, userTokenCallers: ['agent'] }
      );
      fetchMock().mockImplementation(
        async () =>
          new Response(JSON.stringify({ success: true, data: [] }), {
            headers: { 'content-type': 'application/json' },
          })
      );
    });

    afterEach(() => {
      fetchMock().mockReset();
    });

    it('reads a location the request names with the server token', async () => {
      await runWithContext(named, () => server.getStaff(4564));
      expect(fetch).toHaveBeenLastCalledWith(
        'https://api.alteg.io/api/v1/locations/4564/team_members',
        expect.objectContaining({
          headers: {
            Accept: 'application/vnd.api.v2+json',
            Authorization: 'Bearer test-partner-token, User server-user-token',
          },
        })
      );
    });

    it.each<[string, RequestIdentity | null]>([
      ['another machine', { kind: 'machine', machineName: 'other' }],
      ['a machine named like it', { kind: 'machine', machineName: 'agent-2' }],
      ['a machine without a name', { kind: 'machine' }],
      [
        'a person who signed in under the name of the machine',
        { kind: 'user', email: 'agent', sub: 'agent', clientId: 'agent' },
      ],
      [
        'a person whose request also names the machine',
        { kind: 'user', email: 'a@b.c', machineName: 'agent' },
      ],
      ['an anonymous request', null],
    ])('gives the server token to nobody else: %s', async (_who, identity) => {
      await expect(
        runWithContext({ ...named, identity }, () => server.getStaff(4564))
      ).rejects.toThrow(AuthenticationError);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('gives it to nobody outside a request', async () => {
      await expect(server.getStaff(4564)).rejects.toThrow(AuthenticationError);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('gives it to nobody when the deployment names no caller', async () => {
      const unnamed = new AltegioClient(
        { ...mockConfig, userToken: 'server-user-token' },
        testDir,
        { requireDelegatedIdentity: true }
      );
      await expect(
        runWithContext(named, () => unnamed.getStaff(4564))
      ).rejects.toThrow(AuthenticationError);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('lets a token sent with the request win, with its own rights', async () => {
      await runWithContext({ identity: agent, userToken: 'own-token' }, () =>
        server.apiRequest('/locations/4564/services', { method: 'POST' })
      );
      expect(fetchMock().mock.calls[0]?.[1]?.headers).toMatchObject({
        Authorization: 'Bearer test-partner-token, User own-token',
      });
    });

    it('signs with the partner token of the server, not of the request', async () => {
      const partnerToken = 'caller-partner-token';
      await runWithContext({ ...named, partnerToken }, () =>
        server.getStaff(4564)
      );
      expect(fetchMock().mock.calls[0]?.[1]?.headers).toMatchObject({
        Authorization: 'Bearer test-partner-token, User server-user-token',
      });
    });

    it('counts all requests with the server token in one window', async () => {
      await runWithContext(named, () => server.getStaff(4564));
      // Another session of the caller has a client and a window of its own.
      const rateGate = { admit: jest.fn(async () => {}) };
      const session = new AltegioClient(
        { ...mockConfig, userToken: 'server-user-token' },
        testDir,
        {
          rateGate,
          requireDelegatedIdentity: true,
          userTokenCallers: ['agent'],
        }
      );
      await runWithContext(named, () => session.getStaff(4564));
      expect(rateGate.admit).not.toHaveBeenCalled();
      await runWithContext({ ...named, userToken: 'own-token' }, () =>
        session.getStaff(4564)
      );
      expect(rateGate.admit).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it.each<[string, ReadonlySet<number> | undefined]>([
      ['none', undefined],
      ['no valid one', new Set<number>()],
    ])(
      'sends nothing for a request that names its locations: %s',
      async (_case, companyIds) => {
        await expect(
          runWithContext({ identity: agent, companyIds }, () =>
            server.getCurrentUser()
          )
        ).rejects.toThrow(/X-Altegio-Company-Id/);
        expect(fetch).not.toHaveBeenCalled();
      }
    );

    it('sends nothing for a location the request did not name', async () => {
      await expect(
        runWithContext(named, () => server.getStaff(999))
      ).rejects.toThrow(/not in scope/);
      expect(fetch).not.toHaveBeenCalled();
    });

    // Altegio would answer each of these with the rights of the server's user.
    it.each<[string, string, number | null | undefined]>([
      ['the profile of the user', '/user/data', null],
      ['a list of locations', '/locations', undefined],
      ['a list of chains', '/chains', undefined],
      ['an address without the location', '/documents/77', 4564],
      ['a document with the number of the location', '/documents/4564', 4564],
      ['a way out of the location', '/locations/4564/a/../../999', 4564],
      [
        'an encoded way out of the location',
        '/timetable/dates/4564/..%2F..%2F999',
        undefined,
      ],
      [
        'an encoded backslash',
        '/timetable/dates/4564/..%5C..%5C999',
        undefined,
      ],
      [
        'a second location by its public name',
        '/locations/4564/services?location_id=999',
        undefined,
      ],
      [
        'a second location',
        '/locations/4564/booking_forms?company_id=999',
        undefined,
      ],
      [
        'a second location in a filter',
        '/locations/4564/services?filter%5Bsalon_ids%5D%5B%5D=999',
        undefined,
      ],
      [
        'a second location in another spelling',
        '/locations/4564/services?Location.ID=999',
        undefined,
      ],
      [
        'a list of locations in the query',
        '/locations/4564/services?companies%5B%5D=999',
        undefined,
      ],
      [
        'a second location inside a value',
        '/locations/4564/services?filter=%7B%22company_id%22%3A999%7D',
        undefined,
      ],
      [
        'a chain next to the location',
        '/locations/4564/services?chain_id=4564',
        undefined,
      ],
      [
        'a chain under the name of the older API',
        '/locations/4564/services?group_id=777',
        undefined,
      ],
      [
        'the same chain in another spelling',
        '/locations/4564/services?group.id=777',
        undefined,
      ],
    ])(
      'sends nothing that is not one named location: %s',
      async (_case, path, scopedCompany) => {
        await expect(
          runWithContext(named, () =>
            server.apiRequest(path, {}, scopedCompany)
          )
        ).rejects.toThrow(AltegioApiError);
        expect(fetch).not.toHaveBeenCalled();
      }
    );

    it('sends a query that only looks like one', async () => {
      await runWithContext(named, () =>
        server.apiRequest(
          '/locations/4564/services?include=company_links&show_groups=1&term=group+identity'
        )
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    describe('held to a list of operations', () => {
      const held = (entry: string) =>
        new AltegioClient(
          { ...mockConfig, userToken: 'server-user-token' },
          testDir,
          { requireDelegatedIdentity: true, userTokenCallers: [entry] }
        );
      const read = (client: AltegioClient, operation?: string) =>
        runWithContext(named, () =>
          operation === undefined
            ? client.getStaff(4564)
            : runAsOperation(operation, () => client.getStaff(4564))
        );

      it.each(['list_team_members', 'get_location'])(
        'sends an operation on the list: %s',
        async (operation) => {
          await read(held('agent:get_location+ list_team_members'), operation);
          expect(fetch).toHaveBeenCalledTimes(1);
        }
      );

      it.each<[string, string, string | undefined]>([
        ['another operation', 'agent:get_location', 'list_team_members'],
        ['a longer name', 'agent:get_location', 'get_location_list'],
        ['a tool that runs no operation', 'agent:get_location', undefined],
        ['anything when the list is empty', 'agent:', 'get_location'],
      ])('does not send %s', async (_case, entry, operation) => {
        await expect(read(held(entry), operation)).rejects.toThrow(
          /only the api_call_operation reads its operator listed/
        );
        expect(fetch).not.toHaveBeenCalled();
      });

      it('holds only the caller that has the list', async () => {
        const client = new AltegioClient(
          { ...mockConfig, userToken: 'server-user-token' },
          testDir,
          {
            requireDelegatedIdentity: true,
            userTokenCallers: ['other:get_location', 'agent'],
          }
        );
        await read(client);
        expect(fetch).toHaveBeenCalledTimes(1);
      });

      it('does not hold a request with a token of its own', async () => {
        await runWithContext({ ...named, userToken: 'own-token' }, () =>
          held('agent:get_location').getStaff(4564)
        );
        expect(fetch).toHaveBeenCalledTimes(1);
      });
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'post'])(
      'only reads: %s is not sent',
      async (method) => {
        await expect(
          runWithContext(named, () =>
            server.apiRequest('/locations/4564/services', { method })
          )
        ).rejects.toThrow(/only reads/);
        expect(fetch).not.toHaveBeenCalled();
      }
    );

    it.each(['server-user-token', `ag_at_${'a'.repeat(48)}`])(
      'opens no Altegio web page with the server token %s',
      async (userToken) => {
        const client = new AltegioClient(
          { ...mockConfig, userToken },
          testDir,
          { requireDelegatedIdentity: true, userTokenCallers: ['agent'] }
        );
        // Without a declared location nothing else would stop the report.
        await expect(
          runWithContext({ identity: agent }, () =>
            client.requestLegacyWebReport({ locationId: 4564, path: '/report' })
          )
        ).rejects.toThrow(/web pages/);
        await expect(
          runWithContext(named, () => client.getCurrentUserLanguageFromWeb())
        ).rejects.toThrow(/web pages/);
        expect(fetch).not.toHaveBeenCalled();
      }
    );
  });

  // Two-fork, per-request authentication:
  //  - UC1 (human via a generic agent): no X-Altegio-* headers → the server's
  //    own partner token signs upstream calls.
  //  - UC2 (application agent): X-Altegio-Partner-Token present → the caller's
  //    per-request partner token signs upstream calls, alongside its user token.
  // Plus the declared company-ID set (X-Altegio-Company-Id) confines every op.
  describe('two-fork auth + company scope', () => {
    const mockOnce = (body: unknown, ok = true): void => {
      (fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce({
        ok,
        json: async () => body,
      } as Response);
    };

    describe('UC2 — per-request partner token', () => {
      it('signs upstream with the per-request partner + user token', async () => {
        mockOnce({ success: true, data: [] });
        await runWithContext(
          {
            identity: null,
            partnerToken: 'request-partner',
            userToken: 'request-user',
          },
          () => client.getCompanies()
        );
        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/locations?my=1',
          {
            signal: expect.any(AbortSignal),
            headers: {
              Accept: 'application/vnd.api.v2+json',
              // The caller's partner token, NOT the server's test-partner-token.
              Authorization: 'Bearer request-partner, User request-user',
            },
          }
        );
      });

      it('per-request partner overrides the server partner for a scoped op', async () => {
        mockOnce({ success: true, data: [] });
        await runWithContext(
          {
            identity: null,
            partnerToken: 'request-partner',
            userToken: 'request-user',
            companyIds: new Set([4564]),
          },
          () => client.getStaff(4564)
        );
        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/locations/4564/team_members',
          {
            signal: expect.any(AbortSignal),
            headers: {
              Accept: 'application/vnd.api.v2+json',
              Authorization: 'Bearer request-partner, User request-user',
            },
          }
        );
      });
    });

    describe('UC1 — server partner token', () => {
      it('signs upstream with the server partner when no partner header', async () => {
        mockOnce({ success: true, data: [] });
        await runWithContext(
          { identity: null, userToken: 'client-token' },
          () => client.getCompanies()
        );
        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/locations?my=1',
          {
            signal: expect.any(AbortSignal),
            headers: {
              Accept: 'application/vnd.api.v2+json',
              // The server's own partner token (from mockConfig).
              Authorization: 'Bearer test-partner-token, User client-token',
            },
          }
        );
      });
    });

    describe('declared company-ID set confinement', () => {
      it('getCompanies returns only IDs in the declared set (multi)', async () => {
        mockOnce({
          success: true,
          data: { id: 4564, title: 'Demo Location' },
        });
        mockOnce({
          success: true,
          data: { id: 720441, title: 'Altegio CIS' },
        });
        const companies = await runWithContext(
          {
            identity: null,
            userToken: 'shared-token',
            companyIds: new Set([4564, 720441]),
          },
          () => client.getCompanies({ my: 1 })
        );
        // Only exact declared IDs are resolved; `/locations` is not used for
        // scoped my=1 calls because it can return an empty list for UC2.
        expect(companies).toEqual([
          { id: 4564, title: 'Demo Location' },
          { id: 720441, title: 'Altegio CIS' },
        ]);
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(
          (fetch as jest.MockedFunction<typeof fetch>).mock.calls.some(
            ([url]) => /\/api\/v1\/locations(\?|$)/.test(String(url))
          )
        ).toBe(false);
      });

      it('getCompanies returns all locations when no set is declared', async () => {
        const all = [{ id: 4564 }, { id: 720441 }, { id: 999 }];
        mockOnce({ success: true, data: all });
        const companies = await runWithContext(
          { identity: null, userToken: 'shared-token' },
          () => client.getCompanies({ my: 1 })
        );
        expect(companies).toEqual(all);
      });

      it('allows a tool call targeting a company inside the set', async () => {
        mockOnce({ success: true, data: [] });
        const staff = await runWithContext(
          {
            identity: null,
            userToken: 'shared-token',
            companyIds: new Set([4564, 720441]),
          },
          () => client.getStaff(720441)
        );
        expect(staff).toEqual([]);
        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/locations/720441/team_members',
          expect.anything()
        );
      });

      it('refuses a tool call targeting a company outside the set (rejects only that ID)', async () => {
        await expect(
          runWithContext(
            {
              identity: null,
              userToken: 'shared-token',
              companyIds: new Set([4564, 720441]),
            },
            () => client.getBookings(999)
          )
        ).rejects.toThrow(/not in scope/);
        // The out-of-scope request never reaches the upstream API.
        expect(fetch).not.toHaveBeenCalled();
      });

      it('confines the universal executor path the same way', async () => {
        // /locations/{id}/appointments built for an out-of-scope company is rejected before fetch.
        await expect(
          runWithContext(
            {
              identity: null,
              userToken: 'shared-token',
              companyIds: new Set([4564]),
            },
            () =>
              client.request('GET', '/locations/720441/appointments', {
                page: 2,
              })
          )
        ).rejects.toThrow(/company 720441 is not in scope/);
        expect(fetch).not.toHaveBeenCalled();
      });

      // `fetch` resolves dots, and a server on the way may decode a slash.
      it.each([
        '/timetable/dates/4564/..',
        '/timetable/dates/4564/../../locations/999',
        '/timetable/dates/4564/./x',
        '/timetable/dates/4564/%2E%2e/x',
        '/timetable/dates/4564/..%2F..%2f999',
        '/timetable/dates/4564/..%5C999',
        '/timetable/dates/4564/..\\999',
        '/../v2/locations/4564/../999/events',
        '/../v3/locations/999',
      ])('sends no path that could lead elsewhere: %s', async (path) => {
        await expect(client.apiRequest(path)).rejects.toMatchObject({
          statusCode: 400,
        });
        expect(fetch).not.toHaveBeenCalled();
      });

      it.each([
        '/locations/4564/services?company_id=999',
        '/locations/4564/services?location_ids=4564,999',
        '/locations/4564/services?salon_id=4564&salon_id=999',
        '/locations/4564/services?filter%5Bcompany_ids%5D%5B%5D=999',
        '/locations/4564/services?salon_id=all',
        '/locations/4564/services?location_id=0x11d4',
        '/locations/4564/services?companyId=999',
        '/locations/4564/services?LOCATION_ID=999',
        '/locations/4564/services?location.id=999',
        '/locations/4564/services?salon%20id=999',
        '/locations/4564/services?companies%5B%5D=999',
        '/locations/4564/services?locations%5B%5D=999',
        '/locations/4564/services?salons=999',
        '/locations/4564/services?chain_id=4564',
        '/locations/4564/services?business_group_id=7',
        '/locations/4564/services?Chain_Ids=7',
        '/locations/4564/services?group.id=7',
        '/locations/4564/services?chain=7',
        '/locations/4564/services?chains=7',
      ])(
        'sends nothing whose query leaves the declared set: %s',
        async (path) => {
          await expect(
            runWithContext(
              {
                identity: null,
                userToken: 'shared-token',
                companyIds: new Set([4564, 720441]),
              },
              () => client.apiRequest(path, {}, 4564)
            )
          ).rejects.toMatchObject({ statusCode: 403 });
          expect(fetch).not.toHaveBeenCalled();
        }
      );

      // Every name Altegio takes for a location or a chain, in one request
      // parameter each. It copies one name of a row to the others.
      it.each([
        ...['location_id', 'company_id', 'salon_id'],
        ...['locationId', 'companyId', 'salonId'],
        ...['location_ids', 'salon_ids', 'salons_ids', 'company_ids'],
        ...['attached_location_id', 'attached_salon_id', 'attached_company_id'],
        ...['attached_location_ids', 'attached_salon_ids'],
        ...['chain_id', 'salon_group_id', 'company_group_id'],
        ...['chainId', 'salonGroupId', 'companyGroupId'],
        ...['chain_ids', 'salon_group_ids', 'salon_groups_ids'],
      ])('knows the name %s', async (name) => {
        const confined = {
          identity: null,
          userToken: 'shared-token',
          companyIds: new Set([4564]),
        };
        for (const spelling of [name, `${name}[]`, `filter[${name}][0]`]) {
          await expect(
            runWithContext(confined, () =>
              client.apiRequest(`/locations/4564/services?${spelling}=999`)
            )
          ).rejects.toMatchObject({ statusCode: 403 });
        }
        expect(fetch).not.toHaveBeenCalled();
      });

      it('sends a query that stays inside the declared set, or has none', async () => {
        mockOnce({ success: true, data: [] });
        mockOnce({ success: true, data: [] });
        const path =
          '/locations/4564?company_ids=4564,720441&show_groups=1&include[]=company&title=A%2FB..';
        await runWithContext(
          {
            identity: null,
            userToken: 'shared-token',
            companyIds: new Set([4564, 720441]),
          },
          () => client.apiRequest(path)
        );
        await runWithContext(
          { identity: null, userToken: 'shared-token' },
          () =>
            client.apiRequest(
              '/locations/4564/services?company_id=999&chain_id=7'
            )
        );
        expect(fetch).toHaveBeenCalledTimes(2);
      });

      it('applies no confinement without a declared set (stdio / UC1)', async () => {
        mockOnce({ success: true, data: [] });
        const staff = await runWithContext(
          { identity: null, userToken: 'shared-token' },
          () => client.getStaff(999)
        );
        expect(staff).toEqual([]);
        expect(fetch).toHaveBeenLastCalledWith(
          'https://api.alteg.io/api/v1/locations/999/team_members',
          expect.anything()
        );
      });
    });
  });
});
