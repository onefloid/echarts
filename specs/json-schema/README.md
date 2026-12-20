# JSON Schema for the ECharts option — prototype

Status: **prototype in this fork** (branch `claude/optimistic-shannon-u59az6`).
Goal: prove that a JSON Schema for `EChartsOption` can be generated from the existing
TypeScript types, measure how good it is against real options, and prepare a sequence of
small upstream pull requests.

These specs are written in English so they can be reused for an upstream RFC
(dev@echarts.apache.org / GitHub discussion) and for PR descriptions.

| Document | Content |
| --- | --- |
| [decisions.md](./decisions.md) | Architecture decisions (ADR-0001 … ADR-0013), with alternatives and reasons |
| [findings.md](./findings.md) | What the prototype measured: schema stats, corpus validation results, type gaps found |
| [pr-plan.md](./pr-plan.md) | How to bring this upstream in small, reviewable PRs, and how the fork relates to them |
| [open-questions.md](./open-questions.md) | Questions to settle with the maintainers before or during the upstream work |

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
| `build/schema/parsers.js` | Custom node parsers: runtime-only types → `never`; `keyof typeof obj` via the type checker |
| `build/schema/postProcess.js` | Header, stable names, discriminated unions, `X \| X[]`, closed root, strict/loose |
| `build/schema/subTypeDefaults.js` | Which sub type ECharts uses when `type` is missing (mirrors `registerSubTypeDefaulter`) |
| `build/schema/capture-test-options.js` | Builds the option corpus from `test/*.html` or, with `--examples`, from apache/echarts-examples with Playwright |
| `build/schema/validate-corpus.js` | Validates a corpus, classifies legacy syntax, aggregates errors |
| `build/schema/classify-errors.js` | Assigns each error group of a report a cause (rules from the manual review of the examples) |
| `test/ut/spec/schema/optionSchema.test.ts` | Unit tests of the schema behavior |
| `src/component/{dataZoom,visualMap,legend,timeline}/*Model.ts` | Type fix: narrow `type` to literals (see findings F-03) |

## Result in one paragraph

Generating the schema works: ~1.5 s, 295 definitions, 1.5 MB minified / 216 KB gzipped, only
two TypeScript constructs needed a fallback.

Against the **official examples** (apache/echarts-examples, 373 examples with options) the **loose**
schema accepts 339 examples (91.6 % of the options; 93.5 % of the gallery examples). Every one of the 34
failures was reviewed: 15 are type gaps, 11 are `null` values, 8 are real mistakes in the examples, 1 uses
the bmap extension. With `null` accepted and the type gaps fixed, 97.6 % would pass and the rest are true
positives — no unexplained false positive. The **strict** schema accepts 80.2 % of the gallery examples and
found 30 examples with silently ignored mistakes (`lineStyle.lineWidth`, `decal.shape`, `roseType: 'angle'`, …).

Against the 2,473 options of the regression tests (`test/*.html`, many deliberately old or odd) loose
accepts 87.5 %, strict 48.2 % (68.0 % ignoring legacy syntax).

The remaining gaps are mostly in the TypeScript types themselves, which a schema makes visible.
Details: [findings.md](./findings.md), §8 for the examples.
