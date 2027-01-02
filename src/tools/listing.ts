/**
 * A view's `tools/list` exactly as the server serves it.
 *
 * The registry answers `tools/list` with the result of `listView`, and the
 * byte budget (`./listing-budget.ts`) and the generated surface document
 * measure the same result, so the size a reviewer reads is the size a host
 * pays on every connection. Nothing here depends on a connection: the list is
 * fixed per view and deployment (ADR-001 D7).
 */
import { DEFAULT_PUBLIC_BASE_URL } from '../config/schema.js';
import {
  buildFacetIndex,
  facetToolsFromSpecs,
  viewUrl,
  COMPACT_VIEW,
  DEFAULT_FACET,
  type FacetIndex,
  type FacetIndexOptions,
  type FacetKey,
} from './facets.js';
import type { McpToolSpec } from './factory.js';
import { orderedToolEntries, type ToolEntry } from './inventory.js';
import { listedOnView, type ServingView } from './serving-view.js';

export interface ViewListingOptions extends FacetIndexOptions {
  /**
   * Public address of the complete surface. Descriptions that name a tool the
   * view does not serve say where it is served, as an absolute address, so the
   * listing depends on it. Defaults to the published public endpoint.
   */
  readonly publicBaseUrl?: string;
}

/** A tool as one view lists it (`listedOnView`). */
export type ListedTool = Omit<McpToolSpec, 'outputSchema'>;

export interface ViewListing {
  readonly view: FacetKey;
  /** Membership of every view, for refusals that name another address. */
  readonly facetIndex: FacetIndex;
  /** What a reply or a description may name as callable on this view. */
  readonly servingView: ServingView;
  /** The `tools/list` result's `tools`, in registry order. */
  readonly tools: readonly ListedTool[];
}

/**
 * Absolute addresses of this endpoint's views that serve a tool the current
 * view does not: the named facets first, then the complete surface. Absolute,
 * because a relative /mcp/<view> is wrong on the short customer address, where
 * /pro/mcp/… is the internal lane. "Serve" means a call there runs it, listed
 * or through the dispatcher.
 */
export function addressesServing(
  name: string,
  index: FacetIndex,
  publicBaseUrl: string
): string[] {
  return [
    ...index.facetsProviding(name).map((f) => viewUrl(publicBaseUrl, f)),
    // Only offer the complete surface when it actually serves the tool: a tool
    // withheld from the default view (access management, password login) must
    // not be advertised back to the caller as available one path up. When
    // `/mcp` lists in full, the compact view still reaches the packs and
    // groups the full list leaves out; the full view never serves more than
    // `/mcp`, so it is never the answer.
    ...(index.serves(DEFAULT_FACET, name)
      ? [viewUrl(publicBaseUrl, DEFAULT_FACET)]
      : index.serves(COMPACT_VIEW, name)
        ? [viewUrl(publicBaseUrl, COMPACT_VIEW)]
        : []),
  ];
}

const listings = new Map<string, ViewListing>();

/**
 * The listing of one view, from the served tools in `tools/list` order.
 *
 * Each view is built once per set of deployment options and shared by all
 * sessions. A caller that passes its own `entries` gets a fresh listing.
 */
export function listView(
  view: FacetKey,
  options: ViewListingOptions = {},
  entries?: readonly ToolEntry[]
): ViewListing {
  if (entries) return buildListing(view, options, entries);
  const key = JSON.stringify([
    view,
    options.exposePasswordLogin,
    options.defaultListing,
    options.publicBaseUrl,
  ]);
  let listing = listings.get(key);
  if (!listing) {
    listing = buildListing(view, options, orderedToolEntries());
    listings.set(key, listing);
  }
  return listing;
}

function buildListing(
  view: FacetKey,
  options: ViewListingOptions,
  entries: readonly ToolEntry[]
): ViewListing {
  const publicBaseUrl = options.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL;
  const facetIndex = buildFacetIndex(
    facetToolsFromSpecs(entries.map((entry) => entry.spec)),
    {
      exposePasswordLogin: options.exposePasswordLogin,
      defaultListing: options.defaultListing,
    }
  );
  const visible = new Set(facetIndex.members(view));
  // What a call reaches: the list, plus what the view's dispatcher runs.
  const reached = new Set([...visible, ...facetIndex.reachable(view)]);
  const servingView: ServingView = {
    serves: (name) => reached.has(name),
    lists: (name) => visible.has(name),
    addressesServing: (name) =>
      addressesServing(name, facetIndex, publicBaseUrl),
  };
  const toolNames = entries.map((entry) => entry.spec.name);
  const tools = entries
    .filter((entry) => visible.has(entry.spec.name))
    .map((entry) => listedOnView(entry.spec, servingView, toolNames));
  return { view, facetIndex, servingView, tools };
}

/**
 * What a host receives for `tools/list`: the UTF-8 length of the serialized
 * result, `{"tools":[…]}`. The JSON-RPC envelope adds a constant ~35 bytes.
 */
export function listingBytes(tools: readonly ListedTool[]): number {
  return Buffer.byteLength(JSON.stringify({ tools }), 'utf8');
}
