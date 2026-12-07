"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const options = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    let initialized = false;

    function getActiveSieve() {
        if (typeof SieveUI !== "undefined" && SieveUI.loaded && typeof SieveUI.getSnapshot === "function") {
            return SieveUI.getSnapshot();
        }
        if (typeof SieveUI !== "undefined" && SieveUI.loaded && SieveUI.sieve && typeof SieveUI.sieve === "object") {
            return SieveUI.sieve;
        }
        return (typeof cfg !== "undefined" && cfg && cfg.sieve && typeof cfg.sieve === "object") ? cfg.sieve : {};
    }

    function jumpToRule(ruleName) {
        if (!ruleName) return;
        const container = $("sieve_container");
        if (!container) return;

        let targetRow = null;
        for (let i = 0; i < container.children.length; i++) {
            const row = container.children[i];
            if (row.rule === ruleName) {
                targetRow = row;
                break;
            }
        }
        if (!targetRow) return;

        if (targetRow.classList.contains("hidden")) {
            const searchInput = $("sieve_search");
            if (searchInput && searchInput.value) {
                searchInput.value = "";
                if (typeof SieveUI !== "undefined" && typeof SieveUI.search === "function") {
                    SieveUI.search();
                }
            }
            targetRow.classList.remove("hidden");
        }

        const header = targetRow.querySelector(":scope > [data-action='rule']");
        if (!targetRow.classList.contains("opened") && header) {
            header.click();
        }
        targetRow.scrollIntoView({ behavior: "auto", block: "center" });
        if (header) header.focus();
    }

    function buildMatchNode(match, sieve) {
        const rule = sieve[match.name];
        const headerNodes = [
            {
                tag: "button",
                attrs: {
                    type: "button",
                    class: "sieve_test_rule_btn",
                    "data-jump-rule": match.name,
                    "aria-label": _("SIV_TEST_OPEN_RULE", [match.name]),
                },
                text: match.name,
            },
            {
                tag: "span",
                attrs: { class: `sieve_test_badge field_${match.field}` },
                text: match.field,
            },
        ];

        if (rule && rule.off) {
            headerNodes.push({
                tag: "span",
                attrs: { class: "sieve_test_badge badge_off" },
                text: _("DISABLED"),
            });
        }

        if (match.needsPageContext) {
            headerNodes.push({
                tag: "span",
                attrs: { class: "sieve_test_badge badge_js" },
                text: _("SIV_TEST_NEEDS_PAGE_CONTEXT"),
            });
            if (Array.isArray(match.jsFields) && match.jsFields.length) {
                headerNodes.push({
                    tag: "span",
                    attrs: { class: "sieve_test_js_fields" },
                    text: `(${_("SIV_TEST_JS_FIELDS", [match.jsFields.join(", ")])})`,
                });
            }
        }

        const detailNodes = [];

        if (match.url) {
            detailNodes.push({
                tag: "div",
                attrs: { class: "sieve_test_detail" },
                nodes: [
                    { tag: "span", attrs: { class: "sieve_test_detail_label" }, text: _("SIV_TEST_FIELD_URL") + ":" },
                    { tag: "code", attrs: { class: "sieve_test_code" }, text: match.url },
                ],
            });
        }

        const outputs = Array.isArray(match.to) && match.to.length
            ? match.to
            : (!match.url && Array.isArray(match.results) && match.results.length ? match.results : []);

        if (outputs.length) {
            detailNodes.push({
                tag: "div",
                attrs: { class: "sieve_test_detail" },
                nodes: [
                    { tag: "span", attrs: { class: "sieve_test_detail_label" }, text: _("SIV_TEST_FIELD_TO") + ":" },
                    {
                        tag: "div",
                        attrs: { class: "sieve_test_outputs" },
                        nodes: outputs.map(out => ({
                            tag: "code",
                            attrs: { class: "sieve_test_code" },
                            text: String(out),
                        })),
                    },
                ],
            });
        }

        if (Array.isArray(match.groups) && match.groups.length) {
            const groupText = match.groups
                .map((g, idx) => `$${idx + 1}=${String(g).slice(0, 120)}`)
                .join("  ");
            detailNodes.push({
                tag: "div",
                attrs: { class: "sieve_test_detail" },
                nodes: [
                    { tag: "span", attrs: { class: "sieve_test_detail_label" }, text: _("SIV_TEST_GROUPS") + ":" },
                    { tag: "code", attrs: { class: "sieve_test_code" }, text: groupText },
                ],
            });
        }

        return {
            tag: "li",
            attrs: { class: "sieve_test_item", "data-rule": match.name },
            nodes: [
                { tag: "div", attrs: { class: "sieve_test_item_header" }, nodes: headerNodes },
                ...detailNodes,
            ],
        };
    }

    function runTest() {
        const input = $("sieve_test_url");
        const resultsEl = $("sieve_test_results");
        if (!input || !resultsEl) return [];

        const rawUrl = input.value.trim();
        resultsEl.textContent = "";
        if (!rawUrl) {
            resultsEl.style.display = "none";
            input.focus();
            return [];
        }

        if (!baim.lib?.sieveTest || typeof baim.lib.sieveTest.match !== "function") {
            console.error("[BAIM options] BAIM.lib.sieveTest.match is unavailable");
            return [];
        }

        const includeDisabled = Boolean($("sieve_test_include_disabled")?.checked);
        const sieve = getActiveSieve();
        const matches = baim.lib.sieveTest.match(sieve, rawUrl, { includeDisabled });

        if (!matches.length) {
            buildNodes(resultsEl, [
                { tag: "div", attrs: { class: "sieve_test_empty" }, text: _("SIV_TEST_NO_MATCH") },
            ]);
        } else {
            buildNodes(resultsEl, [
                {
                    tag: "div",
                    attrs: { class: "sieve_test_summary" },
                    text: _("SIV_TEST_MATCHES", [String(matches.length)]),
                },
                {
                    tag: "ul",
                    attrs: { class: "sieve_test_list" },
                    nodes: matches.map(m => buildMatchNode(m, sieve)),
                },
            ]);
        }

        resultsEl.style.display = "block";
        return matches;
    }

    function clearResults() {
        const input = $("sieve_test_url");
        const resultsEl = $("sieve_test_results");
        if (input) {
            input.value = "";
            input.focus();
        }
        if (resultsEl) {
            resultsEl.textContent = "";
            resultsEl.style.display = "none";
        }
    }

    function init() {
        if (initialized) return;
        const tester = $("sieve_tester");
        if (!tester) return;
        initialized = true;

        $("sieve_test_run")?.addEventListener("click", function () {
            runTest();
        });

        $("sieve_test_clear")?.addEventListener("click", function () {
            clearResults();
        });

        $("sieve_test_url")?.addEventListener("keydown", function (e) {
            if (e.key === "Enter") {
                e.preventDefault();
                runTest();
            } else if (e.key === "Escape") {
                e.preventDefault();
                clearResults();
            }
        });

        $("sieve_test_include_disabled")?.addEventListener("change", function (e) {
            e.stopPropagation();
            if ($("sieve_test_url")?.value.trim()) {
                runTest();
            }
        });

        $("sieve_test_results")?.addEventListener("click", function (e) {
            const btn = e.target.closest("button[data-jump-rule]");
            if (!btn) return;
            jumpToRule(btn.dataset.jumpRule);
        });
    }

    options.sieveTestUI = Object.freeze({
        init,
        runTest,
        clearResults,
    });
})(globalThis);
