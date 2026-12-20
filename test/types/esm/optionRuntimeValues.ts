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

import * as echarts from 'echarts';

// Option values that the runtime accepts and that are used in the official examples.

const option: echarts.EChartsOption = {
    // `false` on a numeric axis means no gap.
    xAxis: { type: 'value', boundaryGap: false },
    yAxis: { type: 'value', boundaryGap: ['10%', 0] },
    timeline: {
        data: [
            '2001',
            // A data item can override the tooltip of the timeline ...
            { value: '2002', tooltip: { formatter: '{b}' } },
            // ... or disable it.
            { value: '2003', tooltip: false }
        ]
    },
    // A single link is normalized to an array.
    axisPointer: { link: { xAxisIndex: 'all' } },
    series: [{
        type: 'graph',
        // Node ids and names can be numbers, like everywhere else.
        data: [{ id: 0, name: 2001 }, { id: 'b', name: 'b' }],
        links: [{ source: 0, target: 'b' }]
    }, {
        type: 'lines',
        coordinateSystem: 'geo',
        // A data item can be the coords only.
        data: [[[120, 30], [121, 31]], { coords: [[120, 30], [121, 31]] }]
    }]
};

const linkList: echarts.EChartsOption = {
    axisPointer: { link: [{ xAxisIndex: [0, 1] }, { yAxisIndex: 'all' }] }
};

// @ts-expect-error `boundaryGap: true` is only meaningful for category axes
const valueAxis: echarts.XAXisComponentOption = { type: 'value', boundaryGap: true };

const categoryAxis: echarts.XAXisComponentOption = {
    type: 'category',
    boundaryGap: true
};

echarts.init(document.createElement('div')).setOption(option);
export { linkList, valueAxis, categoryAxis };
