// Minimal JSON-schema validator (type, enum, required, properties, items, min/max, additionalProperties) so the Worker needs no dependencies.
export function validate(schema, value, path = "$") {
  const errors = [];
  const add = msg => errors.push(`${path}: ${msg}`);
  if (schema.enum) return schema.enum.includes(value) ? errors : [`${path}: not an allowed value`];
  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path}: expected object`];
      for (const key of schema.required || []) if (!(key in value)) add(`missing ${key}`);
      for (const [key, sub] of Object.entries(schema.properties || {})) if (key in value) errors.push(...validate(sub, value[key], `${path}.${key}`));
      if (schema.additionalProperties === false) for (const key of Object.keys(value)) if (!(key in (schema.properties || {}))) add(`unexpected ${key}`);
      return errors;
    }
    case "array": {
      if (!Array.isArray(value)) return [`${path}: expected array`];
      if (schema.minItems !== undefined && value.length < schema.minItems) add(`needs at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && value.length > schema.maxItems) add(`allows at most ${schema.maxItems} items`);
      value.forEach((v, i) => errors.push(...validate(schema.items || {}, v, `${path}[${i}]`)));
      return errors;
    }
    case "string":
      if (typeof value !== "string") return [`${path}: expected string`];
      if (schema.minLength !== undefined && value.trim().length < schema.minLength) add("too short");
      if (schema.maxLength !== undefined && value.length > schema.maxLength) add("too long");
      return errors;
    case "integer":
      if (!Number.isInteger(value)) return [`${path}: expected integer`];
      if (schema.minimum !== undefined && value < schema.minimum) add("too small");
      if (schema.maximum !== undefined && value > schema.maximum) add("too large");
      return errors;
    default:
      return errors;
  }
}

const NAME_MAPS = new Set(["properties", "$defs", "definitions"]);
const LITERALS = new Set(["enum", "required", "const", "default", "examples"]);

/**
 * Removes the given JSON-Schema keywords from every schema node. Keys under "properties"/"$defs"/"definitions" are
 * NAMES chosen by the schema author, not keywords, so they are always kept (a field called "title" must survive,
 * otherwise "required" would name a property that no longer exists). Literal values (enum, required, const...) are copied as-is.
 */
export function stripKeywords(schema, drop) {
  const node = n => {
    if (Array.isArray(n)) return n.map(node);
    if (!n || typeof n !== "object") return n;
    const out = {};
    for (const [k, v] of Object.entries(n)) {
      if (drop.has(k)) continue;
      if (NAME_MAPS.has(k) && v && typeof v === "object" && !Array.isArray(v)) out[k] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, node(sub)]));
      else if (LITERALS.has(k)) out[k] = structuredClone(v);
      else out[k] = node(v);
    }
    return out;
  };
  return node(schema);
}

/** Adds an explicit "type" to untyped all-string enums (Gemini wants typed enums); the full schema is unaffected. */
function typeEnums(n) {
  if (Array.isArray(n)) return n.map(typeEnums);
  if (!n || typeof n !== "object") return n;
  const out = {};
  for (const [k, v] of Object.entries(n)) {
    if (NAME_MAPS.has(k) && v && typeof v === "object" && !Array.isArray(v)) out[k] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, typeEnums(sub)]));
    else out[k] = LITERALS.has(k) ? v : typeEnums(v);
  }
  if (Array.isArray(out.enum) && out.enum.length && out.enum.every(x => typeof x === "string") && !out.type) out.type = "string";
  return out;
}

/** The schema sent to Gemini omits keywords its structured-output mode may not accept; the full schema still validates the reply. */
export function forGemini(schema) {
  return typeEnums(stripKeywords(schema, new Set(["$schema", "title", "minLength", "maxLength"])));
}

export function strings(value) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

/** Rules shared with the daily pipeline: unsupported claim wording and infeasible scope. Returns a list of problems. */
export function qualityProblems(idea, cfg) {
  const text = strings(idea).join(" ");
  const problems = [];
  if (cfg.claimPatterns.some(p => new RegExp(p, "i").test(text))) problems.push("unsupported claim wording");
  if (cfg.infeasibleTerms.some(t => text.toLowerCase().includes(t))) problems.push("scope not feasible for a student team");
  if (idea.months_min > idea.months_max) problems.push("duration range is reversed");
  if (idea.difficulty === "Beginner" && idea.months_max > 4) problems.push("duration does not match difficulty");
  if (idea.difficulty === "Advanced" && idea.months_max < 4) problems.push("duration does not match difficulty");
  if (new Set(idea.architecture.map(s => s.toLowerCase())).size < 3) problems.push("architecture steps are not distinct");
  return problems;
}
