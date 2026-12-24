# Findings

Measured on this fork (ECharts 6.1.0 sources, December 2026) with the scripts in `build/schema/`.
All numbers can be reproduced with the commands in [README.md](./README.md).

## 1. Generation

| Metric | Value |
| --- | --- |
| Generation time (strict, incl. post-processing) | ~1.6 s |
| Definitions | 297 |
| Size strict | 3.5 MB pretty, 1.6 MB minified, **230 KB gzipped** (gzip of the pretty file) |
| Size loose (incl. `null`, ADR-0014) | 5.4 MB pretty, 1.9 MB minified, 338 KB gzipped |
| Property occurrences (before §9) | 18,607, of which 3,425 (18 %) have a `description` (from JSDoc), 38 `deprecated`, 100 `default` |
| Discriminated unions (ADR-0005) | 13 (6 axes, series, dataZoom, visualMap, legend, pattern, graphic elements, timeline) |
| `X \| X[]` rewritten (ADR-0005) | 704 |
| Definitions renamed for collisions (ADR-0007) | 48 qualified, 6 anonymous instantiations renamed to content hashes |
| Fallbacks (TS constructs the generator could not translate → `{}`) | **2**, both `keyof T & string` in `src/animation/customGraphicTransition.ts:56` |
| Remaining accept-anything schemas (`{}`) | 136 (mostly `any` in visualMap visual channels, see F-06) |

Iterations that led there (each one is a decision in [decisions.md](./decisions.md)):

| Step | Result |
| --- | --- |
| Raw CLI run | aborts: `Unknown node of kind "ConditionalExpression"` (`keyof typeof dataCtors`) |
| + recording fallback | aborts: `Type "SeriesOption" has multiple definitions` |
| + collision naming | **20 MB**, 166 fallbacks (155 in zrender `easing.ts`: `keyof typeof easingFuncs`) |
| + non-JSON types → `never`, `keyof typeof` parser | 2.6 MB, 2 fallbacks; `ImageLike` alone was 1.6 MB (DOM interfaces) |
| + discriminators, `X \| X[]`, closed root | 3.1 MB pretty / 1.5 MB minified, precise errors |
| + class `Pick`, cyclic `Omit`, missing indexed keys, `ArrayLike` (ADR-0015, §9) | 3.6 MB pretty / 1.7 MB minified; properties that were silently dropped are back |
| + `graphic` discriminated by `elements` (ADR-0016, §10) | 3.5 MB pretty / 1.6 MB minified; the `graphic` union shrank from 61 KB to 1.6 KB |

Runtime-only types removed (ADR-0003): `HTMLImageElement`, `HTMLCanvasElement`, `HTMLVideoElement`,
`HTMLElement` (lib); classes `Element`, `Displayable`, `Path`, `ZRText`, `Transformable`, `MatrixDim`, …;
`SVGVNode` (deny list). Properties picked from classes with `Pick<…>` are kept (ADR-0015).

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
| loose | as passed to `setOption` | **93.7 %** | 93.7 % | 496 / 593 |
| loose | after preprocessors | 94.0 % | 94.0 % | 501 / 593 |
| strict | as passed to `setOption` | 53.7 % | **74.7 %** | 226 / 593 (+150 legacy only) |
| strict | after preprocessors | 56.8 % | 72.3 % | 258 / 593 (+88 legacy only) |

Current state after §10. Before (first prototype): loose 87.5 % / 87.3 %, strict 48.2 % (68.0 %) /
51.1 % (65.9 %).

Reading the table:

- **Loose is usable now.** The remaining 6.3 % are genuine problems in the test options (§4) and
  `magicType: 'tiled'` (17 cases, F-08).
- **Strict is held back by legacy syntax, not by the generator.** 518 options fail only because of legacy
  property names (ADR-0010).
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
| F-07 | `matrix.x.data[].children` accepts strings at runtime, typed as objects only | **fixed in this fork** (`MatrixDimensionCellLooseOption[]`, runtime `traverseInitCells` accepts strings recursively) |
| F-08 | `toolbox.feature.magicType.type: 'tiled'` is listed in `MagicType.ts` `TITLE_TYPES`, typed without it | **not a gap**: `getIcons()` drops types without an icon, so `'tiled'` has no effect; classified as "no effect at runtime" |
| F-09 | Explicit `null` for "use default" (e.g. `sort: null`, `hoverLayerThreshold: null`, `visualMap: null`) is common but rarely typed | **loose accepts `null`** (ADR-0014); strict follows the types (Q-02) |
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
| loose | as passed to `setOption` | **96.8 %** | 96.8 % | **360 / 373** |
| loose | after preprocessors | 96.5 % | 96.5 % | 359 / 373 |
| strict | as passed to `setOption` | 78.5 % | 85.7 % | 288 / 373 (+27 legacy only) |
| strict | after preprocessors | 76.8 % | 82.2 % | 281 / 373 (+20 legacy only) |

Current state after §10. Before (first prototype): loose 91.6 % (339 / 373), strict 72.1 % (271 / 373).

By source (examples fully valid):

| | gallery (293) | doc snippets (80) |
| --- | --- | --- |
| loose | **98.6 %** (was 93.5 %) | 88.8 % (was 81.3 %) |
| strict | 85.3 % (was 80.2 %) | 47.5 % (was 45.0 %) |
| strict, ignoring legacy | 88.4 % (was 81.9 %) | 70.0 % (was 65.0 %) |

The doc snippets are older (ECharts 3/4 era syntax), the gallery is maintained against the current version.

### 8.3 Why examples fail: every error group reviewed

Each error group was reviewed by hand and assigned a cause; the result is encoded in
`build/schema/classify-errors.js` so the numbers can be reproduced. An example can fail for more than one
cause; "only" counts examples where this is the sole cause.

Loose (13 failing examples; first prototype: 34, of which 15 type gaps and 11 `null`):

| Cause | Examples | only this cause |
| --- | --- | --- |
| **Mistake in the example** (true positive, §8.4) | 8 | 8 |
| `magicType: 'tiled'`, no effect at runtime (F-08) | 2 | 2 |
| Number as text, works by coercion (F-18) | 2 | 2 |
| Extension (bmap coordinate system, Q-06) | 1 | 1 |

Strict (85 failing examples; first prototype: 102):

| Cause | Examples | only this cause |
| --- | --- | --- |
| Legacy syntax (ADR-0010, incl. ECharts 4 text style and transform in graphic elements) | 42 | 27 |
| **Mistake in the example** (true positive) | 34 | 23 |
| `null` as value (strict follows the types, ADR-0014) | 14 | 9 |
| Extension (bmap) | 5 | 5 |
| `magicType: 'tiled'` (F-08) | 2 | 2 |
| Number as text (F-18) | 2 | 1 |
| Corpus artifact: image/canvas dropped from a pattern (ADR-0009 normalization) | 2 | 2 |
| Type gap, user payload in data items (F-21), `graphic` union (F-22) | 0 | 0 |

**What this means for the loose schema:** the projection of the first prototype (364 / 373) was exceeded
because some "type gaps" turned out to be generator problems that also affected other examples (§9).
Every remaining failure is a problem in the example itself or the bmap extension: there is no
unexplained false positive. After fixing the examples (pr-plan D1) 372 / 373 would pass.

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
| `z` on a graphic group | `line-graphic` | `z` is applied to displayable elements only (`updateCommonAttrs`), not to groups; found after F-22 |

These are candidates for a small fix PR in `apache/echarts-examples` (pr-plan, track D).

### 8.5 New type gaps found by the examples

| Id | Finding | Evidence | Status |
| --- | --- | --- | --- |
| F-13 | `boundaryGap: false` on value/time axes: typed as `[min, max]` only, runtime accepts booleans (`parseBoundaryGapOption`, warns only for `true`) | `area-time-axis`, `scatter-map-brush` | fixed: `boundaryGap?: … \| false` |
| F-14 | Timeline data item `tooltip` typed `boolean`, objects (`{ formatter }`) are used | `mix-timeline-finance`, doc `mix-timeline-all` | fixed: `boolean \| CommonTooltipOption` (TooltipView cascades the item model) |
| F-15 | `axisPointer.link` typed as array, a single object is normalized to an array by the preprocessor in `component/axisPointer/install.ts` | doc `candlestick-axisPointer` | fixed: `AxisPointerLink \| AxisPointerLink[]`; internal code reads the normalized array |
| F-16 | Graph node `id` / `name` typed `string`, while `OptionId` / `OptionName` are `string \| number` everywhere else | `graph-webkit-dep`, `graph-life-expectancy` | fixed: `OptionId` / `OptionName` (`Graph.addNode` converts with `'' + id`) |
| F-17 | `lines` data items as plain coordinate arrays `[[x1, y1], [x2, y2]]` work at runtime, typed as objects only | `lines-airline` | fixed: `(LinesDataItemOption \| LinesCoords)[]` |
| F-18 | Numbers as text (`xAxis.name: 2017`, `title.text: 1800`) work, typed `string` | `pictorialBar-forest`, `scatter-life-expectancy-timeline` | **not changed**: `string \| number` spreads into internal code (axis builder, radar indicator names, tooltip `name`); zrender coerces text, so it works by accident. Fix the examples (D1) |
| F-19 | Graphic element types are incomplete: `z` on group children, `id`/`left`/`right` on group children, `left`/`top` on text elements, `ignore`/`silent` on rect, `textAlign`/`textVerticalAlign` in text style, `scaleX`/`scaleY` in keyframes | 11 examples (8 gallery: `graphic-*`, `matrix-*`, `line-graphic`, `candlestick-touch`; 3 doc snippets) | **not a type gap** (ADR-0015): `Pick<Element, …>` of a class was dropped by our own class → `never` rule, and `Omit` in a reference cycle by a generator issue. `textAlign`/`textVerticalAlign` are ECharts 4 style (legacy, `styleCompat.ts`) |
| F-20 | `select` state options are not typed for every series (scatter) | `geo-svg-map` | **generator gap** (ADR-0015): `StatesMixin['select']` without `select` became `never`; `select`/`blur` were missing on 18 series |
| F-07, F-08 | confirmed: `matrix.*.data[].children` as strings (3 examples), `magicType` `'tiled'` (2 doc snippets) | | F-07 fixed, F-08 not a gap (see §5) |

### 8.6 New schema findings

| Id | Finding | Proposal |
| --- | --- | --- |
| F-21 | Data items carry user payload that formatters read back (`treemap` `path`/`size`/`discretion`, `graph.categories[].keyword`/`base`). Strict rejects them. | **done** (ADR-0017): strict keeps the top level of data items open, nested objects stay closed |
| F-22 | `graphic` accepts a component option, an element or a list of elements (`GraphicComponentLooseOption`); the union has two open `type` branches and can not be discriminated, so errors are noisy | **done** (ADR-0016): post-processing decides by `elements` like the graphic preprocessor |

## 9. Null in loose, type fixes and generator fixes (before → after)

Changes of this iteration:

| Change | Where | Effect |
| --- | --- | --- |
| `null` accepted for every value in loose (ADR-0014) | `postProcess.js` | 20,472 value schemas made nullable |
| Type fixes F-07, F-13 … F-17 | `src/` (6 option types, 2 internal call sites) | `checktype` green |
| `Pick<Class, keys>` resolved (ADR-0015) | `ClassPickParser` | graphic elements: `x`, `y`, `rotation`, `scaleX/Y`, `originX/Y`, `skewX/Y`, `anchorX/Y`, `silent`, `ignore`, `draggable`, `z`, `zlevel`, `invisible`, `cursor` |
| `Omit` resolved by the checker (ADR-0015) | `ResolvedOmitParser` | graphic text element and every `textContent`/`clipPath`: `id`, `left`/`top`/…, `children`, `$action`, … |
| Missing indexed key → `{}` instead of `never` (ADR-0015) | `MissingIndexedKeyParser` | `select` and `blur` on 18 series (all but pie, map, graph, custom, chord) |
| `ArrayLike<T>` → array (ADR-0003) | `ArrayLikeParser` | `dataset.source` in keyed column format, flat numeric `series.data` |
| ECharts 4 text style keys classified as legacy | `validate-corpus.js` | `textAlign`, `textFill`, … in a `style` |

The four parsers only add properties: a diff of the property sets of all 297 definitions before and after
shows no removed property.

| | before | after |
| --- | --- | --- |
| Examples, loose, fully valid | 339 / 373 | **360 / 373** |
| Examples, strict, fully valid (+ legacy only) | 271 (+21) | 285 (+24) |
| Examples, strict, failing because of a type gap | 27 | **0** |
| Test cases, loose, valid options | 87.5 % | 93.8 % |
| Test cases, strict, valid options (ignoring legacy) | 48.2 % (68.0 %) | 53.6 % (74.0 %) |
| Schema size strict / loose, gzipped | 216 KB / 213 KB | 244 KB / 359 KB |

Unit tests (`optionSchema.test.ts`): 25, among them one per fixed gap and one for `null` (accepted by loose,
rejected by strict, other errors still reported next to a `null`).

## 10. Graphic union, data item payload and graphic type fixes (before → after)

Changes of this iteration:

| Change | Where | Effect |
| --- | --- | --- |
| `graphic` discriminated by the presence of `elements` (F-22, ADR-0016) | `postProcess.js` | one precise error instead of one per union branch; 61 KB → 1.6 KB |
| Data items open in strict (F-21, ADR-0017) | `postProcess.js` | 32 data item definitions (`*DataItemOption`, node, edge, category items, `markLine`/`markArea` pairs); nested objects stay closed |
| F-23: graphic group `width`/`height` accept percentages | `GraphicModel.ts` | the comment said "cannot be a percentage", but `GraphicView#_relocate` parses percentages of the parent size |
| F-24: graphic element `tooltip` accepts a string | `GraphicModel.ts` | `setTooltipConfig` uses a string as the formatter |
| F-25: graphic element `info` accepts any value | `GraphicModel.ts` | passed as is to the event params (`info: 1234567` in `test/ec-event.html`) |
| ECharts 4 transform (`position`, `scale`, `origin`) in graphic classified as legacy | `validate-corpus.js`, `classify-errors.js` | `LEGACY_TRANSFORM_PROPS` in `customGraphicTransition.ts` |
| dts tests for A1, A2, A7, A8 | `test/types/esm/*.ts` | `npm run test:dts` green on TS 4.7 … 5.9; each file fails without its type fix |

F-23 … F-25 were hidden behind F-22: as long as the component branch of the `graphic` union (open in loose)
accepted any element, wrong element values were not reported. The precise union also found one more
mistake in the examples (`z` on a group, §8.4) and a number as `style.text` in `test/bar-race.html`
(F-18, now reported like in the other places).

| | before | after |
| --- | --- | --- |
| Examples, strict, fully valid (+ legacy only) | 285 (+24) | 288 (+27) |
| Examples, strict, failing because of payload or the `graphic` union | 10 | 0 |
| Examples, loose, fully valid | 360 / 373 | 360 / 373 |
| Test cases, strict, valid options (ignoring legacy) | 53.6 % (74.0 %) | 53.7 % (74.7 %) |
| Test cases, loose, valid options | 93.8 % | 93.7 % (one number as text, see above) |
| Schema size strict / loose, gzipped | 244 KB / 359 KB | 230 KB / 338 KB |

Unit tests (`optionSchema.test.ts`): 30 (+5: graphic forms, graphic values, payload in data items, precise
graphic errors, nested objects of data items stay closed).

