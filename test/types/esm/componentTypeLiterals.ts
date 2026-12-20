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

// `type` of dataZoom, visualMap, legend and timeline options is a literal,
// so the sub type options can be told apart (discriminated unions).

const option: echarts.EChartsOption = {
    dataZoom: [
        { type: 'slider', start: 0, end: 50 },
        { type: 'inside' },
        // `type` can still be omitted.
        { start: 10 }
    ],
    visualMap: [
        { type: 'continuous', min: 0, max: 10, calculable: true },
        { type: 'piecewise', pieces: [{ min: 0, max: 5 }, { min: 5 }] }
    ],
    legend: { type: 'scroll' },
    timeline: { type: 'slider', data: ['2001', '2002'] }
};

const unknownDataZoom: echarts.DataZoomComponentOption = {
    // @ts-expect-error not a dataZoom type
    type: 'foo'
};

const unknownVisualMap: echarts.VisualMapComponentOption = {
    // @ts-expect-error not a visualMap type
    type: 'foo'
};

const unknownLegend: echarts.LegendComponentOption = {
    // @ts-expect-error not a legend type
    type: 'foo'
};

echarts.init(document.createElement('div')).setOption(option);
export { unknownDataZoom, unknownVisualMap, unknownLegend };
