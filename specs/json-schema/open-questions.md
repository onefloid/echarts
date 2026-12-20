# Open questions

Questions for the maintainers (RFC, PR B0). Each has the prototype's current answer and a recommendation.

## Q-01 — Which variant is "the" schema?

Prototype: both, `option.schema.json` (strict) and `option.loose.schema.json`.
Recommendation: publish both; editors/LLM tooling use strict, validation pipelines loose. Make loose the
one with a compatibility promise (no new errors within a minor version except for real type fixes).

## Q-02 — `null` as "use the default"

Many options are set to `null` explicitly (`sort: null`, `hoverLayerThreshold: null`, `visualMap: null`,
`series: [null, …]`). Types mostly do not allow it, so the schema rejects it.
Options: (a) keep rejecting (types are the contract), (b) allow `null` for every optional property in the
loose variant (post-processing), (c) add `| null` in the types where the runtime documents it.
Recommendation: (b) for loose now, (c) gradually.
Prototype: (b) is implemented (ADR-0014); strict still follows the types.

## Q-03 — Legacy syntax

`itemStyle.normal`, `label.textStyle`, `grid.x/y/x2/y2`, `barBorderRadius`, … still work at runtime.
Options: (a) never in the schema (current), (b) in the types as `@deprecated` properties so the schema
can show them as deprecated, (c) a third "compat" variant modeled in post-processing.
Recommendation: (a) for strict, and consider (b) for the 5 most common keys (`normal`, `emphasis` in styles,
`textStyle`, `x/y/x2/y2`, `barBorder*`) because editors would then guide users to the new syntax.

## Q-04 — Partial options (merge updates)

`setOption` merges. A second call like `{ graphic: [{ id: 'a', rotation: 1 }] }` or
`{ series: [{ data: [...] }] }` is valid although it lacks `type` or required properties.
The schema validates "standalone" options. Should there be an "update" variant where nothing is required
and `type` may be omitted everywhere?
Recommendation: not now. Loose + "no required" could be a cheap post-processing variant later if users ask.

## Q-05 — Descriptions

Only 18 % of the properties have a description (from JSDoc). The documentation (`echarts-doc`) has
descriptions and defaults for nearly everything, in Markdown with templates.
Options: (a) import from echarts-doc at build time (cross-repository dependency), (b) grow JSDoc in the
source over time, (c) both.
Recommendation: (b) as the long-term source; evaluate (a) as a one-time import into JSDoc.

## Q-06 — Extensions

Strict closes the root, so echarts-gl (`grid3D`, `globe`, `surface` series …), bmap etc. are errors.
Options: extensions ship their own schema fragment and users compose it (`allOf`), or loose only.
Recommendation: document composition; the generator setup can be reused by extensions on their own types.

## Q-07 — Generator dependency

`ts-json-schema-generator` brings its own TypeScript (5.9/6.x) next to the repo's 4.4.3. Acceptable as a
devDependency? It adds ~31 MB to `node_modules`. The alternative is a custom generator on the type checker
(more control, more code to maintain).
The prototype needs six small custom node parsers (ADR-0002, ADR-0015); three of them work around generator
issues that silently dropped properties (reproduced in [generator-issues.md](./generator-issues.md)). Contributing them to ts-json-schema-generator would shrink the
ECharts-specific part.

## Q-08 — User payload in data items

Users put their own fields into data items and read them back in formatters
(`{ name, value, path, size }` in treemap examples, `graph.categories[].keyword`). The types do not declare
such fields, so the strict schema rejects them (findings F-21).
Options: (a) keep data items closed (typos in data items are found), (b) open all data item objects in
strict (post-processing on `*DataItemOption`, node, category and level items), (c) a documented field like
`extra` for payload (breaking for existing data).
Recommendation: (b). Data is user content; typo detection matters for the configuration, not for the data.
Prototype: (b) is implemented (ADR-0017), only the top level of data items is open.
