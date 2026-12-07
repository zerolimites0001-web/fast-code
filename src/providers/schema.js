// Normalize JSON Schema dialect features before sending tool declarations to providers.
// A number of provider APIs accept only an inline schema and reject $ref/$defs.
function resolvePointer(root, pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('#/')) return undefined;
  const parts = pointer.slice(2).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let value = root;
  for (const part of parts) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

/** Inline local JSON Schema references and remove definition containers. */
export function inlineSchemaRefs(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const root = schema;

  function visit(value, refStack = new Set()) {
    if (Array.isArray(value)) return value.map((item) => visit(item, refStack));
    if (!value || typeof value !== 'object') return value;

    if (typeof value.$ref === 'string') {
      const ref = value.$ref;
      const target = resolvePointer(root, ref);
      const siblings = Object.fromEntries(Object.entries(value).filter(([key]) => key !== '$ref'));
      // A recursive or external reference cannot be represented inline. Leave an
      // unconstrained schema at that point instead of sending unsupported syntax.
      const expanded = target && !refStack.has(ref)
        ? visit(target, new Set([...refStack, ref]))
        : {};
      return { ...(expanded && typeof expanded === 'object' ? expanded : {}), ...visit(siblings, refStack) };
    }

    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === '$defs' || key === 'definitions') continue;
      out[key] = visit(child, refStack);
    }
    return out;
  }

  return visit(schema);
}

const GEMINI_SCHEMA_FIELDS = new Set([
  'type', 'format', 'description', 'nullable', 'enum', 'items', 'properties', 'required',
  'propertyOrdering', 'minimum', 'maximum', 'minItems', 'maxItems', 'minProperties',
  'maxProperties', 'minLength', 'maxLength', 'pattern', 'anyOf',
]);

/**
 * Gemini's Schema API supports a smaller vocabulary than JSON Schema. Resolve
 * local references first, then recursively retain only the supported fields.
 */
export function sanitizeSchemaForGemini(schema) {
  const expanded = inlineSchemaRefs(schema);

  function sanitize(value) {
    if (Array.isArray(value)) return value.map(sanitize);
    if (!value || typeof value !== 'object') return value;

    const source = { ...value };
    const out = {};
    if (Array.isArray(source.type)) {
      const types = source.type.filter((type) => type !== 'null');
      if (types.length < source.type.length) out.nullable = true;
      delete source.type;
      if (types.length === 1) source.type = types[0];
      else if (types.length > 1) source.anyOf = types.map((type) => ({ type }));
    }

    for (const [key, child] of Object.entries(source)) {
      if (!GEMINI_SCHEMA_FIELDS.has(key)) continue;
      if (key === 'properties' && child && typeof child === 'object' && !Array.isArray(child)) {
        out.properties = Object.fromEntries(Object.entries(child).map(([name, property]) => [name, sanitize(property)]));
      } else if (key === 'anyOf' && Array.isArray(child)) {
        const variants = child.map(sanitize);
        const nonNullVariants = variants.filter((variant) => variant?.type !== 'null');
        if (nonNullVariants.length !== variants.length) out.nullable = true;
        if (nonNullVariants.length) out.anyOf = nonNullVariants;
      } else {
        out[key] = sanitize(child);
      }
    }
    return out;
  }

  return sanitize(expanded);
}
