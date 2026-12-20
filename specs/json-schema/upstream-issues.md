# Upstream issues for ts-json-schema-generator (ready to file)

Three bug reports for https://github.com/vega/ts-json-schema-generator/issues/new?template=bug_report.yml,
one per issue in [generator-issues.md](./generator-issues.md). Each section follows the fields of the
upstream `bug_report.yml` template, so the parts can be pasted field by field.

All three were verified on 2026-12-20 with the CLI and default options (no config, no custom parsers):

- 2.10.0 (the version the ECharts prototype pins),
- 3.0.0 (latest release),
- 3.1.0-next.0 (latest prerelease, `npm i ts-json-schema-generator@next`).

`tsc --strict` compiles all three repro files, including the example values in them.

**Before filing, check these possibly related issues.** Their bodies could not be read from the session that
wrote this file, only their titles. The upstream template asks to add to an existing issue if it is the same bug.

| Issue here | Possibly related upstream | Title |
| --- | --- | --- |
| 1 | #1276 (closed) | Recursive types with Omit types leads to Reference Type Not Set Yet error since v1.0.0 |
| 1 | #192 (closed) | Error: Reference type not set yet |
| 1 | #2234 (closed) | Incomplete schema generation: Intersections of two mapped types drop the first half of the structure |
| 2 | #1974 (open) | Invalid index in type |
| 3 | none found | searches for `ArrayLike` returned nothing |

---

## Issue 1

**Title:** `Omit` inside a reference cycle silently drops inherited properties (output depends on traversal order)

**ts-json-schema-generator version:** 3.0.0 (also 2.10.0)

**Does the bug also occur on the latest prerelease?** Yes (3.1.0-next.0)

**Playground link or minimal example:**

```ts
interface Base {
    id?: string;
    left?: number;
    textContent?: Omit<TextOption, 'clipPath'>;
}
interface Displayable extends Base {
    z?: number;
}
export interface TextOption extends Omit<Displayable, 'textContent'> {
    type?: 'text';
    clipPath?: boolean;
}
export interface Root {
    base?: Base;
}
```

**Additional steps to reproduce:**

```sh
npx ts-json-schema-generator -p issue1.ts -t Root
npx ts-json-schema-generator -p issue1.ts -t TextOption
```

**Actual output:**

With `-t Root`, `base.textContent` only has `type` and `z`. `id` and `left`, which `TextOption` inherits from
`Base`, are missing:

```json
"textContent": {
  "additionalProperties": false,
  "properties": {
    "type": { "const": "text", "type": "string" },
    "z": { "type": "number" }
  },
  "type": "object"
}
```

With `-t TextOption` the same type is complete (`clipPath`, `id`, `left`, `type`, `z`). The result depends on
which type the traversal reaches first. No error or warning is printed.

**Expected output:**

`base.textContent` has `id`, `left`, `type` and `z`: every property of `TextOption` except `clipPath`. That is
what TypeScript resolves `Omit<TextOption, 'clipPath'>` to.

```json
"textContent": {
  "additionalProperties": false,
  "properties": {
    "id": { "type": "string" },
    "left": { "type": "number" },
    "type": { "const": "text", "type": "string" },
    "z": { "type": "number" }
  },
  "type": "object"
}
```

**Analysis (optional, for the description):**

The cycle is `Base` → `textContent: Omit<TextOption>` → `TextOption extends Omit<Displayable>` →
`Displayable extends Base`, while `Base` is still being parsed.

- `CircularReferenceNodeParser` returns an empty `ReferenceType` for `Base` because it is still being parsed.
- The mapped type behind `Omit` gets its keys from `getTypeKeys` (`src/Utils/typeKeys.ts`). It calls
  `derefType`, which only follows a `ReferenceType` when `hasType()` is true (`src/Utils/derefType.ts`).
- The unresolved reference is not an object, union or intersection, so `getTypeKeys` returns `[]`. Every key
  inherited from `Base` is lost.

Possible fixes:

- defer mapped types whose source is an unresolved reference until the cycle is closed;
- or compute the key set of `Omit`/`Pick` with the checker
  (`checker.getPropertiesOfType(checker.getTypeFromTypeNode(node))`), which is cycle-safe;
- at least, throw or warn instead of emitting an incomplete object.

---

## Issue 2

**Title:** `T['key']` becomes `never` when the type argument lacks an optional key of the constraint, so the property disappears

**ts-json-schema-generator version:** 3.0.0 (also 2.10.0)

**Does the bug also occur on the latest prerelease?** Yes (3.1.0-next.0)

**Playground link or minimal example:**

```ts
interface MixinBase { emphasis?: unknown; select?: unknown; }
interface StatesOption<S, M extends MixinBase> {
    select?: S & M['select'] & { disabled?: boolean };
}
interface NoSelectMixin { emphasis?: { scale?: boolean }; }
export interface ScatterOption extends StatesOption<{ color?: string }, NoSelectMixin> {
    type?: 'scatter';
}

// tsc accepts / rejects:
export const ok: ScatterOption = { select: { color: 'red', disabled: true } };
// @ts-expect-error color must be a string
export const bad: ScatterOption = { select: { color: 1 } };
```

**Additional steps to reproduce:**

```sh
npx ts-json-schema-generator -p issue2.ts -t ScatterOption
```

**Actual output:**

`select` is missing entirely. No error or warning is printed.

```json
"ScatterOption": {
  "additionalProperties": false,
  "properties": {
    "type": { "const": "scatter", "type": "string" }
  },
  "type": "object"
}
```

**Expected output:**

TypeScript resolves `NoSelectMixin['select']` to `unknown`: the key is missing in the argument, but the
constraint `MixinBase` declares it as optional `unknown`. The intersection therefore reduces to
`{ color?: string } & { disabled?: boolean }`. `tsc` accepts `ok` and rejects `bad` above.

```json
"ScatterOption": {
  "additionalProperties": false,
  "properties": {
    "select": {
      "additionalProperties": false,
      "properties": {
        "color": { "type": "string" },
        "disabled": { "type": "boolean" }
      },
      "type": "object"
    },
    "type": { "const": "scatter", "type": "string" }
  },
  "type": "object"
}
```

**Analysis (optional, for the description):**

`IndexedAccessTypeNodeParser.createType` returns `NeverType` when `getTypeByKey` finds no property for a
literal index. The comment there says this is intended ("treat it as never so optional properties are dropped
instead of throwing"). `IntersectionNodeParser` then turns the whole intersection into `never`, and the
property is removed.

Possible fix: when the object type is a type parameter and the key is missing from the argument but present
in the constraint, use the constraint's property type (`unknown` here). In an intersection, `unknown` should
act as the identity. `never` is only right when the constraint lacks the key as well.

---

## Issue 3

**Title:** `ArrayLike<T>` is emitted as an object schema that rejects arrays

**ts-json-schema-generator version:** 3.0.0 (also 2.10.0)

**Does the bug also occur on the latest prerelease?** Yes (3.1.0-next.0)

**Playground link or minimal example:**

```ts
export interface DataOption {
    data?: ArrayLike<number>;
}

// tsc accepts both:
export const fromArray: DataOption = { data: [1, 2, 3] };
export const fromObject: DataOption = { data: { length: 2, 0: 1, 1: 2 } };
```

**Additional steps to reproduce:**

```sh
npx ts-json-schema-generator -p issue3.ts -t DataOption
```

Validating with ajv 8: `{"data": [1, 2, 3]}` is rejected and `{"data": {"length": 2, "0": 1, "1": 2}}` is
accepted.

**Actual output:**

```json
"data": {
  "additionalProperties": false,
  "patternProperties": {
    "^-?[0-9]+(\\.[0-9]+)?$": { "type": "number" }
  },
  "properties": {
    "length": { "type": "number" }
  },
  "required": ["length"],
  "type": "object"
}
```

Only the array-like object form is covered. A JSON array is not `"type": "object"`, so every array is
rejected, even though arrays are the most common value of `ArrayLike<T>`.

**Expected output:**

Both forms that TypeScript accepts and JSON can express: arrays and array-like objects. The structural form
should be kept and the array form added:

```json
"data": {
  "anyOf": [
    { "type": "array", "items": { "type": "number" } },
    {
      "additionalProperties": false,
      "patternProperties": {
        "^-?[0-9]+(\\.[0-9]+)?$": { "type": "number" }
      },
      "properties": {
        "length": { "type": "number" }
      },
      "required": ["length"],
      "type": "object"
    }
  ]
}
```

**Analysis (optional, for the description):**

`ArrayLike` is an interface in `lib.es5.d.ts` (`length` plus a numeric index signature). It is translated
structurally like any user interface, while `Array` and `ReadonlyArray` already get special handling.

Mapping `ArrayLike<T>` to the array form only would be simpler, but it is not correct as a default: it would
reject array-like objects, which are valid JSON and accepted by `tsc`. An opt-in config flag that normalizes
`ArrayLike<T>` to the array form could still help schemas that describe JSON data, where array-like objects
are not a real use case.
