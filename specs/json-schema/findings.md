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
- The corpus is a regression suite: it deliberately contains old syntax and edge cases. A corpus from
  the official examples will look better and should be the upstream acceptance metric (ADR-0009).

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
