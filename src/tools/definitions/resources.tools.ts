import { z } from 'zod';
import { listResources } from '../../api/v3/resources.js';
import { defineTool } from '../factory.js';
import { resourcesOutput } from '../output-schemas.js';
import { cursorInput, cursorPagination, pageHeading } from '../pagination.js';
import { withUntrustedBlock, type UntrustedField } from '../tool-result.js';

export const getResourcesTool = defineTool({
  name: 'resources_list',
  category: 'Resources',
  description:
    'Get the resources of a location (e.g. cabinets, chairs, equipment) with their instances, the single units an appointment takes. Read-only: the API does not expose resource creation. Paged: follow pagination.next_cursor.',
  annotations: {
    title: 'Get Resources',
    readOnlyHint: true,
    openWorldHint: true,
  },
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    ...cursorInput,
  }),
  outputSchema: resourcesOutput,
  handler: async ({ input, client }) => {
    const page = await listResources(client, input.location_id, input);
    const items = page.data.map(({ id, title, instances }) => ({
      id,
      title,
      instances: instances.map((unit) => ({ id: unit.id, title: unit.title })),
    }));
    const structuredContent = {
      items,
      pagination: cursorPagination(input.page_size, page),
    };
    if (items.length === 0) {
      return {
        text: 'No resources found for this location.',
        structuredContent,
      };
    }

    // A resource title (a cabinet, a chair, a machine) is named by the staff.
    const lines = [
      pageHeading('resource(s)', page),
      ...items.map(
        (r) =>
          `- Resource ${r.id}${r.instances.length > 0 ? ` · instances: ${r.instances.map((unit) => unit.id).join(', ')}` : ''}`
      ),
    ];
    const untrusted: UntrustedField[] = items.flatMap((r) => [
      { label: `resource ${r.id} title`, value: r.title },
      ...r.instances.map((unit) => ({
        label: `instance ${unit.id} title`,
        value: unit.title,
      })),
    ]);

    return {
      text: withUntrustedBlock(lines.join('\n'), untrusted, { maxChars: 200 }),
      structuredContent,
    };
  },
});
