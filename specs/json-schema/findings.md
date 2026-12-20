# Findings

Measured on this fork (ECharts 6.1.0 sources, December 2026) with the scripts in `build/schema/`.
All numbers can be reproduced with the commands in [README.md](./README.md).

## 1. Generation

| Metric | Value |
| --- | --- |
| Generation time (strict, incl. post-processing) | ~1.5 s |
| Definitions | 295 |
| Size strict | 3.1 MB pretty, 1.5 MB minified, **216 KB gzipped** |
| Property occurrences | 18,607, of which 3,425 (18 %) have a `description` (from JSDoc), 38 `deprecated`, 100 `default` |
| Discriminated unions (ADR-0005) | 13 (6 axes, series, dataZoom, visualMap, legend, pattern, graphic elements, timeline) |
| `X \| X[]` rewritten (ADR-0005) | 614 |
| Definitions renamed for collisions (ADR-0007) | 48 qualified, 6 anonymous instantiations renamed to content hashes |
| Fallbacks (TS constructs the generator could not translate → `{}`) | **2**, both `keyof T & string` in `src/animation/customGraphicTransition.ts:56` |
| Remaining accept-anything schemas (`{}`) | 139 (mostly `any` in visualMap visual channels, see F-06) |

Iterations that led there (each one is a decision in [decisions.md](./decisions.md)):

| Step | Result |
| --- | --- |
| Raw CLI run | aborts: `Unknown node of kind "ConditionalExpression"` (`keyof typeof dataCtors`) |
| + recording fallback | aborts: `Type "SeriesOption" has multiple definitions` |
| + collision naming | **20 MB**, 166 fallbacks (155 in zrender `easing.ts`: `keyof typeof easingFuncs`) |
| + non-JSON types → `never`, `keyof typeof` parser | 2.6 MB, 2 fallbacks; `ImageLike` alone was 1.6 MB (DOM interfaces) |
| + discriminators, `X \| X[]`, closed root | 3.1 MB pretty / 1.5 MB minified, precise errors |

Runtime-only types removed (ADR-0003): `HTMLImageElement`, `HTMLCanvasElement`, `HTMLVideoElement`,
`HTMLElement` (lib); classes `Element`, `Displayable`, `Path`, `ZRText`, `Transformable`, `MatrixDim`, …;
`SVGVNode` (deny list).

## 2. Corpus

Captured from `test/*.html` with headless Chromium:

| Metric | Value |
| --- | --- |
| Test cases | 607, of which 593 called `setOption` |
| Options captured | 2,473 (each `setOption` call; later calls are often partial updates) |
| Capture time | ~4 min (8 pages in parallel) |
| Normalizations | 1,399 functions dropped, 437 typed arrays converted, 544 arrays truncated to 200 items, 13 non-finite numbers → `null`, 32 gradient class instances and 8 DOM elements dropped |
| Pages with errors | 24 (mostly external maps / Baidu Maps API not reachable) |

## 3. Validation results

Corpus validated in 2–4 s (Ajv 8, schema compile ~2 s).

| Schema | Corpus | Valid options | Valid ignoring legacy syntax | Test cases fully valid |
| --- | --- | --- | --- | --- |
| loose | as passed to `setOption` | **87.5 %** | 87.5 % | 427 / 593 |
| loose | after preprocessors | 87.3 % | 87.3 % | 425 / 593 |
| strict | as passed to `setOption` | 48.2 % | **68.0 %** | 211 / 593 (+128 legacy only) |
| strict | after preprocessors | 51.1 % | 65.9 % | 238 / 593 (+78 legacy only) |

Reading the table:

- **Loose is usable now.** The remaining 12.5 % are dominated by genuine problems in the test options
  (§4), `null` values (Q-02) and a few type gaps (§5).
- **Strict is held back by legacy syntax and by type gaps, not by the generator.** 488 options fail only
  because of legacy property names (ADR-0010).
- **Running ECharts' own preprocessors does not remove legacy syntax.** Only +2.9 points: much of the
  compatibility handling happens outside the preprocessors (e.g. `grid.x/y/x2/y2` in layout code), and
  `compatStyle` flattens `itemStyle.normal.label` into `itemStyle.label`, which is still wrong. So a
  "compat" schema can not be obtained by running the preprocessors first; it would have to be modeled.
- The corpus is a regression suite: it deliberately contains old syntax and edge cases. The official
  examples score clearly better (§8) and should be the upstream acceptance metric (ADR-0009).

## 4. True positives: mistakes in test options found by the strict schema

Examples (normalized path, test case):

| Error | Case | What it is |
| --- | --- | --- |
| `/series[treemap]/data[]/children[] additionalProperties: chidren` | `calendar-other-coord-sys` | typo `chidren` |
| `/yAxis[] additionalProperties: showMinLabel` | `axis-align-ticks-random` | belongs to `axisLabel.showMinLabel` |
| `/radiusAxis additionalProperties: axisAngle` | `clip` | unknown property |
| `/ additionalProperties: markArea` | 14 options | `markArea` on the root instead of in a series (found only because the root is closed, ADR-0004) |
| `/visualMap[piecewise] additionalProperties: calculable` | `calendar`, `calendar-timezone` | continuous-only option on a piecewise visualMap — found only **after** the type fix F-03 |
| `/xAxis[category] additionalProperties: scale` / `splitNumber` | ~20 cases | value-axis options on a category axis (no effect) |
| `/animation type: boolean` | 7 cases | `animation: 0` |

Each of these is ignored at runtime without a warning. This is the value of the strict schema.

## 5. Type gaps (TypeScript narrower or looser than the runtime)

| Id | Finding | Status |
| --- | --- | --- |
| F-01 | `ECUnitOption` index signature makes the root option accept any key (no typo detection at the root) | handled in post-processing (ADR-0004); upstream: discuss typing |
| F-02 | `MediaUnit.option` is typed as the open `ECUnitOption` instead of the option type | handled in post-processing; upstream: type fix candidate |
| F-03 | `type` of dataZoom / visualMap / legend / timeline options was `string` (from `ComponentOption`) instead of `'slider'`, `'inside'`, `'continuous'`, `'piecewise'`, `'plain'`/`'scroll'`, `'slider'` → no discriminated unions, wrong options accepted | **fixed in this fork** (7 files in `src/component/*`), `checktype` green |
| F-04 | Graphic path elements have `type?: string` (open set of shape names) | handled as catch-all branch; upstream: literal union of registered shapes |
| F-05 | `GraphicComponentGroupOption.children` is required in TS but optional at runtime (merge by `id`); elements without `type` in merge updates fail (117 options in `graphicOption`) | open, see Q-04 (partial updates) |
| F-06 | visualMap visual channels (`inRange.color`, `symbol`, `opacity`, …) are `any` → 139 accept-anything holes | upstream type fix candidate |
| F-07 | `matrix.x.data[].children` accepts strings at runtime, typed as objects only | type fix candidate |
| F-08 | `toolbox.feature.magicType.type` accepts `'tiled'` at runtime (`MagicType.ts` `TITLE_TYPES`), typed without it | type fix candidate |
| F-09 | Explicit `null` for "use default" (e.g. `sort: null`, `hoverLayerThreshold: null`, `visualMap: null`) is common but rarely typed | policy question Q-02 |
| F-10 | `src/util/types.ts` and `src/export/option.ts` export different types under the same names (`SeriesOption`, `*SeriesOption`) | handled by naming (ADR-0007); harmless, but confusing |
| F-11 | Internal properties are part of the public option types (`mainType`, `legacyViewCoordSysCenterBase`, `legacyMinMaxDontInverseAxis`) and therefore appear in the schema | upstream: mark `@internal` or move out of option types |
| F-12 | `keyof T & string` (generic) in `customGraphicTransition.ts` can not be translated | 2 fallbacks; acceptable |

## 6. Effect of the type fix F-03 (before → after)

| | before | after |
| --- | --- | --- |
| Discriminated unions | 9 | 13 |
| Strict, valid options | 1,195 | 1,193 |
| Options with different error lists | — | 57 |

The two options that became invalid use `calculable` on a `type: 'piecewise'` visualMap: before the fix
the schema accepted them through the continuous branch (false negative). The 57 changed error lists are
more precise (errors of the right sub type instead of all branches). Fixing types makes the schema
**stricter and more correct**, not merely more permissive.

## 7. Limits that remain by design

- Cross references (`xAxisIndex` must exist, `encode` must name existing dimensions, `seriesIndex`) are not
  expressible in JSON Schema.
- Behavior that depends on merge state (`setOption` with partial options) is not modeled (Q-04).
- Functions and runtime objects are not part of JSON (ADR-0003).

## 8. Official examples (apache/echarts-examples)

Checkout `d28faad` (2026-12-17) of `apache/echarts-examples`, captured with
`capture-test-options.js --examples <checkout>`: every top-level example in `public/examples/ts`
(gallery, 297) and every snippet in `public/examples/ts/doc-example` (documentation, 80) runs like in the
examples site sandbox (transpiled, `myChart` / `app` / `ROOT_PATH` / `CDN_PATH`, resulting `option` set).
Data is served from the checkout. GL examples (`ts/gl/`) are excluded: they need echarts-gl, which the
schema does not cover (Q-06). At most 10 `setOption` calls per example are kept (timers in races and live
charts would otherwise dominate).

### 8.1 Corpus

| Metric | Value |
| --- | --- |
| Examples | 377 (297 gallery, 80 doc snippets) |
| With options | 373 (4 need scripts from the CDN, which is not reachable: `bar-race-country`, `circle-packing-with-d3`, `data-transform-aggregate`, `map-usa-projection`) |
| Options | 405 |
| Capture time | 1.5 min |
| Normalizations | 357 functions dropped, 180 arrays truncated, 4 typed arrays converted, 16 gradient instances and 5 DOM elements dropped |
| Runtime errors after `setOption` | 22 examples (maps not registered because the site preloads them, bmap not available); the options were captured before |

### 8.2 Validation

| Schema | Corpus | Valid options | Valid ignoring legacy | Examples fully valid |
| --- | --- | --- | --- | --- |
| loose | as passed to `setOption` | **91.6 %** | 91.6 % | **339 / 373** |
| loose | after preprocessors | 91.4 % | 91.4 % | 338 / 373 |
| strict | as passed to `setOption` | 72.1 % | 77.8 % | 271 / 373 (+21 legacy only) |
| strict | after preprocessors | 70.1 % | 73.8 % | 263 / 373 (+13 legacy only) |

By source (examples fully valid):

| | gallery (293) | doc snippets (80) |
| --- | --- | --- |
| loose | **93.5 %** | 81.3 % |
| strict | 80.2 % | 45.0 % |
| strict, ignoring legacy | 81.9 % | 65.0 % |

The doc snippets are older (ECharts 3/4 era syntax), the gallery is maintained against the current version.

### 8.3 Why examples fail: every error group reviewed

Each error group was reviewed by hand and assigned a cause; the result is encoded in
`build/schema/classify-errors.js` so the numbers can be reproduced. An example can fail for more than one
cause; "only" counts examples where this is the sole cause.

Loose (34 failing examples):

| Cause | Examples | only this cause |
| --- | --- | --- |
| Type gap (TS narrower than the runtime) | 15 | 14 |
| `null` as value (Q-02) | 11 | 10 |
| **Mistake in the example** (true positive) | 8 | 8 |
| Extension (bmap coordinate system, Q-06) | 1 | 1 |

Strict (102 failing examples):

| Cause | Examples | only this cause |
| --- | --- | --- |
| Legacy syntax (ADR-0010) | 38 | 21 |
| **Mistake in the example** (true positive) | 30 | 18 |
| Type gap | 27 | 19 |
| `null` as value | 13 | 7 |
| Schema limitation: `graphic` as element or element list (F-22) | 8 | 3 |
| User payload in data items (F-21) | 6 | 3 |
| Extension (bmap) | 5 | 5 |
| Corpus artifact: image/canvas dropped from a pattern (ADR-0009 normalization) | 2 | 2 |

**What this means for the loose schema:** every one of the 34 failures has an explanation. With `null`
accepted (Q-02, recommendation (b)) and the type gaps F-07, F-08, F-13 … F-18 fixed, the loose schema would
accept **364 of 373 examples (97.6 %)**; the remaining 9 are the 8 examples with real mistakes and one bmap
example. There is no unexplained false positive.

### 8.4 Mistakes in the examples (true positives)

All of these are silently ignored or misinterpreted at runtime:

| Error | Example(s) | What it is |
| --- | --- | --- |
| `roseType: 'angle'` | 5 doc snippets `tutorial-styling-step*` | only `'radius'` / `'area'` exist; `'angle'` works by accident as truthy → radius |
| `radar.name: { formatter, textStyle }` | doc `radar` | ECharts 4 syntax, ignored since `axisName`; `RadarModel` reads only `axisName` |
| `magicType.type: ['pie', …]` | doc `pie-media` | `'pie'` is not a magic type |
| `animation: 0` | `matrix-mbti` | boolean expected |
| `lineStyle.lineWidth` | `matrix-sparkline` | is `width` (`lineWidth` is the zrender style name) |
| `decal.shape: 'circle'` | `matrix-mbti` | is `symbol` |
| `axisLine.color`, `axisTick.color` | doc `aria-decal-newspaper` | belong into `lineStyle.color` |
| root `calculable` | `bar1`, `mix-zoom-on-value`, doc `timeline-dynamic-series` | ECharts 2 option, no effect |
| root `markLine`, `progressive`, `progressiveThreshold`, `silent`, `dataGroupId` | `pictorialBar-body-fill`, `pictorialBar-hill`, `lines-ny`, `scatter-nutrients-matrix`, `sunburst-label-rotate`, `bar-drilldown` | series options placed on the root |
| `scale`, `splitNumber` on a category axis | `bar-histogram`, doc `candlestick-axisPointer` | value-axis options, no effect |
| `top`, `height`, `show` on an inside dataZoom | `candlestick-touch`, `line-function` | slider-only options |
| `smooth`, `connectNulls` on a scatter series | doc `axisPointer-handle-image` | line-only options |
| `xAxisIndex`, `yAxisIndex` on `grid` | doc `canvas-vs-svg` | no such grid option |
| `calculable` on a piecewise visualMap | `heatmap-large-piecewise`, doc `map-visualMap-piecewise-text` | continuous-only option |
| `layout` on a sankey series | `sankey-simple` | removed option |

These are candidates for a small fix PR in `apache/echarts-examples` (pr-plan, track D).

### 8.5 New type gaps found by the examples

| Id | Finding | Evidence |
| --- | --- | --- |
| F-13 | `boundaryGap: false` on value/time axes: typed as `[min, max]` only, runtime accepts booleans (`parseBoundaryGapOption`, warns only for `true`) | `area-time-axis`, `scatter-map-brush` |
| F-14 | Timeline data item `tooltip` typed `boolean`, objects (`{ formatter }`) are used | `mix-timeline-finance`, doc `mix-timeline-all` |
| F-15 | `axisPointer.link` typed as array, a single object is normalized to an array by the preprocessor in `component/axisPointer/install.ts` | doc `candlestick-axisPointer` |
| F-16 | Graph node `id` / `name` typed `string`, while `OptionId` / `OptionName` are `string \| number` everywhere else | `graph-webkit-dep`, `graph-life-expectancy` |
| F-17 | `lines` data items as plain coordinate arrays `[[x1, y1], [x2, y2]]` work at runtime, typed as objects only | `lines-airline` |
| F-18 | Numbers as text (`xAxis.name: 2017`, `title.text: 1800`) work, typed `string` | `pictorialBar-forest`, `scatter-life-expectancy-timeline` |
| F-19 | Graphic element types are incomplete: `z` on group children, `id`/`left`/`right` on group children, `left`/`top` on text elements, `ignore`/`silent` on rect, `textAlign`/`textVerticalAlign` in text style, `scaleX`/`scaleY` in keyframes | 11 examples (8 gallery: `graphic-*`, `matrix-*`, `line-graphic`, `candlestick-touch`; 3 doc snippets) |
| F-20 | `select` state options are not typed for every series (scatter) | `geo-svg-map`; needs a check whether runtime supports it |
| F-07, F-08 | confirmed: `matrix.*.data[].children` as strings (3 examples), `magicType` `'tiled'` (2 doc snippets) | |

### 8.6 New schema findings

| Id | Finding | Proposal |
| --- | --- | --- |
| F-21 | Data items carry user payload that formatters read back (`treemap` `path`/`size`/`discretion`, `graph.categories[].keyword`/`base`). Strict rejects them. | Strict variant: keep data item objects open (`additionalProperties` allowed for `*DataItemOption`, node and category items), see Q-08 |
| F-22 | `graphic` accepts a component option, an element or a list of elements (`GraphicComponentLooseOption`); the union has two open `type` branches and can not be discriminated, so errors are noisy | Type: separate the element form from the component form, or annotate; post-processing could treat "has `elements`" as the component branch |
