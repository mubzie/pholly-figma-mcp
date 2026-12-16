import test from 'node:test';
import assert from 'node:assert/strict';
import { assertConfirm, clampDepth, clampLibraryVariableLimit, ChangeJournal, createCommitTracker, filterLibraryCollections, filterLibraryVariables, gradientPaintType, isMutating, isPaintVariableField, isTextVariableField, matchesQuery, normalizeBatchOperation, normalizeLetterSpacing, normalizeLineHeight, normalizePadding, normalizeTextRange, normalizeVariableResolvedType, paintTarget, pickFields, resolveFontStyleFromAvailable, resolveInstancePosition, selectStyle, shouldCommit, textCharacters } from './policy.ts';

test('mutating methods commit once, and render can opt out', () => {
  assert.equal(isMutating('delete_nodes'), true);
  assert.equal(isMutating('rename_style'), true);
  assert.equal(isMutating('get_metadata'), false);
  assert.equal(isMutating('undo'), false);
  assert.equal(shouldCommit('set_text_content', {}), true);
  assert.equal(shouldCommit('rename_style', {}), true);
  assert.equal(shouldCommit('render_design', {}), true);
  assert.equal(shouldCommit('render_design', {commitUndo:false}), false);
  assert.equal(shouldCommit('undo', {}), false);
});

test('commit tracker records commits for mutating methods and resets', () => {
  const tracker = createCommitTracker();
  assert.equal(tracker.get(), 0);

  // Non-mutating methods do not increment
  assert.equal(tracker.record('get_metadata', {}), false);
  assert.equal(tracker.record('undo', {}), false);
  assert.equal(tracker.get(), 0);

  // Mutating methods increment
  assert.equal(tracker.record('set_text_content', {}), true);
  assert.equal(tracker.get(), 1);
  assert.equal(tracker.record('rename_style', {}), true);
  assert.equal(tracker.get(), 2);
  assert.equal(tracker.record('batch', {}), true);
  assert.equal(tracker.get(), 3);

  // render_design with commitUndo:false does not increment
  assert.equal(tracker.record('render_design', { commitUndo: false }), false);
  assert.equal(tracker.get(), 3);

  // Reset clears counter
  tracker.reset();
  assert.equal(tracker.get(), 0);
});

test('UI-003: ChangeJournal snapshots and diffs per-run without wiping session history', () => {
  const journal = new ChangeJournal();

  // Initial state
  assert.equal(journal.getSeq(), 0);
  assert.equal(journal.getCommitCount(), 0);
  assert.equal(journal.getSessionNodeIds().size, 0);

  // Earlier edits (e.g. from MCP or earlier user action)
  journal.recordChange('node-1');
  journal.recordChange('node-2');
  journal.recordCommit('set_text_content', {});
  assert.deepEqual([...journal.getSessionNodeIds()].sort(), ['node-1', 'node-2']);
  assert.equal(journal.getCommitCount(), 1);

  // Start of prompt 1: snapshot taken
  const snap1 = journal.takeSnapshot();
  assert.equal(snap1.seq, 2);
  assert.equal(snap1.commitCount, 1);

  // Prompt 1 modifies node-2 (again) and node-3, makes 2 commits
  journal.recordChange('node-2');
  journal.recordCommit('set_node_properties', {});
  journal.recordChange('node-3');
  journal.recordCommit('rename_style', {});

  // End of prompt 1: diff against snap1 shows ONLY prompt 1's changes
  const diff1 = journal.getDiff(snap1);
  assert.deepEqual([...diff1.nodeIds].sort(), ['node-2', 'node-3']);
  assert.equal(diff1.commitCount, 2);

  // But the session-wide node list still preserves node-1 from earlier!
  assert.deepEqual([...journal.getSessionNodeIds()].sort(), ['node-1', 'node-2', 'node-3']);
  assert.equal(journal.getCommitCount(), 3);

  // Start of prompt 2: snapshot taken
  const snap2 = journal.takeSnapshot();

  // Prompt 2 modifies node-4, makes 1 commit
  journal.recordChange('node-4');
  journal.recordCommit('create_frame', {});

  // Prompt 2 diff shows only node-4 and 1 commit
  const diff2 = journal.getDiff(snap2);
  assert.deepEqual([...diff2.nodeIds], ['node-4']);
  assert.equal(diff2.commitCount, 1);

  // Prompt 1's diff still resolves correctly without interference
  const diff1Again = journal.getDiff(snap1);
  assert.deepEqual([...diff1Again.nodeIds].sort(), ['node-2', 'node-3', 'node-4']);

  // Session-wide still has all 4 nodes
  assert.deepEqual([...journal.getSessionNodeIds()].sort(), ['node-1', 'node-2', 'node-3', 'node-4']);
  assert.equal(journal.getCommitCount(), 4);

  // MCP clearSession wipes everything as expected for clear_changes
  journal.clearSession();
  assert.equal(journal.getSessionNodeIds().size, 0);
  assert.equal(journal.getCommitCount(), 0);
  assert.equal(journal.getSeq(), 0);
  assert.equal(journal.getDiff().nodeIds.size, 0);
});

test('deletion confirm must be boolean true', () => {
  assert.doesNotThrow(() => assertConfirm(true));
  assert.throws(() => assertConfirm('yes'), /confirm=true/);
  assert.throws(() => assertConfirm(1), /confirm=true/);
  assert.throws(() => assertConfirm(false), /confirm=true/);
});

test('depth is clamped to the inspection range', () => {
  assert.equal(clampDepth(100, 6), 12);
  assert.equal(clampDepth(-4, 6), 0);
  assert.equal(clampDepth(3.9, 6), 3);
  assert.equal(clampDepth(undefined, 3), 3);
});

test('search accepts substrings and rejects expensive patterns', () => {
  assert.equal(matchesQuery('Hero Title', 'hero'), true);
  assert.equal(matchesQuery('Hero', '/hero/'), true);
  assert.equal(matchesQuery('nope', '/hero/'), false);
  assert.throws(() => matchesQuery('a', '/(a+)+/'), /expensive/);
  assert.throws(() => matchesQuery('a', '/(a|aa)+$/'), /expensive/);
  assert.throws(() => matchesQuery('a', '/^(foo|bar)+$/'), /expensive/);
  assert.throws(() => matchesQuery('a', '/(a)\\1/'), /expensive/);
  assert.equal(matchesQuery('ac', '/(a|b)c/'), true);
  assert.throws(() => matchesQuery('a', `/${'a'.repeat(81)}/`), /80/);
  assert.throws(() => matchesQuery('a', '/[/'), /valid regular expression/);
});

test('gradient paints use the GRADIENT_* type Figma requires', () => {
  assert.equal(gradientPaintType(undefined), 'GRADIENT_LINEAR');
  assert.equal(gradientPaintType('lineAr'), 'GRADIENT_LINEAR');
  assert.equal(gradientPaintType('RADIAL'), 'GRADIENT_RADIAL');
  assert.equal(gradientPaintType('GRADIENT_DIAMOND'), 'GRADIENT_DIAMOND');
  assert.throws(() => gradientPaintType('CONIC'), /Unsupported gradient type/);
});

test('paint targets accept singular and plural names', () => {
  assert.equal(paintTarget('stroke'), 'strokes');
  assert.equal(paintTarget('strokes'), 'strokes');
  assert.equal(paintTarget('fill'), 'fills');
  assert.equal(paintTarget(undefined), 'fills');
});

test('style lookup accepts an id, exact name, case, or folder basename', () => {
  const styles = [
    {id:'S:1',name:'Brand/PocketApp',type:'PAINT'},
    {id:'S:2',name:'Other',type:'PAINT'},
    {id:'S:3',name:'PocketApp',type:'TEXT'}
  ];
  assert.equal(selectStyle(styles, {styleId:'S:2'}).id, 'S:2');
  assert.equal(selectStyle(styles, {name:'Other'}).id, 'S:2');
  assert.equal(selectStyle(styles, {name:'other'}).id, 'S:2');
  assert.equal(selectStyle(styles, {name:'PocketApp', type:'PAINT'}).id, 'S:1');
  assert.throws(() => selectStyle([{id:'S:1',name:'PocketApp',type:'PAINT'},{id:'S:3',name:'PocketApp',type:'TEXT'}], {name:'PocketApp'}), /Multiple styles/);
  assert.throws(() => selectStyle(styles, {name:'Pock'}), /Matches:.*PocketApp/);
  assert.throws(() => selectStyle(styles, {}), /Pass styleId or name/);
});

test('text content is read from the shapes agents actually send', () => {
  assert.equal(textCharacters({content:'A'}), 'A');
  assert.equal(textCharacters({characters:'B'}), 'B');
  assert.equal(textCharacters({text:'C'}), 'C');
  assert.equal(textCharacters({text:{characters:'D'}}), 'D');
  assert.equal(textCharacters({content:'A', text:'C'}), 'A');
  assert.equal(textCharacters(undefined), undefined);
});

test('variable field helpers distinguish text and paint fields', () => {
  assert.equal(isTextVariableField('fontFamily'), true);
  assert.equal(isTextVariableField('fontSize'), true);
  assert.equal(isTextVariableField('lineHeight'), true);
  assert.equal(isTextVariableField('letterSpacing'), true);
  assert.equal(isTextVariableField('width'), false);
  assert.equal(isPaintVariableField('fills'), true);
  assert.equal(isPaintVariableField('fill'), true);
  assert.equal(isPaintVariableField('strokes'), true);
  assert.equal(isPaintVariableField('opacity'), false);
});

test('normalizeBatchOperation accepts {method, params} and common aliases, rejecting missing method', () => {
  assert.deepEqual(
    normalizeBatchOperation({ method: 'set_node_properties', params: { nodeId: '1:2', properties: { opacity: 0.5 } } }),
    { method: 'set_node_properties', params: { nodeId: '1:2', properties: { opacity: 0.5 } } }
  );
  assert.deepEqual(
    normalizeBatchOperation({ tool: 'bind_variable', arguments: { nodeId: '1:2', field: 'fills' } }),
    { method: 'bind_variable', params: { nodeId: '1:2', field: 'fills' } }
  );
  assert.deepEqual(
    normalizeBatchOperation({ name: 'set_text_content', args: { nodeId: '1:2', text: 'Hi' } }),
    { method: 'set_text_content', params: { nodeId: '1:2', text: 'Hi' } }
  );
  assert.throws(() => normalizeBatchOperation({ params: {} }), /requires a non-empty "method"/);
  assert.throws(() => normalizeBatchOperation({ method: 'set_node_properties', params: 'bad' }), /params must be an object/);
  assert.throws(() => normalizeBatchOperation(null), /must be an object/);
});

test('normalizeLineHeight and normalizeLetterSpacing handle numbers, strings, and Figma objects', () => {
  assert.deepEqual(normalizeLineHeight('AUTO'), { unit: 'AUTO' });
  assert.deepEqual(normalizeLineHeight('auto'), { unit: 'AUTO' });
  assert.deepEqual(normalizeLineHeight({ unit: 'AUTO' }), { unit: 'AUTO' });
  assert.deepEqual(normalizeLineHeight(24), { unit: 'PIXELS', value: 24 });
  assert.deepEqual(normalizeLineHeight('24px'), { unit: 'PIXELS', value: 24 });
  assert.deepEqual(normalizeLineHeight('140%'), { unit: 'PERCENT', value: 140 });
  assert.deepEqual(normalizeLineHeight({ unit: 'PERCENT', value: 125 }), { unit: 'PERCENT', value: 125 });
  assert.throws(() => normalizeLineHeight(-1), /non-negative/);

  assert.deepEqual(normalizeLetterSpacing(0), { unit: 'PIXELS', value: 0 });
  assert.deepEqual(normalizeLetterSpacing(-0.2), { unit: 'PIXELS', value: -0.2 });
  assert.deepEqual(normalizeLetterSpacing('-0.12px'), { unit: 'PIXELS', value: -0.12 });
  assert.deepEqual(normalizeLetterSpacing('-2%'), { unit: 'PERCENT', value: -2 });
  assert.deepEqual(normalizeLetterSpacing({ unit: 'PIXELS', value: 0.5 }), { unit: 'PIXELS', value: 0.5 });
  assert.throws(() => normalizeLetterSpacing('wide'), /Invalid letterSpacing/);
});

test('resolveFontStyleFromAvailable matches weights, normalized names, and reports available styles', () => {
  const fonts = [
    { fontName: { family: 'Vezeti', style: 'Regular' } },
    { fontName: { family: 'Vezeti', style: 'Medium' } },
    { fontName: { family: 'Vezeti', style: 'Semi Bold' } },
    { fontName: { family: 'Inter', style: 'Bold' } }
  ];
  assert.deepEqual(resolveFontStyleFromAvailable(fonts, 'vezeti', 'SemiBold'), { family: 'Vezeti', style: 'Semi Bold' });
  assert.deepEqual(resolveFontStyleFromAvailable(fonts, 'Vezeti', 600), { family: 'Vezeti', style: 'Semi Bold' });
  assert.deepEqual(resolveFontStyleFromAvailable(fonts, 'Vezeti', 400), { family: 'Vezeti', style: 'Regular' });
  assert.deepEqual(resolveFontStyleFromAvailable(fonts, 'Vezeti', undefined), { family: 'Vezeti', style: 'Regular' });
  assert.throws(() => resolveFontStyleFromAvailable(fonts, 'Vezeti', 700), /Available styles: Regular, Medium, Semi Bold/);
  assert.throws(() => resolveFontStyleFromAvailable(fonts, 'Veze', 400), /Similar families: Vezeti/);
});

test('normalizeTextRange, normalizePadding, pickFields, and manage_pages commit policy behave safely', () => {
  assert.equal(normalizeTextRange(undefined, undefined, 10), null);
  assert.deepEqual(normalizeTextRange(2, 5, 10), { start: 2, end: 5 });
  assert.deepEqual(normalizeTextRange(undefined, 4, 10), { start: 0, end: 4 });
  assert.throws(() => normalizeTextRange(6, 4, 10), /out of bounds/);

  assert.deepEqual(normalizePadding({ padding: 12 }), { paddingTop: 12, paddingRight: 12, paddingBottom: 12, paddingLeft: 12 });
  assert.deepEqual(normalizePadding({ padding: [8, 16], paddingBottom: 4 }), { paddingTop: 8, paddingRight: 16, paddingBottom: 4, paddingLeft: 16 });
  assert.deepEqual(normalizePadding({ padding: [1, 2, 3, 4] }), { paddingTop: 1, paddingRight: 2, paddingBottom: 3, paddingLeft: 4 });

  assert.deepEqual(
    pickFields({ id: '1:2', type: 'FRAME', name: 'Card', x: 10, fills: [], children: [{ id: '1:3', type: 'TEXT', name: 'Title', fontSize: 16, x: 0 }] }, ['fills', 'children']),
    { id: '1:2', type: 'FRAME', name: 'Card', fills: [], children: [{ id: '1:3', type: 'TEXT', name: 'Title' }] }
  );

  assert.equal(shouldCommit('manage_pages', { action: 'list' }), false);
  assert.equal(shouldCommit('manage_pages', { action: 'switch' }), false);
  assert.equal(shouldCommit('manage_pages', { action: 'create' }), true);
  assert.equal(shouldCommit('manage_pages', { action: 'rename' }), true);
  assert.equal(isMutating('create_style'), true);
  assert.equal(isMutating('create_svg'), true);
  assert.equal(isMutating('get_library_variables'), false);
  assert.equal(shouldCommit('get_library_variables', {}), false);
});

test('library variable filtering normalizes types, matches collection/name, and bounds limits', () => {
  assert.equal(normalizeVariableResolvedType(undefined), undefined);
  assert.equal(normalizeVariableResolvedType('color'), 'COLOR');
  assert.equal(normalizeVariableResolvedType('FLOAT'), 'FLOAT');
  assert.throws(() => normalizeVariableResolvedType('IMAGE'), /BOOLEAN, COLOR, FLOAT, or STRING/);

  assert.equal(clampLibraryVariableLimit(undefined), 100);
  assert.equal(clampLibraryVariableLimit(0), 1);
  assert.equal(clampLibraryVariableLimit(999), 500);
  assert.equal(clampLibraryVariableLimit(25.9), 25);

  const collections = [
    { name: 'Primitives', libraryName: 'Design System', key: 'c1' },
    { name: 'Yellow', libraryName: 'Brand Colors', key: 'c2' }
  ];
  assert.deepEqual(filterLibraryCollections(collections, 'brand').map(c => c.key), ['c2']);
  assert.deepEqual(filterLibraryCollections(collections, '/^prim/').map(c => c.key), ['c1']);
  assert.throws(() => filterLibraryCollections([], '/[/'), /valid regular expression/);

  const entries = [
    { collection: 'Yellow', libraryName: 'Brand Colors', name: 'Color/Yellow/500', key: 'k1', resolvedType: 'COLOR' },
    { collection: 'Yellow', libraryName: 'Brand Colors', name: 'Color/Yellow/800', key: 'k2', resolvedType: 'COLOR' },
    { collection: 'Primitives', libraryName: 'Design System', name: 'Spacing/4', key: 'k3', resolvedType: 'FLOAT' },
    { collection: 'Yellow', libraryName: 'Brand Colors', name: '900', key: 'k4', resolvedType: 'COLOR' }
  ];
  assert.deepEqual(
    filterLibraryVariables(entries, { query: 'Color/Yellow/500', resolvedType: 'color' }),
    { total: 1, returned: 1, truncated: false, variables: [entries[0]] }
  );
  assert.deepEqual(
    filterLibraryVariables(entries, { query: 'Yellow/900' }).variables.map(v => v.key),
    ['k4']
  );
  assert.deepEqual(
    filterLibraryVariables(entries, { resolvedType: 'COLOR', limit: 2 }),
    { total: 3, returned: 2, truncated: true, variables: [entries[0], entries[1]] }
  );
  assert.throws(() => filterLibraryVariables([], { query: '/(a+)+/' }), /expensive/);
});

test('resolveInstancePosition places page instances next to same-page components unless parentId or coordinates override', () => {
  const anchorBox = { x: 100, y: 200, width: 120, height: 48 };
  assert.deepEqual(
    resolveInstancePosition({ isCurrentPageParent: true, samePage: true, anchorBox }),
    { x: 244, y: 200 }
  );
  assert.deepEqual(
    resolveInstancePosition({ x: 500, isCurrentPageParent: true, samePage: true, anchorBox }),
    { x: 500, y: 200 }
  );
  assert.deepEqual(
    resolveInstancePosition({ x: 10, y: 20, isCurrentPageParent: false, samePage: true, anchorBox }),
    { x: 10, y: 20 }
  );
  assert.deepEqual(
    resolveInstancePosition({ isCurrentPageParent: false, samePage: true, anchorBox }),
    {}
  );
  assert.deepEqual(
    resolveInstancePosition({ isCurrentPageParent: true, samePage: false, anchorBox }),
    {}
  );
});
