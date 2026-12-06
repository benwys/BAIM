"use strict";
(() => {
    const runtime = BAIM.content;
    const { doc } = runtime.state;

    function buildNodes(element, nodes) {
        if (!element || !Array.isArray(nodes)) {
            return;
        }
    
        if (!nodes.length) {
            return element;
        }
    
        const doc = element.ownerDocument;
        const fragment = doc.createDocumentFragment();
    
        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            if (!node) continue;
    
            if (typeof node !== "string") {
                const element = doc.createElement(node.tag);
    
                if (node.attrs) {
                    for (const attr in node.attrs) {
                        if (attr === "style") {
                            element.style.cssText = node.attrs[attr];
                        } else {
                            element.setAttribute(attr, node.attrs[attr]);
                        }
                    }
                }
    
                if (node.nodes) {
                    buildNodes(element, node.nodes);
                } else if (node.text) {
                    element.textContent = node.text;
                }
    
                fragment.appendChild(element);
            } else {
                fragment.appendChild(doc.createTextNode(node));
            }
        }
    
        if (fragment.childNodes.length) {
            element.appendChild(fragment);
        }
    
        return element;
    }
    runtime.dom.buildNodes = buildNodes;

    var pdsp = function (e, d, p) {
        if (!e || !e.preventDefault || !e.stopPropagation) return;
        if (d === undefined || d === true) e.preventDefault();
        if (p !== false) e.stopImmediatePropagation();
    };

    function getElementsFromPoint(x, y) {
        let limit = 20;
        let elements = doc.elementsFromPoint(x, y);
        while (elements?.[0]?.shadowRoot && limit-- > 0) {
            let newElems = elements[0].shadowRoot.elementsFromPoint(x, y);
            newElems = newElems.filter(e => elements[0].shadowRoot.contains(e));
            if (!newElems.length) break;
            elements.unshift(...newElems);
        }
        // TODO: perhaps we should also get elements with "pointer-events: none"
        return elements;
    }

    Object.assign(runtime.dom, { pdsp, getElementsFromPoint });
})();
