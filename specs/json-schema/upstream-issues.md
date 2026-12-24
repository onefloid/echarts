# Upstream issues for ts-json-schema-generator (ready to file)

Three bug reports for https://github.com/vega/ts-json-schema-generator/issues/new?template=bug_report.yml,
one per issue in [generator-issues.md](./generator-issues.md). Each section follows the fields of the
upstream `bug_report.yml` template, so the parts can be pasted field by field.

All three were verified on 2026-12-20 with the CLI and default options (no config, no custom parsers):

- 2.10.0 (the version the ECharts prototype pins),
- 3.0.0 (latest release),
- 3.1.0-next.0 (latest prerelease, `npm i ts-json-schema-generator@next`).

`tsc --strict` compiles all three repro files, including the example values in them.

A second review (2026-12-20) read the related upstream issues with their discussions, searched for further
duplicates and re-ran the repros. It also reports that all three reproduce with a build of PR #2621 (head
`1cd20d49`, "resolve properties of a type that is still being created in the object parsers"). That run is
taken from the review; running the PR build from this session was blocked. The PR fixes the `Pick` problem
from #1755, but none of these three.

**Duplicate check.** No open duplicate was found for any of the three, so each gets its own report.
Issues 1 and 2 should reference earlier issues and fixes:

| Issue here | Upstream | Result of the review | Reference in the report |
| --- | --- | --- | --- |
| 1 | #192 (closed 2026-12-17) | A minimal example from the thread (2020-02-15) still reproduces this bug. When closing, the maintainer asked for a new report if the problem persists. | yes, main reference |
| 1 | PR #2621 | Fixes part of the cyclic type resolution, not this bug | yes |
| 1 | #1755 | Wrong references with `Pick`, fixed by PR #2621; different bug | optional, as related |
| 1 | #1276 (closed) | Its original example works now | no |
| 1 | #2234 (closed) | Caused by a user's monkey patch | no |
| 2 | PR #2421 (fixes #542) | Introduced the `NeverType` branch; this report shows that branch is semantically wrong | yes, main reference |
| 2 | #542 (closed since 2025-12) | Original exception report | yes, via PR #2421 |
| 2 | #1974 (open) | Exception with Prisma types; maintainer suspects a duplicate of #542; different repro | only as related |
| 3 | none | Searches for `ArrayLike`, array-like, typed array and related terms found nothing specific | no |

Verified from this session against the upstream git history: commit `de2ea6e2` (2025-12-04) "fix: generic
index access constraint case (#542) (#2421)" added the `NeverType` branch with the comment "treat it as never
so optional properties are dropped instead of throwing". The other rows are from the review.

---

## Issue 1

**Title:** Omit silently drops properties when resolving recursive types

**ts-json-schema-generator version:** 3.0.0 (also 2.10.0)

**Does the bug also occur on the latest prerelease?** Yes (3.1.0-next.0)

**Playground link or minimal example:**

Shortest form, taken from #192 (posted there on 2020-02-15):

```ts
export interface Comment {
    text: string;
    reply: Omit<Comment, 'reply'>;
}
```

Larger form, where the result also depends on which type is generated:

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
npx ts-json-schema-generator -p comment.ts -t Comment
npx ts-json-schema-generator -p issue1.ts -t Root
npx ts-json-schema-generator -p issue1.ts -t TextOption
```

Reproduces on 2.10.0, 3.0.0, 3.1.0-next.0 and a build of PR #2621.

**Actual output:**

`Comment.reply` has no properties at all:

```json
"reply": {
  "additionalProperties": false,
  "type": "object"
}
```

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

`Comment.reply` is `Comment` without `reply`:

```json
"reply": {
  "additionalProperties": false,
  "properties": {
    "text": { "type": "string" }
  },
  "required": ["text"],
  "type": "object"
}
```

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

**References:** #192 (closed 2026-12-17 with a request for a new report if the problem persists; the
`Comment` example above is from that thread). PR #2621 improves resolution of types that are still being
created, but does not fix this case.

---

## Issue 2

**Title:** Indexed access on constrained generics incorrectly resolves to never instead of unknown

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

Reproduces on 2.10.0, 3.0.0, 3.1.0-next.0 and a build of PR #2621.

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

**References:** the `NeverType` branch was added by PR #2421 (commit `de2ea6e2`) to fix the exception
reported in #542. This report is not that exception again: it shows that the fallback is semantically wrong
when the key exists in the constraint. Related: #1974 (exception with Prisma types, a different repro).

---

## Issue 3

**Title:** ArrayLike<T> generates an object schema that rejects valid arrays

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

Reproduces on 2.10.0, 3.0.0, 3.1.0-next.0 and a build of PR #2621. Validating with ajv 8: `{"data": [1, 2, 3]}` is rejected and `{"data": {"length": 2, "0": 1, "1": 2}}` is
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

Plain arrays must be accepted. That does not require dropping the array-like object form supported today,
which TypeScript also accepts and JSON can express. One way is to keep the structural form and add the array
form:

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
