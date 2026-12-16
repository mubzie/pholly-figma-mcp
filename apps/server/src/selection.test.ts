import test from 'node:test';
import assert from 'node:assert/strict';
import { maxSelectionIds, sanitizeSelection } from './selection.js';

test('ignores missing or empty selections', () => {
  assert.equal(sanitizeSelection(undefined), undefined);
  assert.equal(sanitizeSelection(null), undefined);
  assert.equal(sanitizeSelection([]), undefined);
  assert.equal(sanitizeSelection({ count: 0, nodeIds: ['1:2'] }), undefined);
});

test('clamps counts and caps the shared node ids', () => {
  const ids = Array.from({ length: maxSelectionIds + 25 }, (_, index) => `1:${index}`);
  const selection = sanitizeSelection({ count: 5_000_000, nodeIds: ids, pageId: '0:1' });
  assert.ok(selection);
  assert.equal(selection.count, 1_000_000);
  assert.equal(selection.nodeIds.length, maxSelectionIds);
  assert.equal(selection.truncated, true);
  assert.equal(selection.pageId, '0:1');
});

test('drops unsafe node ids and invalid page ids', () => {
  const selection = sanitizeSelection({
    count: 3,
    nodeIds: ['1:2', 'bad id', '1:2\nignored', '3:4'],
    pageId: '0:1\nignored'
  });
  assert.ok(selection);
  assert.deepEqual(selection.nodeIds, ['1:2', '3:4']);
  assert.equal(selection.truncated, true);
  assert.equal(selection.pageId, undefined);
});

test('marks a selection truncated when the shared ids are incomplete', () => {
  const selection = sanitizeSelection({ count: 2, nodeIds: ['1:2'] });
  assert.ok(selection);
  assert.equal(selection.truncated, true);
});
