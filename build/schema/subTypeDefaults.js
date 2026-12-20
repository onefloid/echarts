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
 * PROTOTYPE: which sub type ECharts picks when an option has no `type`.
 *
 * This mirrors the runtime `registerSubTypeDefaulter(...)` calls and is used
 * to build the "no `type`" case of discriminated unions, so that validators
 * report the errors of the branch ECharts would really use.
 *
 * Keyed by schema definition name. A rule is either `{ default: value }` or
 * `{ if: <JSON Schema>, then: value, else: value }`.
 *
 * Keep in sync with the runtime. See specs/json-schema/ for the plan to move
 * this knowledge next to the source (e.g. a JSDoc tag).
 */

// src/coord/axisModelCreator.ts `getAxisType`:
// `option.type || (option.data ? 'category' : 'value')`
const AXIS = {
    if: { required: ['data'] },
    then: 'category',
    else: 'value'
};

// src/component/visualMap/typeDefaulter.ts:
// piecewise if `categories`, or (`pieces.length > 0` or, without `pieces`,
// `splitNumber > 0`) and not `calculable`.
const VISUAL_MAP = {
    if: {
        anyOf: [
            { required: ['categories'] },
            {
                allOf: [
                    { not: { properties: { calculable: { const: true } }, required: ['calculable'] } },
                    {
                        anyOf: [
                            { properties: { pieces: { minItems: 1 } }, required: ['pieces'] },
                            {
                                not: { required: ['pieces'] },
                                properties: { splitNumber: { exclusiveMinimum: 0 } },
                                required: ['splitNumber']
                            }
                        ]
                    }
                ]
            }
        ]
    },
    then: 'piecewise',
    else: 'continuous'
};

module.exports = {
    XAXisOption: AXIS,
    YAXisOption: AXIS,
    RadiusAxisOption: AXIS,
    AngleAxisOption: AXIS,
    SingleAxisOption: AXIS,
    ParallelAxisOption: AXIS,
    // src/component/dataZoom/installCommon.ts
    DataZoomComponentOption: { default: 'slider' },
    // src/component/legend/installLegendPlain.ts
    LegendComponentOption: { default: 'plain' },
    // src/component/timeline/install.ts registers 'slider' as default, but
    // `EChartsOption.timeline` is an inline union whose branches both are
    // 'slider', so no rule is needed.
    VisualMapComponentOption: VISUAL_MAP
};
