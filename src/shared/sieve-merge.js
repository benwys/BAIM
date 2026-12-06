"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    function hasOwn(obj, key) {
        return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
    }

    function isPlainObject(val) {
        if (val === null || typeof val !== "object") return false;
        if (Object.prototype.toString.call(val) !== "[object Object]") return false;
        const proto = Object.getPrototypeOf(val);
        return proto === null || Object.getPrototypeOf(proto) === null;
    }

    function deepClone(val) {
        if (val === null || typeof val !== "object") return val;
        if (Array.isArray(val)) return val.map(deepClone);
        const out = {};
        const keys = Object.keys(val);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            out[k] = deepClone(val[k]);
        }
        return out;
    }

    function isDateSentinel(name, rule) {
        if (name === "date" && typeof rule === "string") return true;
        return Boolean(rule && typeof rule === "object" && rule.link === "^sieve_date$");
    }

    function isOff(rule) {
        return Boolean(rule && typeof rule === "object" && rule.off);
    }

    function canonicalValue(val) {
        if (val === null || typeof val !== "object") return val;
        if (Array.isArray(val)) return val.map(canonicalValue);
        const out = {};
        const keys = Object.keys(val).sort();
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (val[k] !== undefined) {
                out[k] = canonicalValue(val[k]);
            }
        }
        return out;
    }

    function canonicalBody(rule) {
        if (!rule || typeof rule !== "object") return JSON.stringify(rule);
        const out = {};
        const keys = Object.keys(rule).sort();
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (k === "off") continue;
            if (rule[k] !== undefined) {
                out[k] = canonicalValue(rule[k]);
            }
        }
        return JSON.stringify(out);
    }

    function withOffState(rule, targetOff, sourceRule) {
        const next = deepClone(rule);
        if (targetOff) {
            next.off = sourceRule && sourceRule.off ? sourceRule.off : 1;
        } else {
            delete next.off;
        }
        return next;
    }

    function applyRenames(sieve, renames) {
        const out = {};
        if (!isPlainObject(sieve)) return out;
        const hasRenames = isPlainObject(renames);
        const keys = Object.keys(sieve);

        for (let i = 0; i < keys.length; i++) {
            const origKey = keys[i];
            const val = sieve[origKey];
            let targetKey = origKey;

            if (hasRenames && hasOwn(renames, origKey)) {
                const candidate = renames[origKey];
                if (
                    typeof candidate === "string" &&
                    candidate &&
                    candidate !== origKey &&
                    !hasOwn(sieve, candidate) &&
                    !hasOwn(out, candidate)
                ) {
                    targetKey = candidate;
                }
            }

            out[targetKey] = val;
        }
        return out;
    }

    function merge(input) {
        const opts = input && typeof input === "object" ? input : {};
        const renames = isPlainObject(opts.renames) ? opts.renames : null;

        const rawBase = applyRenames(isPlainObject(opts.base) ? opts.base : {}, renames);
        const rawLocal = applyRenames(isPlainObject(opts.local) ? opts.local : {}, renames);
        const rawRemote = isPlainObject(opts.remote) ? opts.remote : {};

        // Strip date sentinels from B and L; keep R's date sentinel metadata in R order
        const B = {};
        const L = {};
        const R = {};
        const remoteSentinels = new Set();
        const rAllKeys = Object.keys(rawRemote);

        for (const k of Object.keys(rawBase)) {
            if (!isDateSentinel(k, rawBase[k])) B[k] = rawBase[k];
        }
        for (const k of Object.keys(rawLocal)) {
            if (!isDateSentinel(k, rawLocal[k])) L[k] = rawLocal[k];
        }
        for (let i = 0; i < rAllKeys.length; i++) {
            const k = rAllKeys[i];
            const v = rawRemote[k];
            if (isDateSentinel(k, v)) {
                if (v && typeof v === "object" && v.link === "^sieve_date$") {
                    remoteSentinels.add(k);
                }
            } else {
                R[k] = v;
            }
        }

        const chosenMap = new Map();
        const changeMap = new Map();

        // Always take R's date sentinel(s), never reported in changes
        for (const k of remoteSentinels) {
            chosenMap.set(k, deepClone(rawRemote[k]));
        }

        // Collect all unique non-sentinel rule names
        const allNames = new Set();
        for (const k of Object.keys(L)) allNames.add(k);
        for (const k of Object.keys(R)) allNames.add(k);
        for (const k of Object.keys(B)) allNames.add(k);

        for (const name of allNames) {
            const inB = hasOwn(B, name);
            const inL = hasOwn(L, name);
            const inR = hasOwn(R, name);

            const bRule = inB ? B[name] : null;
            const lRule = inL ? L[name] : null;
            const rRule = inR ? R[name] : null;

            // Row 1: name starts with "_" (in L) -> untouched, even if R has it
            if (inL && name.startsWith("_")) {
                chosenMap.set(name, deepClone(lRule));
                if (inR) {
                    changeMap.set(name, {
                        name,
                        kind: "kept-local",
                        base: inB ? deepClone(bRule) : null,
                        local: deepClone(lRule),
                        remote: deepClone(rRule),
                    });
                }
                continue;
            }

            // Row 2: in L, not in B, not in R -> local-only
            if (inL && !inB && !inR) {
                chosenMap.set(name, deepClone(lRule));
                changeMap.set(name, {
                    name,
                    kind: "local-only",
                    base: null,
                    local: deepClone(lRule),
                    remote: null,
                });
                continue;
            }

            // Row 3: not in L, not in B, in R -> added
            if (!inL && !inB && inR) {
                chosenMap.set(name, deepClone(rRule));
                changeMap.set(name, {
                    name,
                    kind: "added",
                    base: null,
                    local: null,
                    remote: deepClone(rRule),
                });
                continue;
            }

            const bBody = inB ? canonicalBody(bRule) : null;
            const lBody = inL ? canonicalBody(lRule) : null;
            const rBody = inR ? canonicalBody(rRule) : null;

            // Row 10: in B and R, not in L (user deleted it) -> stays deleted
            if (inB && !inL && inR) {
                if (rBody !== bBody) {
                    changeMap.set(name, {
                        name,
                        kind: "kept-local",
                        base: deepClone(bRule),
                        local: null,
                        remote: deepClone(rRule),
                    });
                }
                continue;
            }

            // Deleted by both user and upstream
            if (inB && !inL && !inR) {
                continue;
            }

            // Rows 8 & 9: in B and L, not in R (upstream removed)
            if (inB && inL && !inR) {
                if (lBody === bBody) {
                    // Row 8: unedited -> remove
                    changeMap.set(name, {
                        name,
                        kind: "removed",
                        base: deepClone(bRule),
                        local: deepClone(lRule),
                        remote: null,
                    });
                } else {
                    // Row 9: user edited -> conflict, default keep L
                    chosenMap.set(name, deepClone(lRule));
                    changeMap.set(name, {
                        name,
                        kind: "conflict",
                        base: deepClone(bRule),
                        local: deepClone(lRule),
                        remote: null,
                    });
                }
                continue;
            }

            // Remaining cases all have inL && inR (Rows 4, 5, 6, 7)
            let chosenRule = null;
            let bodyKind = null;

            if (!inB) {
                // Row 4: in L and R, not in B
                if (lBody === rBody) {
                    chosenRule = deepClone(rRule);
                    bodyKind = null;
                } else {
                    chosenRule = deepClone(lRule);
                    bodyKind = "conflict";
                }
            } else if (lBody === bBody) {
                // Row 5: user did not edit body -> take R's body
                chosenRule = deepClone(rRule);
                bodyKind = rBody !== bBody ? "updated" : null;
            } else if (rBody === bBody) {
                // Row 6: only user edited body -> keep L
                chosenRule = deepClone(lRule);
                bodyKind = "kept-local";
            } else if (lBody === rBody) {
                // Convergent edit: both made identical body change -> take R
                chosenRule = deepClone(rRule);
                bodyKind = null;
            } else {
                // Row 7: both changed differently -> conflict, default keep L
                chosenRule = deepClone(lRule);
                bodyKind = "conflict";
            }

            // Apply off toggle rule (SPEC §6.8):
            // A rule not in B counts as isOff(B) = false.
            const bOff = inB ? isOff(bRule) : false;
            const lOff = isOff(lRule);
            const rOff = isOff(rRule);

            let finalKind = bodyKind;
            if (lOff !== bOff) {
                // User toggled off -> keep isOff(L)
                chosenRule = withOffState(chosenRule, lOff, lRule);
                if (rOff !== bOff && finalKind === null) {
                    finalKind = "off-kept";
                }
            } else {
                // User did not toggle off -> take isOff(R)
                chosenRule = withOffState(chosenRule, rOff, rRule);
                if (rOff !== bOff && finalKind === null) {
                    finalKind = "updated";
                }
            }

            chosenMap.set(name, chosenRule);
            if (finalKind !== null) {
                changeMap.set(name, {
                    name,
                    kind: finalKind,
                    base: inB ? deepClone(bRule) : null,
                    local: deepClone(lRule),
                    remote: deepClone(rRule),
                });
            }
        }

        // Ordering (SPEC §6.8):
        // 1. "_" rules first, in L's order
        // 2. R's order (including R's date sentinel if present)
        // 3. Remaining L rules (local-only or kept after removal) inserted right after
        //    their nearest preceding L neighbour that is in the result, or right after the "_" block
        const lKeys = Object.keys(L);
        const orderedNames = [];
        const inOrdered = new Set();

        for (let i = 0; i < lKeys.length; i++) {
            const k = lKeys[i];
            if (k.startsWith("_") && chosenMap.has(k) && !inOrdered.has(k)) {
                orderedNames.push(k);
                inOrdered.add(k);
            }
        }
        const underscoreEnd = orderedNames.length;

        for (let i = 0; i < rAllKeys.length; i++) {
            const k = rAllKeys[i];
            if (chosenMap.has(k) && !inOrdered.has(k)) {
                orderedNames.push(k);
                inOrdered.add(k);
            }
        }

        for (let i = 0; i < lKeys.length; i++) {
            const k = lKeys[i];
            if (!chosenMap.has(k) || inOrdered.has(k)) continue;

            let insertPos = underscoreEnd;
            for (let j = i - 1; j >= 0; j--) {
                const prev = lKeys[j];
                if (inOrdered.has(prev)) {
                    const idx = orderedNames.indexOf(prev);
                    insertPos = Math.max(idx + 1, underscoreEnd);
                    break;
                }
            }
            orderedNames.splice(insertPos, 0, k);
            inOrdered.add(k);
        }

        const result = {};
        for (let i = 0; i < orderedNames.length; i++) {
            const name = orderedNames[i];
            result[name] = chosenMap.get(name);
        }

        // Deterministic changes array: follow result order first, then omitted rules (removed / deleted-kept-local)
        const changes = [];
        const emitted = new Set();
        for (let i = 0; i < orderedNames.length; i++) {
            const name = orderedNames[i];
            if (changeMap.has(name)) {
                changes.push(changeMap.get(name));
                emitted.add(name);
            }
        }
        for (let i = 0; i < lKeys.length; i++) {
            const name = lKeys[i];
            if (changeMap.has(name) && !emitted.has(name)) {
                changes.push(changeMap.get(name));
                emitted.add(name);
            }
        }
        for (let i = 0; i < rAllKeys.length; i++) {
            const name = rAllKeys[i];
            if (changeMap.has(name) && !emitted.has(name)) {
                changes.push(changeMap.get(name));
                emitted.add(name);
            }
        }

        return { result, changes };
    }

    function applyChoices(mergeOutput, choices) {
        if (!mergeOutput || typeof mergeOutput !== "object") return {};
        const baseResult = isPlainObject(mergeOutput.result) ? mergeOutput.result : {};
        const out = deepClone(baseResult);

        if (!isPlainObject(choices)) {
            return out;
        }

        const changesList = Array.isArray(mergeOutput.changes) ? mergeOutput.changes : [];
        const byName = new Map();
        for (let i = 0; i < changesList.length; i++) {
            const ch = changesList[i];
            if (ch && typeof ch.name === "string") {
                byName.set(ch.name, ch);
            }
        }

        const choiceNames = Object.keys(choices);
        for (let i = 0; i < choiceNames.length; i++) {
            const name = choiceNames[i];
            const pick = choices[name];
            const ch = byName.get(name);
            if (!ch) continue;
            if (pick !== "remote" && pick !== "local") continue;

            let chosen = null;
            if (pick === "remote") {
                if (ch.remote === null || ch.remote === undefined) {
                    delete out[name];
                    continue;
                }
                chosen = deepClone(ch.remote);
            } else {
                if (ch.local === null || ch.local === undefined) {
                    delete out[name];
                    continue;
                }
                chosen = deepClone(ch.local);
            }

            // Apply SPEC §6.8 off toggle rule after the body choice for rules present
            // in both L and R (keeping "_" local rules untouched when keeping local).
            const hasLocal = ch.local !== null && ch.local !== undefined;
            const hasRemote = ch.remote !== null && ch.remote !== undefined;
            if (hasLocal && hasRemote && !(name.startsWith("_") && pick === "local")) {
                const hasBase = ch.base !== null && ch.base !== undefined;
                const bOff = hasBase ? isOff(ch.base) : false;
                const lOff = isOff(ch.local);
                const rOff = isOff(ch.remote);
                if (lOff !== bOff) {
                    chosen = withOffState(chosen, lOff, ch.local);
                } else {
                    chosen = withOffState(chosen, rOff, ch.remote);
                }
            }

            out[name] = chosen;
        }

        return out;
    }

    lib.sieveMerge = Object.freeze({
        merge,
        applyChoices,
    });
})(globalThis);
