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

// Children of matrix header cells can be plain strings, like the cells
// in `matrix.x.data` / `matrix.y.data`.

const option: echarts.EChartsOption = {
    matrix: {
        x: {
            data: [
                { value: 'A', children: ['A1', { value: 'A2', children: ['A21', 'A22'] }] },
                'B'
            ]
        },
        y: {
            data: [{ value: 'Y', children: ['Y1', 'Y2'] }]
        }
    }
};

const invalidChild: echarts.MatrixComponentOption = {
    x: {
        data: [{
            value: 'A',
            // @ts-expect-error numbers are not allowed as cell values
            children: [1]
        }]
    }
};

echarts.init(document.createElement('div')).setOption(option);
export { invalidChild };
