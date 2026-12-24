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
    // `Foo<T>` in a type position or in an `extends` clause.
    let symbol = checker.getSymbolAtLocation(
        node.kind === ts.SyntaxKind.ExpressionWithTypeArguments ? node.expression : node.typeName
    );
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

/**
 * `Pick<SomeClass, 'a' | 'b'>` => object with the picked properties.
 *
 * Option typings pick plain data fields from zrender classes, e.g.
 * `Partial<Pick<Element, TransformProp | 'silent' | ...>>` in the graphic
 * component. Classes themselves are mapped to `never` (see
 * `NonJsonTypeParser`), which would silently drop all picked properties.
 * The keys are resolved with the type checker and every property is parsed
 * from the type annotation of its declaration. Methods are left out, like
 * all functions (ADR-0003).
 */
class ClassPickParser {
    constructor(program, childNodeParser) {
        this.program = program;
        this.checker = program.getTypeChecker();
        this.childNodeParser = childNodeParser;
    }
    supportsNode(node) {
        if (node.kind !== ts.SyntaxKind.TypeReference
            || !node.typeArguments || node.typeArguments.length !== 2) {
            return false;
        }
        const symbol = resolveSymbol(this.checker, node);
        if (!symbol || symbol.name !== 'Pick'
            || !(symbol.declarations || []).every(d => this.program.isSourceFileDefaultLibrary(d.getSourceFile()))) {
            return false;
        }
        const target = node.typeArguments[0];
        if (target.kind !== ts.SyntaxKind.TypeReference) {
            return false;
        }
        const targetSymbol = resolveSymbol(this.checker, target);
        return !!targetSymbol && isNonJsonDeclaration(this.program, targetSymbol) === 'class';
    }
    createType(node) {
        const classType = this.checker.getTypeFromTypeNode(node.typeArguments[0]);
        const keysType = this.checker.getTypeFromTypeNode(node.typeArguments[1]);
        const keys = (keysType.isUnion() ? keysType.types : [keysType])
            .filter(t => t.isStringLiteral())
            .map(t => t.value);
        const properties = [];
        for (const key of keys) {
            const prop = this.checker.getPropertyOfType(classType, key);
            const decl = prop && prop.valueDeclaration;
            if (!decl || !decl.type
                || decl.kind === ts.SyntaxKind.MethodDeclaration
                || decl.type.kind === ts.SyntaxKind.FunctionType) {
                continue;
            }
            const type = this.childNodeParser.createType(decl.type, new tsj.Context());
            if (!type || type instanceof tsj.NeverType || type instanceof tsj.FunctionType) {
                continue;
            }
            const required = !(prop.flags & ts.SymbolFlags.Optional);
            properties.push(new tsj.ObjectProperty(key, type, required));
        }
        const id = 'class-pick-' + tsj.getKey(node, new tsj.Context());
        return new tsj.ObjectType(id, [], properties, false);
    }
}

/**
 * `Omit<SomeInterface, 'a' | 'b'>` resolved with the type checker.
 *
 * The generator computes `Omit` from its own parse result of the target. If
 * the target is still being parsed (a cycle, e.g. graphic element options:
 * base -> textContent -> Omit<TextOption> -> Omit<DisplayableOption> -> base)
 * the keys of the unfinished part are missing and the properties are silently
 * dropped. Here the remaining properties are taken from the checker and each
 * one is parsed from the type annotation of its declaration.
 *
 * Only used when no declaration refers to a type parameter (those need the
 * generator's own generic context), otherwise the default parser is used.
 */
class ResolvedOmitParser {
    constructor(program, childNodeParser) {
        this.program = program;
        this.checker = program.getTypeChecker();
        this.childNodeParser = childNodeParser;
    }
    supportsNode(node) {
        if ((node.kind !== ts.SyntaxKind.TypeReference && node.kind !== ts.SyntaxKind.ExpressionWithTypeArguments)
            || !node.typeArguments || node.typeArguments.length !== 2) {
            return false;
        }
        const symbol = resolveSymbol(this.checker, node);
        if (!symbol || symbol.name !== 'Omit'
            || !(symbol.declarations || []).every(d => this.program.isSourceFileDefaultLibrary(d.getSourceFile()))) {
            return false;
        }
        const props = this.resolveProperties(node);
        return !!props;
    }
    resolveProperties(node) {
        if (this._cacheNode === node) {
            return this._cacheProps;
        }
        const type = this.checker.getTypeFromTypeNode(node);
        const props = [];
        for (const prop of this.checker.getPropertiesOfType(type)) {
            const decl = (prop.declarations || []).find(d => d.type);
            if (!decl) {
                // Methods or properties without annotation.
                if ((prop.declarations || []).some(d => d.kind === ts.SyntaxKind.MethodDeclaration
                    || d.kind === ts.SyntaxKind.MethodSignature)) {
                    continue;
                }
                return this.cache(node, null);
            }
            if (this.refersToTypeParameter(decl.type)) {
                return this.cache(node, null);
            }
            props.push({ prop, decl });
        }
        return this.cache(node, props);
    }
    cache(node, props) {
        this._cacheNode = node;
        this._cacheProps = props;
        return props;
    }
    refersToTypeParameter(typeNode) {
        let found = false;
        const visit = (n) => {
            if (found) {
                return;
            }
            if (n.kind === ts.SyntaxKind.ThisType) {
                found = true;
                return;
            }
            if (n.kind === ts.SyntaxKind.TypeReference) {
                const symbol = this.checker.getSymbolAtLocation(n.typeName);
                if (symbol && (symbol.flags & ts.SymbolFlags.TypeParameter)) {
                    found = true;
                    return;
                }
            }
            ts.forEachChild(n, visit);
        };
        visit(typeNode);
        return found;
    }
    createType(node) {
        const props = this.resolveProperties(node);
        const properties = [];
        for (const { prop, decl } of props) {
            if (decl.kind === ts.SyntaxKind.MethodDeclaration || decl.kind === ts.SyntaxKind.MethodSignature
                || decl.type.kind === ts.SyntaxKind.FunctionType) {
                continue;
            }
            let type = this.childNodeParser.createType(decl.type, new tsj.Context());
            if (!type || type instanceof tsj.NeverType || type instanceof tsj.FunctionType) {
                continue;
            }
            const annotations = {};
            const description = ts.displayPartsToString(prop.getDocumentationComment(this.checker)).trim();
            if (description) {
                annotations.description = description;
            }
            if (prop.getJsDocTags(this.checker).some(t => t.name === 'deprecated')) {
                annotations.deprecated = true;
            }
            if (Object.keys(annotations).length) {
                type = new tsj.AnnotatedType(type, annotations, false);
            }
            const required = !(prop.flags & ts.SymbolFlags.Optional);
            properties.push(new tsj.ObjectProperty(prop.name, type, required));
        }
        const id = 'resolved-omit-' + tsj.getKey(node, new tsj.Context());
        return new tsj.ObjectType(id, [], properties, false);
    }
}

/**
 * `T['key']` where `T` is a type parameter and the type argument has no
 * property `key`.
 *
 * TypeScript resolves that to `unknown`, the generator to `never`, which turns
 * a whole intersection into `never` and removes the property. Example:
 * `StatesOptionMixin<StateOption, StatesMixin>` declares
 * `select?: StateOption & StatesMixin['select'] & {...}`; most series pass a
 * `StatesMixin` without `select`/`blur`, so `select` and `blur` disappeared
 * from those series. Here a missing key gives an empty object type, which is
 * neutral in an intersection.
 */
class MissingIndexedKeyParser {
    constructor(program, childNodeParser) {
        this.checker = program.getTypeChecker();
        this.defaultParser = new tsj.IndexedAccessTypeNodeParser(this.checker, childNodeParser);
    }
    supportsNode(node) {
        if (node.kind !== ts.SyntaxKind.IndexedAccessType
            || node.objectType.kind !== ts.SyntaxKind.TypeReference
            || node.indexType.kind !== ts.SyntaxKind.LiteralType) {
            return false;
        }
        const symbol = this.checker.getSymbolAtLocation(node.objectType.typeName);
        return !!symbol && !!(symbol.flags & ts.SymbolFlags.TypeParameter);
    }
    createType(node, context) {
        const type = this.defaultParser.createType(node, context);
        if (type instanceof tsj.NeverType) {
            return new tsj.ObjectType('missing-key-' + tsj.getKey(node, context), [], [], false);
        }
        return type;
    }
}

/**
 * `ArrayLike<T>` => array of `T`.
 *
 * The generator expands the lib interface into `{ length: number, [n]: T }`,
 * which rejects JSON arrays (`dataset.source` in keyed column format, flat
 * numeric `series.data`). Deliberately stricter than TypeScript: array-like
 * objects (`{ length: 2, 0: 1, 1: 2 }`) are valid JSON but not a real use
 * case in an option. See ADR-0003.
 */
class ArrayLikeParser {
    constructor(program, childNodeParser) {
        this.program = program;
        this.checker = program.getTypeChecker();
        this.childNodeParser = childNodeParser;
    }
    supportsNode(node) {
        if (node.kind !== ts.SyntaxKind.TypeReference
            || !node.typeArguments || node.typeArguments.length !== 1) {
            return false;
        }
        const symbol = resolveSymbol(this.checker, node);
        return !!symbol && symbol.name === 'ArrayLike'
            && (symbol.declarations || []).every(d => this.program.isSourceFileDefaultLibrary(d.getSourceFile()));
    }
    createType(node, context) {
        return new tsj.ArrayType(this.childNodeParser.createType(node.typeArguments[0], context));
    }
}

function relativeFile(root, node) {
    return path.relative(root, node.getSourceFile().fileName).replace(/\\/g, '/');
}

module.exports = {
    NonJsonTypeParser,
    ClassPickParser,
    ResolvedOmitParser,
    MissingIndexedKeyParser,
    ArrayLikeParser,
    KeyofTypeofParser,
    relativeFile,
    NON_JSON_TYPE_NAMES
};
