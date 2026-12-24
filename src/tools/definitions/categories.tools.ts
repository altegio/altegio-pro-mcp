import { z } from 'zod';
import {
  allServiceCategories,
  createServiceCategory,
  deleteServiceCategory,
  listServiceCategories,
  updateServiceCategory,
  type V3ServiceCategory,
} from '../../api/v3/service-categories.js';
import { defineTool } from '../factory.js';
import { categoriesOutput } from '../output-schemas.js';
import {
  cursorInput,
  cursorPagination,
  emptyPageText,
  pageHeading,
} from '../pagination.js';
import {
  sanitizeUntrusted,
  withUntrustedBlock,
  type UntrustedField,
} from '../tool-result.js';
import type { AltegioClient } from '../../providers/altegio-client.js';
import {
  ConfirmationRefusal,
  stateVersion,
  type ConfirmedCall,
} from '../confirmation.js';

/** A category as every tool of this pack returns it. */
const projectCategory = ({
  id,
  name,
  weight,
  chain_id,
}: V3ServiceCategory) => ({
  id,
  name,
  weight,
  chain_id,
});

const RETIRED = {
  title: 'Pass name instead.',
  sort_weight: 'Pass weight instead.',
};

export const getServiceCategoriesTool = defineTool({
  name: 'service_categories_list',
  category: 'Service categories',
  description:
    'Service categories of a location (how services are grouped): name, weight (display order, higher first), chain_id of a category the chain manages. Paged by id: follow pagination.next_cursor.',
  annotations: {
    title: 'Get Service Categories',
    readOnlyHint: true,
    openWorldHint: true,
  },
  input: z.object({
    location_id: z.number().int().positive().describe('From locations_list.'),
    ...cursorInput,
  }),
  retired: { category_id: 'It never filtered by parent. Omit it.' },
  outputSchema: categoriesOutput,
  handler: async ({ input, client }) => {
    const page = await listServiceCategories(client, input.location_id, input);
    const items = page.data.map(projectCategory);
    const structuredContent = {
      items,
      pagination: cursorPagination(input.page_size, page),
    };
    if (items.length === 0) {
      return {
        text: emptyPageText(
          'No service categories found for this location.',
          page,
          input.cursor
        ),
        structuredContent,
      };
    }

    // A category name is given by the staff of the location, so it stays out
    // of our rows and is keyed back to them by id.
    const lines = [
      pageHeading('service category(ies)', page, input.cursor),
      ...items.map(
        (c) =>
          `- Category ${c.id} · weight ${c.weight}${c.chain_id === null ? '' : ` · managed by chain ${c.chain_id}`}`
      ),
    ];
    const untrusted: UntrustedField[] = items.map((c) => ({
      label: `category ${c.id} name`,
      value: c.name,
    }));

    return {
      text: withUntrustedBlock(lines.join('\n'), untrusted, { maxChars: 200 }),
      structuredContent,
    };
  },
});

/** The highest weight Altegio stores. */
const MAX_WEIGHT = 2_147_483_647;

export const deleteServiceCategoryTool = defineTool({
  name: 'service_categories_delete',
  category: 'Service categories',
  description:
    'Delete an empty service category. Altegio refuses one that still holds services (move or delete them first) or that the chain manages.',
  annotations: {
    title: 'Delete Service Category',
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  verifyWith: 'service_categories_list',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    category_id: z
      .number()
      .int()
      .positive()
      .describe('Exact service category ID to delete'),
  }),
  confirm: {
    action: 'Delete service category',
    target: (input) =>
      `service category ${input.category_id} at location ${input.location_id}`,
    resolve: async (input, client) => {
      const category = (
        await allServiceCategories(client, input.location_id)
      ).find((candidate) => candidate.id === input.category_id);
      if (!category) return undefined;
      // The id first: a long name is cut, and must not take the id with it.
      return `service category ${input.category_id} at location ${input.location_id}: "${category.name}"`;
    },
    consequence:
      'The empty category is removed. Altegio refuses to delete a category that still holds services or is managed by the chain: move or delete its services first.',
  },
  handler: async ({ input, client }) => {
    await deleteServiceCategory(client, input.location_id, input.category_id);
    return {
      text: `Deleted service category ${input.category_id} from location ${input.location_id}`,
    };
  },
});

/** A change the call cannot make; nothing was sent. */
class CategoryChangeError extends Error {}

/**
 * The refusal of `error` for the confirmation, so nobody is asked to approve
 * a call that cannot succeed: the check failed, or the list could not be read.
 * The handler needs the same list, and a change approved without it would miss
 * both what it replaces and the guard against a change made meanwhile.
 */
function refusalOf(error: unknown): ConfirmationRefusal {
  if (error instanceof CategoryChangeError) {
    return new ConfirmationRefusal(
      error.message.replace(/^Nothing was (changed|created): /, '')
    );
  }
  const { message } = error as Error;
  return new ConfirmationRefusal(message, { cause: error });
}

// ========== creating a service category ==========

interface CategoryCreateInput {
  location_id: number;
  name: string;
  weight?: number;
}

/**
 * A category with the same name refuses the create, so a repeated confirmed
 * call creates nothing twice.
 */
async function refuseTwin(
  client: AltegioClient,
  input: CategoryCreateInput
): Promise<void> {
  const name = input.name.trim().toLocaleLowerCase();
  const twin = (await allServiceCategories(client, input.location_id)).find(
    (c) => c.name.trim().toLocaleLowerCase() === name
  );
  if (twin) {
    throw new CategoryChangeError(
      `Nothing was created: service category ${twin.id} already has this name. Use it, or give the new category another name.`
    );
  }
}

export const createServiceCategoryTool = defineTool({
  name: 'service_categories_create',
  category: 'Service categories',
  description:
    'Create a service category; file services under it with services_create or services_update. Refused when the location already has one with this name. Asks for confirmation first.',
  annotations: {
    title: 'Create Service Category',
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  verifyWith: 'service_categories_list',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe('Category name, without links or emoji.'),
    weight: z
      .number()
      .int()
      .min(0)
      .max(MAX_WEIGHT)
      .optional()
      .describe('Display order, higher first. Default: above all others.'),
  }),
  retired: RETIRED,
  confirm: {
    action: 'Create service category',
    target: (input) =>
      `a service category at location ${input.location_id}: "${sanitizeUntrusted(input.name, { maxChars: 120 }) ?? ''}"`,
    consequence:
      'A new, empty service category is added to the location’s service list. Delete it with service_categories_delete while it holds no services.',
    detail: async (input, client) => {
      try {
        await refuseTwin(client, input);
      } catch (error) {
        throw refusalOf(error);
      }
      return input.weight === undefined
        ? 'Weight: not given, so Altegio puts the category above all others.'
        : `Weight: ${input.weight} (higher is shown first).`;
    },
  },
  handler: async ({ input, client }) => {
    await refuseTwin(client, input);
    const created = projectCategory(
      await createServiceCategory(client, input.location_id, {
        name: input.name,
        ...(input.weight !== undefined ? { weight: input.weight } : {}),
      })
    );
    return {
      text: withUntrustedBlock(
        `Created service category ${created.id} at location ${input.location_id}, weight ${created.weight}. File services under it with category_id ${created.id} (services_create, services_update).`,
        [{ label: `category ${created.id} name`, value: created.name }],
        { maxChars: 200 }
      ),
      structuredContent: { location_id: input.location_id, category: created },
    };
  },
});

// ========== changing a service category ==========

interface CategoryUpdateInput {
  location_id: number;
  category_id: number;
  name?: string;
  weight?: number;
}

interface CategoryPlan {
  version: string;
  before: { id: number; name: string; weight: number };
  /** What to send: only the fields that get another value. */
  patch: { name?: string; weight?: number };
}

/** v3 reads no single category, so the current state comes from the list. */
async function planCategoryUpdate(
  client: AltegioClient,
  input: CategoryUpdateInput
): Promise<CategoryPlan> {
  if (input.name === undefined && input.weight === undefined) {
    throw new CategoryChangeError(
      'Nothing was changed: pass a name, a weight or both.'
    );
  }
  const read = (await allServiceCategories(client, input.location_id)).find(
    (c) => c.id === input.category_id
  );
  if (!read) {
    throw new CategoryChangeError(
      `Nothing was changed: location ${input.location_id} has no service category ${input.category_id}. Find it with service_categories_list.`
    );
  }
  const { id, name, weight } = read;
  const patch = {
    ...(input.name !== undefined && input.name !== name
      ? { name: input.name }
      : {}),
    ...(input.weight !== undefined && input.weight !== weight
      ? { weight: input.weight }
      : {}),
  };
  if (Object.keys(patch).length === 0) {
    throw new CategoryChangeError(
      `Nothing was changed: service category ${id} already has that name and weight.`
    );
  }
  if (patch.name !== undefined && read.chain_id !== null) {
    throw new CategoryChangeError(
      `Nothing was changed: the chain manages service category ${id}. Rename it in the chain settings; only its weight can be changed here.`
    );
  }
  const before = { id, name, weight };
  return { version: stateVersion(before), before, patch };
}

function categoryChangeText(plan: CategoryPlan, lead: string): string {
  const { before, patch } = plan;
  const lines = [
    lead,
    ...(patch.name !== undefined ? ['- name: changed'] : []),
    ...(patch.weight !== undefined
      ? [`- weight: ${before.weight} → ${patch.weight}`]
      : []),
  ];
  return withUntrustedBlock(
    lines.join('\n'),
    [
      { label: `category ${before.id} name before`, value: before.name },
      {
        label: `category ${before.id} name after`,
        value: patch.name ?? before.name,
      },
    ],
    { maxChars: 200 }
  );
}

function refuseMoved(
  plan: CategoryPlan,
  confirmation: ConfirmedCall | undefined
): void {
  if (
    confirmation?.version !== undefined &&
    confirmation.version !== plan.version
  ) {
    throw new CategoryChangeError(
      'Nothing was changed: the category changed after the confirmation was shown. Read it again with service_categories_list and confirm the change again.'
    );
  }
}

export const updateServiceCategoryTool = defineTool({
  name: 'service_categories_update',
  category: 'Service categories',
  description:
    'Rename a service category or change its weight (display order). A category the chain manages takes a weight only. Asks for confirmation first, showing before → after; refused if the category changes after that.',
  annotations: {
    title: 'Update Service Category',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: true,
  },
  verifyWith: 'service_categories_list',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    category_id: z
      .number()
      .int()
      .positive()
      .describe('Service category ID (service_categories_list).'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe('New name, without links or emoji.'),
    weight: z
      .number()
      .int()
      .min(0)
      .max(MAX_WEIGHT)
      .optional()
      .describe('Display order, higher first.'),
  }),
  retired: RETIRED,
  confirm: {
    action: 'Update service category',
    target: (input) =>
      `service category ${input.category_id} at location ${input.location_id}`,
    consequence:
      'Online booking and the service list show the category under its new name and order.',
    detail: async (input, client) => {
      try {
        const plan = await planCategoryUpdate(client, input);
        return {
          text: categoryChangeText(plan, `Service category ${plan.before.id}:`),
          version: plan.version,
        };
      } catch (error) {
        throw refusalOf(error);
      }
    },
  },
  handler: async ({ input, client, confirmation }) => {
    const plan = await planCategoryUpdate(client, input);
    refuseMoved(plan, confirmation);
    const stored = await updateServiceCategory(
      client,
      input.location_id,
      input.category_id,
      plan.patch
    );
    return {
      text: categoryChangeText(
        plan,
        `Updated service category ${plan.before.id} at location ${input.location_id}:`
      ),
      structuredContent: {
        location_id: input.location_id,
        category: projectCategory(stored),
      },
    };
  },
});
