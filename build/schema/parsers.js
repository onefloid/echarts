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
 * PROTOTYPE: ECharts specific node parsers for ts-json-schema-generator.
 * They are registered before the built-in parsers, so they win.
 */

const path = require('path');
const tsj = require('ts-json-schema-generator');
const ts = require(require.resolve('typescript', {
    paths: [require.resolve('ts-json-schema-generator')]
}));

/**
 * Types that exist in option typings but can never be expressed in JSON
 * (runtime objects). They are mapped to `never`, i.e. removed from unions and
 * objects. Declarations from TypeScript's default lib (DOM, typed arrays, ...)
 * and classes are handled generically, see `isNonJsonDeclaration`.
 */
const NON_JSON_TYPE_NAMES = [
    // zrender virtual DOM node, used for SVG patterns.
    'SVGVNode'
];

/**
 * Interfaces from the default lib that the generator handles itself.
 */
const LIB_PASSTHROUGH = [
    'Array', 'ReadonlyArray', 'Date', 'RegExp', 'URL', 'Promise', 'PromiseLike',
    // Generic helpers declared as interfaces in lib.es5.d.ts
    'ArrayLike', 'Iterable'
];

function resolveSymbol(checker, node) {
    let symbol = checker.getSymbolAtLocation(node.typeName);
    if (symbol && (symbol.flags & ts.SymbolFlags.Alias)) {
        symbol = checker.getAliasedSymbol(symbol);
    }
    return symbol;
}

function isNonJsonDeclaration(program, symbol) {
    if (NON_JSON_TYPE_NAMES.indexOf(symbol.name) >= 0) {
        return 'denylist';
    }
    const decls = symbol.declarations || [];
    if (!decls.length) {
        return false;
    }
    // Runtime class instances are not JSON.
    if (decls.some(d => d.kind === ts.SyntaxKind.ClassDeclaration)) {
        return 'class';
    }
    if (LIB_PASSTHROUGH.indexOf(symbol.name) >= 0) {
        return false;
    }
    const allInLib = decls.every(d => program.isSourceFileDefaultLibrary(d.getSourceFile()));
    if (allInLib && decls.some(d => d.kind === ts.SyntaxKind.InterfaceDeclaration
        || d.kind === ts.SyntaxKind.VariableDeclaration)) {
        return 'lib';
    }
    return false;
}

/**
 * `Foo` where `Foo` is a runtime only type => `never`.
 */
class NonJsonTypeParser {
    constructor(program, stats) {
        this.program = program;
        this.checker = program.getTypeChecker();
        this.stats = stats;
    }
    supportsNode(node) {
        if (node.kind !== ts.SyntaxKind.TypeReference) {
            return false;
        }
        const symbol = resolveSymbol(this.checker, node);
        return !!symbol && !!isNonJsonDeclaration(this.program, symbol);
    }
    createType(node) {
        const symbol = resolveSymbol(this.checker, node);
        const reason = isNonJsonDeclaration(this.program, symbol);
        const key = reason + ':' + symbol.name;
        this.stats[key] = (this.stats[key] || 0) + 1;
        return new tsj.NeverType();
    }
}

/**
 * `keyof typeof someObjectLiteral` => union of string literals, resolved by the
 * type checker. The generator itself tries to evaluate the initializer
 * expression and fails on methods and conditional expressions
 * (e.g. zrender `AnimationEasing`, `DataStoreDimensionType`).
 */
class KeyofTypeofParser {
    constructor(program) {
        this.checker = program.getTypeChecker();
    }
    supportsNode(node) {
        return node.kind === ts.SyntaxKind.TypeOperator
            && node.operator === ts.SyntaxKind.KeyOfKeyword
            && node.type.kind === ts.SyntaxKind.TypeQuery;
    }
    createType(node) {
        const type = this.checker.getTypeFromTypeNode(node);
        const members = type.isUnion() ? type.types : [type];
        const literals = [];
        for (const member of members) {
            if (member.isStringLiteral() || member.isNumberLiteral()) {
                literals.push(new tsj.LiteralType(member.value));
            }
            else {
                // Not a closed set of keys, accept any string.
                return new tsj.StringType();
            }
        }
        return literals.length === 1 ? literals[0] : new tsj.UnionType(literals);
    }
}

function relativeFile(root, node) {
    return path.relative(root, node.getSourceFile().fileName).replace(/\\/g, '/');
}

module.exports = {
    NonJsonTypeParser,
    KeyofTypeofParser,
    relativeFile,
    NON_JSON_TYPE_NAMES
};
