export const MUTATING_METHODS = new Set([
  'set_node_properties', 'set_text_content', 'set_text_properties', 'set_solid_fill',
  'set_gradient_fill', 'set_effects', 'set_stroke_properties', 'set_node_visibility',
  'set_auto_layout', 'create_frame', 'create_text', 'create_shape', 'create_image',
  'create_svg', 'boolean_operation', 'create_component', 'create_instance',
  'set_instance_properties', 'swap_instance_component', 'detach_instance',
  'reset_instance_overrides', 'duplicate_nodes', 'reparent_nodes', 'group_nodes',
  'ungroup_node', 'render_design', 'delete_nodes', 'create_variable_collection',
  'create_variable', 'set_variable_values', 'bind_variable', 'rename_style',
  'create_style', 'update_style', 'manage_pages', 'batch'
]);

const NESTED_QUANTIFIER = /(\([^)]*[+*][^)]*\))[+*{?]/;
const QUANTIFIED_ALTERNATION = /\([^)]*\|[^)]*\)[+*{?]/;
const BACKREFERENCE = /\\[1-9]/;

export function isMutating(method: string): boolean {
  return MUTATING_METHODS.has(method);
}

export function shouldCommit(method: string, params: { commitUndo?: unknown; action?: unknown } | undefined): boolean {
  if (!isMutating(method)) return false;
  if (method === 'render_design' && params?.commitUndo === false) return false;
  if (method === 'manage_pages' && params?.action !== 'create' && params?.action !== 'rename') return false;
  return true;
}

export interface CommitTracker {
  record(method: string, params?: { commitUndo?: unknown }): boolean;
  reset(): void;
  get(): number;
}

export function createCommitTracker(): CommitTracker {
  let count = 0;
  return {
    record(method: string, params?: { commitUndo?: unknown }): boolean {
      if (shouldCommit(method, params)) {
        count++;
        return true;
      }
      return false;
    },
    reset(): void {
      count = 0;
    },
    get(): number {
      return count;
    }
  };
}

export interface ChangeSnapshot {
  seq: number;
  commitCount: number;
}

export class ChangeJournal {
  private seq = 0;
  private nodes = new Set<string>();
  private log: Array<{ seq: number; nodeId: string }> = [];
  private commitTracker = createCommitTracker();

  recordChange(nodeId: string): void {
    if (typeof nodeId !== 'string' || !nodeId) return;
    this.nodes.add(nodeId);
    this.log.push({ seq: ++this.seq, nodeId });
  }

  recordCommit(method: string, params?: { commitUndo?: unknown }): boolean {
    return this.commitTracker.record(method, params);
  }

  getCommitCount(): number {
    return this.commitTracker.get();
  }

  getSeq(): number {
    return this.seq;
  }

  getSessionNodeIds(): Set<string> {
    return new Set(this.nodes);
  }

  takeSnapshot(): ChangeSnapshot {
    return {
      seq: this.seq,
      commitCount: this.commitTracker.get()
    };
  }

  getDiff(snapshot?: Partial<ChangeSnapshot>): { nodeIds: Set<string>; commitCount: number } {
    const fromSeq = typeof snapshot?.seq === 'number' ? snapshot.seq : 0;
    const fromCommits = typeof snapshot?.commitCount === 'number' ? snapshot.commitCount : 0;
    const diffNodeIds = new Set<string>();
    for (const entry of this.log) {
      if (entry.seq > fromSeq) {
        diffNodeIds.add(entry.nodeId);
      }
    }
    return {
      nodeIds: diffNodeIds,
      commitCount: Math.max(0, this.commitTracker.get() - fromCommits)
    };
  }

  clearSession(): void {
    this.nodes.clear();
    this.log = [];
    this.commitTracker.reset();
    this.seq = 0;
  }
}

export function assertConfirm(value: unknown): void {
  if (value !== true) throw new Error('Deletion requires confirm=true');
}

export function clampDepth(value: unknown, fallback = 6): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(0, Math.min(12, parsed));
}

export function compileSearch(query: string): RegExp | null {
  const trimmed = query.trim();
  if (!(trimmed.length >= 2 && trimmed.startsWith('/') && trimmed.endsWith('/'))) return null;
  const source = trimmed.slice(1, -1);
  if (source.length > 80) throw new Error('Search pattern exceeds 80 characters');
  if (NESTED_QUANTIFIER.test(source)) throw new Error('Search pattern is too expensive');
  if (QUANTIFIED_ALTERNATION.test(source)) throw new Error('Search pattern is too expensive');
  if (BACKREFERENCE.test(source)) throw new Error('Search pattern is too expensive');
  try {
    return new RegExp(source, 'i');
  } catch {
    throw new Error('Search pattern is not a valid regular expression');
  }
}

export function matchesQuery(value: string, query: string): boolean {
  const pattern = compileSearch(query);
  if (!pattern) return value.toLowerCase().includes(query.trim().toLowerCase());
  return pattern.test(value);
}

export function paintTarget(target: unknown): 'fills' | 'strokes' {
  if (target === 'stroke' || target === 'strokes') return 'strokes';
  return 'fills';
}

export const GRADIENT_FAMILIES = ['LINEAR', 'RADIAL', 'ANGULAR', 'DIAMOND'] as const;

/* Figma paint types are GRADIENT_*, not the bare family name. */
export function gradientPaintType(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : 'LINEAR';
  const family = raw.startsWith('GRADIENT_') ? raw.slice('GRADIENT_'.length) : raw;
  if (!(GRADIENT_FAMILIES as readonly string[]).includes(family)) {
    throw new Error(`Unsupported gradient type: ${String(value)}`);
  }
  return `GRADIENT_${family}`;
}

export const RENDER_TYPES = new Set(['FRAME', 'TEXT', 'RECTANGLE', 'ELLIPSE', 'LINE']);

export interface StyleCandidate {
  id: string;
  name: string;
  type: string;
}

export function selectStyle<T extends StyleCandidate>(styles: T[], options: { styleId?: unknown; name?: unknown; type?: string }): T {
  const pool = options.type ? styles.filter(candidate => candidate.type === options.type) : styles;
  if (typeof options.styleId === 'string' && options.styleId) {
    const style = pool.find(candidate => candidate.id === options.styleId);
    if (!style) throw new Error(`Style not found: ${options.styleId}${options.type ? ` (${options.type})` : ''}`);
    return style;
  }
  if (typeof options.name !== 'string' || !options.name.trim()) throw new Error('Pass styleId or name');
  const requested = options.name.trim();
  const lower = requested.toLowerCase();
  let matches = pool.filter(candidate => candidate.name === requested);
  if (!matches.length) matches = pool.filter(candidate => candidate.name.toLowerCase() === lower);
  if (!matches.length) matches = pool.filter(candidate => (candidate.name.split('/').pop() ?? candidate.name).toLowerCase() === lower);
  if (!matches.length) {
    const close = pool.filter(candidate => candidate.name.toLowerCase().includes(lower)).slice(0, 8);
    throw new Error(close.length
      ? `Style not found: ${requested}. Matches: ${close.map(candidate => `${candidate.name} (${candidate.type}, ${candidate.id})`).join('; ')}`
      : `Style not found: ${requested}`);
  }
  if (matches.length > 1) throw new Error(`Multiple styles named ${requested}: ${matches.map(candidate => `${candidate.type} ${candidate.id}`).join(', ')}. Pass type or styleId.`);
  return matches[0];
}

export function textCharacters(spec: { content?: unknown; characters?: unknown; text?: unknown } | null | undefined): string | undefined {
  if (!spec) return undefined;
  if (typeof spec.content === 'string') return spec.content;
  if (typeof spec.characters === 'string') return spec.characters;
  if (typeof spec.text === 'string') return spec.text;
  if (spec.text && typeof spec.text === 'object' && typeof (spec.text as { characters?: unknown }).characters === 'string') {
    return (spec.text as { characters: string }).characters;
  }
  return undefined;
}

export const TEXT_VARIABLE_FIELDS = [
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'paragraphSpacing',
  'paragraphIndent'
] as const;

export const STYLE_ID_FIELDS = [
  'fillStyleId',
  'strokeStyleId',
  'effectStyleId',
  'gridStyleId',
  'textStyleId'
] as const;

const TEXT_VARIABLE_SET = new Set<string>(TEXT_VARIABLE_FIELDS);
const PAINT_VARIABLE_FIELDS = new Set(['fills', 'fill', 'strokes', 'stroke']);

export function isTextVariableField(field: string): boolean {
  return TEXT_VARIABLE_SET.has(field);
}

export function isPaintVariableField(field: string): boolean {
  return PAINT_VARIABLE_FIELDS.has(field);
}

export function normalizeBatchOperation(operation: unknown): { method: string; params: Record<string, unknown> } {
  if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
    throw new Error('Batch operation must be an object with {method, params}');
  }
  const op = operation as Record<string, unknown>;
  const rawMethod = op.method ?? op.tool ?? op.name;
  if (typeof rawMethod !== 'string' || !rawMethod.trim()) {
    throw new Error('Batch operation requires a non-empty "method" string, e.g. {method: "set_node_properties", params: {...}}');
  }
  const rawParams = op.params ?? op.arguments ?? op.args ?? op.input ?? {};
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    throw new Error(`Batch operation "${rawMethod.trim()}" params must be an object`);
  }
  return {
    method: rawMethod.trim(),
    params: rawParams as Record<string, unknown>
  };
}

function parseMetricString(raw: string): { value: number; unit: 'PIXELS' | 'PERCENT' } | null {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(px|%)?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = match[2] === '%' ? 'PERCENT' : 'PIXELS';
  return { value, unit };
}

export function normalizeLineHeight(value: unknown): { unit: 'AUTO' } | { unit: 'PIXELS' | 'PERCENT'; value: number } {
  if (typeof value === 'string') {
    if (value.trim().toUpperCase() === 'AUTO') return { unit: 'AUTO' };
    const parsed = parseMetricString(value);
    if (parsed && parsed.value >= 0) return parsed;
    throw new Error(`Invalid lineHeight: ${value}`);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw new Error('lineHeight must be a non-negative finite number');
    return { unit: 'PIXELS', value };
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as { unit?: unknown; value?: unknown };
    if (obj.unit === 'AUTO') return { unit: 'AUTO' };
    if (typeof obj.value === 'number' && Number.isFinite(obj.value) && obj.value >= 0) {
      if (obj.unit !== undefined && obj.unit !== 'PIXELS' && obj.unit !== 'PERCENT') {
        throw new Error(`Invalid lineHeight unit: ${String(obj.unit)}`);
      }
      return { unit: obj.unit === 'PERCENT' ? 'PERCENT' : 'PIXELS', value: obj.value };
    }
  }
  throw new Error('lineHeight must be "AUTO", a non-negative number, or {unit, value}');
}

export function normalizeLetterSpacing(value: unknown): { unit: 'PIXELS' | 'PERCENT'; value: number } {
  if (typeof value === 'string') {
    const parsed = parseMetricString(value);
    if (parsed) return parsed;
    throw new Error(`Invalid letterSpacing: ${value}`);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('letterSpacing must be a finite number');
    return { unit: 'PIXELS', value };
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as { unit?: unknown; value?: unknown };
    if (typeof obj.value === 'number' && Number.isFinite(obj.value)) {
      if (obj.unit !== undefined && obj.unit !== 'PIXELS' && obj.unit !== 'PERCENT') {
        throw new Error(`Invalid letterSpacing unit: ${String(obj.unit)}`);
      }
      return { unit: obj.unit === 'PERCENT' ? 'PERCENT' : 'PIXELS', value: obj.value };
    }
  }
  throw new Error('letterSpacing must be a number or {unit, value}');
}

const FONT_WEIGHT_ALIASES: Record<number, string[]> = {
  100: ['thin', 'hairline'],
  200: ['extralight', 'ultralight'],
  300: ['light'],
  400: ['regular', 'normal', 'book'],
  500: ['medium'],
  600: ['semibold', 'demibold'],
  700: ['bold'],
  800: ['extrabold', 'ultrabold'],
  900: ['black', 'heavy']
};

function normToken(value: string): string {
  return value.toLowerCase().replace(/[\s_-]+/g, '');
}

export function resolveFontStyleFromAvailable(
  availableFonts: ReadonlyArray<{ fontName: { family: string; style: string } }>,
  family: string,
  styleOrWeight: unknown
): { family: string; style: string } {
  if (typeof family !== 'string' || !family.trim()) {
    throw new Error('Font family must be a non-empty string');
  }
  const trimmedFamily = family.trim();
  const familyKey = normToken(trimmedFamily);
  let familyFonts = availableFonts.filter(entry => entry.fontName.family.toLowerCase() === trimmedFamily.toLowerCase());
  if (!familyFonts.length) {
    familyFonts = availableFonts.filter(entry => normToken(entry.fontName.family) === familyKey);
  }
  if (!familyFonts.length) {
    const similar = [...new Set(availableFonts.map(entry => entry.fontName.family))]
      .filter(candidate => candidate.toLowerCase().includes(trimmedFamily.toLowerCase()))
      .slice(0, 8);
    throw new Error(similar.length
      ? `Font family not found: ${trimmedFamily}. Similar families: ${similar.join(', ')}`
      : `Font family not found: ${trimmedFamily}`);
  }
  const canonicalFamily = familyFonts[0].fontName.family;
  const styles = familyFonts.map(entry => entry.fontName.style);
  if (styleOrWeight === undefined || styleOrWeight === null || styleOrWeight === '') {
    const regular = styles.find(s => FONT_WEIGHT_ALIASES[400].includes(normToken(s))) ?? styles[0];
    return { family: canonicalFamily, style: regular };
  }
  if (typeof styleOrWeight === 'number' && Number.isFinite(styleOrWeight)) {
    const rounded = Math.round(styleOrWeight / 100) * 100;
    const aliases = FONT_WEIGHT_ALIASES[rounded] ?? [];
    for (const alias of aliases) {
      const hit = styles.find(s => normToken(s) === alias);
      if (hit) return { family: canonicalFamily, style: hit };
    }
    throw new Error(`Font "${canonicalFamily}" has no weight ${styleOrWeight}. Available styles: ${styles.join(', ')}`);
  }
  if (typeof styleOrWeight === 'string') {
    const trimmedStyle = styleOrWeight.trim();
    const numeric = Number(trimmedStyle);
    if (trimmedStyle && Number.isFinite(numeric)) {
      return resolveFontStyleFromAvailable(familyFonts, canonicalFamily, numeric);
    }
    const exact = styles.find(s => s.toLowerCase() === trimmedStyle.toLowerCase());
    if (exact) return { family: canonicalFamily, style: exact };
    const normalized = normToken(trimmedStyle);
    const fuzzy = styles.find(s => normToken(s) === normalized);
    if (fuzzy) return { family: canonicalFamily, style: fuzzy };
    for (const aliases of Object.values(FONT_WEIGHT_ALIASES)) {
      if (!aliases.includes(normalized)) continue;
      for (const alias of aliases) {
        const hit = styles.find(s => normToken(s) === alias);
        if (hit) return { family: canonicalFamily, style: hit };
      }
    }
    throw new Error(`Font "${canonicalFamily}" does not have style "${trimmedStyle}". Available styles: ${styles.join(', ')}`);
  }
  throw new Error('Font style or weight must be a string or number');
}

export function normalizeTextRange(start: unknown, end: unknown, length: number): { start: number; end: number } | null {
  if (start === undefined && end === undefined) return null;
  const s = start === undefined ? 0 : Number(start);
  const e = end === undefined ? length : Number(end);
  if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < s || e > length) {
    throw new Error(`Text range [${String(start ?? 0)}, ${String(end ?? length)}) is out of bounds for length ${length}`);
  }
  return { start: s, end: e };
}

export function normalizePadding(layout: Record<string, unknown>): {
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
} {
  const out: { paddingTop?: number; paddingRight?: number; paddingBottom?: number; paddingLeft?: number } = {};
  const pad = layout.padding;
  if (typeof pad === 'number' && Number.isFinite(pad)) {
    out.paddingTop = pad;
    out.paddingRight = pad;
    out.paddingBottom = pad;
    out.paddingLeft = pad;
  } else if (Array.isArray(pad)) {
    if (pad.length === 2 && pad.every(v => typeof v === 'number' && Number.isFinite(v))) {
      out.paddingTop = pad[0];
      out.paddingBottom = pad[0];
      out.paddingRight = pad[1];
      out.paddingLeft = pad[1];
    } else if (pad.length === 4 && pad.every(v => typeof v === 'number' && Number.isFinite(v))) {
      out.paddingTop = pad[0];
      out.paddingRight = pad[1];
      out.paddingBottom = pad[2];
      out.paddingLeft = pad[3];
    }
  }
  for (const key of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const) {
    if (typeof layout[key] === 'number' && Number.isFinite(layout[key])) {
      out[key] = layout[key] as number;
    }
  }
  return out;
}

export function pickFields(node: unknown, fields: unknown): unknown {
  if (!Array.isArray(fields) || !fields.length || !node || typeof node !== 'object' || Array.isArray(node)) {
    return node;
  }
  const wanted = new Set(fields.filter((f): f is string => typeof f === 'string' && f.length > 0));
  if (!wanted.size) return node;
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const base of ['id', 'type', 'name']) {
    if (src[base] !== undefined) out[base] = src[base];
  }
  for (const key of wanted) {
    if (key === 'children' && Array.isArray(src.children)) {
      out.children = src.children.map(child => pickFields(child, fields));
    } else if (src[key] !== undefined) {
      out[key] = src[key];
    }
  }
  return out;
}

export const VARIABLE_RESOLVED_TYPES = ['BOOLEAN', 'COLOR', 'FLOAT', 'STRING'] as const;
export type VariableResolvedType = (typeof VARIABLE_RESOLVED_TYPES)[number];

export interface LibraryVariableCollectionSummary {
  name: string;
  libraryName: string;
  key: string;
}

export interface LibraryVariableEntry {
  collection: string;
  libraryName: string;
  name: string;
  key: string;
  resolvedType: string;
}

export function normalizeVariableResolvedType(value: unknown): VariableResolvedType | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error('resolvedType must be BOOLEAN, COLOR, FLOAT, or STRING');
  const upper = value.trim().toUpperCase();
  if (!(VARIABLE_RESOLVED_TYPES as readonly string[]).includes(upper)) {
    throw new Error('resolvedType must be BOOLEAN, COLOR, FLOAT, or STRING');
  }
  return upper as VariableResolvedType;
}

export function clampLibraryVariableLimit(value: unknown, fallback = 100): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(1, Math.min(500, parsed));
}

export function filterLibraryCollections<T extends LibraryVariableCollectionSummary>(
  collections: readonly T[],
  collectionQuery: unknown
): T[] {
  const query = typeof collectionQuery === 'string' ? collectionQuery.trim() : '';
  if (!query) return [...collections];
  compileSearch(query);
  return collections.filter(c => matchesQuery(c.name, query) || matchesQuery(c.libraryName, query));
}

export function filterLibraryVariables<T extends LibraryVariableEntry>(
  entries: readonly T[],
  options: { query?: unknown; resolvedType?: unknown; limit?: unknown } = {}
): { total: number; returned: number; truncated: boolean; variables: T[] } {
  const resolvedType = normalizeVariableResolvedType(options.resolvedType);
  const query = typeof options.query === 'string' ? options.query.trim() : '';
  if (query) compileSearch(query);
  const limit = clampLibraryVariableLimit(options.limit);
  const filtered = entries.filter(entry => {
    if (resolvedType && entry.resolvedType !== resolvedType) return false;
    if (query && !matchesQuery(entry.name, query) && !matchesQuery(`${entry.collection}/${entry.name}`, query)) {
      return false;
    }
    return true;
  });
  const variables = filtered.slice(0, limit);
  return {
    total: filtered.length,
    returned: variables.length,
    truncated: filtered.length > variables.length,
    variables
  };
}

export interface RectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function resolveInstancePosition(options: {
  x?: unknown;
  y?: unknown;
  isCurrentPageParent: boolean;
  samePage: boolean;
  anchorBox?: RectLike | null;
  gap?: number;
}): { x?: number; y?: number } {
  const explicitX = typeof options.x === 'number' && Number.isFinite(options.x) ? options.x : undefined;
  const explicitY = typeof options.y === 'number' && Number.isFinite(options.y) ? options.y : undefined;
  if (!options.isCurrentPageParent || !options.samePage || !options.anchorBox) {
    return {
      ...(explicitX !== undefined ? { x: explicitX } : {}),
      ...(explicitY !== undefined ? { y: explicitY } : {})
    };
  }
  const gap = typeof options.gap === 'number' && Number.isFinite(options.gap) ? options.gap : 24;
  return {
    x: explicitX ?? (options.anchorBox.x + options.anchorBox.width + gap),
    y: explicitY ?? options.anchorBox.y
  };
}
