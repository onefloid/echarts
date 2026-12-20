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
```

Outputs in `tmp/schema/`:

| File | Content |
| --- | --- |
| `option.schema.json`, `option.loose.schema.json` | the schemas |
| `option*.report.json` | generator report: stats, non-JSON types removed, renamed definitions, fallbacks (TS constructs the generator could not handle) |
| `corpus/`, `corpus-compat/`, `corpus.summary.json` | captured options as passed to `setOption`, and after ECharts' preprocessors (backward compatibility) |
| `option*.corpus*-report.json` | validation results, errors grouped by normalized path |

## Code map

| Path | Role |
| --- | --- |
| `build/schema/build-schema.js` | Runs `ts-json-schema-generator` on `EChartsOption` with ECharts specific parsers and a recording fallback |
| `build/schema/parsers.js` | Custom node parsers: runtime-only types → `never`; `keyof typeof obj` via the type checker |
| `build/schema/postProcess.js` | Header, stable names, discriminated unions, `X \| X[]`, closed root, strict/loose |
| `build/schema/subTypeDefaults.js` | Which sub type ECharts uses when `type` is missing (mirrors `registerSubTypeDefaulter`) |
| `build/schema/capture-test-options.js` | Builds the option corpus from `test/*.html` with Playwright |
| `build/schema/validate-corpus.js` | Validates a corpus, classifies legacy syntax, aggregates errors |
| `test/ut/spec/schema/optionSchema.test.ts` | Unit tests of the schema behavior |
| `src/component/{dataZoom,visualMap,legend,timeline}/*Model.ts` | Type fix: narrow `type` to literals (see findings F-03) |

## Result in one paragraph

Generating the schema works: ~1.5 s, 295 definitions, 1.5 MB minified / 216 KB gzipped, only
two TypeScript constructs needed a fallback. The **loose** schema accepts 87.5 % of 2,473
real options captured from the test suite; most of the rest are genuine mistakes or loose
usage in test cases (typos, `null` values, wrong placement). The **strict** schema accepts
48.2 % as-is and 68.0 % when legacy syntax (ECharts 2–4 options still supported by the
backward-compatibility code) is ignored; it found real typos in the test suite (e.g. `chidren`).
The remaining gaps are mostly in the TypeScript types themselves, which a schema makes visible.
Details: [findings.md](./findings.md).
