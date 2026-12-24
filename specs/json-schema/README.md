# JSON Schema for the ECharts option — prototype

Status: **prototype in this fork** (branch `claude/optimistic-shannon-u59az6`).
Goal: prove that a JSON Schema for `EChartsOption` can be generated from the existing
TypeScript types, measure how good it is against real options, and prepare a sequence of
small upstream pull requests.

These specs are written in English so they can be reused for an upstream RFC
(dev@echarts.apache.org / GitHub discussion) and for PR descriptions.

| Document | Content |
| --- | --- |
| [decisions.md](./decisions.md) | Architecture decisions (ADR-0001 … ADR-0018), with alternatives and reasons |
| [findings.md](./findings.md) | What the prototype measured: schema stats, corpus validation results, type gaps found |
| [pr-plan.md](./pr-plan.md) | How to bring this upstream in small, reviewable PRs, and how the fork relates to them |
| [open-questions.md](./open-questions.md) | Questions to settle with the maintainers before or during the upstream work |
| [generator-issues.md](./generator-issues.md) | Three ts-json-schema-generator issues with minimal reproductions, causes and suggested fixes (handoff for an upstream report) |
| [upstream-issues.md](./upstream-issues.md) | The same three issues as ready-to-file upstream bug reports (template fields, duplicate check, references, verified on 2.10.0, 3.0.0 and 3.1.0-next.0) |
| [rfc.md](./rfc.md) | Draft of the request for comments to the maintainers (PR B0), self-contained summary of all of the above |

## Problem

ECharts is configured with a large declarative option object. The TypeScript type
`EChartsOption` (`src/export/option.ts`) describes it for TS users, but there is no
machine-readable description for everybody else:

- JSON/YAML configuration files (dashboards, low-code tools, server-side rendering pipelines)
  get no editor completion and no validation,
- tools that generate options (LLMs with structured output, form builders, other languages)
  need a JSON Schema,
- typos (`xAxix`, `borderRadus`) are silently ignored at runtime.

## Scope of the prototype

In scope:

- Generate a JSON Schema (draft-07) for the JSON-serializable subset of `EChartsOption`.
- Two variants: **strict** (closed objects, typo detection) and **loose** (open objects,
  only checks the types of known properties).
- Make validation errors precise (discriminated unions on `type`, `X | X[]`).
- Measure false positives against a corpus of real options captured from `test/*.html`.
- Unit tests for the intended behavior.
- Fix TypeScript type gaps found on the way where the fix is obvious.

Out of scope (for now): runtime validation inside ECharts, descriptions from the documentation
repository, publishing the schema (npm, SchemaStore), schemas for extensions (echarts-gl, …).

## How to run it

```bash
# 1. Generate the schemas (strict + loose) into tmp/schema/ (git-ignored)
npm run schema:build

# 2. Unit tests of the schema behavior
npx jest --config test/ut/jest.config.cjs --coverage=false test/ut/spec/schema

# 3. Optional: capture a corpus of real options from all test/*.html cases
#    (headless Chromium, ~4 minutes, uses the committed dist/echarts.js)
npm run schema:capture

# 4. Validate the corpus with both schemas and print the top error groups
npm run schema:validate

# 5. Official examples: needs a checkout of apache/echarts-examples (~1.5 minutes)
git clone --depth 1 https://github.com/apache/echarts-examples ../echarts-examples
node build/schema/capture-test-options.js --examples ../echarts-examples
node build/schema/validate-corpus.js --corpus tmp/schema/examples-corpus \
    --out tmp/schema/option.examples-corpus-report.json
node build/schema/validate-corpus.js --schema tmp/schema/option.loose.schema.json \
    --corpus tmp/schema/examples-corpus --out tmp/schema/option.loose.examples-corpus-report.json
# Triage by cause (rules from the manual review, findings §8)
node build/schema/classify-errors.js tmp/schema/option.loose.examples-corpus-report.json \
    tmp/schema/examples-corpus tmp/schema/option.loose.schema.json --groups
```

Outputs in `tmp/schema/`:

| File | Content |
| --- | --- |
| `option.schema.json`, `option.loose.schema.json` | the schemas |
| `option*.report.json` | generator report: stats, non-JSON types removed, renamed definitions, fallbacks (TS constructs the generator could not handle) |
| `corpus/`, `corpus-compat/`, `corpus.summary.json` | captured options of `test/*.html` as passed to `setOption`, and after ECharts' preprocessors (backward compatibility) |
| `examples-corpus/`, `examples-corpus-compat/`, `examples-corpus.summary.json` | the same for the official examples |
| `option*.corpus*-report.json` | validation results, errors grouped by normalized path |

## Code map

| Path | Role |
| --- | --- |
| `build/schema/build-schema.js` | Runs `ts-json-schema-generator` on `EChartsOption` with ECharts specific parsers and a recording fallback |
| `build/schema/parsers.js` | Custom node parsers: runtime-only types → `never`; `keyof typeof obj`, `Pick` of classes, cyclic `Omit`, indexed access of missing keys and `ArrayLike` via the type checker (ADR-0015) |
| `build/schema/postProcess.js` | Header, stable names, discriminated unions (by `type` and by shape for `graphic`), `X \| X[]`, closed root, strict/loose, `null` in loose, open data items in strict (ADR-0014, 0016, 0017), URI-safe `$ref`s (ADR-0018) |
| `build/schema/subTypeDefaults.js` | Which sub type ECharts uses when `type` is missing (mirrors `registerSubTypeDefaulter`) |
| `build/schema/capture-test-options.js` | Builds the option corpus from `test/*.html` or, with `--examples`, from apache/echarts-examples with Playwright |
| `build/schema/validate-corpus.js` | Validates a corpus, classifies legacy syntax, aggregates errors |
| `build/schema/classify-errors.js` | Assigns each error group of a report a cause (rules from the manual review of the examples) |
| `test/ut/spec/schema/optionSchema.test.ts` | Unit tests of the schema behavior |
| `test/types/esm/{componentTypeLiterals,matrixCellChildren,optionRuntimeValues,graphicElementOptions}.ts` | dts tests of the type fixes (`npm run test:dts`, needs `npm run build:lib`) |
| `src/component/{dataZoom,visualMap,legend,timeline}/*Model.ts` | Type fix: narrow `type` to literals (see findings F-03) |
| `src/coord/matrix/MatrixModel.ts`, `src/coord/axisCommonTypes.ts`, `src/component/timeline/TimelineModel.ts`, `src/component/axisPointer/*`, `src/chart/graph/GraphSeries.ts`, `src/chart/lines/LinesSeries.ts`, `src/component/graphic/GraphicModel.ts` | Type fixes from the examples (F-07, F-13 … F-17, F-23 … F-25) |

## Result in one paragraph

Generating the schema works: ~1.6 s, 297 definitions, strict 1.6 MB minified / 230 KB gzipped, only
two TypeScript constructs needed a fallback.

Against the **official examples** (apache/echarts-examples, 373 examples with options) the **loose**
schema accepts 360 examples (96.8 % of the options; 98.6 % of the gallery examples). It was 339 before
`null` was allowed in loose (ADR-0014) and the type gaps were fixed: five in the types (F-07, F-13 … F-17),
and several that were really generator problems silently dropping properties, e.g. `select`/`blur` on 18
series and most graphic element properties (ADR-0015). The 13 remaining failures are all explained: 8 real
mistakes in the examples, 2 × `magicType: 'tiled'` (no effect at runtime), 2 × a number as axis name or
title (works only by coercion) and 1 example using the bmap extension — no unexplained false positive. The
**strict** schema accepts 85.3 % of the gallery examples (88.4 % ignoring legacy syntax) and finds 34
examples with silently ignored mistakes (`lineStyle.lineWidth`, `decal.shape`, `roseType: 'angle'`, …).
Its other failures are legacy syntax, `null`, bmap and the cases above; no type gap, no user payload in data
items (ADR-0017) and no union noise (ADR-0016) is left among its errors.

Against the 2,473 options of the regression tests (`test/*.html`, many deliberately old or odd) loose
accepts 93.7 %, strict 53.7 % (74.7 % ignoring legacy syntax).

Details: [findings.md](./findings.md), §8 for the examples, §9 and §10 for the latest fixes.
