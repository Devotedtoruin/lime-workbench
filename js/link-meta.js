import { canonicalUrlKey, WEBSITE_CATALOG } from './roles.js';

const catalog = new Map(WEBSITE_CATALOG.map(site => [canonicalUrlKey(site.url), site]));
export const linkMetaKey = id => `link:${id}`;

// v1 metadata used the preset deduplication key, which deliberately ignores fragments.
// Give the single legacy counter to the oldest matching record, independent of sort
// order. This is a read-only projection until a metadata edit is committed.
export function indexLinkMeta(links, stored) {
  const keys = Object.keys(stored);
  if (!keys.some(key => !key.startsWith('link:'))) return stored;
  // An orphaned URL may belong to a bookmark deleted by an older build. Migrate
  // only against live records, before adding a new bookmark with the same URL.
  const indexed = Object.fromEntries(keys.filter(key => key.startsWith('link:')).map(key => [key, stored[key]]));
  const claimed = new Set();
  const ordered = [...links].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  for (const link of ordered) {
    const legacy = canonicalUrlKey(link.url);
    if (claimed.has(legacy) || !Object.hasOwn(stored, legacy)) continue;
    indexed[linkMetaKey(link.id)] ??= stored[legacy];
    claimed.add(legacy);
  }
  return indexed;
}

export function defaultLinkMeta(url) {
  const site = catalog.get(canonicalUrlKey(url));
  return { category: site?.category || '通用效率', desc: site?.desc || '', pinned: false, visits: 0, lastVisitedAt: 0 };
}

export function mergeLinkMeta(prev, patch) {
  return {
    category: patch.category !== undefined ? String(patch.category || '通用效率').slice(0, 24) : prev.category,
    desc: patch.desc !== undefined ? String(patch.desc || '').slice(0, 120) : prev.desc,
    pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : prev.pinned,
    visits: patch.visits !== undefined ? Math.max(0, Number(patch.visits) || 0) : prev.visits,
    lastVisitedAt: patch.lastVisitedAt !== undefined ? Math.max(0, Number(patch.lastVisitedAt) || 0) : prev.lastVisitedAt
  };
}
