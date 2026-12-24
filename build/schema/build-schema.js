/*
* Licensed to the Apache Software Foundation (ASF) under one
* or more contributor license agreements.  See the NOTICE file
* distributed with this work for additional information
* regarding copyright ownership.  The ASF licenses this file
* to you under the Apache License, Version 2.0 (the
* "License"); you may not use this file except in compliance
* with the License.  You may obtain a copy of the License at
*
*   http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing,
* software distributed under the License is distributed on an
* "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
* KIND, either express or implied.  See the License for the
* specific language governing permissions and limitations
* under the License.
*/

/**
 * PROTOTYPE: generates a JSON Schema for `EChartsOption` from the TypeScript
 * source of truth (`src/export/option.ts`).
 *
 * See `specs/json-schema/` for the design, decisions and the PR plan.
 *
 * Usage:
 *   node build/schema/build-schema.js [--loose] [--out <dir>] [--type <TypeName>]
 *
 *   --loose   Allow additional properties on all objects (no typo detection).
 *   --out     Output directory (default: `tmp/schema/`, git-ignored).
 *   --type    Root type to generate (default: `EChartsOption`).
 */

const fs = require('fs');
const path = require('path');
const tsj = require('ts-json-schema-generator');
// Use the TypeScript instance of the generator (it differs from the repo's
// TypeScript version and `SyntaxKind` values are not stable across versions).
const ts = require(require.resolve('typescript', {
    paths: [require.resolve('ts-json-schema-generator')]
}));
const { AnyType, UnknownNodeError } = tsj;
const { postProcess } = require('./postProcess');
const {
    NonJsonTypeParser, KeyofTypeofParser, ClassPickParser, ResolvedOmitParser,
    MissingIndexedKeyParser, ArrayLikeParser
} = require('./parsers');

const ROOT = path.resolve(__dirname, '../..');

function parseArgs(argv) {
    const args = {
        loose: false,
        out: path.join(ROOT, 'tmp/schema'),
        type: 'EChartsOption'
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--loose') {
            args.loose = true;
        }
        else if (arg === '--out') {
            args.out = path.resolve(argv[++i]);
        }
        else if (arg === '--type') {
            args.type = argv[++i];
        }
        else {
            throw new Error('Unknown argument: ' + arg);
        }
    }
    return args;
}

function relativeLocation(node) {
    const sourceFile = node.getSourceFile();
    const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    return path.relative(ROOT, sourceFile.fileName).replace(/\\/g, '/') + ':' + (pos.line + 1);
}

/**
 * Instead of aborting on the first TypeScript construct the generator can not
 * handle, fall back to `{}` (accept anything) and record where it happened.
 * The recorded list is the work list for tightening types (see specs).
 */
function installFallback(chainNodeParser, diagnostics) {
    const originalCreateType = chainNodeParser.createType.bind(chainNodeParser);
    chainNodeParser.createType = function (node, context, reference) {
        try {
            return originalCreateType(node, context, reference);
        }
        catch (e) {
            // The innermost failing node is caught first, so the recorded
            // location is the place to fix.
            const cause = rootCause(e);
            diagnostics.push({
                kind: cause.name || 'Error',
                message: String(cause.message).split('\n')[0],
                nodeKind: ts.SyntaxKind[node.kind],
                location: relativeLocation(node),
                text: node.getText().replace(/\s+/g, ' ').slice(0, 160)
            });
            return new AnyType();
        }
    };
}

/**
 * Different modules export types with the same name (e.g. `LineSeriesOption`
 * in `src/chart/line/LineSeries.ts` and in `src/export/option.ts`). The
 * generator keys definitions by name only and refuses duplicates.
 *
 * Names exported from more than one module are qualified with their module
 * path, except in `src/export/*` which is the public API and keeps the plain
 * name. The set of colliding names is computed up front, so naming does not
 * depend on traversal order.
 */
function collectCollidingNames(program) {
    const files = new Map();
    for (const sourceFile of program.getSourceFiles()) {
        if (program.isSourceFileDefaultLibrary(sourceFile)) {
            continue;
        }
        const file = moduleId(sourceFile.fileName);
        ts.forEachChild(sourceFile, function (node) {
            if ((node.kind === ts.SyntaxKind.InterfaceDeclaration
                || node.kind === ts.SyntaxKind.TypeAliasDeclaration
                || node.kind === ts.SyntaxKind.EnumDeclaration)
                && node.modifiers
                && node.modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
            ) {
                const name = node.name.text;
                if (!files.has(name)) {
                    files.set(name, new Set());
                }
                files.get(name).add(file);
            }
        });
    }
    const colliding = new Set();
    files.forEach(function (set, name) {
        if (set.size > 1) {
            colliding.add(name);
        }
    });
    return colliding;
}

function moduleId(fileName) {
    return path.relative(ROOT, fileName)
        .replace(/\\/g, '/')
        .replace(/^node_modules\//, '')
        .replace(/^src\//, 'echarts/')
        .replace(/\/src\//, '/')
        .replace(/\.d\.ts$|\.ts$/, '');
}

function installUniqueDefinitionNames(colliding, renames) {
    const proto = tsj.ExposeNodeParser.prototype;
    const originalGetDefinitionName = proto.__echartsOriginalGetDefinitionName
        || proto.getDefinitionName;
    proto.__echartsOriginalGetDefinitionName = originalGetDefinitionName;
    proto.getDefinitionName = function (node, context) {
        const name = originalGetDefinitionName.call(this, node, context);
        const baseName = name.split('<')[0];
        if (!colliding.has(baseName)) {
            return name;
        }
        const file = moduleId(node.getSourceFile().fileName);
        if (file.indexOf('echarts/export/') === 0) {
            return name;
        }
        const qualified = file.replace(/\//g, '.') + '.' + name;
        renames[qualified] = name;
        return qualified;
    };
}

function rootCause(e) {
    let cause = e;
    while (cause && cause.cause) {
        cause = cause.cause;
    }
    return cause || e;
}

function generate(args) {
    const config = {
        path: path.join(ROOT, 'src/export/option.ts'),
        tsconfig: path.join(ROOT, 'tsconfig.json'),
        type: args.type,
        expose: 'export',
        topRef: true,
        jsDoc: 'extended',
        sortProps: true,
        // `npm run checktype` already type checks the sources.
        skipTypeCheck: true,
        // The loose variant is derived from the strict one in post processing:
        // generating with `additionalProperties: true` hits a generator bug
        // (missing definitions for hidden function types).
        additionalProperties: false,
        // Functions are not representable in JSON. Treat them as `never`, so
        // `string | Function` becomes `string` and pure function properties
        // disappear from the schema (see ADR-0003).
        functions: 'hide',
        encodeRefs: false
    };

    const diagnostics = [];
    const renames = {};
    const nonJsonTypes = {};
    const completedConfig = Object.assign({}, tsj.DEFAULT_CONFIG, config);
    const program = tsj.createProgram(completedConfig);
    installUniqueDefinitionNames(collectCollidingNames(program), renames);
    const parser = tsj.createParser(program, completedConfig, function (chain) {
        installFallback(chain, diagnostics);
        chain.addNodeParser(new ClassPickParser(program, chain));
        chain.addNodeParser(new ResolvedOmitParser(program, chain));
        chain.addNodeParser(new MissingIndexedKeyParser(program, chain));
        chain.addNodeParser(new ArrayLikeParser(program, chain));
        chain.addNodeParser(new NonJsonTypeParser(program, nonJsonTypes));
        chain.addNodeParser(new KeyofTypeofParser(program));
    });
    const formatter = tsj.createFormatter(completedConfig);
    const generator = new tsj.SchemaGenerator(program, parser, formatter, completedConfig);

    const schema = generator.createSchema(args.type);
    return { schema, diagnostics, renames, nonJsonTypes };
}

/**
 * Generate and post process. Used by `main` and by unit tests.
 */
function buildSchema(opts) {
    const args = Object.assign({ loose: false, type: 'EChartsOption' }, opts);
    const { schema: rawSchema, diagnostics, renames, nonJsonTypes } = generate(args);
    const { schema, stats } = postProcess(rawSchema, {
        loose: args.loose,
        version: require(path.join(ROOT, 'package.json')).version
    });
    return { schema, stats, diagnostics, renames, nonJsonTypes };
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const start = Date.now();
    const { schema, stats, diagnostics, renames, nonJsonTypes } = buildSchema(args);

    const baseName = args.type === 'EChartsOption' ? 'option' : args.type;
    const suffix = args.loose ? '.loose' : '';
    fs.mkdirSync(args.out, { recursive: true });
    const schemaFile = path.join(args.out, baseName + suffix + '.schema.json');
    const reportFile = path.join(args.out, baseName + suffix + '.report.json');
    fs.writeFileSync(schemaFile, JSON.stringify(schema, null, 2) + '\n');
    fs.writeFileSync(reportFile, JSON.stringify({
        type: args.type,
        loose: args.loose,
        durationMs: Date.now() - start,
        stats,
        nonJsonTypes,
        renamedDefinitions: renames,
        diagnostics
    }, null, 2) + '\n');

    console.log('Schema:      ' + path.relative(ROOT, schemaFile)
        + ' (' + Math.round(fs.statSync(schemaFile).size / 1024) + ' KiB)');
    console.log('Report:      ' + path.relative(ROOT, reportFile));
    console.log('Definitions: ' + stats.definitions
        + ' (' + stats.discriminatedUnions + ' discriminated unions, '
        + stats.acceptAnythingSchemas + ' accept-anything holes)');
    console.log('Fallbacks:   ' + diagnostics.length + ' unsupported TS constructs replaced by {}');
    console.log('Duration:    ' + (Date.now() - start) + ' ms');
}

module.exports = { buildSchema };

if (require.main === module) {
    main();
}
