import { valueLabel } from "./filter";
import type { FacetDef, FilterState } from "./filter";

/**
 * What an empty wall says, decided away from the DOM. A blank canvas could
 * mean a new grid, a filter hiding everything, a view nothing matches, or a
 * vault with no clippings at all, and each wants a different way out.
 */

export type EmptyAction = "clip" | "edit-rules" | "clear-filters" | "leave-folder";

export interface EmptyWall {
  icon: string;
  title: string;
  body: string;
  action: { id: EmptyAction; label: string; icon: string };
}

export interface EmptyInput {
  /** Tiles and folder cards on the wall after the filter. */
  shown: number;
  /** The same before the filter: what this grid, view or folder holds. */
  held: number;
  /** Clippings anywhere in the vault. */
  total: number;
  /** The first scan of the clippings folder has finished. */
  scanned: boolean;
  filtered: boolean;
  grid: { name: string; icon: string; smart: boolean; rules?: FilterState };
  home: string;
  folder: { name: string; icon: string } | null;
  /** Facet definitions, for saying a smart view's rules in words. */
  defs: readonly FacetDef[];
  /** A phone or tablet: no keyboard shortcuts and no paste onto the wall. */
  mobile: boolean;
}

const CLIP = { id: "clip", label: "Clip from Clipboard", icon: "clipboard-paste" } as const;

/** A smart view's rules in words: "Categories: ios or design", facets joined by "and". */
export function rulesText(rules: FilterState, defs: readonly FacetDef[]): string {
  return Object.entries(rules)
    .filter(([, values]) => values.length > 0)
    .map(([id, values]) => {
      const def = defs.find((d) => d.id === id);
      const shown = def ? values.map((v) => valueLabel(def, v)) : values;
      return `${def?.label ?? id}: ${shown.join(" or ")}`;
    })
    .join(" and ");
}

/** How to add a clip, said the way this device does it. */
function howToClip(input: EmptyInput, where: string): string {
  return input.mobile
    ? `Tap + to clip a link from your clipboard${where}.`
    : `Paste a link or an image onto the wall, drop one here, or press ⌘N to clip what's on your clipboard${where}.`;
}

/** The empty state for the wall as it stands, or null when there is something on it. */
export function emptyWall(input: EmptyInput): EmptyWall | null {
  if (input.shown > 0 || !input.scanned) return null;
  const place = input.folder?.name ?? input.grid.name;

  if (input.filtered && input.held > 0) {
    return {
      icon: "filter",
      title: "No Matches",
      body: `No clips ${input.folder ? "in" : "on"} ${place} match this filter.`,
      action: { id: "clear-filters", label: "Clear Filters", icon: "filter-x" },
    };
  }

  if (input.folder) {
    return {
      icon: input.folder.icon,
      title: `Nothing in ${input.folder.name}`,
      body: `Select clips on ${input.grid.name} and choose Move to folder.`,
      action: { id: "leave-folder", label: `Back to ${input.grid.name}`, icon: "arrow-left" },
    };
  }

  if (input.total === 0) {
    return {
      icon: input.grid.icon,
      title: "No Clippings Yet",
      body: `${howToClip(input, "")} Pages saved with Web Clipper show up here too.`,
      action: CLIP,
    };
  }

  if (input.grid.smart) {
    const rules = input.grid.rules ? rulesText(input.grid.rules, input.defs) : "";
    return {
      icon: input.grid.icon,
      title: `Nothing Matches ${input.grid.name}`,
      body: rules
        ? `This view shows clips with ${rules}. A clip appears here as soon as it matches.`
        : "A clip appears here as soon as it matches this view's rules.",
      action: { id: "edit-rules", label: "Edit Rules", icon: "pencil" },
    };
  }

  if (input.grid.name === input.home) {
    return {
      icon: input.grid.icon,
      title: `Nothing in ${input.home}`,
      body: "Every clip has a grid. New clips land here until you sort them.",
      action: CLIP,
    };
  }

  const fill = input.mobile
    ? `Select clips on another grid and choose Move to grid. ${howToClip(input, ` while ${place} is open`)}`
    : `Select clips on another grid and choose Move to grid, or paste a link while ${place} is open and it lands here.`;
  return { icon: input.grid.icon, title: `Nothing in ${place}`, body: fill, action: CLIP };
}
