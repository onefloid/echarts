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
 * PROTOTYPE: post processing of the raw generator output.
 *
 * 1. Schema header ($schema, $id, title).
 * 2. Stable, readable definition names (the generator uses source positions
 *    for anonymous types, which change with every edit).
 * 3. Discriminated unions on `type` as `if/then` (precise errors, see ADR-0005).
 * 4. `$ref`s as valid URI references (ADR-0018).
 */

const crypto = require('crypto');
const SUB_TYPE_DEFAULTS = require('./subTypeDefaults');

const REF_PREFIX = '#/definitions/';

function walk(node, visit) {
    if (Array.isArray(node)) {
        node.forEach(child => walk(child, visit));
        return;
    }
    if (node && typeof node === 'object') {
        visit(node);
        Object.keys(node).forEach(key => walk(node[key], visit));
    }
}

function hash(value) {
    return crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 8);
}

/**
 * Generated names contain things like
 * `SeriesOption<interface-900504941-1738-1867-900504941-0-7986,...>`.
 * Replace them by `<ReadablePart>__<content hash>`.
 */
function renameUnstableDefinitions(schema) {
    const unstable = /(interface|structure|alias|def-[a-z]+)-[-0-9a-z_.]*[0-9]+-[0-9]+/;
    const defs = schema.definitions;
    const mapping = {};
    const used = new Set(Object.keys(defs));
    Object.keys(defs).forEach(function (name) {
        if (!unstable.test(name)) {
            return;
        }
        const readable = name.split('<')[0].replace(unstable, 'Anonymous').replace(/[^A-Za-z0-9_.]/g, '_');
        let newName = readable + '__' + hash(defs[name]);
        while (used.has(newName)) {
            newName += '_';
        }
        used.add(newName);
        mapping[name] = newName;
    });
    if (!Object.keys(mapping).length) {
        return mapping;
    }
    const newDefs = {};
    Object.keys(defs).forEach(function (name) {
        newDefs[mapping[name] || name] = defs[name];
    });
    schema.definitions = newDefs;
    walk(schema, function (node) {
        if (typeof node.$ref === 'string' && node.$ref.indexOf(REF_PREFIX) === 0) {
            const target = node.$ref.slice(REF_PREFIX.length);
            if (mapping[target]) {
                node.$ref = REF_PREFIX + mapping[target];
            }
        }
    });
    return mapping;
}

function resolve(schema, node) {
    let guard = 0;
    while (node && node.$ref && guard++ < 50) {
        node = schema.definitions[node.$ref.slice(REF_PREFIX.length)];
    }
    return node;
}

/**
 * Values of the `type` property of an object schema, or null.
 */
function typeValues(schema, branch) {
    const target = resolve(schema, branch);
    if (!target || !target.properties || !target.properties.type) {
        return null;
    }
    const typeSchema = resolve(schema, target.properties.type);
    if (typeof typeSchema.const === 'string') {
        return [typeSchema.const];
    }
    if (Array.isArray(typeSchema.enum) && typeSchema.enum.every(v => typeof v === 'string')) {
        return typeSchema.enum;
    }
    if (typeSchema.type === 'string' && Object.keys(typeSchema).every(k => k === 'type' || k === 'description')) {
        // Open set, e.g. graphic path elements (`type?: string`: 'rect', 'circle', ...).
        return CATCH_ALL;
    }
    return null;
}

const CATCH_ALL = 'catch-all';

function branchesFor(byValue, value) {
    const targets = byValue[value];
    if (!targets) {
        throw new Error('Sub type default "' + value + '" is not a branch of the union.');
    }
    return targets.length === 1 ? targets[0] : { anyOf: targets };
}

/**
 * `anyOf: [A, B, C]` where each branch has `type: const` becomes
 *
 *   allOf: [
 *     { if: { type is 'a' }, then: A }, ...,
 *     { if: { no type }, then: <default sub type branch, or anyOf: [A, B, C]> }
 *   ]
 *
 * At most one branch may have an open `type: string` (catch-all): it is used
 * for every `type` value not claimed by another branch.
 *
 * Validators then report errors of the matching branch only, instead of the
 * errors of every branch.
 */
function convertUnion(schema, node, defaultRule, opts, created) {
    if (created.has(node) || !Array.isArray(node.anyOf) || node.anyOf.length < 2) {
        return null;
    }
    const branches = node.anyOf;
    const byValue = {};
    let catchAll = null;
    for (let i = 0; i < branches.length; i++) {
        const values = typeValues(schema, branches[i]);
        if (!values) {
            return null;
        }
        if (values === CATCH_ALL) {
            if (catchAll) {
                return null;
            }
            catchAll = branches[i];
            continue;
        }
        values.forEach(function (v) {
            (byValue[v] = byValue[v] || []).push(branches[i]);
        });
    }
    const values = Object.keys(byValue);
    if (!values.length) {
        return null;
    }
    const allOf = values.map(function (v) {
        const then = branchesFor(byValue, v);
        created.add(then);
        return {
            if: { properties: { type: { const: v } }, required: ['type'] },
            then: then
        };
    });

    let noType;
    if (!defaultRule) {
        noType = { anyOf: branches };
    }
    else if (defaultRule.default) {
        noType = branchesFor(byValue, defaultRule.default);
    }
    else {
        noType = {
            if: defaultRule.if,
            then: branchesFor(byValue, defaultRule.then),
            else: branchesFor(byValue, defaultRule.else)
        };
    }
    created.add(noType);
    allOf.push({
        if: { not: { required: ['type'] } },
        then: noType
    });
    if (catchAll) {
        // Any other `type` value: the open branch.
        allOf.push({
            if: { properties: { type: { not: { enum: values } } }, required: ['type'] },
            then: catchAll
        });
    }
    else if (!opts.loose) {
        // Unknown `type` values (typos, unregistered extensions) are errors.
        allOf.unshift({ properties: { type: { enum: values } } });
    }
    delete node.anyOf;
    node.type = 'object';
    node.allOf = (node.allOf || []).concat(allOf);
    return values;
}

function applyDiscriminators(schema, opts) {
    const converted = {};
    // Nodes created here contain the original `anyOf` again. Do not revisit.
    const created = new WeakSet();
    const defs = schema.definitions;
    const usedDefaults = {};
    Object.keys(defs).forEach(function (name) {
        const rule = SUB_TYPE_DEFAULTS[name];
        const values = convertUnion(schema, defs[name], rule, opts, created);
        if (values) {
            converted[name] = values;
            if (rule) {
                usedDefaults[name] = true;
            }
        }
    });
    let anonymous = 0;
    walk(schema, function (node) {
        if (convertUnion(schema, node, null, opts, created)) {
            anonymous++;
        }
    });
    const unusedDefaults = Object.keys(SUB_TYPE_DEFAULTS).filter(name => !usedDefaults[name]);
    return { named: converted, anonymous, unusedDefaults };
}

/**
 * Strict variant: data items stay open (Q-08, findings F-21).
 *
 * Users put their own fields into data items and read them back in
 * formatters or event handlers (`{ name, value, path }`, graph categories with
 * `keyword`). Data is user content; typo detection matters for the
 * configuration. Only the top level of a data item is opened: nested objects
 * (`itemStyle`, `label`, ...) stay closed, so typos there are still found.
 */
const DATA_ITEM_DEFINITION = new RegExp(
    '(DataItemOption|NodeItemOption|EdgeItemOption|CategoryItemOption)$|^OptionDataItemObject<'
);

function openDataItems(schema, opts) {
    if (opts.loose) {
        return [];
    }
    const opened = [];
    function open(node) {
        if (node && node.additionalProperties === false) {
            delete node.additionalProperties;
            return true;
        }
        return false;
    }
    Object.keys(schema.definitions).forEach(function (name) {
        if (!DATA_ITEM_DEFINITION.test(name)) {
            return;
        }
        const node = schema.definitions[name];
        // Pairs like `markLine.data[]: [start, end]` open their items.
        const targets = node.type === 'array' && node.items ? [].concat(node.items) : [node];
        if (targets.map(open).some(Boolean)) {
            opened.push(name);
        }
    });
    return opened;
}

/**
 * `graphic` accepts the component option (`{ elements: [...] }`), a single
 * element or a list of elements (`GraphicComponentLooseOption`). The union
 * has several open `type` branches and can not be discriminated by `type`.
 *
 * The graphic preprocessor (`src/component/graphic/install.ts`) decides by
 * the presence of `elements`; mirror that: with `elements` it is the
 * component option, otherwise an element (which is discriminated by `type`).
 * The element branches of the TS union only add the internal `mainType`.
 */
const SHAPE_DISCRIMINATED = {
    GraphicComponentLooseOption: {
        property: 'elements',
        otherwise: 'GraphicComponentElementOption'
    }
};

function applyShapeDiscriminators(schema) {
    const converted = [];
    Object.keys(SHAPE_DISCRIMINATED).forEach(function (name) {
        const rule = SHAPE_DISCRIMINATED[name];
        const node = schema.definitions[name];
        if (!node || !node.anyOf || !schema.definitions[rule.otherwise]) {
            return;
        }
        const withProperty = node.anyOf.filter(
            branch => branch.properties && branch.properties[rule.property]
        );
        if (withProperty.length !== 1) {
            return;
        }
        const description = node.description;
        Object.keys(node).forEach(key => delete node[key]);
        Object.assign(node, {
            type: 'object',
            if: { required: [rule.property] },
            then: withProperty[0],
            else: { $ref: '#/definitions/' + rule.otherwise }
        }, description ? { description } : {});
        converted.push(name);
    });
    return converted;
}

/**
 * `ECUnitOption` has an index signature (`[key: string]: ...unknown`) so that
 * extensions can add components. It makes the root of the option accept any
 * key, i.e. typos like `{ xAxix: {} }` are never reported.
 *
 * Strict variant: close the root (only built-in components are allowed) and
 * validate `media[].option` like the root (it is typed as the open
 * `ECUnitOption`). The loose variant keeps the root open. See ADR-0004.
 */
function closeRootOption(schema, opts) {
    const defs = schema.definitions;
    if (opts.loose || !defs.EChartsOption) {
        return false;
    }
    defs.EChartsOption.additionalProperties = false;
    if (defs.ECUnitOption) {
        defs.ECUnitOption = {
            $comment: 'Prototype: validated like the root option (see closeRootOption).',
            $ref: REF_PREFIX + 'EChartsOption'
        };
    }
    return true;
}

/**
 * ECharts accepts most components as `X | X[]`. As `anyOf`, a validator
 * reports the errors of both branches (e.g. "must be array" for every invalid
 * object). As `if: array, then: items X, else: X` only the relevant branch is
 * reported.
 */
function applySingleOrArray(schema) {
    let count = 0;
    walk(schema, function (node) {
        if (!Array.isArray(node.anyOf) || node.anyOf.length !== 2) {
            return;
        }
        const a = node.anyOf[0];
        const b = node.anyOf[1];
        const single = b.type === 'array' && b.items ? a : a.type === 'array' && a.items ? b : null;
        const array = single === a ? b : a;
        if (!single || single.type === 'array'
            || Object.keys(array).some(k => k !== 'type' && k !== 'items')
            || JSON.stringify(array.items) !== JSON.stringify(single)
        ) {
            return;
        }
        delete node.anyOf;
        node.if = { type: 'array' };
        node.then = { items: single };
        node.else = single;
        count++;
    });
    return count;
}

/**
 * Loose variant only: accept `null` for every property value, array item and
 * additional property value. `null` is commonly used in options to mean "not
 * set" and is treated like `undefined` by the runtime almost everywhere
 * (`retrieve`, `== null` checks, `defaults`). See ADR-0014.
 *
 * A schema with its own `type` gets `'null'` added to `type` (and to `enum`).
 * Any other schema `S` (`$ref`, `anyOf`, ...) becomes
 * `{ if: { type: 'null' }, else: S }`, which keeps the error messages of `S`
 * for non-null values (an `anyOf` would add noise).
 * `if` and `not` subschemas are left untouched: they are conditions (e.g. the
 * discriminators), not value schemas.
 */
const ANNOTATION_KEYS = ['description', 'markdownDescription', 'deprecated', 'default', 'title'];

function allowsNull(node) {
    if (!node || typeof node !== 'object' || !Object.keys(node).length) {
        return true;
    }
    const type = node.type;
    return type === 'null' || (Array.isArray(type) && type.indexOf('null') >= 0)
        || (node.if && node.if.type === 'null' && !node.then);
}

const COMBINATOR_KEYS = ['$ref', 'anyOf', 'oneOf', 'allOf', 'if', 'not'];

/**
 * Returns the replacement for `node`, `node` itself if changed in place, or
 * `null` if nothing needs to change.
 */
function nullable(node) {
    if (typeof node !== 'object' || Array.isArray(node) || allowsNull(node)) {
        return null;
    }
    // Compact form: `{ type: 'number' }` => `{ type: ['number', 'null'] }`.
    if (node.type && !COMBINATOR_KEYS.some(key => key in node)) {
        node.type = [].concat(node.type, 'null');
        if ('const' in node) {
            node.enum = [node.const];
            delete node.const;
        }
        if (node.enum) {
            node.enum = node.enum.concat(null);
        }
        return node;
    }
    const wrapper = { if: { type: 'null' }, else: node };
    ANNOTATION_KEYS.forEach(function (key) {
        if (key in node) {
            wrapper[key] = node[key];
            delete node[key];
        }
    });
    return wrapper;
}

function allowNullValues(schema) {
    let count = 0;
    const seen = new WeakSet();
    function wrap(holder, key) {
        const wrapped = nullable(holder[key]);
        if (wrapped) {
            // Visited later on (a wrapper descends into `else`).
            holder[key] = wrapped;
            count++;
        }
    }
    function visit(node) {
        if (!node || typeof node !== 'object' || seen.has(node)) {
            return;
        }
        seen.add(node);
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (node.properties && typeof node.properties === 'object') {
            Object.keys(node.properties).forEach(function (key) {
                wrap(node.properties, key);
            });
        }
        if (node.items) {
            if (Array.isArray(node.items)) {
                node.items.forEach(function (item, i) {
                    wrap(node.items, i);
                });
            }
            else {
                wrap(node, 'items');
            }
        }
        if (node.additionalItems && typeof node.additionalItems === 'object') {
            wrap(node, 'additionalItems');
        }
        if (node.additionalProperties && typeof node.additionalProperties === 'object') {
            wrap(node, 'additionalProperties');
        }
        Object.keys(node).forEach(function (key) {
            if (key !== 'if' && key !== 'not') {
                visit(node[key]);
            }
        });
    }
    visit(schema);
    return count;
}

/**
 * `$ref` is a URI reference with a JSON pointer as fragment. Definition names
 * of generic types (`CommonTooltipOption<CallbackDataParams>`) contain
 * characters that are not allowed there. Ajv resolves them anyway, but strict
 * validators (e.g. the Rust crate `jsonschema`) refuse the whole schema.
 *
 * Only the references are encoded, the keys in `definitions` stay readable.
 * Must run last: the other steps look up definitions by the plain name (hence
 * `encodeRefs: false` in build-schema.js). See ADR-0018.
 */
function encodeRefs(schema) {
    let count = 0;
    // Nodes can be shared (see applySingleOrArray). Do not encode them twice.
    const seen = new WeakSet();
    walk(schema, function (node) {
        if (seen.has(node)) {
            return;
        }
        seen.add(node);
        if (typeof node.$ref !== 'string' || node.$ref.indexOf(REF_PREFIX) !== 0) {
            return;
        }
        const name = node.$ref.slice(REF_PREFIX.length);
        const encoded = encodeURIComponent(name.replace(/~/g, '~0').replace(/\//g, '~1'));
        if (encoded !== name) {
            node.$ref = REF_PREFIX + encoded;
            count++;
        }
    });
    return count;
}

function postProcess(rawSchema, opts) {
    const schema = Object.assign({
        $schema: 'http://json-schema.org/draft-07/schema#',
        $id: 'https://echarts.apache.org/schema/' + opts.version + '/option'
            + (opts.loose ? '.loose' : '') + '.schema.json',
        title: 'Apache ECharts option (' + opts.version + ')',
        description: 'PROTOTYPE. Generated from the TypeScript definition `EChartsOption`. '
            + 'Covers the JSON-serializable subset of the option: functions and runtime objects '
            + '(DOM elements, class instances) are not representable and therefore not allowed.'
    }, rawSchema);

    if (opts.loose) {
        walk(schema, function (node) {
            if (node.additionalProperties === false) {
                delete node.additionalProperties;
            }
        });
    }

    const closedRoot = closeRootOption(schema, opts);
    const renamed = renameUnstableDefinitions(schema);
    const discriminated = applyDiscriminators(schema, opts);
    const shapeDiscriminated = applyShapeDiscriminators(schema);
    const openedDataItems = openDataItems(schema, opts);
    const singleOrArray = applySingleOrArray(schema);
    const nullableValues = opts.loose ? allowNullValues(schema) : 0;

    const encodedRefs = encodeRefs(schema);

    let anyCount = 0;
    walk(schema, function (node) {
        // `{}` schemas accept anything: the remaining holes.
        Object.keys(node).forEach(function (key) {
            const v = node[key];
            if (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length
                && key !== 'properties' && key !== 'definitions' && key !== 'not') {
                anyCount++;
            }
        });
    });

    const stats = {
        definitions: Object.keys(schema.definitions || {}).length,
        sizeBytes: JSON.stringify(schema).length,
        renamedUnstableDefinitions: Object.keys(renamed).length,
        closedRoot,
        singleOrArrayUnions: singleOrArray,
        nullableValues,
        discriminatedUnions: Object.keys(discriminated.named).length + discriminated.anonymous,
        discriminatedNamed: discriminated.named,
        shapeDiscriminated,
        openedDataItems: openedDataItems.length,
        encodedRefs,
        unusedSubTypeDefaults: discriminated.unusedDefaults,
        acceptAnythingSchemas: anyCount
    };
    return { schema, stats, renamed, discriminated };
}

module.exports = { postProcess };
