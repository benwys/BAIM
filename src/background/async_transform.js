const asyncArrayMethods = new Set(["map", "forEach", "filter", "some", "every", "reduce", "find", "flatMap"]);

function parse(code, onInsertedSemicolon) {
    return acorn.parse(code, {
        onInsertedSemicolon,
        ecmaVersion: "latest",
        sourceType: "script",
        allowAwaitOutsideFunction: true,
        allowReturnOutsideFunction: true,
    });
}

function isFunction(node) {
    return node?.type === "FunctionDeclaration" || node?.type === "FunctionExpression" ||
        node?.type === "ArrowFunctionExpression";
}

function memberName(node) {
    if (node?.type !== "MemberExpression") return undefined;
    if (!node.computed) return node.property.name;
    if (node.property.type === "Literal" && typeof node.property.value === "string") return node.property.value;
}

function isSyncFlag(node) {
    return node?.type === "Literal" && (node.value === false || node.value === 0) ||
        node?.type === "UnaryExpression" && node.operator === "!" &&
        node.argument.type === "Literal" && node.argument.value === 1;
}

function analyze(code, onInsertedSemicolon) {
    const rootScope = { names: new Map() };
    rootScope.functionScope = rootScope;
    const globals = new Map();
    const scopes = new WeakMap();
    const parents = new WeakMap();
    const enclosing = new WeakMap();
    const calls = [];
    const assignments = [];

    function binding(names, name) {
        if (!names.has(name)) names.set(name, { sources: [], members: new Map() });
        return names.get(name);
    }

    function declare(scope, pattern) {
        switch (pattern?.type) {
            case "Identifier": binding(scope.names, pattern.name); break;
            case "RestElement": declare(scope, pattern.argument); break;
            case "AssignmentPattern": declare(scope, pattern.left); break;
            case "ArrayPattern": pattern.elements.forEach(element => declare(scope, element)); break;
            case "ObjectPattern":
                for (const property of pattern.properties) declare(scope, property.value ?? property.argument);
                break;
        }
    }

    function walk(node, parent, scope, enclosingFn) {
        if (!node?.type) return;
        parents.set(node, parent);
        enclosing.set(node, enclosingFn);
        if (node.type === "FunctionDeclaration") {
            declare(scope, node.id);
            assignments.push([node.id, node]);
            scopes.set(node.id, scope);
        }
        if (isFunction(node)) {
            scope = { names: new Map(), parent: scope };
            scope.functionScope = scope;
            if (node.type === "FunctionExpression") declare(scope, node.id);
            node.params.forEach(param => declare(scope, param));
            enclosingFn = node;
        } else if (["BlockStatement", "ForStatement", "ForInStatement", "ForOfStatement",
            "SwitchStatement", "CatchClause"].includes(node.type)) {
            scope = { names: new Map(), parent: scope, functionScope: scope.functionScope };
            if (node.type === "CatchClause") declare(scope, node.param);
        }
        scopes.set(node, scope);
        if (node.type === "VariableDeclaration") {
            const declarationScope = node.kind === "var" ? scope.functionScope : scope;
            for (const declaration of node.declarations) declare(declarationScope, declaration.id);
        }
        if (node.type === "VariableDeclarator" && node.init) assignments.push([node.id, node.init]);
        if (node.type === "AssignmentExpression" && node.operator === "=") assignments.push([node.left, node.right]);
        if (node.type === "CallExpression" || node.type === "NewExpression") calls.push(node);
        for (const [key, child] of Object.entries(node)) {
            if (node.type === "FunctionDeclaration" && key === "id") continue;
            if (Array.isArray(child)) {
                for (const item of child) walk(item, node, scope, enclosingFn);
            } else if (child?.type) walk(child, node, scope, enclosingFn);
        }
    }

    walk(parse(code, onInsertedSemicolon), null, rootScope, null);

    function resolve(node) {
        if (node?.type === "Identifier") {
            for (let scope = scopes.get(node); scope; scope = scope.parent) {
                if (scope.names.has(node.name)) return scope.names.get(node.name);
            }
            return binding(globals, node.name);
        }
        if (node?.type === "ThisExpression") return binding(globals, "this");
        const name = memberName(node);
        const owner = name === undefined ? null : resolve(node.object);
        return owner ? binding(owner.members, name) : null;
    }

    function record(target, value) {
        if (!target) return;
        target.sources.push(value);
        if (value.type !== "ObjectExpression") return;
        for (const item of value.properties) {
            if (item.type !== "Property" || item.kind !== "init") continue;
            const name = item.computed ? item.key.value : item.key.name ?? item.key.value;
            if (typeof name === "string") record(binding(target.members, name), item.value);
        }
    }

    for (const [target, value] of assignments) record(resolve(target), value);

    function findSources(node, predicate, visited = new Set()) {
        if (!node || visited.has(node)) return [];
        visited.add(node);
        if (predicate(node)) return [node];
        if (node.type === "ConditionalExpression") {
            return [...findSources(node.consequent, predicate, visited), ...findSources(node.alternate, predicate, visited)];
        }
        return resolve(node)?.sources.flatMap(source => findSources(source, predicate, visited)) ?? [];
    }

    function isXhr(node) {
        if (node.type !== "NewExpression") return false;
        const ctor = node.callee;
        if (ctor.type === "Identifier" && ctor.name === "XMLHttpRequest") {
            return resolve(ctor) === globals.get("XMLHttpRequest");
        }
        return memberName(ctor) === "XMLHttpRequest" &&
            ctor.object.type === "Identifier" && ["window", "content", "globalThis"].includes(ctor.object.name) &&
            resolve(ctor.object) === globals.get(ctor.object.name);
    }

    const receivers = new Set();
    const constructors = new Set();
    for (const call of calls) {
        if (call.type !== "CallExpression" || memberName(call.callee) !== "open" || !isSyncFlag(call.arguments[2])) continue;
        const sources = findSources(call.callee.object, isXhr);
        if (!sources.length) continue;
        const receiver = resolve(call.callee.object);
        if (receiver) receivers.add(receiver);
        for (const source of sources) constructors.add(source.callee);
    }

    return { calls, parents, enclosing, resolve, findSources, receivers, isXhr, constructors };
}

export function needsAsyncTransform(code) {
    return code.includes("XMLHttpRequest") && analyze(code).constructors.size > 0;
}

function asyncInsertion(fn, parent) {
    if (parent?.type === "Property" && (parent.method || parent.kind !== "init")) {
        if (parent.kind !== "init") throw new SyntaxError("A sieve getter or setter cannot await a synchronous request");
        return parent.start;
    }
    if (parent?.type === "MethodDefinition") {
        if (parent.kind !== "method" || parent.computed || fn.generator) {
            throw new SyntaxError("This sieve class method cannot await a synchronous request");
        }
        return parent.key.start;
    }
    return fn.start;
}

export function transformToAsync(code) {
    if (!code.includes("XMLHttpRequest")) return code;
    const boundaries = [];
    const { calls, parents, enclosing, resolve, findSources, receivers, isXhr, constructors } =
        analyze(code, pos => boundaries.push(pos));
    if (!constructors.size) return code;

    const wrappedCalls = new Set();
    const asyncFunctions = new Set();
    const arrayCalls = new Map();

    function awaitCall(call) {
        if (wrappedCalls.has(call)) return false;
        wrappedCalls.add(call);
        const fn = enclosing.get(call);
        if (fn && !fn.async) asyncFunctions.add(fn);
        return true;
    }

    for (const call of calls) {
        if (call.type !== "CallExpression" || memberName(call.callee) !== "send") continue;
        const receiver = call.callee.object;
        if (receivers.has(resolve(receiver)) ||
            findSources(receiver, isXhr).some(source => constructors.has(source.callee))) {
            awaitCall(call);
        }
    }

    let changed;
    do {
        changed = false;
        for (const call of calls) {
            if (call.type !== "CallExpression") continue;
            const method = memberName(call.callee);
            if (asyncArrayMethods.has(method) &&
                findSources(call.arguments[0], isFunction).some(fn => asyncFunctions.has(fn))) {
                arrayCalls.set(call, method + "Async");
                if (awaitCall(call)) changed = true;
            } else {
                const callee = method === "call" || method === "apply" ? call.callee.object : call.callee;
                if (findSources(callee, isFunction).some(fn => asyncFunctions.has(fn)) && awaitCall(call)) changed = true;
            }
        }
    } while (changed);

    const edits = [];
    const insert = (start, text, order = 0) => edits.push({ start, end: start, text, order });
    const replace = (node, text) => edits.push({ start: node.start, end: node.end, text, order: 5 });
    // A leading "(await ...)" can otherwise turn the previous statement into
    // a call. Keep Acorn's implicit semicolons after any closing wrapper edits.
    for (const pos of boundaries) insert(pos, ";");
    for (const ctor of constructors) {
        if (ctor.type === "MemberExpression") {
            const nativeConstructor = code.slice(ctor.start, ctor.end);
            replace(ctor, `(XMLHttpRequest.using(${nativeConstructor}))`);
        }
    }
    for (const fn of asyncFunctions) insert(asyncInsertion(fn, parents.get(fn)), "async ", 2);
    for (const call of wrappedCalls) {
        if (parents.get(call)?.type !== "AwaitExpression") {
            insert(call.start, "(await ", 1);
            insert(call.end, ")", -2);
        }
    }
    for (const [call, method] of arrayCalls) {
        replace(call.callee.property, call.callee.computed ? JSON.stringify(method) : method);
    }

    for (const call of calls) {
        if (call.type !== "NewExpression" || call.callee.type !== "Identifier" || call.callee.name !== "Promise") continue;
        const executor = call.arguments[0];
        if (!findSources(executor, isFunction).some(fn => asyncFunctions.has(fn))) continue;
        let resolveName = "baimResolve";
        let rejectName = "baimReject";
        while (code.includes(resolveName) || code.includes(rejectName)) {
            resolveName += "_";
            rejectName += "_";
        }
        insert(executor.start, `(${resolveName}, ${rejectName}) => { (`, 0);
        insert(executor.end, `)(${resolveName}, ${rejectName}).catch(${rejectName}); }`, -1);
    }

    edits.sort((a, b) => a.start - b.start || a.order - b.order);
    let offset = 0;
    let result = "";
    for (const edit of edits) {
        result += code.slice(offset, edit.start) + edit.text;
        offset = edit.end;
    }
    result += code.slice(offset);
    parse(result);
    return result;
}
