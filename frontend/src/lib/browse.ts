// T113 — The three levels of browsing (owner's decision 2026-12-03): a tab ("أفلام"), the sections
// in it ("أفلام عربية", "أفلام أجنبية"…), then a section with its genres and years (T119).
// One request, GET /api/sections (contract 3.3), answered with an ETag like every catalogue read.

import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { BrowseSection, BrowseTab, SectionsResponse } from './types';

export const sectionsQuery = {
  queryKey: ['sections'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.get<SectionsResponse>('/api/sections', { signal }),
  staleTime: 60_000,
};
export const useSections = () => useQuery(sectionsQuery);

/** A tab's sections in the owner's order (the order of sectionIds). */
export function sectionsOf(d: SectionsResponse, tab: BrowseTab): BrowseSection[] {
  const byId = new Map(d.sections.map((s) => [s.id, s]));
  return tab.sectionIds.map((id) => byId.get(id)).filter((s): s is BrowseSection => !!s);
}

/** Active sections in no visible tab: shown on their own under the tabs. */
export function looseSections(d: SectionsResponse): BrowseSection[] {
  const inTab = new Set(d.tabs.flatMap((t) => t.sectionIds));
  return d.sections.filter((s) => !inTab.has(s.id));
}

/** Where a tab leads: a tab of one section opens that section at once. */
export function tabLink(tab: BrowseTab): string {
  return tab.sectionIds.length === 1 ? `/section/${tab.sectionIds[0]}` : `/tab/${tab.id}`;
}

export const titlesIn = (d: SectionsResponse, tab: BrowseTab): number => sectionsOf(d, tab).reduce((n, s) => n + s.itemCount, 0);
