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

function schemaFile(loose: boolean): string {
    return path.join(OUT_DIR, 'option' + (loose ? '.loose' : '') + '.schema.json');
}

function compile(loose: boolean): ValidateFunction {
    execFileSync(process.execPath, [
        path.join(ROOT, 'build/schema/build-schema.js'),
        '--out', OUT_DIR
    ].concat(loose ? ['--loose'] : []), { stdio: 'ignore' });
    const schema = JSON.parse(fs.readFileSync(schemaFile(loose), 'utf8'));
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
        },
        // Type gaps found by the validation against the official examples.
        'matrix header cells with string children': {
            matrix: { x: { data: [{ value: 'A', children: ['A1', { value: 'A2', children: ['A21'] }] }] } }
        },
        'boundaryGap false on a value axis': {
            xAxis: { type: 'value', boundaryGap: false }, yAxis: { boundaryGap: false }
        },
        'timeline data item with tooltip object': {
            timeline: { data: ['2001', { value: '2002', tooltip: { formatter: '{b}' } }] }
        },
        'single axisPointer link object': {
            axisPointer: { link: { xAxisIndex: 'all' } }
        },
        'graph nodes with numeric id and name': {
            series: [{
                type: 'graph',
                data: [{ id: 0, name: 2001 }, { id: 1, name: 'b' }],
                links: [{ source: 0, target: 1 }]
            }]
        },
        'lines data items given as coords only': {
            series: [{ type: 'lines', coordinateSystem: 'geo', data: [[[120, 30], [121, 31]]] }]
        },
        'select and blur states on a scatter series': {
            series: [{
                type: 'scatter',
                selectedMode: 'single',
                select: { label: { color: '#fff' } },
                blur: { itemStyle: { opacity: 0.1 } }
            }]
        },
        'graphic elements with transform, layout, z and silent': {
            graphic: {
                elements: [{
                    type: 'group', left: 'center', top: 10, rotation: 0.5, scaleX: 2,
                    children: [
                        { type: 'rect', z: 100, silent: true, shape: { width: 10, height: 10 } },
                        { type: 'text', id: 't', left: 0, x: 5, style: { text: 'x', fill: '#333' } }
                    ]
                }]
            }
        },
        'dataset in keyed column format': {
            dataset: { source: { product: ['Matcha', 'Milk Tea'], 2015: [43.3, 83.1] } }
        },
        'graphic as a single element, a list of elements or the component': {
            baseOption: { graphic: { type: 'rect', left: 10, shape: { width: 10, height: 10 } } },
            options: [
                { graphic: [{ type: 'circle', shape: { r: 5 } }, { type: 'text', style: { text: 'x' } }] },
                { graphic: { elements: [{ type: 'image', style: { image: 'logo.png' } }] } }
            ]
        },
        'graphic group size in percent, tooltip as string, any info': {
            graphic: [{
                type: 'group', width: '50%', height: 100, info: 42,
                children: [{ type: 'rect', tooltip: 'Rect', shape: { width: 10, height: 10 } }]
            }]
        },
        'user payload in data items': {
            series: [{
                type: 'treemap',
                data: [{ name: 'a', value: 1, path: 'a', children: [{ name: 'b', value: 2, size: 3 }] }]
            }, {
                type: 'graph',
                categories: [{ name: 'c', keyword: { x: 1 } }],
                data: [{ id: 0, name: 'n', extra: [1, 2] }]
            }, {
                type: 'line',
                data: [{ value: 1, myId: 7 }],
                markLine: { data: [[{ coord: [0, 0], note: 'a' }, { coord: [1, 1] }]] }
            }]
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

    it('reports errors of the matching graphic element only', function () {
        // A single element (no `elements`) is an element, not the component option.
        expect(errorsOf(strict, { graphic: { type: 'rect', shape: { width: 1 }, stlye: {} } }))
            .toEqual(['/graphic additionalProperties:stlye']);
        expect(errorsOf(strict, { graphic: { elements: [], elemnts: [] } }))
            .toEqual(['/graphic additionalProperties:elemnts']);
    });

    it('keeps nested objects of data items closed (strict)', function () {
        const option = { series: [{ type: 'bar', data: [{ value: 1, payload: true, itemStyle: { colr: 'red' } }] }] };
        expect(errorsOf(strict, option)).toContain('/series/0/data/0/itemStyle additionalProperties:colr');
        expect(errorsOf(strict, option)).not.toContain('/series/0/data/0 additionalProperties:payload');
    });

    it('has only valid URI references that resolve as $ref', function () {
        [false, true].forEach(function (isLoose) {
            const refs = new Set<string>();
            const schema = JSON.parse(fs.readFileSync(schemaFile(isLoose), 'utf8'), function (key, value) {
                if (key === '$ref' && typeof value === 'string') {
                    refs.add(value);
                }
                return value;
            });
            const names = Array.from(refs).map(function (ref) {
                // `pchar`, `/` and `?` of RFC 3986, the characters allowed in a fragment.
                expect(ref).toMatch(/^#\/definitions\/(?:[\w.~!$&'()*+,;=:@?-]|%[0-9A-F]{2})+$/);
                return decodeURIComponent(ref.slice('#/definitions/'.length))
                    .replace(/~1/g, '/').replace(/~0/g, '~');
            });
            expect(names.filter(name => !(name in schema.definitions))).toEqual([]);
            // Generic types are the reason for the encoding.
            expect(names.some(name => name.indexOf('<') >= 0)).toEqual(true);
        });
    });

    it('accepts null as "not set" (loose only)', function () {
        // JSON input, e.g. from a configuration file.
        const option: unknown = JSON.parse(JSON.stringify({
            title: { text: null, left: null },
            visualMap: { min: 0, max: 10, text: [null, 'low'] },
            series: [{ type: 'line', stack: null, lineStyle: { color: null }, data: [1, 2] }]
        } as Record<string, unknown>));
        expect(errorsOf(strict, option)).toContain('/title/text type');
        expect(errorsOf(loose, option)).toEqual([]);
        // `null` does not hide other errors.
        expect(errorsOf(loose, JSON.parse('{"title": {"text": null, "show": "yes"}}')))
            .toEqual(['/title/show type']);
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
