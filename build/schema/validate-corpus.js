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
 * PROTOTYPE: validates every option of a corpus directory against a schema and
 * aggregates the errors into a report, grouped by normalized path, so that
 * systematic schema gaps (or type gaps) stand out.
 *
 * Usage:
 *   node build/schema/validate-corpus.js [--schema <file>] [--corpus <dir>]
 *       [--out <file>] [--top <n>] [--max-array <n>]
 */

const fs = require('fs');
const path = require('path');
const Ajv = require('ajv');

const ROOT = path.resolve(__dirname, '../..');

function parseArgs(argv) {
    const args = {
        schema: path.join(ROOT, 'tmp/schema/option.schema.json'),
        corpus: path.join(ROOT, 'tmp/schema/corpus'),
        out: null,
        top: 40,
        maxArray: 200
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--schema') {
            args.schema = path.resolve(argv[++i]);
        }
        else if (arg === '--corpus') {
            args.corpus = path.resolve(argv[++i]);
        }
        else if (arg === '--out') {
            args.out = path.resolve(argv[++i]);
        }
        else if (arg === '--top') {
            args.top = +argv[++i];
        }
        else if (arg === '--max-array') {
            args.maxArray = +argv[++i];
        }
        else {
            throw new Error('Unknown argument: ' + arg);
        }
    }
    if (!args.out) {
        args.out = args.schema.replace(/\.schema\.json$/, '') + '.corpus-report.json';
    }
    return args;
}

/**
 * Truncate long arrays (large data sets are repetitive, and validating
 * millions of data items only costs time).
 */
function truncateArrays(value, max) {
    if (Array.isArray(value)) {
        if (value.length > max) {
            value.length = max;
        }
        value.forEach(v => truncateArrays(v, max));
    }
    else if (value && typeof value === 'object') {
        Object.keys(value).forEach(k => truncateArrays(value[k], max));
    }
    return value;
}

/**
 * Property names that are legacy syntax still accepted at runtime (by
 * src/preprocessor/backwardCompat.ts, src/preprocessor/helper/compatStyle.ts
 * or layout code), but intentionally not part of the TypeScript types.
 * An `additionalProperties` error on one of them is classified as "legacy".
 */
const LEGACY_PROPS = [
    // compatStyle: `itemStyle.normal`, `itemStyle.emphasis`, `label.normal`, ...
    'normal', 'emphasis',
    // compatStyle: `label.textStyle`, `axisLabel.textStyle`, ...
    'textStyle',
    // backwardCompat: bar border
    'barBorderRadius', 'barBorderColor', 'barBorderWidth',
    // backwardCompat: renamed series options
    'hoverAnimation', 'clipOverflow', 'clockWise', 'hoverOffset', 'focusNodeAdjacency',
    'mapType', 'mapLocation', 'highlightPolicy', 'downplay',
    // ECharts 2 layout: x/y/x2/y2 instead of left/top/right/bottom
    'x', 'y', 'x2', 'y2',
    // ECharts 2 `itemStyle.normal.{label,lineStyle,areaStyle}` after flattening
    'label', 'lineStyle', 'areaStyle',
    // ECharts 4 `aria.show` (now `aria.enabled`)
    'show'
];

/**
 * ECharts 4 graphic / custom series text style, converted by
 * `convertFromEC4CompatibleStyle` in `src/util/styleCompat.ts`.
 * Only legacy inside a `style` object.
 */
const EC4_STYLE_PROPS = [
    'textFill', 'textStroke', 'textPosition', 'textOffset', 'textRotation', 'textDistance',
    'textStrokeWidth', 'textAlign', 'textVerticalAlign', 'textLineHeight', 'textWidth', 'textHeight',
    'textBackgroundColor', 'textPadding', 'textBorderColor', 'textBorderWidth', 'textBorderRadius',
    'textBoxShadowColor', 'textBoxShadowBlur', 'textBoxShadowOffsetX', 'textBoxShadowOffsetY'
];

function isLegacyError(key) {
    const m = key.match(/ additionalProperties: (\S+)$/);
    // ECharts 4 transform of graphic elements, see `LEGACY_TRANSFORM_PROPS`
    // in `src/animation/customGraphicTransition.ts`.
    if (m && ['position', 'scale', 'origin'].indexOf(m[1]) >= 0 && /^\/(baseOption\/)?graphic\b/.test(key)) {
        return true;
    }
    if (m && EC4_STYLE_PROPS.indexOf(m[1]) >= 0) {
        return /\/style additionalProperties/.test(key);
    }
    if (!m || LEGACY_PROPS.indexOf(m[1]) < 0) {
        return false;
    }
    if (m[1] === 'show') {
        return /^\/(baseOption\/)?aria /.test(key);
    }
    if (m[1] === 'label' || m[1] === 'lineStyle' || m[1] === 'areaStyle') {
        return /\/itemStyle additionalProperties/.test(key);
    }
    return true;
}

function caseOf(file) {
    return file.replace(/__\d+\.json$/, '');
}

function createValidator(schema) {
    const ajv = new Ajv({
        allErrors: true,
        strict: false,
        // The generator emits `$comment`, descriptions etc.
        validateSchema: false,
        // `Date` is emitted as `format: date-time`; formats are annotations
        // here (ECharts parses many date string formats anyway).
        validateFormats: false
    });
    return ajv.compile(schema);
}

/**
 * Only report the deepest errors: an error at `/series/0` caused by
 * `/series/0/label/foo` is noise. Also drop the bookkeeping errors of
 * `if/then` and `anyOf`.
 */
function leafErrors(errors) {
    const filtered = errors.filter(e => e.keyword !== 'if' && e.keyword !== 'anyOf');
    function isBelow(o, e) {
        return o.instancePath.indexOf(e.instancePath + '/') === 0;
    }
    return filtered.filter(function (e) {
        // A deeper error explains this one.
        if (filtered.some(o => o !== e && isBelow(o, e))) {
            return false;
        }
        // `X | X[]`: when the value is an object with errors, the "must be
        // array" error of the other branch is noise.
        if (e.keyword === 'type' && filtered.some(o => o !== e && o.keyword !== 'type'
            && o.instancePath === e.instancePath)) {
            return false;
        }
        return true;
    });
}

function normalizePath(instancePath, option) {
    // Replace array indices by `*`, but keep the series/component type to make
    // the path meaningful: /series/3/label -> /series[bar]/label
    const parts = instancePath.split('/').slice(1);
    let node = option;
    const out = [];
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        node = node == null ? undefined : node[part];
        if (/^\d+$/.test(part)) {
            const t = node && typeof node === 'object' && typeof node.type === 'string' ? node.type : '';
            out[out.length - 1] += '[' + t + ']';
        }
        else {
            out.push(part);
        }
    }
    return '/' + out.join('/');
}

function errorKey(e, option) {
    let key = normalizePath(e.instancePath, option) + ' ' + e.keyword;
    if (e.keyword === 'additionalProperties') {
        key += ': ' + e.params.additionalProperty;
    }
    else if (e.keyword === 'enum') {
        key += ': ' + JSON.stringify(e.params.allowedValues).slice(0, 80);
    }
    else if (e.keyword === 'type') {
        key += ': ' + e.params.type;
    }
    return key;
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const schema = JSON.parse(fs.readFileSync(args.schema, 'utf8'));
    const t0 = Date.now();
    const validate = createValidator(schema);
    const compileMs = Date.now() - t0;

    const files = fs.readdirSync(args.corpus).filter(f => /\.json$/.test(f)).sort();
    const groups = {};
    const failing = [];
    const t1 = Date.now();
    files.forEach(function (file) {
        const option = truncateArrays(
            JSON.parse(fs.readFileSync(path.join(args.corpus, file), 'utf8')), args.maxArray
        );
        if (validate(option)) {
            return;
        }
        const errors = leafErrors(validate.errors);
        const keys = {};
        errors.forEach(function (e) {
            keys[errorKey(e, option)] = e;
        });
        const errorKeys = Object.keys(keys);
        failing.push({ file, errors: errorKeys, legacyOnly: errorKeys.every(isLegacyError) });
        Object.keys(keys).forEach(function (key) {
            const g = groups[key] || (groups[key] = { count: 0, legacy: isLegacyError(key), cases: {}, files: [] });
            g.cases[caseOf(file)] = 1;
            g.count++;
            if (g.files.length < 5) {
                g.files.push(file);
            }
        });
    });
    const validateMs = Date.now() - t1;

    const sortedGroups = Object.keys(groups)
        .map(key => Object.assign({ key }, groups[key], { cases: Object.keys(groups[key].cases).length }))
        .sort((a, b) => b.cases - a.cases || b.count - a.count);

    const allCases = {};
    files.forEach(f => {
        allCases[caseOf(f)] = 'valid';
    });
    failing.forEach(f => {
        const c = caseOf(f.file);
        if (!f.legacyOnly) {
            allCases[c] = 'invalid';
        }
        else if (allCases[c] === 'valid') {
            allCases[c] = 'legacyOnly';
        }
    });
    const caseStates = Object.keys(allCases).map(c => allCases[c]);
    const legacyOnly = failing.filter(f => f.legacyOnly).length;

    const report = {
        schema: path.relative(ROOT, args.schema),
        corpus: path.relative(ROOT, args.corpus),
        options: files.length,
        valid: files.length - failing.length,
        invalid: failing.length,
        validRatio: files.length ? +((files.length - failing.length) / files.length).toFixed(4) : null,
        invalidOnlyByLegacySyntax: legacyOnly,
        validIgnoringLegacyRatio: files.length
            ? +((files.length - failing.length + legacyOnly) / files.length).toFixed(4) : null,
        cases: {
            total: caseStates.length,
            valid: caseStates.filter(c => c === 'valid').length,
            legacyOnly: caseStates.filter(c => c === 'legacyOnly').length,
            invalid: caseStates.filter(c => c === 'invalid').length
        },
        compileMs,
        validateMs,
        errorGroups: sortedGroups,
        failing
    };
    fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n');

    console.log('Schema:  ' + report.schema + ' (compiled in ' + compileMs + ' ms)');
    console.log('Options: ' + report.options + ', valid: ' + report.valid
        + ' (' + (report.validRatio * 100).toFixed(1) + '%), invalid: ' + report.invalid
        + ', validated in ' + validateMs + ' ms');
    console.log('         ' + legacyOnly + ' invalid only by legacy syntax => '
        + (report.validIgnoringLegacyRatio * 100).toFixed(1) + '% valid ignoring legacy');
    console.log('Cases:   ' + report.cases.total + ', valid: ' + report.cases.valid
        + ', legacy only: ' + report.cases.legacyOnly + ', invalid: ' + report.cases.invalid);
    console.log('Report:  ' + path.relative(ROOT, args.out));
    if (args.top) {
        console.log('\nTop error groups (cases options  normalized-path keyword):');
        sortedGroups.slice(0, args.top).forEach(function (g) {
            console.log(String(g.cases).padStart(5) + ' ' + String(g.count).padStart(7) + '  '
                + (g.legacy ? '[legacy] ' : '') + g.key);
        });
    }
}

main();
