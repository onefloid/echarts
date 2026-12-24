# RFC: A JSON Schema for the ECharts option

<!--
Draft for a GitHub Discussion in apache/echarts or a mail to dev@echarts.apache.org.
Before posting: add the author line, link related issues, and check that the prototype
link below points to a branch that will stay available.
-->

- **Status:** draft, asking for feedback
- **Prototype:** fork of apache/echarts, branch `claude/optimistic-shannon-u59az6`
  (design notes and all measurements in [`specs/json-schema/`](https://github.com/onefloid/echarts/tree/claude/optimistic-shannon-u59az6/specs/json-schema))
- **Based on:** ECharts 6.1.0 sources, December 2026

## Summary

Generate a JSON Schema (draft-07) for `EChartsOption` from the existing TypeScript types, test it in CI
against the official examples, and ship it with the npm package. The types stay the only source of truth;
nobody writes or maintains the schema by hand.

A working prototype exists. Against the 373 official examples with options, the schema accepts 360. Every
one of the remaining 13 has been reviewed: 12 are real problems in the examples, 1 uses the bmap extension.
On the way, the schema found real mistakes in the examples and gaps in the option types; most of the type
fixes are independent and can be reviewed as small PRs right away.

This RFC asks whether the project wants this, and for decisions on a few questions (last section).

## Motivation

ECharts is configured with one large declarative object. TypeScript users get completion and checks from
`EChartsOption`; everybody else gets nothing:

- **Configuration files.** Dashboards, low-code tools and server-side rendering pipelines store options as
  JSON or YAML. With a schema, editors (VS Code, JetBrains, Monaco) offer completion, hover docs and error
  markers through a `"$schema"` line or a SchemaStore entry, without any ECharts-specific plugin.
- **Generated options.** Tools that produce options, from form builders to bindings in other languages
  and LLMs with structured output, need a machine-readable description. A JSON Schema is the common format
  for that.
- **Silent mistakes.** ECharts ignores unknown properties without a warning. `itemStyle: { borderRadus: 4 }`,
  `lineStyle: { lineWidth: 2 }` or `roseType: 'angle'` simply do nothing. A schema reports them.

Writing and maintaining a schema by hand for an option of this size is not realistic. Generating it from
the types makes it a build step instead of a second artifact to maintain.

## Proposal

### What the schema covers

- The **JSON-serializable subset** of `EChartsOption`. Functions (`formatter`, `renderItem`, …) and runtime
  objects (DOM elements, class instances) cannot exist in JSON and are left out: `string | Function`
  becomes `string`. Gradients and patterns stay valid as plain objects.
- **Built-in** components and series. Extensions such as echarts-gl or bmap can ship their own schema
  fragments (see question 6).

### Two variants

| | `option.schema.json` (strict) | `option.loose.schema.json` (loose) |
| --- | --- | --- |
| Unknown properties | errors (typo detection) | allowed |
| Unknown `type` values | errors | allowed |
| `null` as "not set" | only where the types allow it | allowed everywhere |
| Legacy syntax (`itemStyle.normal`, …) | errors | allowed |
| Typical use | editors, generated options, linting | validating existing configurations without false alarms |

Data items stay open in both variants, because users put their own fields in them and read those fields
back in formatters (`{ name, value, path }`). Nested objects such as `itemStyle` stay closed in strict.

### How it is generated

`build/schema/` runs [`ts-json-schema-generator`](https://github.com/vega/ts-json-schema-generator) on
`src/export/option.ts`, then post-processes the result:

- **Discriminated unions on `type`** (series, axes, dataZoom, visualMap, legend, timeline, graphic
  elements): an error is reported for the matching series type only, not once for each of 23 branches.
- **A missing `type`** follows the runtime defaults from `registerSubTypeDefaulter`. Example: an axis with
  `data` is a category axis, a dataZoom without `type` is a slider.
- **`X | X[]`** is validated with `if`/`then`, so errors do not double.
- **Stable definition names**, and the root closed against typos such as `{ xAxix: … }`.

The generator needs six small ECharts-specific node parsers. Three of them work around generator issues
that silently dropped properties, for example `select`/`blur` on 18 series types and the inherited
properties of graphic text elements. These issues are reproduced without ECharts code, and the fixes are
candidates for contributions to the generator itself.

Generation takes about 1.6 s. Strict is 1.6 MB minified, 230 KB gzipped; loose is 1.9 MB / 338 KB.

### Distribution

- Generated during the release build like `dist/`, never committed.
- Shipped in the npm package as `echarts/schema/option.schema.json` and `option.loose.schema.json`, with an
  `exports` entry.
- `$id` is a versioned URL; SchemaStore entry so editors find it by file name pattern if wanted.

### Keeping it correct

- Unit tests describe the intended behavior (accepted options, typo detection, precise errors).
- **CI validates the official examples** (apache/echarts-examples) on every PR:
  - **loose as a required check**, with an explicit list of the known failures that shrinks with every fix;
  - **strict as a report-only job**, listing which error groups a PR adds or removes.

  A type change that breaks real options then shows up in the PR that makes it.

## Evidence from the prototype

Options were captured by running every example in headless Chromium, the way the examples site runs them.
The prototype captured 405 options from 373 examples: 293 from the gallery and 80 documentation snippets.
The regression cases in `test/*.html` gave another 2,473 options. All numbers can be reproduced with the
scripts in the fork.

| Schema | Official examples fully valid | Test case options valid |
| --- | --- | --- |
| loose | **360 / 373** (gallery 98.6 %) | 93.7 % |
| strict | 288 / 373 (gallery 85.3 %; 88.4 % ignoring legacy syntax) | 53.7 % (74.7 % ignoring legacy syntax) |

The test cases are a regression suite and deliberately contain old syntax and odd input, so their numbers
are lower by design. The examples are the meaningful acceptance metric.

**Every failing error group was reviewed by hand.** The 13 examples that loose rejects:

- 8 real mistakes;
- 2 use `magicType: 'tiled'`, which has no effect because the toolbox has no icon for it;
- 2 use a number as axis name or title text, which works only because zrender converts it to a string;
- 1 uses the bmap extension.

There is no unexplained false positive.

**What the strict schema found in the examples.** 34 examples set options that are silently ignored or
misinterpreted:

- `lineStyle.lineWidth` instead of `width`;
- `decal.shape` instead of `symbol`;
- `roseType: 'angle'`;
- series options such as `markLine` or `progressive` placed on the root;
- `calculable` on a piecewise visualMap;
- `top`/`height` on an inside dataZoom;
- `z` on a graphic group, where it has no effect.

These are candidates for a cleanup PR in apache/echarts-examples.

**What it found in the types.** In each of these cases the runtime accepts more than the types say, or the
types were too loose to tell sub types apart. All of them are fixed in the fork, with dts tests:

- `type` of dataZoom, visualMap, legend and timeline was `string` instead of the literals. Without the
  literals, sub types cannot be told apart in TypeScript either.
- Numeric axes reject `boundaryGap: false`.
- A timeline data item's `tooltip` rejects objects.
- A single `axisPointer.link` object is rejected, though the preprocessor normalizes it.
- Graph node `id`/`name` reject numbers.
- `lines` data items given as plain coordinates are rejected.
- Matrix header cells reject string `children`.
- Graphic groups reject a percentage `width`/`height`.
- Graphic element `tooltip` rejects a string, and `info` rejects anything but an object.

## Cost

- **Dependencies (devDependencies only):** `ts-json-schema-generator` (about 31 MB in `node_modules`, brings
  its own TypeScript next to the repo's 4.4) and `ajv` for validation. Nothing changes for users of the
  library.
- **Code:** about 1,300 lines of build code (generation and post-processing) and about 280 lines of unit
  tests. The tooling that captures and classifies the examples (about 900 lines) runs in CI only.
- **Maintenance:** most type changes need nothing. A new series or component type gets into the schema
  automatically; one that relies on a runtime default for a missing `type` needs a one-line rule. Sometimes
  the CI check will flag that a type change made a real option invalid. That is the intended signal, but it
  is work.
- **Type changes:** the type fixes above make some types wider, which is harmless for users. Narrowing
  `type` to literals can break user code that assigns a plain `string` to `type`. That is already the
  case for series types.

## Alternatives considered

- **Write the schema by hand:** two sources of truth that drift apart immediately. Rejected.
- **Generate from the documentation (echarts-doc):** the docs have descriptions for nearly everything, but
  they are Markdown with templates, not a type system. The structure would have to be inferred. The
  descriptions could be imported later (question 5).
- **Build a custom generator on the TypeScript checker:** full control, but a few thousand lines to
  maintain. The post-processing does not depend on the generator, so switching later stays possible.
- **Validate options at runtime inside ECharts:** different goal, and it adds bundle size. Out of scope.
- **Only one variant:** strict alone produces complaints about existing configurations; loose alone cannot
  catch typos.

## Rollout

Every step is a small PR that is useful on its own. Nothing is visible to users until the last two steps.

1. **Type fixes** (independent of this RFC, can start now): one PR per area with a dts test each:
   - component `type` literals;
   - matrix cells;
   - axis, timeline, axisPointer, graph and lines values;
   - graphic element values.
2. **Schema generation** with unit tests and an `npm run` script; output goes to a git-ignored folder.
3. **CI validation** against the official examples: loose required, strict report-only.
4. **Distribution:** release build, `exports` entry, versioned `$id`.
5. **Documentation:** a "Using the JSON Schema" section on the website, plus the SchemaStore entry.

In parallel, a PR in apache/echarts-examples can fix the mistakes the schema found.

## Questions for the maintainers

1. **Do you want this at all**, as part of the main repository and release?
2. **Variants:** publish both strict and loose? Proposal: yes. Only loose gets a compatibility promise,
   meaning no new errors within a minor version except for real type fixes.
3. **`null`:** allowed everywhere in loose, as in the prototype. For strict, should `| null` be added to
   the types where the runtime documents it, step by step?
4. **Legacy syntax** (`itemStyle.normal`, `label.textStyle`, `grid.x/y/x2/y2`, …): keep it out of strict
   (proposal), or add the most common keys to the types as `@deprecated` so editors can point to the new
   syntax?
5. **Descriptions:** only 18 % of the properties have JSDoc today. Grow JSDoc in the source over time, or
   import once from echarts-doc?
6. **Extensions:** should echarts-gl and bmap ship their own schema fragments, which users combine with
   the main schema?
7. **Generator dependency:** is `ts-json-schema-generator` acceptable as a devDependency, with its own
   TypeScript?
8. **Partial options:** `setOption` merges, so a later call like `{ series: [{ data: [...] }] }` is valid
   although it lacks `type`. Is a third "update" variant wanted? Proposal: not now.
9. **Distribution:** is `echarts/schema/*` in the npm package fine? Could the website host the versioned
   `$id` URLs?

Feedback on any part is welcome, including "not like this". If the direction is agreed, the type fix PRs
come first. The tooling PRs follow the answers to the questions above.
