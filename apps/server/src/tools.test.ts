import test from 'node:test';
import assert from 'node:assert/strict';
import { tools } from './tools.js';
import { validateToolArguments, type JsonSchema } from './validate.js';

const byName = (name: string) => tools.find(t => t.name === name);
const required = (name: string) => (byName(name)?.inputSchema as {required?: string[]}).required ?? [];

test('toolset includes the editing parity tools', () => {
  for (const name of ['set_gradient_fill', 'set_effects', 'set_stroke_properties', 'set_node_visibility', 'save_screenshots']) {
    assert.ok(byName(name), `${name} is defined`);
  }
});

test('toolset includes the search and session tools', () => {
  for (const name of ['find_nodes', 'find_text', 'get_path', 'undo', 'redo', 'get_changes', 'clear_changes', 'extract_design_tokens']) {
    assert.ok(byName(name), `${name} is defined`);
  }
});

test('set_gradient_fill requires nodeId and gradientStops', () => {
  const schema = byName('set_gradient_fill')!.inputSchema as {properties: Record<string, {enum?: string[]}>};
  assert.deepEqual(required('set_gradient_fill').sort(), ['gradientStops', 'nodeId']);
  assert.deepEqual(schema.properties.gradientType?.enum, ['LINEAR', 'RADIAL', 'ANGULAR', 'DIAMOND']);
  assert.deepEqual(schema.properties.target?.enum, ['fill', 'stroke']);
});

test('set_effects requires nodeId and effects', () => {
  const schema = byName('set_effects')!.inputSchema as {properties: Record<string, {enum?: string[]; items?: {properties: {type: {enum: string[]}}}; properties?: Record<string, {enum?: string[]}>}>};
  assert.deepEqual(required('set_effects').sort(), ['effects', 'nodeId']);
  assert.deepEqual(schema.properties.effects.items?.properties.type.enum, ['DROP_SHADOW', 'INNER_SHADOW', 'LAYER_BLUR', 'BACKGROUND_BLUR']);
});

test('set_stroke_properties requires nodeId and validates enums', () => {
  const schema = byName('set_stroke_properties')!.inputSchema as {properties: Record<string, {enum?: string[]}>};
  assert.deepEqual(required('set_stroke_properties'), ['nodeId']);
  assert.deepEqual(schema.properties.strokeAlign?.enum, ['INSIDE', 'OUTSIDE', 'CENTER']);
  assert.deepEqual(schema.properties.strokeCap?.enum, ['NONE', 'ROUND', 'SQUARE', 'ARROW_LINES', 'ARROW_EQUILATERAL']);
  assert.deepEqual(schema.properties.strokeJoin?.enum, ['MITER', 'BEVEL', 'ROUND']);
});

test('style tools can filter and rename local styles', () => {
  const getStyles = byName('get_styles')!.inputSchema as {properties: Record<string, {enum?: string[]; type?: string}>};
  assert.deepEqual(getStyles.properties.type?.enum, ['PAINT', 'TEXT', 'EFFECT', 'GRID']);
  assert.equal(getStyles.properties.query?.type, 'string');
  const rename = byName('rename_style')!.inputSchema as {properties: Record<string, {enum?: string[]}>};
  assert.deepEqual(required('rename_style'), ['newName']);
  assert.deepEqual(rename.properties.type?.enum, ['PAINT', 'TEXT', 'EFFECT', 'GRID']);
});

test('search tools require a query', () => {
  assert.deepEqual(required('find_nodes').sort(), ['query']);
  assert.deepEqual(required('find_text').sort(), ['query']);
});

test('save_screenshots requires nodeIds and bounds its scale', () => {
  assert.deepEqual(required('save_screenshots').sort(), ['nodeIds']);
  const scale = (byName('save_screenshots')!.inputSchema as {properties: Record<string, {minimum?: number; maximum?: number}>}).properties.scale;
  assert.equal(scale.minimum, 0.1);
  assert.equal(scale.maximum, 4);
});

test('bind_variable and batch schemas expose unbinding, paintIndex, and {method, params}', () => {
  const bind = byName('bind_variable')!.inputSchema as {properties: Record<string, {type?: string | string[]}>};
  assert.deepEqual(required('bind_variable').sort(), ['field', 'nodeId']);
  assert.equal(bind.properties.unbind?.type, 'boolean');
  assert.equal(bind.properties.paintIndex?.type, 'number');

  const batch = byName('batch')!.inputSchema as {properties: {continueOnError?: {type?: string}; operations: {items: {properties: Record<string, {type?: string}>; required?: string[]}}}};
  assert.equal(batch.properties.continueOnError?.type, 'boolean');
  assert.equal(batch.properties.operations.items.properties.method?.type, 'string');
  assert.equal(batch.properties.operations.items.properties.params?.type, 'object');
  assert.deepEqual(batch.properties.operations.items.required, ['method']);
});

test('new parity tools and expanded schemas are registered', () => {
  for (const name of ['create_style', 'update_style', 'create_svg', 'boolean_operation', 'get_components', 'reset_instance_overrides', 'manage_pages']) {
    assert.ok(byName(name), `${name} is defined`);
  }
  assert.deepEqual(required('create_style').sort(), ['name', 'type']);
  assert.deepEqual(required('create_svg'), ['svg']);
  assert.deepEqual(required('boolean_operation').sort(), ['nodeIds', 'operation']);
  assert.deepEqual(required('reset_instance_overrides'), ['nodeId']);
  assert.deepEqual(required('manage_pages'), ['action']);

  const setText = byName('set_text_properties')!.inputSchema as {properties: {properties: {properties: Record<string, unknown>}}};
  for (const prop of ['textStyleId', 'fillStyleId', 'fontFamily', 'fontWeight', 'lineHeight', 'letterSpacing', 'unbindVariables', 'start', 'end']) {
    assert.ok(prop in setText.properties.properties.properties, `set_text_properties documents ${prop}`);
  }
});

test('set_text_properties and set_node_properties accept flexible color objects and casing', () => {
  const setTextSchema = byName('set_text_properties')!.inputSchema as JsonSchema;
  assert.equal(
    validateToolArguments(setTextSchema, {
      nodeId: '1:2',
      properties: { color: { r: 0.1, g: 0.2, b: 0.3 }, textAlignHorizontal: 'center', fontWeight: 'SemiBold' }
    }),
    null
  );
  const setNodeSchema = byName('set_node_properties')!.inputSchema as JsonSchema;
  assert.equal(
    validateToolArguments(setNodeSchema, {
      nodeId: '1:2',
      properties: { fillStyleId: 'S:123', layoutAlign: 'stretch', minWidth: null }
    }),
    null
  );
});

test('get_library_variables is registered with filter options and bounds', () => {
  const def = byName('get_library_variables');
  assert.ok(def, 'get_library_variables is defined');
  const schema = def.inputSchema as JsonSchema;
  const props = schema.properties as Record<string, { type?: string; enum?: string[]; minimum?: number; maximum?: number }>;
  assert.deepEqual(required('get_library_variables'), []);
  assert.equal(props.collection?.type, 'string');
  assert.equal(props.query?.type, 'string');
  assert.deepEqual(props.resolvedType?.enum, ['BOOLEAN', 'COLOR', 'FLOAT', 'STRING']);
  assert.equal(props.limit?.minimum, 1);
  assert.equal(props.limit?.maximum, 500);
  assert.equal(validateToolArguments(schema, { collection: 'Yellow', query: '500', resolvedType: 'COLOR', limit: 50 }), null);
  assert.match(validateToolArguments(schema, { resolvedType: 'VECTOR' }) ?? '', /must be one of/);
  assert.match(validateToolArguments(schema, { limit: 0 }) ?? '', /at least 1/);
});
