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
 * PROTOTYPE: builds a corpus of real-world options by opening every
 * `test/*.html` case in headless Chromium and recording each argument of
 * `chart.setOption(...)`. Values that JSON can not hold are normalized
 * (see `normalizeInPage`). The corpus is used to measure false positives of
 * the schema (see `validate-corpus.js` and specs/json-schema/).
 *
 * A second corpus (`<out>-compat/`) holds the same options after ECharts'
 * own preprocessors (backward compatibility) ran. Comparing both separates
 * legacy syntax from real schema/type gaps.
 *
 * With `--examples <dir>` the official examples of a local checkout of
 * apache/echarts-examples are captured instead (`public/examples/ts/*.{ts,js}`
 * and `public/examples/ts/doc-example/*`, GL examples excluded). Each example
 * runs like in the examples site sandbox: the code is transpiled, run with
 * `myChart`, `app`, `ROOT_PATH`, `CDN_PATH` and the resulting `option` is set.
 * Data is served from the local checkout, CDN scripts are not reachable.
 *
 * Usage:
 *   node build/schema/capture-test-options.js [--out <dir>] [--filter <substr>]
 *       [--concurrency <n>] [--timeout <ms>] [--max-array <n>]
 *       [--examples <echarts-examples dir>] [--max-per-case <n>]
 *
 * Requires `dist/echarts.js` (committed release build or `npm run build`).
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '../..');

function parseArgs(argv) {
    const args = {
        out: path.join(ROOT, 'tmp/schema/corpus'),
        filter: '',
        concurrency: 6,
        timeout: 4000,
        // Large data arrays are repetitive. Keep the first items only: keeps
        // the corpus small and validation fast.
        maxArray: 200,
        examples: null,
        // Examples with timers (races, live data) call setOption repeatedly.
        maxPerCase: 0
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--out') {
            args.out = path.resolve(argv[++i]);
        }
        else if (arg === '--filter') {
            args.filter = argv[++i];
        }
        else if (arg === '--concurrency') {
            args.concurrency = +argv[++i];
        }
        else if (arg === '--timeout') {
            args.timeout = +argv[++i];
        }
        else if (arg === '--max-array') {
            args.maxArray = +argv[++i];
        }
        else if (arg === '--examples') {
            args.examples = path.resolve(argv[++i]);
        }
        else if (arg === '--max-per-case') {
            args.maxPerCase = +argv[++i];
        }
        else {
            throw new Error('Unknown argument: ' + arg);
        }
    }
    if (args.examples) {
        if (!argv.includes('--out')) {
            args.out = path.join(ROOT, 'tmp/schema/examples-corpus');
        }
        if (!argv.includes('--max-per-case')) {
            args.maxPerCase = 10;
        }
        if (!argv.includes('--timeout')) {
            args.timeout = 6000;
        }
    }
    return args;
}

const MIME = {
    '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.gif': 'image/gif', '.geojson': 'application/json'
};

function startServer() {
    const server = http.createServer(function (req, res) {
        const urlPath = decodeURIComponent(req.url.split('?')[0]);
        const file = path.join(ROOT, urlPath);
        if (file.indexOf(ROOT) !== 0 || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404);
            res.end();
            return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(function (resolve) {
        server.listen(0, '127.0.0.1', function () {
            resolve(server);
        });
    });
}

/**
 * Runs in the page. Converts an option into what a JSON document could hold
 * and reports what had to be dropped.
 */
function installCaptureInPage(maxArray) {
    window.__ecCaptured = [];
    function toJSONValue(option) {
        const dropped = {};
        const seen = [];
        function drop(kind) {
            dropped[kind] = (dropped[kind] || 0) + 1;
            return undefined;
        }
        function normalize(value, depth) {
            if (depth > 60) {
                return drop('tooDeep');
            }
            if (value === null || typeof value === 'string' || typeof value === 'boolean') {
                return value;
            }
            if (typeof value === 'number') {
                // NaN / Infinity are not JSON. ECharts accepts them in data.
                return isFinite(value) ? value : (drop('nonFiniteNumber'), null);
            }
            if (typeof value === 'function') {
                return drop('function');
            }
            if (typeof value !== 'object') {
                return drop(typeof value);
            }
            if (value instanceof Date) {
                return value.toISOString ? (isNaN(value) ? drop('invalidDate') : value.toISOString()) : undefined;
            }
            if (ArrayBuffer.isView(value)) {
                drop('typedArrayConverted');
                value = Array.prototype.slice.call(value, 0, maxArray);
            }
            if (seen.indexOf(value) >= 0) {
                return drop('cycle');
            }
            const proto = Object.getPrototypeOf(value);
            if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
                return drop('nonPlainObject:' + (value.constructor && value.constructor.name));
            }
            seen.push(value);
            let out;
            if (Array.isArray(value)) {
                out = [];
                const len = Math.min(value.length, maxArray);
                if (len < value.length) {
                    drop('arrayTruncated');
                }
                for (let i = 0; i < len; i++) {
                    const v = normalize(value[i], depth + 1);
                    // Keep array positions stable (holes become null).
                    out.push(v === undefined ? null : v);
                }
            }
            else {
                out = {};
                for (const key in value) {
                    if (Object.prototype.hasOwnProperty.call(value, key)) {
                        const v = normalize(value[key], depth + 1);
                        if (v !== undefined) {
                            out[key] = v;
                        }
                    }
                }
            }
            seen.pop();
            return out;
        }
        return { option: normalize(option, 0), dropped: dropped };
    }
    // The option as passed to `setOption`.
    window.__ecCapture = function (option) {
        try {
            window.__ecCaptured.push(toJSONValue(option));
        }
        catch (e) {
            window.__ecCaptured.push({ error: String(e) });
        }
    };
    // The same option after all registered preprocessors (backward
    // compatibility) ran. Called synchronously within the `setOption` above.
    window.__ecCaptureCompat = function (option) {
        const last = window.__ecCaptured[window.__ecCaptured.length - 1];
        if (last && !last.compat) {
            try {
                last.compat = toJSONValue(option).option;
            }
            catch (e) {
                last.compatError = String(e);
            }
        }
    };
}

function listTestCases(args, baseUrl) {
    return fs.readdirSync(path.join(ROOT, 'test'))
        .filter(f => /\.html$/.test(f) && f.indexOf(args.filter) >= 0)
        .sort()
        .map(f => ({ id: f.replace(/\.html$/, ''), url: baseUrl + '/test/' + f }));
}

const EXAMPLE_PREFIX = '/__example__/';
const EXAMPLE_PUBLIC_PREFIX = '/__examples_public__';
const EXAMPLE_CDN_PATH = 'https://cdn.jsdelivr.net/npm/';

/**
 * Examples of apache/echarts-examples: top level `ts/*.{ts,js}` and
 * `ts/doc-example/*.js`. Returns case ids mapped to source files.
 */
function listExampleCases(args, baseUrl) {
    const tsDir = path.join(args.examples, 'public/examples/ts');
    const sources = {};
    fs.readdirSync(tsDir).filter(f => /\.(ts|js)$/.test(f)).forEach(function (f) {
        const id = f.replace(/\.(ts|js)$/, '');
        // Prefer the TS source if both exist.
        if (!sources[id] || /\.ts$/.test(f)) {
            sources[id] = path.join(tsDir, f);
        }
    });
    const docDir = path.join(tsDir, 'doc-example');
    if (fs.existsSync(docDir)) {
        fs.readdirSync(docDir).filter(f => /\.(ts|js)$/.test(f)).forEach(function (f) {
            sources['doc-example.' + f.replace(/\.(ts|js)$/, '')] = path.join(docDir, f);
        });
    }
    args.exampleSources = sources;
    return Object.keys(sources)
        .filter(id => id.indexOf(args.filter) >= 0)
        .sort()
        .map(id => ({ id, url: baseUrl + EXAMPLE_PREFIX + encodeURIComponent(id) + '.html' }));
}

/**
 * Like the examples site (src/editor/sandbox/setup.js): transpile, wrap into a
 * function receiving the sandbox globals, return `[option, css]`.
 */
function compileExample(file) {
    let source = fs.readFileSync(file, 'utf8');
    const output = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2017, module: ts.ModuleKind.ESNext }
    }).outputText;
    const code = output.replace(/^\s*export\s*\{\s*\};?\s*$/mg, '');
    return 'window.__exampleMain = function (myChart, app, setTimeout, setInterval, ROOT_PATH, CDN_PATH) {\n'
        + 'var css, option;\n' + code + '\nreturn [option, css];\n};\n';
}

function exampleHarness(id, baseUrl) {
    return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>'
        + '<div id="main" style="width:900px;height:600px"></div>'
        + '<script src="/dist/echarts.js"></script>'
        + '<script src="/test/lib/jquery.min.js"></script>'
        + '<script src="/test/lib/ecStat.min.js"></script>'
        + '<script src="' + EXAMPLE_PREFIX + encodeURIComponent(id) + '.code.js"></script>'
        + '<script>'
        + 'var myChart = echarts.init(document.getElementById("main"));'
        + 'var app = {};'
        + 'var res = window.__exampleMain(myChart, app, setTimeout, setInterval, '
        + JSON.stringify(baseUrl + EXAMPLE_PUBLIC_PREFIX) + ', ' + JSON.stringify(EXAMPLE_CDN_PATH) + ');'
        + 'if (res && res[0] && typeof res[0] === "object") { myChart.setOption(res[0], true); }'
        + '</script></body></html>';
}

function routeExample(route, url, baseUrl, args) {
    const urlPath = decodeURIComponent(url.slice(baseUrl.length).split('?')[0]);
    if (urlPath.indexOf(EXAMPLE_PUBLIC_PREFIX + '/') === 0) {
        const publicDir = path.join(args.examples, 'public');
        const file = path.join(publicDir, urlPath.slice(EXAMPLE_PUBLIC_PREFIX.length));
        if (file.indexOf(publicDir) !== 0 || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            return route.fulfill({ status: 404, body: '' });
        }
        return route.fulfill({ path: file });
    }
    if (urlPath.indexOf(EXAMPLE_PREFIX) === 0) {
        const name = urlPath.slice(EXAMPLE_PREFIX.length);
        let m = name.match(/^(.+)\.code\.js$/);
        if (m && args.exampleSources[m[1]]) {
            return route.fulfill({
                contentType: 'application/javascript',
                body: compileExample(args.exampleSources[m[1]])
            });
        }
        m = name.match(/^(.+)\.html$/);
        if (m && args.exampleSources[m[1]]) {
            return route.fulfill({ contentType: 'text/html', body: exampleHarness(m[1], baseUrl) });
        }
        return route.fulfill({ status: 404, body: '' });
    }
    return null;
}

async function captureCase(context, url, args) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e.message).slice(0, 200)));
    try {
        await page.goto(url, { waitUntil: 'load', timeout: args.timeout * 2 });
    }
    catch (e) {
        errors.push('goto: ' + String(e.message).split('\n')[0]);
    }
    await page.waitForTimeout(args.timeout / 4);
    let captured = [];
    try {
        captured = await page.evaluate(() => window.__ecCaptured || []);
    }
    catch (e) {
        errors.push('evaluate: ' + String(e.message).split('\n')[0]);
    }
    await page.close();
    return { captured, errors };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const distFile = path.join(ROOT, 'dist/echarts.js');
    const dist = fs.readFileSync(distFile, 'utf8');
    // Inject the recorder into `ECharts.prototype.setOption` (the chart
    // instance method, not the GlobalModel one).
    const marker = '  setOption(option, notMerge, lazyUpdate) {\n';
    if (dist.split(marker).length !== 2) {
        throw new Error('Can not find a unique `setOption` in dist/echarts.js to instrument.');
    }
    let instrumented = dist.replace(marker, marker
        + '    if (typeof window !== "undefined" && window.__ecCapture) { window.__ecCapture(option); }\n');
    // And after the preprocessors in `parseRawOption` (src/model/OptionManager.ts).
    const compatMarker = '  each(mediaList, (media) => doPreprocess(media.option));\n';
    if (instrumented.split(compatMarker).length !== 2) {
        throw new Error('Can not find a unique preprocess call in dist/echarts.js to instrument.');
    }
    instrumented = instrumented.replace(compatMarker, compatMarker
        + '  if (typeof window !== "undefined" && window.__ecCaptureCompat) { window.__ecCaptureCompat(rawOption); }\n');

    const server = await startServer();
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    await context.addInitScript(installCaptureInPage, args.maxArray);
    await context.route('**/*', function (route) {
        const url = route.request().url();
        if (url.indexOf(baseUrl) !== 0) {
            // No external network: maps, CDN scripts etc. are skipped.
            return route.abort();
        }
        if (/\/dist\/echarts\.js(\?|$)/.test(url)) {
            return route.fulfill({ contentType: 'application/javascript', body: instrumented });
        }
        if (args.examples) {
            const handled = routeExample(route, url, baseUrl, args);
            if (handled) {
                return handled;
            }
        }
        return route.continue();
    });

    const cases = args.examples ? listExampleCases(args, baseUrl) : listTestCases(args, baseUrl);

    const compatOut = args.out + '-compat';
    [args.out, compatOut].forEach(function (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
    });

    const summary = {
        source: args.examples ? 'apache/echarts-examples' : 'test/*.html',
        cases: cases.length, casesWithOptions: 0, options: 0, dropped: {},
        casesWithoutOptions: [], pageErrors: {}
    };
    let next = 0;
    async function worker() {
        while (next < cases.length) {
            const item0 = cases[next++];
            const { captured, errors } = await captureCase(context, item0.url, args);
            const base = item0.id;
            let n = 0;
            captured.forEach(function (item) {
                if (!item.option || (args.maxPerCase && n >= args.maxPerCase)) {
                    return;
                }
                const name = base + '__' + (n++) + '.json';
                fs.writeFileSync(path.join(args.out, name), JSON.stringify(item.option));
                if (item.compat) {
                    fs.writeFileSync(path.join(compatOut, name), JSON.stringify(item.compat));
                }
                Object.keys(item.dropped).forEach(function (k) {
                    summary.dropped[k] = (summary.dropped[k] || 0) + item.dropped[k];
                });
            });
            if (n) {
                summary.casesWithOptions++;
                summary.options += n;
            }
            else {
                summary.casesWithoutOptions.push(base);
            }
            if (errors.length) {
                summary.pageErrors[base] = errors.slice(0, 3);
            }
            process.stdout.write('\r' + next + '/' + cases.length + ' cases, ' + summary.options + ' options');
        }
    }
    const workers = [];
    for (let i = 0; i < args.concurrency; i++) {
        workers.push(worker());
    }
    await Promise.all(workers);
    await browser.close();
    server.close();

    summary.casesWithoutOptions.sort();
    fs.writeFileSync(args.out + '.summary.json', JSON.stringify(summary, null, 2) + '\n');
    console.log('\nCorpus: ' + path.relative(ROOT, args.out) + ' (' + summary.options + ' options from '
        + summary.casesWithOptions + '/' + summary.cases + ' cases)');
}

main().catch(function (e) {
    console.error(e);
    process.exit(1);
});
