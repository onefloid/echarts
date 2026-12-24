# ts-json-schema-generator: issues found while generating the ECharts option schema

Handoff for whoever reports these upstream (https://github.com/vega/ts-json-schema-generator) or contributes
fixes. Every issue below was reproduced with **ts-json-schema-generator 2.10.0** (which bundles TypeScript
6.0.3) and a minimal file, without any of the ECharts-specific parsers. All three still reproduce on **3.0.0**
(latest release) and **3.1.0-next.0** (latest prerelease). Ready-to-file bug reports, following the upstream
issue template: [upstream-issues.md](./upstream-issues.md).

Common thread: in all three cases the generator produces a schema that **rejects values TypeScript accepts**,
and it does so **silently**: no error, no warning, the property or the array form simply disappears.

In the ECharts prototype each issue is worked around by a custom node parser in `build/schema/parsers.js`
(see ADR-0015 in [decisions.md](./decisions.md)). The workarounds ask the TypeScript checker for the resolved
type. That is fine for one project but not a general fix.

## How to reproduce

`repro.ts`:

```ts
// Issue 1: Omit inside a reference cycle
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

// Issue 2: indexed access on a type parameter whose argument lacks the key
interface MixinBase { emphasis?: unknown; select?: unknown; }
interface StatesOption<S, M extends MixinBase> {
    select?: S & M['select'] & { disabled?: boolean };
}
interface NoSelectMixin { emphasis?: { scale?: boolean }; }
export interface ScatterOption extends StatesOption<{ color?: string }, NoSelectMixin> {
    type?: 'scatter';
}

// Issue 3: ArrayLike<T>
export interface DataOption {
    data?: ArrayLike<number>;
}
```

`tsconfig.json`: `{ "compilerOptions": { "strict": true }, "files": ["repro.ts"] }`

`run.js`:

```js
const tsj = require('ts-json-schema-generator');
for (const type of ['Root', 'TextOption', 'ScatterOption', 'DataOption']) {
    const schema = tsj.createGenerator({
        path: 'repro.ts', tsconfig: 'tsconfig.json', type,
        expose: 'export', skipTypeCheck: true, additionalProperties: false
    }).createSchema(type);
    console.log(type, JSON.stringify(schema.definitions));
}
```

## Issue 1 — `Omit` (and other mapped types) inside a reference cycle loses inherited properties

**Actual** (`Root`): `base.textContent` has only `type` and `z`.

```json
"textContent": { "type": "object", "properties": { "type": { "const": "text" }, "z": { "type": "number" } } }
```

**Expected:** `id`, `left`, `z`, `type`. That is all properties of `TextOption` except `clipPath`, and it is
what TypeScript resolves. Generating `TextOption` directly (not via `Root`) gives the correct result, so
**the output depends on the order in which types are reached**.

A shorter repro, from upstream #192: `interface Comment { text: string; reply: Omit<Comment, 'reply'>; }`
gives `reply` no properties at all (expected: `text`).

**Cause.** The cycle is `Base` → `textContent: Omit<TextOption>` → `TextOption extends Omit<Displayable>` →
`Displayable extends Base`, and `Base` is still being parsed.
- `CircularReferenceNodeParser.createType` returns an empty `ReferenceType` for a node that is still being
  parsed (`this.circular`).
- The mapped type behind `Omit` computes its keys with `getTypeKeys` (`src/Utils/typeKeys.ts`). That
  function calls `derefType`, which only dereferences a `ReferenceType` when `hasType()` is true.
- The empty reference is neither an object, a union nor an intersection, so `getTypeKeys` returns `[]`.
  All keys inherited from `Base` disappear from the result.

**Suggested fix:**
- Either: when `getTypeKeys` or `getTypeByKey` meets an unresolved `ReferenceType`, defer the mapped type,
  for example by returning a lazy type that is resolved after the cycle closes.
- Or: compute the key set of `Omit`/`Pick`/`Partial` with the type checker
  (`checker.getPropertiesOfType(checker.getTypeFromTypeNode(node))`), which is cycle-safe.
- At least: throw or warn instead of silently producing an incomplete object.

**ECharts impact.** The graphic text element and every `textContent` lost `id`, `left`/`top`/`right`/
`bottom`, `children`, `$action` and more. Workaround: `ResolvedOmitParser`.

## Issue 2 — `T['key']` becomes `never` when the type argument lacks `key`

**Actual** (`ScatterOption`): no `select` property at all.

```json
"ScatterOption": { "type": "object", "properties": { "type": { "const": "scatter" } } }
```

**Expected:** `select` with `color` and `disabled`. TypeScript resolves `NoSelectMixin['select']` (missing
optional key, constraint `MixinBase` has it) to `unknown`. The intersection is therefore
`{ color?: string } & { disabled?: boolean }`. `tsc` accepts `{ select: { color: 'red', disabled: true } }`
and rejects `{ select: { color: 1 } }`.

**Cause.** In `src/NodeParser/IndexedAccessTypeNodeParser.ts`, `createType` returns `NeverType` when
`getTypeByKey` finds no property for a literal index. The code comment says this is intentional: "treat it
as never so optional properties are dropped instead of throwing". `IntersectionNodeParser` then turns the
whole intersection into `never`, and the property is removed.

**Suggested fix:** when the object type of the indexed access is a type parameter and the key is missing in
the argument, return the equivalent of `unknown`. In an intersection, unknown should act as the identity,
for example an empty object type. `never` is only correct when the key is missing from the constraint as
well.

**ECharts impact.** `select` and `blur` state options disappeared from 18 of 23 series types, for example
`select` on line series and both on bar, scatter and candlestick. Workaround: `MissingIndexedKeyParser`.

## Issue 3 — `ArrayLike<T>` becomes an object that rejects arrays

**Actual** (`DataOption`, 2.10.0):

```json
"data": { "type": "object", "properties": { "length": { "type": "number" } }, "required": ["length"],
          "additionalProperties": { "type": "number" } }
```

3.x emits the index signature as `"patternProperties": { "^-?[0-9]+(\\.[0-9]+)?$": { "type": "number" } }`
plus `"additionalProperties": false` instead. The object form is more faithful there, but arrays are still
rejected.

**Expected:** a schema that accepts everything TypeScript accepts for `ArrayLike<number>` and that JSON can
express:
- arrays such as `[1, 2, 3]` (TypeScript also accepts typed arrays, which become arrays in JSON);
- array-like objects such as `{ "length": 2, "0": 1, "1": 2 }`, which are valid JSON and accepted by
  `tsc`.

The current output only covers the second form. In JSON Schema an array is not `"type": "object"`, so
every array is rejected.

**Cause.** `ArrayLike` is an interface in `lib.es5.d.ts` (`length` plus a numeric index signature). It is
translated structurally like any other interface. `Array`, `ReadonlyArray` and others already get special
handling.

**Suggested fix:** do not replace the structural form, add the array form:

```json
{ "anyOf": [
    { "type": "array", "items": { "type": "number" } },
    { "type": "object", "properties": { "length": { "type": "number" } }, "required": ["length"],
      "patternProperties": { "^(0|[1-9][0-9]*)$": { "type": "number" } } }
] }
```

On 2.x, `patternProperties` for the numeric index signature would also be more faithful than
`additionalProperties: T`, which forces every other key to be a `T` as well. 3.x already does this, so on
3.x only the array branch is missing.

Optionally, offer a config flag that normalizes `ArrayLike<T>` to the array form only, for schemas that
describe JSON data where array-like objects are not a real use case. Mapping to an array alone is **not**
correct as a default: it would reject valid JSON values that TypeScript accepts.

**ECharts impact.** `dataset.source` in keyed column format (`{ product: ['a', 'b'], 2015: [1, 2] }`) and
flat numeric `series.data` were rejected. Workaround: `ArrayLikeParser`, which maps to the array form
only. That is a deliberate, project-specific choice (ADR-0003), not the proposed upstream behavior.

## Not a generator issue (for the record)

- **`Pick<SomeClass, keys>` losing all properties** was caused by the ECharts prototype itself. It maps
  every class to `never` (ADR-0003), so `Pick` saw `never`. The generator alone handles
  `Pick<Class, keys>` correctly: data fields are kept, methods are hidden with `functions: 'hide'`. The
  prototype's `ClassPickParser` only undoes the side effect of its own `NonJsonTypeParser`.

## Other generator limitations met earlier (handled differently, lower priority)

- **`keyof typeof obj`:** aborts with `Unknown node of kind "ConditionalExpression"` / `"Identifier"` when the
  object literal contains methods or conditional expressions. The generator evaluates the initializer
  instead of asking the checker. ECharts workaround: `KeyofTypeofParser`.
- **Duplicate exported names in different modules** abort with
  `Type "SeriesOption" has multiple definitions`. ECharts works around it by patching
  `ExposeNodeParser.prototype.getDefinitionName` (ADR-0007). A built-in option to qualify colliding names
  with the module path would help.
- **`additionalProperties: true` in the config** produced references to a definition that was not
  emitted (`ElementEventCallback`, a function type removed by `functions: 'hide'`). This was not isolated
  into a minimal repro. ECharts avoids it by generating strict and opening the schema in post-processing.
- **`keyof T & string`** with generic `T` fails with `Could not translate intersection to union.` (2
  occurrences in ECharts, replaced by `{}`). Not isolated further.
