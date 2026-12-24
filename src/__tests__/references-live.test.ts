/**
 * Opt-in live suite for changing positions and service categories, through
 * the real `tools/call` path of a host without elicitation: a position of its
 * own is renamed (its description stays) and its description cleared; another
 * one is created and deleted twice; a service category of its own is created
 * (a repeat of the confirmed call creates nothing), renamed and reordered (its
 * weight stays through a rename), then deleted twice.
 *
 * Creating and deleting go through API v3, which takes an Altegio OAuth token
 * only: with an older `ALTEGIO_USER_TOKEN` those tests are skipped, and their
 * names say so. What the suite sets up and clears goes straight through the
 * client.
 *
 * Skipped unless `ALTEGIO_E2E=1`. Credentials and the location come from the
 * environment, never a file in this public repo:
 *
 * - `ALTEGIO_E2E_LOCATION_ID` — a disposable test location.
 *
 *   ALTEGIO_E2E=1 CREDENTIALS_DIR=/tmp/altegio-mcp-live \
 *     ALTEGIO_API_TOKEN=… ALTEGIO_USER_TOKEN=… ALTEGIO_E2E_LOCATION_ID=… \
 *     npx jest references-live
 */
import type { AltegioClient } from '../providers/altegio-client.js';
import {
  describeLive,
  itOnV3,
  liveClient,
  liveHost,
  liveIds,
  textOf,
  type LiveHost,
} from './helpers/live.js';

describeLive(
  'position and service category changes on the test location',
  () => {
    let ids: Record<'LOCATION_ID', number>;
    let altegio: AltegioClient;
    let host: LiveHost;
    const stamp = Date.now();
    const made = { positions: new Set<number>(), category: 0 };

    beforeAll(async () => {
      ids = liveIds(['LOCATION_ID']);
      altegio = liveClient();
      host = await liveHost(altegio, 'references-live');
    });

    // Whatever a failed run left behind goes, straight through the API.
    afterAll(async () => {
      for (const id of made.positions) {
        await altegio
          .deletePosition(ids.LOCATION_ID, id)
          .catch(() => undefined);
      }
      if (made.category) {
        await altegio
          .deleteServiceCategory(ids.LOCATION_ID, made.category)
          .catch(() => undefined);
      }
      await host?.close();
    });

    const at = () => ({ location_id: ids.LOCATION_ID });

    const confirmedRun = async (
      tool: string,
      args: Record<string, unknown>
    ) => {
      const asked = await host.confirmed(tool, args);
      const result = await asked.run();
      if (result.isError) {
        throw new Error(`${tool} failed: ${textOf(result).slice(0, 400)}`);
      }
      return { result, asked };
    };

    it('renames a position, keeps its description, clears it', async () => {
      const position = (
        await altegio.createPosition(ids.LOCATION_ID, {
          title: `references-live ${stamp}`,
          description: 'kept through a rename',
        })
      ).id;
      made.positions.add(position);

      await confirmedRun('positions_update', {
        ...at(),
        position_id: position,
        title: `references-live renamed ${stamp}`,
      });
      expect(
        await altegio.getPosition(ids.LOCATION_ID, position)
      ).toMatchObject({
        title: `references-live renamed ${stamp}`,
        description: 'kept through a rename',
      });

      await confirmedRun('positions_update', {
        ...at(),
        position_id: position,
        description: '',
      });
      expect(
        (await altegio.getPosition(ids.LOCATION_ID, position)).description
      ).toBeNull();

      // Nothing left to change: refused before anyone is asked.
      const same = await host.call('positions_update', {
        ...at(),
        position_id: position,
        description: '',
      });
      expect(textOf(same)).toMatch(/already has that title and description/);
      await altegio.deletePosition(ids.LOCATION_ID, position);
      made.positions.delete(position);
    }, 120_000);

    itOnV3(
      'creates a position and deletes it once',
      async () => {
        const created = await host.call('positions_create', {
          ...at(),
          title: `references-live v3 ${stamp}`,
        });
        expect(created.isError).toBeFalsy();
        const position = (created.structuredContent as { id: number }).id;
        made.positions.add(position);

        const removal = await confirmedRun('positions_delete', {
          ...at(),
          position_id: position,
        });
        made.positions.delete(position);
        const repeat = await removal.asked.run();
        expect(repeat.isError).toBe(true);
        expect(textOf(repeat)).toContain('it may have been deleted earlier');
      },
      120_000
    );

    itOnV3(
      'creates, renames and reorders a service category, then deletes it',
      async () => {
        const create = await host.confirmed('service_categories_create', {
          ...at(),
          name: `references-live ${stamp}`,
          weight: 3,
        });
        const created = await create.run();
        expect(created.isError).toBeFalsy();
        made.category = (
          created.structuredContent as { category: { id: number } }
        ).category.id;
        expect(created.structuredContent).toMatchObject({
          category: { name: `references-live ${stamp}`, weight: 3 },
        });

        const repeat = await create.run();
        expect(repeat.isError).toBe(true);
        expect(textOf(repeat)).toContain(
          `service category ${made.category} already has this name`
        );

        const renamed = await confirmedRun('service_categories_update', {
          ...at(),
          category_id: made.category,
          name: `references-live renamed ${stamp}`,
        });
        expect(renamed.result.structuredContent).toMatchObject({
          category: { name: `references-live renamed ${stamp}`, weight: 3 },
        });

        const reorder = await confirmedRun('service_categories_update', {
          ...at(),
          category_id: made.category,
          weight: 9,
        });
        expect(reorder.result.structuredContent).toMatchObject({
          category: { name: `references-live renamed ${stamp}`, weight: 9 },
        });

        const removal = await confirmedRun('service_categories_delete', {
          ...at(),
          category_id: made.category,
        });
        made.category = 0;
        const gone = await removal.asked.run();
        expect(gone.isError).toBe(true);
        expect(textOf(gone)).toContain('it may have been deleted earlier');
      },
      120_000
    );
  }
);
