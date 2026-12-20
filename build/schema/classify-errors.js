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
 * PROTOTYPE: triage of the error groups of a corpus report by cause.
 *
 * The rules are the result of a manual review of the apache/echarts-examples
 * corpus (see specs/json-schema/findings.md, section 8): every error group was
 * looked at and its cause decided. They are not meant to be general. Groups no
 * rule matches are classified as "null value" when the offending value is
 * `null`, else as "true positive" (a mistake in the option).
 *
 * Usage:
 *   node build/schema/classify-errors.js <corpus-report.json> <corpus dir> <schema.json> [--groups]
 */

const fs = require('fs');
const path = require('path');
const Ajv = require('ajv');

/**
 * Rules that depend on the offending value, checked per failing option
 * (one error group can mix values with different causes).
 */
const VALUE_RULES = [
    // F-08: `'tiled'` is silently ignored by the toolbox (no icon), not a type gap.
    // Other values (e.g. `'pie'`) are mistakes.
    ['no effect at runtime (magicType tiled)', function (k, option) {
        if (!/toolbox\/feature\/magicType\/type\[\] enum/.test(k)) {
            return false;
        }
        const toolbox = [].concat((option.baseOption || option).toolbox || []);
        const types = [].concat.apply([], toolbox.map(
            t => [].concat(((t.feature || {}).magicType || {}).type || [])
        ));
        const invalid = types.filter(t => ['line', 'bar', 'stack'].indexOf(t) < 0);
        return invalid.length > 0 && invalid.every(t => t === 'tiled');
    }]
];

const RULES = [
    ['null value', k => /\/sort enum|\/baseOption\/xAxis additionalProperties: data$/.test(k)],
    ['legacy', k => new RegExp(' additionalProperties: '
        + '(normal|emphasis|textStyle|x|y|x2|y2|hoverAnimation|downplay|barBorder\\w+)$').test(k)
        // ECharts 4 text style in graphic elements, see `src/util/styleCompat.ts`.
        || /style additionalProperties: (textAlign|textVerticalAlign|textFill|textStroke)$/.test(k)],
    // F-18: a number where a string is typed, works because zrender coerces text.
    ['number coerced to text', k => /xAxis\/name type|title\[\]\/text type/.test(k)],
    ['extension (bmap)', k => /additionalProperties: bmap$|coordinateSystem enum/.test(k)],
    ['corpus artifact (DOM image dropped)',
        k => /^\/backgroundColor|^\/series\[pie\]\/itemStyle\/color (required|additionalProperties: repeat)/.test(k)],
    ['user payload in data items',
        k => /data\[\].* additionalProperties: (path|size|discretion)$|categories\[\] additionalProperties: (keyword|base)$/.test(k)],
    ['schema limitation (graphic union)', k => new RegExp([
        '^/graphic\\[\\w+\\]/style additionalProperties: (text|fontSize|fill)$',
        '^/graphic(\\[\\w*\\])?(/children\\[\\w*\\])?/(type const|z not|invisible not|left type)',
        '^/graphic\\[\\] '
    ].join('|')).test(k)],
    ['type gap', k => new RegExp([
        'matrix/[xy]/data',
        'timeline/data\\[\\]/tooltip',
        'graph\\]/data\\[\\]/(name|id) type',
        'xAxis/boundaryGap type',
        'lines\\]/data\\[\\] type',
        'axisPointer/link type',
        'keyframes\\[\\] additionalProperties: scale',
        'graphic/elements\\[rect\\] additionalProperties: (ignore|silent)$',
        'graphic/elements\\[text\\] additionalProperties: (left|top)$',
        'children\\[text\\] additionalProperties: (id|left|right)$',
        'children\\[rect\\] additionalProperties: z$',
        'additionalProperties: select$'
    ].join('|')).test(k)]
];

function main() {
    const argv = process.argv.slice(2);
    const [reportFile, corpusDir, schemaFile] = argv;
    const showGroups = argv.indexOf('--groups') >= 0;
    const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    const ajv = new Ajv({ allErrors: true, strict: false, validateSchema: false, validateFormats: false });
    const validate = ajv.compile(JSON.parse(fs.readFileSync(schemaFile, 'utf8')));
    const get = (o, p) => p.split('/').slice(1).reduce((a, k) => (a == null ? a : a[k]), o);
    const caseOf = f => f.replace(/__\d+\.json$/, '');

    const groupCat = {};
    const keysByCat = {};
    report.errorGroups.forEach(function (g) {
        let cat = null;
        for (const [name, test] of RULES) {
            if (test(g.key)) {
                cat = name;
                break;
            }
        }
        if (!cat) {
            const option = JSON.parse(fs.readFileSync(path.join(corpusDir, g.files[0]), 'utf8'));
            validate(option);
            const isNull = (validate.errors || []).some(e => e.keyword === 'type'
                && get(option, e.instancePath) === null && g.key.indexOf(' type') > 0);
            cat = isNull ? 'null value' : 'true positive (mistake in option)';
        }
        groupCat[g.key] = cat;
        (keysByCat[cat] = keysByCat[cat] || []).push(g.key);
    });

    const casesByCat = {};
    const catsByCase = {};
    report.failing.forEach(function (f) {
        const c = caseOf(f.file);
        let option;
        f.errors.forEach(function (k) {
            let cat = groupCat[k];
            for (const [name, test] of VALUE_RULES) {
                option = option || JSON.parse(fs.readFileSync(path.join(corpusDir, f.file), 'utf8'));
                if (test(k, option)) {
                    cat = name;
                    if ((keysByCat[cat] = keysByCat[cat] || []).indexOf(k) < 0) {
                        keysByCat[cat].push(k);
                    }
                    break;
                }
            }
            (casesByCat[cat] = casesByCat[cat] || new Set()).add(c);
            (catsByCase[c] = catsByCase[c] || new Set()).add(cat);
        });
    });

    console.log('Failing cases: ' + Object.keys(catsByCase).length);
    console.log('cases  (only this cause)  cause  [error groups]');
    Object.keys(casesByCat)
        .sort((a, b) => casesByCat[b].size - casesByCat[a].size)
        .forEach(function (cat) {
            const only = Object.keys(catsByCase).filter(c => catsByCase[c].size === 1 && catsByCase[c].has(cat)).length;
            console.log(String(casesByCat[cat].size).padStart(5) + '  (' + String(only).padStart(3) + ')  '
                + cat + '  [' + keysByCat[cat].length + ']');
        });
    if (showGroups) {
        Object.keys(keysByCat).forEach(function (cat) {
            console.log('\n## ' + cat + '\n  ' + keysByCat[cat].join('\n  '));
        });
    }
}

main();
