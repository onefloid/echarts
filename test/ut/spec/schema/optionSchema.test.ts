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
 * PROTOTYPE: behavior of the generated option JSON Schema.
 * See specs/json-schema/.
 */

import Ajv, { ValidateFunction, ErrorObject } from 'ajv';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// The generator is run as a child process: it needs a newer Node.js module
// resolution (`node:` imports) than the Jest version of this repo supports.
const ROOT = path.resolve(__dirname, '../../../..');
const OUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'echarts-schema-'));

function compile(loose: boolean): ValidateFunction {
    execFileSync(process.execPath, [
        path.join(ROOT, 'build/schema/build-schema.js'),
        '--out', OUT_DIR
    ].concat(loose ? ['--loose'] : []), { stdio: 'ignore' });
    const file = path.join(OUT_DIR, 'option' + (loose ? '.loose' : '') + '.schema.json');
    const schema = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ajv = new Ajv({ allErrors: true, strict: false, validateSchema: false, validateFormats: false });
    return ajv.compile(schema);
}

function errorsOf(validate: ValidateFunction, option: unknown): string[] {
    if (validate(option)) {
        return [];
    }
    return (validate.errors as ErrorObject[])
        .filter(e => e.keyword !== 'if' && e.keyword !== 'anyOf')
        .map(e => e.instancePath + ' ' + e.keyword
            + (e.keyword === 'additionalProperties' ? ':' + e.params.additionalProperty : ''));
}

describe('option JSON Schema (prototype)', function () {

    let strict: ValidateFunction;
    let loose: ValidateFunction;

    beforeAll(function () {
        strict = compile(false);
        loose = compile(true);
    }, 120000);

    afterAll(function () {
        (fs as any).rmSync(OUT_DIR, { recursive: true, force: true });
    });

    const validOptions: Record<string, unknown> = {
        'empty option': {},
        'basic bar chart': {
            title: { text: 'Sales', left: 'center' },
            tooltip: { trigger: 'axis' },
            legend: { data: ['2024'] },
            xAxis: { type: 'category', data: ['Mon', 'Tue', 'Wed'] },
            yAxis: { type: 'value' },
            series: [{ name: '2024', type: 'bar', data: [120, 200, 150], itemStyle: { borderRadius: 4 } }]
        },
        'pie with object data and rich label': {
            series: {
                type: 'pie',
                radius: ['40%', '70%'],
                data: [{ name: 'A', value: 1 }, { name: 'B', value: 2 }],
                label: { formatter: '{b}: {d}%', rich: { b: { fontWeight: 'bold' } } }
            }
        },
        'dataset with encode': {
            dataset: { source: [['product', '2015'], ['Matcha', 43.3]] },
            xAxis: { type: 'category' },
            yAxis: {},
            series: [{ type: 'line', encode: { x: 'product', y: '2015' } }]
        },
        'axis without type but with data defaults to category': {
            xAxis: { data: ['a', 'b'], boundaryGap: false },
            yAxis: {}
        },
        'dataZoom and visualMap without type use their defaults': {
            dataZoom: [{ start: 0, end: 50 }, { type: 'inside' }],
            visualMap: [
                { min: 0, max: 10, calculable: true },
                { pieces: [{ min: 0, max: 5 }, { min: 5 }] }
            ]
        },
        'gradient color': {
            series: [{
                type: 'line',
                data: [1, 2],
                areaStyle: {
                    color: {
                        type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
                        colorStops: [{ offset: 0, color: 'red' }, { offset: 1, color: 'blue' }]
                    }
                }
            }]
        },
        'timeline with baseOption and options': {
            baseOption: { timeline: { axisType: 'category', data: ['2001', '2002'] }, series: [{ type: 'bar' }] },
            options: [{ series: [{ data: [1, 2] }] }, { series: [{ data: [3, 4] }] }]
        }
    };

    Object.keys(validOptions).forEach(function (name) {
        it('accepts: ' + name, function () {
            expect(errorsOf(strict, validOptions[name])).toEqual([]);
            expect(errorsOf(loose, validOptions[name])).toEqual([]);
        });
    });

    it('rejects a typo in a root component name (strict only)', function () {
        const option = { xAxix: { type: 'category' } };
        expect(errorsOf(strict, option)).toContain(' additionalProperties:xAxix');
        expect(errorsOf(loose, option)).toEqual([]);
    });

    it('rejects a typo in a nested property (strict only)', function () {
        const option = { series: [{ type: 'bar', data: [1], itemStyle: { borderRadus: 4 } }] };
        expect(errorsOf(strict, option)).toContain('/series/0/itemStyle additionalProperties:borderRadus');
        expect(errorsOf(loose, option)).toEqual([]);
    });

    it('reports errors of the matching series type only', function () {
        const option = { series: [{ type: 'pie', radius: '50%', smooth: true }] };
        // `smooth` is a line series option. Without discriminators the
        // validator would report errors for all 23 series types.
        expect(errorsOf(strict, option)).toEqual(['/series/0 additionalProperties:smooth']);
    });

    it('rejects an unknown series type (strict only)', function () {
        const option = { series: [{ type: 'lines3D' }] };
        expect(errorsOf(strict, option)).toContain('/series/0/type enum');
        expect(errorsOf(loose, option)).toEqual([]);
    });

    it('rejects wrong value types and enum values in both variants', function () {
        const option = { tooltip: { trigger: 'hover' }, title: { show: 'yes' } };
        for (const validate of [strict, loose]) {
            const errors = errorsOf(validate, option);
            expect(errors).toContain('/tooltip/trigger enum');
            expect(errors).toContain('/title/show type');
        }
    });

    it('rejects legacy `normal` style hierarchy (handled by backward compat at runtime)', function () {
        const option = { series: [{ type: 'bar', itemStyle: { normal: { color: 'red' } } }] };
        expect(errorsOf(strict, option)).toContain('/series/0/itemStyle additionalProperties:normal');
    });

    it('uses the runtime sub type default of a type-less axis', function () {
        // A value axis (no `data`) has no `boundaryGap: [min, max]` restriction,
        // but `alignTicks` is only valid on value/log axes:
        expect(errorsOf(strict, { yAxis: { alignTicks: true } })).toEqual([]);
        // With `data` ECharts uses a category axis, where `alignTicks` is unknown.
        expect(errorsOf(strict, { yAxis: { data: ['a'], alignTicks: true } }))
            .toEqual(['/yAxis additionalProperties:alignTicks']);
    });
});
