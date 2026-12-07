import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineSchemaRefs, sanitizeSchemaForGemini } from '../src/providers/schema.js';

test('Gemini schemas inline nested refs inside anyOf/items and remove unsupported JSON Schema keys', () => {
  const schema = {
    type: 'object',
    $defs: {
      Entry: {
        type: 'object',
        properties: {
          value: {
            anyOf: [
              { type: 'array', items: { $ref: '#/$defs/Value' } },
              { type: 'null' },
            ],
          },
        },
        additionalProperties: false,
      },
      Value: { type: 'string', description: 'a value', default: 'x', $schema: 'ignored' },
    },
    properties: {
      entries: { type: 'array', items: { $ref: '#/$defs/Entry' } },
    },
    required: ['entries'],
  };

  assert.deepEqual(sanitizeSchemaForGemini(schema), {
    type: 'object',
    properties: {
      entries: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            value: {
              nullable: true,
              anyOf: [{ type: 'array', items: { type: 'string', description: 'a value' } }],
            },
          },
        },
      },
    },
    required: ['entries'],
  });
});

test('Gemini translates JSON Schema null unions to nullable schemas', () => {
  assert.deepEqual(sanitizeSchemaForGemini({
    properties: {
      name: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      count: { type: ['integer', 'null'] },
    },
  }), {
    properties: {
      name: { nullable: true, anyOf: [{ type: 'string' }] },
      count: { nullable: true, type: 'integer' },
    },
  });
});

test('general provider schemas inline refs and remove definition containers', () => {
  const schema = {
    type: 'object',
    $defs: { Text: { type: 'string', minLength: 2 } },
    properties: { name: { $ref: '#/$defs/Text', description: 'Name' } },
  };
  assert.deepEqual(inlineSchemaRefs(schema), {
    type: 'object',
    properties: { name: { type: 'string', minLength: 2, description: 'Name' } },
  });
});

test('unresolvable and recursive refs do not leak unsupported references or recurse forever', () => {
  const schema = {
    $defs: { Node: { type: 'object', properties: { child: { $ref: '#/$defs/Node' } } } },
    properties: {
      node: { $ref: '#/$defs/Node' },
      external: { $ref: 'https://example.invalid/schema.json' },
    },
  };
  const result = inlineSchemaRefs(schema);
  assert.deepEqual(result, {
    properties: {
      node: { type: 'object', properties: { child: {} } },
      external: {},
    },
  });
});
