import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import type { SchemaInput } from '@tanstack/ai';
import { Schema } from 'effect';
import type { ConnectionArguments } from './tools.ts';

// The check of a Connection call's arguments against the input schema its
// server lists (docs/configuration.md, "The tools the Agent sees"). It only
// reads the arguments: nothing is coerced and no default is filled in. A
// schema that cannot be checked refuses nothing.

/** The most characters of what does not fit that a failed call names. */
const maxProblemCharacters = 1000;

/** What of `args` does not fit the tool's listed schema, or none. */
export type InputCheck = (
  listed: {
    readonly connection: string;
    readonly tool: string;
    readonly inputSchema: SchemaInput;
  },
  args: ConnectionArguments,
) => string | undefined;

type Validate = (args: ConnectionArguments) => string | undefined;

type ValidatorSchema = Parameters<AjvJsonSchemaValidator['getValidator']>[0];

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const isJsonObject = Schema.is(Schema.JsonObject);

/**
 * The keywords Odin checks. Each value of a call meets each of them once at
 * most, so nesting does not multiply the work, though a long `enum` is read
 * again for each item. Every other keyword is left to the server: a union can
 * multiply the work at each level, a pattern can hold up the process, and the
 * validator reads some keywords more strictly than a server may.
 */
const checkedKeywords = new Set([
  'type',
  'nullable',
  'enum',
  'const',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'prefixItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
]);
/** The keywords a `$ref` is resolved by. */
const placeKeywords = new Set(['$schema', '$id', '$anchor', '$defs', 'definitions']);
/** The keywords whose value holds schemas by names the server chose. */
const namedSchemas = new Set(['properties', '$defs', 'definitions']);

/** Whether a `$ref` names a whole map of schemas, which is no schema itself. */
const namesMap = (ref: Schema.Json) =>
  typeof ref === 'string' &&
  namedSchemas.has(decodeURIComponent(ref.slice(ref.lastIndexOf('/') + 1)));

/** Whether the validator reads a checked keyword as every server does. */
function readsAlike(keyword: string, value: Schema.Json, schema: Schema.JsonObject): boolean {
  switch (keyword) {
    case 'additionalProperties': {
      const { properties } = schema;
      return (
        !('patternProperties' in schema) &&
        !(isJsonObject(properties) && Object.hasOwn(properties, '__proto__'))
      );
    }
    // It compares two objects by their `constructor` too.
    case 'enum':
      return !(Array.isArray(value) && value.some((item) => typeof item === 'object' && item));
    case 'const':
      return typeof value !== 'object' || value === null;
    default:
      return true;
  }
}

/**
 * The part of a listed schema that Odin checks. It only leaves keywords out,
 * so a call refused under it does not fit the listed schema either.
 */
function checkedPart(schema: Schema.Json): Schema.Json {
  if (Array.isArray(schema)) {
    return schema.map(checkedPart);
  }
  if (!isJsonObject(schema)) {
    return schema;
  }
  // Drafts differ on the keywords beside a `$ref`.
  const isKept = ([keyword, value]: readonly [string, Schema.Json]) =>
    placeKeywords.has(keyword) ||
    ('$ref' in schema
      ? keyword === '$ref' && !namesMap(value)
      : checkedKeywords.has(keyword) && readsAlike(keyword, value, schema));
  return Object.fromEntries(
    Object.entries(schema)
      .filter(isKept)
      .map(([keyword, value]) => {
        if (!namedSchemas.has(keyword) || !isJsonObject(value)) {
          return [keyword, checkedPart(value)];
        }
        // The validator would find an absent `constructor` on the object's prototype.
        const entries = Object.entries(value).map(([name, inner]) => [
          name,
          keyword === 'properties' && name in Object.prototype ? true : checkedPart(inner),
        ]);
        return [keyword, Object.fromEntries(entries)];
      }),
  );
}

/**
 * The checked part of the schema, as JSON text, as a validator of its own. One
 * validator for several schemas would reuse a compiled one by its `$id`.
 * Throws when it cannot check it.
 */
function compile(listed: string): Validate {
  const schema = decodeJson(listed);
  if (!isJsonObject(schema)) {
    throw new Error('it is not an object.');
  }
  const checked: ValidatorSchema = Object.fromEntries(Object.entries(checkedPart(schema) ?? {}));
  const validate = new AjvJsonSchemaValidator().getValidator(checked);
  return (args) => validate(args).errorMessage;
}

/**
 * A check that compiles each schema it can check once while it stays the same,
 * and warns once for each tool whose schema it cannot check.
 */
export function inputCheck(): InputCheck {
  const compiled = new Map<string, { readonly schema: string; readonly validate: Validate }>();
  const warned = new Set<string>();
  return ({ connection, tool, inputSchema }, args) => {
    const key = `${connection}_${tool}`;
    const schema = JSON.stringify(inputSchema);
    let known = compiled.get(key);
    try {
      if (known?.schema !== schema) {
        known = { schema, validate: compile(schema) };
        compiled.set(key, known);
      }
      const problem = known.validate(args);
      return problem === undefined || problem.length <= maxProblemCharacters
        ? problem
        : `${problem.slice(0, maxProblemCharacters)}…`;
    } catch (error) {
      if (!warned.has(key)) {
        warned.add(key);
        console.error(
          `Odin cannot check calls to the tool ${tool} of the Connection ${connection} against its input schema, so they go to the Policy unchecked: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return undefined;
    }
  };
}
