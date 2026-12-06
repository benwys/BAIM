"use strict";
(() => {
    const runtime = BAIM.content;
    const { doc } = runtime.state;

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
