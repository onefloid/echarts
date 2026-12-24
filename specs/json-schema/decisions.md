# Decisions

Format: one entry per decision. *Status* is `accepted (prototype)` when the prototype is built on it,
`proposed` when it is a recommendation for upstream that the prototype does not implement yet,
and `open` when it needs input from maintainers (see also [open-questions.md](./open-questions.md)).

---

## ADR-0001 — The TypeScript types are the single source of truth

Status: accepted (prototype)

**Context.** Option knowledge lives in three places today: TS types (`src/**`, exported via
`src/export/option.ts`), runtime defaults (`static defaultOption` in 57 models) and the
documentation (separate repository `apache/echarts-doc`). A fourth hand-written description
(a schema) would drift immediately.

**Decision.** Generate the schema from the TS types. Never edit the schema by hand.
Everything the schema cannot derive from types is either
(a) post-processing driven by small, explicit tables in `build/schema/` (sub type defaults, non-JSON
types), each of which is a candidate to move into the TS source as an annotation later, or
(b) a fix of the TS types themselves (which also helps TS users).

**Alternatives.**
- Schema as source, generate TS types from it: cleanest model, but rewrites ~300 option
  interfaces and changes the contributor workflow. Not realistic for this project.
- Generate from `echarts-doc`: has descriptions and defaults, but types in the docs are prose
  (`'string|Function'`), not precise enough, and live in another repository.

**Consequence.** Schema quality is bounded by type quality. Every schema problem is either a
generator/post-processing problem or a type problem. The prototype found several type problems
(see findings), which is a benefit of its own.

---

## ADR-0002 — Generator: `ts-json-schema-generator` 2.x, pinned

Status: accepted (prototype)

**Decision.** Use `ts-json-schema-generator@2.10.0` (exact pin) through its programmatic API
(`createProgram`, `createParser` with an augmentor, `createFormatter`, `SchemaGenerator`).

**Reasons.**
- Most widely used TS → JSON Schema generator; Vega-Lite generates its schema the same way.
- Its parser chain can be extended: the prototype registers own parsers in front of the built-in
  ones and wraps `createType` to record and survive unsupported constructs, instead of forking.
- 2.x brings its own TypeScript (5.9/6.x) as a dependency. The repo's TypeScript (4.4.3) is untouched.
  3.x depends on TypeScript 7 (the native port) and Node ≥ 22.17; not worth the risk for a prototype.

**Alternatives.** `typescript-json-schema` (older, uses the type checker instead of the AST,
less maintained); a custom generator on the TS type checker (full control, but a few thousand lines to
maintain). Re-evaluate if the generator blocks progress: the post-processing layer is generator-agnostic.

**Consequences / caveats found.**
- The generator works on AST nodes; constructs like `keyof typeof someObject` (with methods or
  conditional expressions in the object) fail → custom parser using the type checker.
- Definitions are keyed by plain name; duplicate exported names across modules abort generation → naming hook (ADR-0007).
- Generating with `additionalProperties: true` hits a generator bug (references to removed function
  types) → the loose variant is derived from the strict one (ADR-0004).
- Its source uses `node:` imports, which Jest 26 (repo version) can not load → unit tests run the
  generator as a child process.

---

## ADR-0003 — The schema describes the JSON-serializable subset; functions and runtime objects are `never`

Status: accepted (prototype)

**Context.** Options contain callbacks (`formatter`, `renderItem`, …), DOM elements
(`HTMLImageElement` in `backgroundColor.image`), class instances (`graphic.LinearGradient`,
zrender `Element`s) and typed arrays. None of them exists in JSON.

**Decision.**
- Function types are mapped to `never` (`functions: 'hide'`): `string | Function` becomes `string`,
  pure function properties disappear. Writing a function where JSON is expected is an error in a
  JSON document anyway.
- Interfaces/variables from TypeScript's default lib (DOM, typed arrays, …) and all classes are
  mapped to `never` by `NonJsonTypeParser`; zrender's `SVGVNode` via an explicit deny list.
  Exception: `Pick<SomeClass, 'a' | 'b'>` picks plain data fields (graphic elements pick `x`, `y`,
  `rotation`, `silent`, `z`, … from zrender `Element`/`Displayable`); `ClassPickParser` resolves the
  keys with the type checker and parses each picked property from its declaration (ADR-0015).
- `ArrayLike<T>` (typed arrays in `series.data`, `dataset.source` columns) becomes an array of `T`. This
  is deliberately stricter than TypeScript, which also accepts array-like objects
  (`{ length: 2, 0: 1, 1: 2 }`). Those are valid JSON but not a real use case in an option, and the
  plain array form gives clearer errors. A general generator should use `anyOf` instead
  ([generator-issues.md](./generator-issues.md), issue 3).
- `Date` stays `string` with `format: date-time` (an annotation; validators are configured not to
  assert formats because ECharts parses many date string formats).

**Consequence.** Removing DOM types alone shrank the schema from 20 MB to 2.6 MB. Gradients are still
valid as plain objects (`{type: 'linear', colorStops: …}`), which is the JSON way to write them.

**Alternative considered.** `functions: 'comment'` keeps a `$comment` with the signature but accepts any
value → hides errors. Rejected.

---

## ADR-0004 — Two variants: strict and loose

Status: accepted (prototype); which one is "the" published schema is open (Q-01)

**Decision.**
- **strict**: every object is closed (`additionalProperties: false`) except the top level of data items
  (ADR-0017), the root is closed even though
  `ECUnitOption` has an index signature, unknown `type` values are errors. Detects typos. Only the
  built-in components and series are allowed.
- **loose**: no `additionalProperties: false` anywhere, open root, unknown `type` values allowed.
  Checks only the values of known properties. Tolerates legacy syntax, extensions and type gaps.

The loose variant is derived from the strict one by post-processing (not by a generator flag,
see ADR-0002).

**Reasons.** Editors and LLM tooling want strict (completion, typo detection). Pipelines that must not
reject existing configurations want loose. The loose variant also accepts `null` everywhere (ADR-0014). The corpus shows the difference is large today
(48 % vs 88 % valid), so offering only strict upstream would produce many complaints.

**Closing the root.** `ECUnitOption` declares `[key: string]: ComponentOption | … | unknown` so that
extensions can register components. As a schema this accepts any root key, i.e. `{ xAxix: {} }` is
valid. The strict variant closes `EChartsOption` and validates `media[].option` (typed as the open
`ECUnitOption`) like the root option.

---

## ADR-0005 — Precise errors: discriminated unions and `X | X[]` as `if/then`

Status: accepted (prototype)

**Context.** `series` is a union of 23 series types; axes, dataZoom, visualMap, legend are unions
too. As `anyOf`, a validator reports errors from every branch (an invalid pie series produced 23
error lists). Almost every component accepts `X | X[]`, which adds "must be array" noise.

**Decision.** Post-process:
1. A union whose branches all have a literal `type` becomes
   `allOf: [{ if: type = 'a', then: A }, …, { if: no type, then: <default branch> }]`
   plus `type: enum [...]` in strict mode. At most one branch may have an open `type: string`
   (catch-all, e.g. graphic path elements).
2. `anyOf: [X, {type: array, items: X}]` becomes `if: array, then: items X, else: X` (614 places).

**Consequence.** Errors name exactly the wrong property of the series/component the user meant
(see unit test "reports errors of the matching series type only"). The schema gets ~5 % larger.

**Upstream alternative (proposed).** The generator supports `@discriminator type` JSDoc on unions
(`discriminatorType: 'json-schema'`). Putting that tag on `SeriesOption` & co. would move
part of this into the source; the `X | X[]` rewrite and the default branch would remain post-processing.

---

## ADR-0006 — Missing `type`: mirror the runtime sub type defaults

Status: accepted (prototype)

**Context.** ECharts picks a sub type when `type` is omitted (`registerSubTypeDefaulter`):
axes → `'category'` if `data` is set, else `'value'`; dataZoom → `'slider'`; legend → `'plain'`;
visualMap → `'piecewise'` if `categories`, or `pieces`/`splitNumber > 0` without `calculable`,
else `'continuous'`; timeline → `'slider'`.

**Decision.** `build/schema/subTypeDefaults.js` encodes these rules as JSON Schema conditions,
keyed by definition name. The build reports rules that did not match any union (`unusedSubTypeDefaults`),
so renames do not silently disable them.

**Upstream proposal.** Keep the table, but cover it with a unit test that runs the real
defaulters against sample options and compares with the schema decision. Longer term an annotation
next to the TS union (e.g. `@defaultSubType`) is possible, but a condition like visualMap's does
not fit in a tag.

---

## ADR-0007 — Definition names: public names win, stable names for anonymous types

Status: accepted (prototype)

**Decision.**
- Exported names that exist in more than one module (24 series option names, `SeriesOption`,
  `NullUndefined`) keep the plain name when declared in `src/export/*` (public API) and are qualified
  with their module path otherwise (`echarts.chart.line.LineSeries.LineSeriesOption`). The collision
  set is computed up front, so names do not depend on traversal order.
- Generic instantiations with anonymous arguments get names from source positions
  (`SeriesOption<interface-900504941-1738-…>`) that change with every edit. They are renamed to
  `<ReadablePart>__<content hash>`.

**Reason.** Definition names are visible to users (`$ref`s in editor tooltips, error messages) and
should be stable between releases so that diffs of the schema are reviewable.

---

## ADR-0008 — JSON Schema draft-07

Status: accepted (prototype)

**Reason.** Default output of the generator; best tool support (VS Code JSON language service, Ajv,
SchemaStore, most LLM structured output implementations accept draft-07 subsets). `if/then/else`
(ADR-0005) needs draft-07 or later. Moving to 2020-12 later is a post-processing change.

---

## ADR-0009 — Measure against a real-world corpus, not only hand-written fixtures

Status: accepted (prototype)

**Decision.** `capture-test-options.js` opens every `test/*.html` case in headless Chromium,
instruments `dist/echarts.js` (served through a Playwright route; the file on disk is not touched) and
records every `setOption` argument. Values JSON can not hold are normalized (functions dropped,
typed arrays → arrays, `Date` → ISO string, non-finite numbers → `null`, long arrays truncated to 200
items) and counted. The same option is also recorded after ECharts' preprocessors
(backward compatibility) ran.

`validate-corpus.js` groups errors by normalized path (`/series[bar]/itemStyle additionalProperties: normal`),
classifies known legacy property names, and reports per option and per test case.

**Reasons.** Hand-written fixtures only test what the author thought of. The test suite contains 607
cases written over 10+ years with every option variant the maintainers cared about — including legacy
syntax and deliberately odd inputs — which is exactly where false positives hide.

**Caveat.** The test corpus is biased towards edge cases and old syntax. Therefore the official examples
(`apache/echarts-examples`) are captured too (`--examples <checkout>`): each example runs like in the
examples site sandbox (code transpiled with TypeScript, run with `myChart`, `app`, `ROOT_PATH`, `CDN_PATH`,
the resulting `option` set), data is served from the checkout, at most 10 `setOption` calls per example are
kept. The examples are the better acceptance metric (findings §8); the test corpus stays useful to find
edge cases.

---

## ADR-0010 — Legacy syntax is not part of the strict schema

Status: accepted (prototype); open for discussion upstream (Q-03)

**Context.** ECharts still accepts syntax from versions 2–4 (`itemStyle.normal`, `label.textStyle`,
`grid.x/y/x2/y2`, `barBorderRadius`, …) through `src/preprocessor/backwardCompat.ts`,
`src/preprocessor/helper/compatStyle.ts` and layout code. The TS types do not contain it.

**Decision.** Follow the types (ADR-0001): legacy syntax is an error in strict, accepted in loose.
The validator classifies it separately so that measurements are not distorted.

**Upstream option.** Add `@deprecated` properties to the types for the most common legacy keys, so the
schema can accept them with `deprecated: true` (editors show them struck through). This is a typing
decision for maintainers, not a schema decision.

---

## ADR-0011 — Output location and distribution

Status: accepted (prototype) / proposed (upstream)

**Prototype.** Outputs go to `tmp/schema/` (already git-ignored). Nothing generated is committed.

**Upstream proposal.** Generate during the release build (like `dist/`), ship in the npm package as
`echarts/schema/option.schema.json` (+ `option.loose.schema.json`) with a matching `exports` entry,
set `$id` to a versioned URL, and register the schema in SchemaStore. Do not commit the generated file
to the repository; instead CI generates it on every PR and runs the corpus validation, so a type change
that breaks the schema is visible in the PR.

---

## ADR-0012 — Fix types in the source where the schema reveals a gap

Status: accepted (prototype)

**Decision.** When the schema is wrong because the TS type is imprecise and the fix is obvious and
compatible, fix the type (e.g. `type?: 'slider'` on `SliderDataZoomOption`, F-03). Otherwise record it
in findings and leave it for a dedicated upstream PR with maintainer review.

**Constraint.** Type fixes must keep `npm run checktype` and the dts tests green, and must not narrow a
type in a way that breaks valid user code. Every type fix is a separate commit so it can become a
separate PR.

---

## ADR-0013 — Fork strategy: prototype freely, keep commits PR-shaped

Status: accepted

**Decision.** The fork is not constrained by upstream PR granularity: it may contain tooling (corpus
capture), experiments and documents that will never go upstream as-is. To keep the path to upstream
cheap:
- all schema code lives in `build/schema/` and `test/ut/spec/schema/`; the only edits to existing
  files are `package.json`/lockfile (dependencies, scripts), the Jest config (one `testMatch` line)
  and the type fixes in `src/`;
- prototype files are marked `PROTOTYPE` in their header comment;
- commits are split along the planned PRs (see [pr-plan.md](./pr-plan.md)), so a PR can be produced by
  cherry-picking onto a branch from upstream `master` and cleaning up, instead of rewriting.

---

## ADR-0014 — The loose variant accepts `null` for every value

Status: accepted (prototype); answers Q-02 for the loose variant

**Context.** `null` is the most common way to say "not set, use the default" in real options
(`sort: null`, `left: null`, `visualMap.text: [null, 'low']`, `dimensions: [null, …]`, `areaColor: null`).
The runtime treats `null` like `undefined` almost everywhere (`retrieve`, `== null` checks, `defaults`),
but the types rarely say so. It was the second largest cause of failing examples in the loose schema
(11 of 34).

**Decision.** In the loose variant every property value, array item and additional property value also
accepts `null`, added in post-processing (`allowNullValues` in `postProcess.js`):
- a schema with its own `type` (and no `$ref`/`anyOf`/`allOf`/`oneOf`/`if`/`not`) gets `'null'` added
  to `type` (and to `enum`; a `const` becomes a two-value `enum`);
- any other schema `S` becomes `{ if: { type: 'null' }, else: S }`, which keeps the precise errors of `S`
  for non-null values (an `anyOf` would add one more error per branch);
- `if` and `not` subschemas are not touched: they are conditions (discriminators), not values.

The strict variant still rejects `null` where the type does not allow it: it is the contract, and the
place to discuss individual `| null` type changes (Q-02 (c)).

**Consequence.** Examples fully valid with loose: 339 → 360 of 373 together with the type fixes
(findings §8). Size of the loose schema: 2.0 MB minified, 359 KB gzipped (strict: 1.7 MB / 244 KB). The
wrapper form costs more than a shared definition would; acceptable for a prototype.

**Alternative considered.** Allowing `null` only for optional properties: in the corpus `null` also
appears in arrays (`dimensions`, `visualMap.text`, `value`), so this would not have helped much.

---

## ADR-0015 — Fix generator gaps with checker-based node parsers, not with type changes

Status: accepted (prototype)

**Context.** Several "type gaps" found by the examples turned out to be correct types that were
translated wrongly. They silently drop properties, the worst kind of error for a strict schema. Three are
generator issues, reproduced without ECharts code in [generator-issues.md](./generator-issues.md); one
was a side effect of this prototype:
- `Partial<Pick<Element, TransformProp | 'silent' | …>>`: our own `NonJsonTypeParser` maps the class to
  `never` (ADR-0003), so all picked properties disappeared (`x`, `y`, `rotation`, `scaleX`, `silent`,
  `ignore`, `draggable`, `z`, `zlevel`, `invisible`, `cursor` on every graphic element). The generator
  alone handles this case correctly.
- `Omit<GraphicComponentDisplayableOption, …>` inside a reference cycle (base → `textContent` →
  `Omit<TextOption>` → `Omit<DisplayableOption>` → base): the generator computes `Omit` from its own,
  still unfinished parse result, so the text element lost `id`, `left`, `top`, `children`, `$action`, ….
- `StatesMixin['select']` where the type argument has no `select`: TypeScript resolves it to `unknown`,
  the generator to `never`, so `select` and `blur` disappeared from 18 series (`LineSeriesOption` lost
  `select`, the others both).
- `ArrayLike<T>` became `{ length: number }`, rejecting arrays (`dataset.source` in keyed column format).

**Decision.** Fix each one with a small node parser in `build/schema/parsers.js` that asks the TypeScript
checker for the resolved properties (`ClassPickParser`, `ResolvedOmitParser`, `MissingIndexedKeyParser`,
`ArrayLikeParser`). `ResolvedOmitParser` falls back to the generator when a property's declaration refers
to a type parameter (that needs the generator's generic context). Every change is checked with a diff of
the property sets of all definitions: the four parsers only add properties, none is removed.

**Consequence.** The type changes stay limited to real gaps between types and runtime (ADR-0012). The
three parsers for generator issues (`ResolvedOmitParser`, `MissingIndexedKeyParser`, `ArrayLikeParser`)
are candidates for upstream fixes in ts-json-schema-generator (Q-07, [generator-issues.md](./generator-issues.md)).

---

## ADR-0016 — Unions without a `type` discriminator: decide by shape like the runtime

Status: accepted (prototype)

**Context.** `graphic` accepts the component option (`{ elements: [...] }`), a single element or a list
of elements (`GraphicComponentLooseOption`). The union has several open `type` branches, so ADR-0005 can
not discriminate it: every error was reported once per branch, and in the loose variant the open component
branch accepted any element, which hid wrong element values (findings §10: F-23 … F-25).

**Decision.** A post-processing rule per union (`SHAPE_DISCRIMINATED` in `postProcess.js`) mirrors the
runtime decision: the graphic preprocessor treats an object with `elements` as the component option and
anything else as an element. The schema becomes
`{ if: { required: ['elements'] }, then: <component>, else: { $ref: GraphicComponentElementOption } }`;
the element branch is discriminated by `type` already. The internal `mainType` of the element branches of
the TS union is dropped (F-11).

**Consequence.** One precise error, a smaller schema (61 KB → 1.6 KB for this union) and three real type
gaps found. The rule names the union and the property explicitly and is skipped if the shape no longer
matches, so a type change upstream can not silently produce a wrong schema.

**Alternative considered.** Splitting the TS type into the component form and the element form. Cleaner,
but a public type change for a schema concern; can be done later (C1).

---

## ADR-0017 — Strict keeps data items open

Status: accepted (prototype); answers Q-08 with (b)

**Context.** Users put their own fields into data items and read them back in formatters and event
handlers (`{ name, value, path }` in treemap examples, `graph.categories[].keyword`). This is documented
usage, but the types do not declare such fields, so strict rejected 6 examples for it.

**Decision.** In the strict variant the top level of every data item definition is open: names ending in
`DataItemOption`, `NodeItemOption`, `EdgeItemOption`, `CategoryItemOption`, and `OptionDataItemObject`;
for pairs (`markLine.data[]: [start, end]`) their items. Nested objects (`itemStyle`, `label`, `emphasis`,
…) stay closed.

**Consequence.** A typo in a data item's own property (`{ valeu: 1 }`) is no longer reported by strict;
typos in its styles still are. Data is user content; typo detection matters for the configuration. The
loose variant is unchanged (open anyway).

**Alternative considered.** A dedicated payload field (`extra`): breaking for existing data and not what
users do today.

---

## ADR-0018 — `$ref`s are percent-encoded, definition names stay readable

Status: accepted (prototype)

**Context.** Names of generic types contain characters that are not allowed in a URI reference
(`#/definitions/CommonTooltipOption<CallbackDataParams>`). Ajv resolves such a `$ref`, so neither the unit
tests nor the corpus validation noticed. The Rust crate `jsonschema` (0.67) checks the schema against the
draft-07 meta schema including `format: uri-reference` and refuses to compile it.

**Decision.** The last post-processing step (`encodeRefs` in `postProcess.js`) turns every `$ref` into a JSON
pointer in its URI fragment form: `~` and `/` escaped, then percent-encoded. The keys in `definitions` are
unchanged, so ADR-0007 still holds.

**Alternatives considered.**
- `encodeRefs: true` of the generator: encodes before post-processing, where all steps look up definitions
  by plain name, and does not cover the references post-processing creates.
- Rename the definitions to URI-safe names (`CommonTooltipOption__CallbackDataParams`): no encoding needed,
  but changes public names and needs a rule for collisions.

**Consequence.** What the schema accepts is unchanged; only references to generic types look different.
