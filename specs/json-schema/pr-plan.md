# Plan: from the fork prototype to small upstream pull requests

## Principles

1. **Agree first, then code.** Upstream gets an RFC (GitHub discussion or dev@ mail) before the first
   PR that adds tooling. The RFC is assembled from [README.md](./README.md), [decisions.md](./decisions.md)
   and [findings.md](./findings.md). The specs folder itself stays in the fork.
2. **Type fixes are independent of the schema.** They improve TS users' experience on their own, are easy
   to review and can be merged before the RFC is settled. Start with them.
3. **Every PR is useful on its own and green on its own** (`checktype`, `lint`, `test`, `test:dts`).
   No PR leaves the repo in a "half schema" state that users can see.
4. **Nothing is published until the schema is tested against a corpus in CI.**
5. **Each PR follows the repo conventions**: PR template, git message
   `<type>(<scope>): <subject>. close #<issue>`, ASF headers, no `dist/` changes.

## Sequence

```
Track A: types (no dependency on the schema, can start immediately)
  A1  types(dataZoom/visualMap/legend/timeline): narrow `type` literals         [done in fork: F-03]
  A2  types(matrix): accept string children of header cells                     [done in fork: F-07]
      ('tiled' in magicType is not added: it has no effect at runtime, F-08)
  A3  types(visualMap): replace `any` in visual channels                          [F-06]
  A4  types(graphic): literal union for path element types                        [F-04]
  A5  types: mark internal option properties `@internal`                          [F-11]
  A6  types(media): type `MediaUnit.option` as option, not ECUnitOption          [F-02]
  A7  types(axis/timeline/axisPointer/graph/lines): accept runtime values found in the examples
      (`boundaryGap: false`, timeline item `tooltip` object, single `link`, numeric node id/name,
      coordinate-array lines data)                                       [done in fork: F-13 … F-17]
      Numeric text (F-18) is left out: widening `name`/`text` to `string | number` spreads into
      internal code (axis builder, radar); the examples should use strings instead (D1).
  A8  types(graphic): group size in percent, tooltip as string, any `info`   [done in fork: F-23 … F-25]
      (the earlier graphic gaps F-19 and the missing `select`/`blur` states F-20 are generator
      problems, fixed in the schema tooling, see ADR-0015 and B1.)

Track B: schema tooling (needs RFC agreement)
  B0  RFC: scope, variants, distribution, null/legacy policy
  B1  build(schema): generate option JSON Schema (generator + parsers + post-processing),
      `npm run build:schema`, unit tests                                          [depends on B0]
  B2  test(schema): corpus validation in CI (examples corpus + optional test-case corpus)
                                                                                  [depends on B1]
  B3  build(release): ship schema in npm package + `exports` + versioned $id     [depends on B2]
  B4  docs: README / website section "Using the JSON Schema"; SchemaStore entry   [depends on B3]

Track D: examples (apache/echarts-examples, independent of everything else)
  D1  fix(examples): mistakes found by the schema (findings §8.4), e.g. `lineStyle.lineWidth`,
      `decal.shape`, `roseType: 'angle'`, root-level series options; also `magicType` `'tiled'`
      (no effect, F-08) and numbers as `xAxis.name` / `title.text` (F-18)
  D2  fix(examples): replace legacy syntax in the doc snippets (`itemStyle.normal`, …)

Track C: quality (after B1, in any order, each small)
  C1  types: `@discriminator type` JSDoc on unions (moves part of ADR-0005 into source)
  C2  test(schema): unit test that runs the real sub type defaulters against the schema rules (ADR-0006)
  C3  types: `@deprecated` legacy properties, if maintainers decide so (Q-03)
  C4  descriptions: import from echarts-doc or extend JSDoc (Q-05)
```

## PR details

### A1 — narrow `type` literals of component options

- Files: `src/component/dataZoom/{SliderZoomModel,InsideZoomModel}.ts`,
  `src/component/visualMap/{ContinuousModel,PiecewiseModel}.ts`,
  `src/component/legend/{LegendModel,ScrollableLegendModel}.ts`, `src/component/timeline/TimelineModel.ts`.
- Message: `fix(types): narrow the type of dataZoom, visualMap, legend and timeline options.`
- Risk: user code that assigns a non-literal `string` to `type` stops compiling
  (`const t: string = 'slider'; option.dataZoom = { type: t }`). Mention in the PR; the same already holds
  for series types, so it is consistent.
- Checks: `npm run checktype`, `npm run test:dts`, with the dts test `test/types/esm/componentTypeLiterals.ts`
  from the fork (`{type: 'slider'}` accepted, `{type: 'foo'}` rejected via `@ts-expect-error`). The other
  type PRs have their own dts test file (A2 `matrixCellChildren.ts`, A7 `optionRuntimeValues.ts`, A8
  `graphicElementOptions.ts`); each was checked to fail without its type fix.
- Size: ~30 lines. Fork commit: `fix(types): narrow type literals …`.

### A2–A6

One PR each, same pattern: type change + dts test, ≤ 100 lines. A5 needs a maintainer decision on whether
internal properties may move; if not, the schema post-processing can drop them instead.

### B0 — RFC

Draft: [rfc.md](./rfc.md). Content: problem, scope (JSON subset), strict/loose, generator choice and its caveats, numbers from
findings, distribution proposal, open questions. Ask explicitly for decisions on Q-01 … Q-05.

### B1 — schema generation

- Content: generation, the six node parsers (ADR-0003, ADR-0015), post-processing incl. `null` in the
  loose variant (ADR-0014), the `graphic` shape discriminator (ADR-0016) and open data items in strict
  (ADR-0017).
- Files: `build/schema/{build-schema,parsers,postProcess,subTypeDefaults}.js`,
  `package.json` (`devDependencies`: `ts-json-schema-generator`, `ajv`; script `build:schema`),
  `test/ut/spec/schema/optionSchema.test.ts`, `test/ut/jest.config.cjs` (one `testMatch` line).
- Not included: corpus capture (B2), anything in `src/`.
- Cleanup compared to the fork: drop the `PROTOTYPE` markers, script name per maintainers' convention,
  output directory decided in B0 (proposal: `tmp/schema` for dev, `schema/` in the package at release).
- Size: ~850 lines of build code + ~180 lines of tests (fork state). If maintainers prefer, split into
  B1a (generation + naming + non-JSON parser, loose only) and B1b (strict: discriminators, defaults, closed root).

### B2 — corpus validation in CI

- Proposal: validate the official examples (`apache/echarts-examples`) with the loose schema as a
  **required** check, strict as a **report-only** job that posts the delta of error groups.
- Measured in the fork (findings §8): loose 360 / 373 examples, after A2, A7, the generator fixes and
  `null` in loose (ADR-0014); it was 339 / 373 before. The remaining 13 are 8 mistakes, 2 × `'tiled'`,
  2 × numeric text (all D1) and 1 bmap example (Q-06). After D1 the expectation is 372 / 373, so the
  required check can start with an explicit allow-list of the known failures and shrink it with every fix.
- `capture-test-options.js` from the fork can be offered as an optional dev tool (it needs Playwright and a
  built `dist/`), but is not required for CI.

### B3 — distribution

- `npm run release` runs `build:schema`; `package.json` gets
  `"./schema/*": "./schema/*"` in `exports` and `schema/` in `files` (if used).
- `$id`: `https://echarts.apache.org/schema/<version>/option.schema.json` (needs the website to host it, or
  use the unpkg/jsdelivr URL).
- Excluded from the repo like `dist/` (AGENTS.md: no generated files in non-release PRs).

## How the fork relates to the PRs

The fork keeps moving faster than upstream (ADR-0013):

| Fork commit | Becomes |
| --- | --- |
| `fix(types): narrow type literals …` | A1 as-is |
| `build(schema): add prototype …` | B1 (after cleanup), possibly split B1a/B1b |
| `test(schema): unit tests …` | part of B1 |
| `build(schema): corpus capture and validation …` | basis for B2 (validation part), capture stays a dev tool |
| `docs(schema): specs …` | input for the RFC (B0), not upstreamed as files |
| `build(schema): capture and validate the official examples …` | basis for B2 (examples check) and D1/D2 |
| `fix(types): accept string children in matrix header cells.` | A2 as-is |
| `fix(types): accept runtime values of axis, timeline, axisPointer, graph and lines options.` | A7 as-is |
| `build(schema): resolve picks, omits, indexed access and ArrayLike with the type checker.` | part of B1 |
| `build(schema): allow null in the loose schema.` | part of B1 |
| `test(schema): …` | part of B1 (the type-fix cases can go with A2/A7 as dts tests) |
| `build(schema): classify EC4 text style and magicType 'tiled' …` | B2 tooling |
| `test(types): check the type literals …` | dts test of A1 |
| `test(types): check string children in matrix header cells.` | dts test of A2 |
| `test(types): check runtime values of axis, …` | dts test of A7 |
| `fix(types): accept percent size, string tooltip and any info in graphic elements.` + its `test(types)` | A8 |
| `build(schema): discriminate graphic by elements and keep data items open in strict.` | part of B1 |

Procedure per PR: create a branch from `upstream/master`, `git cherry-pick` the fork commit(s), remove
prototype-only parts, run the repo checks, open the PR with the template. Findings that come up in review
go back into [findings.md](./findings.md) in the fork.
