import type { AgentSelection } from '@pholly/figma-protocol';

export const maxSelectionIds = 200;
const selectionIdPattern = /^[A-Za-z0-9:_;|.-]{1,128}$/;

export function sanitizeSelection(value: unknown): AgentSelection | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as { count?: unknown; nodeIds?: unknown; truncated?: unknown; pageId?: unknown };
  const count = typeof raw.count === 'number' && Number.isFinite(raw.count)
    ? Math.max(0, Math.min(1_000_000, Math.floor(raw.count)))
    : 0;
  if (count < 1) return undefined;
  const nodeIds = Array.isArray(raw.nodeIds)
    ? raw.nodeIds.filter((id): id is string => typeof id === 'string' && selectionIdPattern.test(id)).slice(0, maxSelectionIds)
    : [];
  const pageId = typeof raw.pageId === 'string' && selectionIdPattern.test(raw.pageId) ? raw.pageId : undefined;
  return {
    count,
    nodeIds,
    truncated: raw.truncated === true || count > nodeIds.length,
    ...(pageId ? { pageId } : {})
  };
}
