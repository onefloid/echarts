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

// Values of graphic element options that the runtime accepts.

const option: echarts.EChartsOption = {
    graphic: [{
        type: 'group',
        // A percentage is based on the size of the parent (or of the chart).
        width: '50%',
        height: 100,
        // Any user data, passed to the event params.
        info: 42,
        children: [{
            type: 'rect',
            // A string is used as the tooltip formatter.
            tooltip: 'Rect',
            info: { id: 'a' },
            shape: { width: 10, height: 10 }
        }]
    }]
};

echarts.init(document.createElement('div')).setOption(option);
