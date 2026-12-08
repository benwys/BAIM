"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    var checkBG = function (imgs) {
        if (imgs)
            if (Array.isArray((imgs = imgs.match(/\burl\(([^'")][^)]*|"[^"\\]+(?:\\.[^"\\]*)*|'[^'\\]+(?:\\.[^'\\]*)*)(?=['"]?\))/g)))) {
                var i = imgs.length;
                while (i--) imgs[i] = imgs[i].slice(/'|"/.test(imgs[i][4]) ? 5 : 4);
                return imgs;
            }
        return null;
    };

    var checkIMG = function (node) {
        var nname = node.nodeName.toUpperCase();
        if (nname === "IMG" || node.type === "image" || nname === "EMBED") return node.src;
        else if (nname === "CANVAS") return node.toDataURL();
        else if (nname === "OBJECT" && node.data) return node.data;
        else if (nname === "AREA") {
            var img = doc.querySelector('img[usemap="#' + node.parentNode.name + '"]');
            return img.src;
        } else if (nname === "VIDEO") {
            nname = doc.createElement("canvas");
            nname.width = node.clientWidth;
            nname.height = node.clientHeight;
            nname.getContext("2d").drawImage(node, 0, 0, nname.width, nname.height);
            return nname.toDataURL("image/jpeg");
        } else if (nname === "SVG") {
            const svg = new XMLSerializer().serializeToString(node);
            return `data:image/svg+xml;base64,${btoa(svg)}`;
        } else if (node.poster) {
            return node.poster;
        }
        return null;
    };

    function isUrlIgnored(url) {
        return runtime.cfg.current.hz.grantUrlsEnabled &&
            BAIM.lib.grants.evaluate(runtime.cfg.elementGrants, url) === "block";
    }

    let sieveBuildCount = 0;
    BAIM.debug ??= {};
    Object.defineProperty(BAIM.debug, "sieveBuildCount", { value: () => sieveBuildCount });

    function ruleCandidates(url) {
        const cfg = runtime.cfg;
        if (!cfg.sieveIndex) {
            PVI.convertSieveRegexes();
            cfg.sieveIndex = BAIM.lib.sieveIndex.build(cfg.current.sieve);
            sieveBuildCount++;
        }
        return BAIM.lib.sieveIndex.candidates(cfg.sieveIndex, { url });
    }

    Object.assign(runtime.find, { checkBG, checkIMG, isUrlIgnored });

    function resolveHover(...args) {
        return PVI.resolve(...args);
    }

    Object.assign(PVI, {
        find: function (trg, x, y, srcOnly, captureResolve) {
            const { sieve } = runtime.cfg.current;
            if (PVI.iFrame && !PVI.DIV) PVI.create();
            const resolve = captureResolve || resolveHover;
            var i = 0,
                n = trg,
                ret = false,
                URL,
                rule,
                imgs,
                use_img,
                tmp_el,
                attrModNode;
            do {
                if (n.nodeType !== undefined)
                    if (n.nodeType !== 1 || n === doc.body) break;
                    else if (n.localName !== "a" && i < 4) continue;
                if (!n.href && n.localName === "a") {
                    if (!captureResolve && n.href === "") PVI.listen_attr_changes(n);
                    break;
                }
                n.href ||= "";
                if (n instanceof win.HTMLElement) {
                    if (n.childElementCount && n.querySelector("iframe, object, embed")) break;
                    if (typeof x === "number" && typeof y === "number") {
                        tmp_el = runtime.dom.getElementsFromPoint(x, y);
                        for (i = 0; i < 5; ++i) {
                            if (!tmp_el[i] || tmp_el[i] === doc.body) break;
                            if (!tmp_el[i].currentSrc && tmp_el[i].style.backgroundImage.lastIndexOf("url(", 0) !== 0) continue;
                            var elRect = tmp_el[i].getBoundingClientRect();
                            if (x >= elRect.left && x < elRect.right && y >= elRect.top && y < elRect.bottom) {
                                var trgRect = trg.getBoundingClientRect();
                                if (
                                    trgRect.left - 10 <= elRect.left &&
                                    trgRect.right + 10 >= elRect.right &&
                                    trgRect.top - 10 <= elRect.top &&
                                    trgRect.bottom + 10 >= elRect.bottom
                                )
                                    imgs = PVI.getImages(tmp_el[i], true);
                            }
                            if (!captureResolve && PVI.TRG) PVI.TRG.IMGS_MEDIA = tmp_el[i];
                            break;
                        }
                    }
                    if (tmp_el) tmp_el = null;
                    attrModNode = n;
                } else {
                    if (n.getAttributeNS) {
                        tmp_el = n.getAttributeNS("http://www.w3.org/1999/xlink", "href");
                        if (!tmp_el) continue;
                        n = { href: tmp_el };
                    }
                    n.href = PVI.normalizeURL(n.href);
                }
                URL = n.href.replace(PVI.rgxHTTPs, "");
                if (imgs && (URL === imgs.imgSRC || URL === imgs.imgBG)) break;
                for (const ruleId of ruleCandidates(URL)) {
                    i = ruleId;
                    rule = sieve[i];
                    if (!(rule.link && rule.link.test(URL))) {
                        if (!rule.img) continue;
                        tmp_el = rule.img.test(URL);
                        if (tmp_el) use_img = true;
                        else continue;
                    }
                    if (rule.useimg && rule.img) {
                        if (!imgs) imgs = PVI.getImages(trg);
                        if (imgs) {
                            if (imgs.imgSRC && rule.img.test(imgs.imgSRC)) {
                                use_img = [i, false];
                                break;
                            }
                            if (imgs.imgBG) {
                                use_img = rule.img.test(imgs.imgBG);
                                if (use_img) {
                                    use_img = [i, use_img];
                                    break;
                                }
                            }
                        }
                    }

                    if (runtime.cfg.current.hz.debugRules) {
                        console.log(`Rule ${i} matched:`, { url: URL, element: trg, image: imgs?.imgSRC || imgs?.imgBG });
                    }

                    const urlToIgnore = URL || imgs?.imgSRC || imgs?.imgBG;
                    if (srcOnly) return urlToIgnore;
                    if (runtime.find.isUrlIgnored(urlToIgnore)) return false;

                    if (rule.res && (!tmp_el || (!rule.to && rule.url))) {
                        if (win.location.href.replace(runtime.state.rgxHash, "") === n.href.replace(runtime.state.rgxHash, "")) break;
                        if (PVI.toFunction(rule, "url", true) === false) return 1;
                        if (typeof rule.url === "function") PVI.node = trg;
                        ret = rule.url ? URL.replace(rule[tmp_el ? "img" : "link"], rule.url) : URL;
                        ret = resolve(
                            PVI.httpPrepend(ret || URL, n.href.slice(0, n.href.length - URL.length)),
                            {
                                id: i,
                                $: [n.href].concat((URL.match(rule[tmp_el ? "img" : "link"]) || []).slice(1)),
                                loop_param: tmp_el ? "img" : "link",
                                skip_resolve: ret === "",
                            },
                            trg.IMGS_TRG || trg
                        );
                    } else ret = PVI.replace(rule, URL, n.href, tmp_el ? "img" : "link", trg);
                    if (ret === 1) return 1;
                    else if (ret === 2) ret = false;
                    if (
                        typeof ret === "string" &&
                        n !== trg &&
                        /* access the attribute directly because src property could be missed in custom media elements (new reddit for example)
                        trg.hasAttribute("src") &&
                        trg.src.replace(/^https?:\/\//, "") === ret.replace(/^#?(https?:)?\/\//, "") */
                        trg.attributes.src?.value?.replace(/^https?:\/\//, "") === ret.replace(/^#?(https?:)?\/\//, "")
                    )
                        ret = false;
                    break;
                }
                break;
            } while (++i < 5 && (n = n.parentNode));
            if (!ret && ret !== null) {
                imgs = PVI.getImages(trg) || imgs;
                if (imgs && (imgs.imgSRC || imgs.imgBG)) {
                    let candidates;
                    if (typeof use_img === "object") {
                        candidates = [use_img[0]];
                        use_img[0] = true;
                    } else {
                        use_img = [];
                        candidates = ruleCandidates(imgs.imgSRC || imgs.imgBG);
                        if (imgs.imgSRC && imgs.imgBG) {
                            candidates = [...new Set([...candidates, ...ruleCandidates(imgs.imgBG)])].sort((a, b) => a - b);
                        }
                    }
                    for (const ruleId of candidates) {
                        i = ruleId;
                        rule = sieve[i];
                        let mImg = "";
                        if (
                            use_img[0] ||
                            (rule.img && (
                                (imgs.imgSRC && rule.img.test(imgs.imgSRC) && (mImg = imgs.imgSRC)) ||
                                (imgs.imgBG && (use_img[1] = rule.img.test(imgs.imgBG)) && (mImg = imgs.imgBG))
                            ))
                        ) {
                            if (runtime.cfg.current.hz.debugRules) {
                                console.log(`Rule ${i} matched:`, { image: mImg, element: trg });
                            }
                            if (!use_img[1] && imgs.imgSRC) {
                                use_img = 1;
                                URL = imgs.imgSRC;
                                imgs = imgs.imgSRC_o;
                            } else {
                                use_img = 2;
                                URL = imgs.imgBG;
                                imgs = imgs.imgBG_o;
                            }
                            if (!rule.to && rule.res && rule.url) {
                                if (PVI.toFunction(rule, "url", true) === false) return 1;
                                if (typeof rule.url === "function") PVI.node = trg;
                                ret = URL.replace(rule.img, rule.url);
                                ret = resolve(
                                    PVI.httpPrepend(ret, imgs.slice(0, imgs.length - URL.length)),
                                    { id: i, $: [imgs].concat((URL.match(rule.img) || []).slice(1)), loop_param: "img", skip_resolve: ret === "" },
                                    trg.IMGS_TRG || trg
                                );
                            } else ret = PVI.replace(rule, URL, imgs, "img", trg);
                            if (ret === 1) return 1;
                            else if (ret === 2) return false;
                            if (trg.nodeType === 1) {
                                attrModNode = trg;
                                if (!captureResolve && runtime.cfg.current.hz.history) trg.IMGS_nohistory = true;
                            }
                            break;
                        }
                    }
                }
            }

            const urlToIgnore = URL || ret;
            if (srcOnly) return urlToIgnore;
            if (runtime.find.isUrlIgnored(urlToIgnore)) return false;

            if (rule && rule.loop && typeof ret === "string" && rule.loop & (use_img ? 2 : 1)) {
                if ((trg.nodeType !== 1 && ret === trg.href) || trg.IMGS_loop_count > 5) return false;
                rule = ret;
                ret = PVI.find({ href: ret, IMGS_TRG: trg.IMGS_TRG || trg, IMGS_loop_count: 1 + (trg.IMGS_loop_count || 0) },
                    undefined, undefined, srcOnly, captureResolve);
                if (ret) ret = Array.isArray(ret) ? ret.concat(rule) : [ret, rule];
                else if (ret !== null) ret = rule;
            }
            if (captureResolve) return ret;
            if (tmp_el === true) trg.IMGS_fallback_zoom = n.href;
            if (ret && (typeof ret === "string" || Array.isArray(ret))) {
                URL = /^https?:\/\//;
                URL = [
                    n && n.href && n.href.replace(URL, ""),
                    trg.nodeType === 1 && trg.src && trg.hasAttribute("src") && (trg.currentSrc || trg.src).replace(URL, ""),
                ];
                if (typeof ret === "string") ret = [ret];
                for (i = 0; i < ret.length; ++i) {
                    var url = ret[i].replace(/^#?(https?:)?\/\//, "");
                    if (URL[1] === url) {
                        if (ret[i][0] === "#") {
                            use_img = ret = false;
                            break;
                        }
                    } else if (URL[0] === url) continue;
                    if (tmp_el === true) tmp_el = 1;
                    else if (tmp_el === 1) ret.splice(i--, 1);
                }
                if (!ret.length)
                    if (trg.IMGS_fallback_zoom) {
                        ret = trg.IMGS_fallback_zoom;
                        delete trg.IMGS_fallback_zoom;
                    } else ret = false;
                else if (ret.length === 1) ret = ret[0][0] === "#" ? ret[0].slice(1) : ret[0];
            }
            if (trg.nodeType !== 1) return ret;
            imgFallbackCheck: if (trg.localName === "img" && trg.hasAttribute("src")) {
                if (ret)
                    if (ret === (trg.currentSrc || trg.src) && (!n || !n.href || n !== trg)) use_img = ret = false;
                    else if (typeof use_img === "number") use_img = 3;
                if (runtime.state.rgxIsSVG.test(trg.currentSrc || trg.src)) break imgFallbackCheck;
                if (trg.parentNode.localName === "picture") tmp_el = trg.parentNode.querySelectorAll("[srcset]");
                else if (trg.hasAttribute("srcset")) tmp_el = [trg];
                else tmp_el = [];
                rule = { naturalWidth: trg.naturalWidth, naturalHeight: trg.naturalHeight, src: null };
                for (i = 0; i < tmp_el.length; ++i) {
                    URL = tmp_el[i]
                        .getAttribute("srcset")
                        .trim()
                        // split with ", ", to avoid issues with URIs containing commas
                        // .split(/\s*,\s*/);
                        .split(/,\s+/);
                    var j = URL.length;
                    while (j--) {
                        var srcItem = URL[j].trim().split(/\s+/);
                        if (srcItem.length !== 2) continue;
                        var descriptor = srcItem[1].slice(-1);
                        if (descriptor === "x") srcItem[1] = trg.naturalWidth * srcItem[1].slice(0, -1);
                        else if (descriptor === "w") srcItem[1] = parseInt(srcItem[1], 10);
                        else continue;
                        if (srcItem[1] > rule.naturalWidth) {
                            rule.naturalWidth = srcItem[1];
                            PVI.HLP.href = srcItem[0];
                            rule.src = PVI.HLP.href;
                        }
                    }
                }
                if (rule.src) rule.naturalHeight *= rule.naturalWidth / trg.naturalWidth;
                if (rule.src && PVI.isEnlargeable(trg, rule)) rule = rule.src;
                else if (PVI.isEnlargeable(trg)) rule = trg.currentSrc || trg.src;
                else rule = null;
                var oParent = trg;
                i = 0;
                do {
                    if (oParent === doc.body || oParent.nodeType !== 1) break;
                    tmp_el = win.getComputedStyle(oParent);
                    if (tmp_el.position === "fixed") break;
                    if (i === 0) continue;
                    if (tmp_el.overflowY === "visible" && tmp_el.overflowX === "visible") continue;
                    switch (tmp_el.display) {
                        case "block":
                        case "inline-block":
                        case "flex":
                        case "inline-flex":
                        case "list-item":
                        case "table-caption":
                            break;
                        default:
                            continue;
                    }
                    if (rule) {
                        if (typeof rule !== "string") rule = null;
                        trg.IMGS_overflowParent = oParent;
                        break;
                    }
                    if (oParent.offsetWidth <= 32 || oParent.offsetHeight <= 32) continue;
                    if (!PVI.isEnlargeable(oParent, trg, true)) continue;
                    rule = trg.currentSrc || trg.src;
                    trg.IMGS_fallback_zoom = trg.IMGS_fallback_zoom ? [trg.IMGS_fallback_zoom, rule] : rule;
                    break;
                } while (++i < 5 && (oParent = oParent.parentNode));
                if (!rule) break imgFallbackCheck;
                attrModNode = trg;
                if (typeof ret === "object") {
                    if (trg.IMGS_fallback_zoom !== rule) trg.IMGS_fallback_zoom = trg.IMGS_fallback_zoom ? [trg.IMGS_fallback_zoom, rule] : rule;
                } else if (ret) {
                    if (ret !== rule) ret = [ret, rule];
                } else {
                    ret = rule;
                    if (runtime.cfg.current.hz.history) trg.IMGS_nohistory = true;
                }
            }
            if (!ret && ret !== null) {
                if (attrModNode) PVI.listen_attr_changes(attrModNode);
                return ret;
            }
            if (use_img && imgs) {
                if (use_img === 2) trg.IMGS_thumb_ok = true;
                trg.IMGS_thumb = imgs;
            } else if (use_img === 3) trg.IMGS_thumb = true;
            tmp_el = n && n.href ? (n.textContent || "").trim() : null;
            if (tmp_el === n.href) tmp_el = null;
            i = 0;
            n = trg;
            do {
                if (n.IMGS_caption || (n.title && (!trg.hasAttribute("src") || trg.src !== n.title))) trg.IMGS_caption = n.IMGS_caption || n.title;
                if (i === 0 && !runtime.cfg.current.hz.capNoSBar) trg.title = "";
                if (trg.IMGS_caption) break;
            } while (++i <= 5 && (n = n.parentNode) && n.nodeType === 1);
            if (!trg.IMGS_caption)
                if (trg.alt && trg.alt !== trg.src && trg.alt !== imgs) trg.IMGS_caption = trg.alt;
                else if (tmp_el /* && cfg.hz.capLinkText */) trg.IMGS_caption = tmp_el;
            if (trg.IMGS_caption)
                if (/* (!cfg.hz.capLinkText && trg.IMGS_caption === tmp_el) || */ trg.IMGS_caption === trg.href) delete trg.IMGS_caption;
                else PVI.prepareCaption(trg, trg.IMGS_caption);
            if (attrModNode) PVI.listen_attr_changes(attrModNode);
            return ret;
        },

        getImages: function (el) {
            var imgs, p;
            var isHTMLElement = el && el instanceof win.HTMLElement;
            if (isHTMLElement)
                if (el.childElementCount > 0 && el.childElementCount < 3) {
                    imgs = el.firstElementChild;
                    if (imgs.childElementCount && imgs.childElementCount < 4)
                        if (imgs.firstElementChild.localName === "img") imgs = imgs.firstElementChild;
                        else if (imgs.lastElementChild.localName === "img") imgs = imgs.lastElementChild;
                    if (imgs.src && !/\S/.test(el.textContent) && el.offsetWidth - imgs.offsetWidth < 25 && el.offsetHeight - imgs.offsetHeight < 25) el = imgs;
                } else if (
                    !el.childElementCount &&
                    el.parentNode.childElementCount <= 5 &&
                    (el.localName === "img"
                        ? el.src.lastIndexOf("data:", 0) === 0 || el.naturalWidth < 3 || el.naturalHeight < 3 || el.style.opacity === "0"
                        : !/\S/.test(el.textContent)) &&
                    !PVI.getBgUrl(el.style.backgroundImage)
                ) {
                    p = el.previousElementSibling;
                    [p && p.previousElementSibling, p, el.nextElementSibling].some(function (sib) {
                        if (
                            sib &&
                            sib.localName === "img" &&
                            sib.offsetParent === el.offsetParent &&
                            Math.abs(sib.offsetLeft - el.offsetLeft) <= 10 &&
                            Math.abs(sib.offsetTop - el.offsetTop) <= 10 &&
                            Math.abs(sib.clientWidth - el.clientWidth) <= 30 &&
                            Math.abs(sib.clientHeight - el.clientHeight) <= 30
                        ) {
                            el = sib;
                            return true;
                        }
                    });
                }
            if (el.clientWidth > runtime.state.topWinW * 0.8 && el.clientHeight > runtime.state.topWinH * 0.8) return null;
            imgs = { imgSRC_o: el.currentSrc || el.src || el.data || null };
            if (!imgs.imgSRC_o && el.localName === "image") {
                imgs.imgSRC_o = el.getAttributeNS("http://www.w3.org/1999/xlink", "href");
                if (imgs.imgSRC_o) imgs.imgSRC_o = PVI.normalizeURL(imgs.imgSRC_o);
                else delete imgs.imgSRC_o;
            }
            if (imgs.imgSRC_o) {
                if (!isHTMLElement) imgs.imgSRC_o = PVI.normalizeURL(imgs.imgSRC_o);
                else if ((el.naturalWidth > 0 && el.naturalWidth < 3) || (el.naturalHeight > 0 && el.naturalHeight < 3)) imgs.imgSRC_o = null;
                if (imgs.imgSRC_o) imgs.imgSRC = imgs.imgSRC_o.replace(PVI.rgxHTTPs, "");
            }
            if (!isHTMLElement) return imgs.imgSRC ? imgs : null;
            imgs.imgBG_o = PVI.getBgUrl(el.style.backgroundImage);
            if (!imgs.imgBG_o && el.parentNode) {
                p = el.parentNode;
                const bgUrl = PVI.getBgUrl(p.style?.backgroundImage);
                if (p.offsetParent === el.offsetParent && bgUrl &&
                    Math.abs(p.offsetLeft - el.offsetLeft) <= 10 &&
                    Math.abs(p.offsetTop - el.offsetTop) <= 10 &&
                    Math.abs(p.clientWidth - el.clientWidth) <= 30 &&
                    Math.abs(p.clientHeight - el.clientHeight) <= 30
                ) {
                    imgs.imgBG_o = bgUrl;
                }
            }
            if (!imgs.imgBG_o) return imgs.imgSRC ? imgs : null;
            imgs.imgBG_o = imgs.imgBG_o.match(/\burl\(([^'")][^)]*|"[^"\\]+(?:\\.[^"\\]*)*|'[^'\\]+(?:\\.[^'\\]*)*)(?=['"]?\))/g);
            if (!imgs.imgBG_o || imgs.imgBG_o.length !== 1) return imgs.imgSRC ? imgs : null;
            el = imgs.imgBG_o[0];
            imgs.imgBG_o = PVI.normalizeURL(el.slice(/'|"/.test(el[4]) ? 5 : 4));
            imgs.imgBG = imgs.imgBG_o.replace(PVI.rgxHTTPs, "");
            return imgs;
        },

        getBgUrl: function(str) {
            return /.*(url\(['"]?([^)]*?)['"]?\))/.exec(str)?.[1];
        },

        _replace: function (rule, addr, http, param, to, trg) {
            var ret, i;
            if (typeof to === "function") PVI.node = trg;
            var r = to ? addr.replace(rule[param], to) : addr;
            if (typeof to === "function") {
                if (r === "") return 2;
                else if (r === "null") return null;
                if (r.indexOf("\n", 7) > -1) {
                    var prefixSuffix = addr.replace(rule[param], "\r").split("\r");
                    r = r.trim().split(/[\n\r]+/g);
                    ret = [];
                    for (i = 0; i < r.length; ++i) {
                        if (i > 0) r[i] = prefixSuffix[0] + r[i];
                        if (i !== r.length - 1) r[i] += prefixSuffix[1];
                        r[i] = PVI._replace(rule, r[i], http, param, "", trg);
                        if (Array.isArray(r[i])) ret = ret.concat(r[i]);
                        else ret.push(r[i]);
                    }
                    return ret.length > 1 ? ret : ret[0];
                }
            }
            if (rule.dc && ((param === "link" && rule.dc !== 2) || (param === "img" && rule.dc > 1))) r = decodeURIComponent(decodeURIComponent(r));
            if (to[0] === "#" && r[0] !== "#") r = "#" + r.replace("#", "");
            r = PVI.httpPrepend(r, http);
            ret = r.indexOf("#", 1);
            if (ret > 1 && (ret = [ret, r.indexOf("#", ret + 1)])[1] > 1) {
                ret = r.slice(ret[0], ret[1] + 1);
                r = r.split(ret).join("#");
                ret = ret.slice(1, -1).split(/ |%20/);
            } else ret = false;
            if (ret) {
                if (r[0] === "#") {
                    r = r.slice(1);
                    addr = "#";
                } else addr = "";
                for (i = 0; i < ret.length; ++i) ret[i] = addr + r.replace("#", ret[i]);
                r = ret.length > 1 ? ret : ret[0];
            }
            return r;
        },

        replace: function (rule, addr, http, param, trg) {
            var ret, i, j;
            if (!trg || typeof addr !== "string" || typeof http !== "string") {
                console.warn(`[BAIM sieve ${rule?.name ?? "unknown"}] Missing address for ${param} substitution`);
                return 1;
            }
            if (PVI.toFunction(rule, "to") === false) return 1;
            if (trg.IMGS_TRG) trg = trg.IMGS_TRG;
            http = http.slice(0, http.length - addr.length);
            if (Array.isArray(rule.to)) {
                ret = [];
                for (i = 0; i < rule.to.length; ++i) {
                    j = PVI._replace(rule, addr, http, param, rule.to[i], trg);
                    if (Array.isArray(j)) ret = ret.concat(j);
                    else ret.push(j);
                }
            } else if (rule.to) ret = PVI._replace(rule, addr, http, param, rule.to, trg);
            else ret = PVI.httpPrepend(addr, http);
            return ret;
        },

        httpPrepend: function (url, preDomain) {
            if (preDomain) url = url.replace(/^(?!#?(?:https?:|\/\/|data:)|$)(#?)/, "$1" + preDomain);
            if (url[1] === "/")
                if (url[0] === "/") url = PVI.pageProtocol + url;
                else if (url[0] === "#" && url[2] === "/") url = "#" + PVI.pageProtocol + url.slice(1);
            return url;
        },

        normalizeURL: function (url) {
            if (url[1] === "/" && url[0] === "/") url = PVI.pageProtocol + url;
            PVI.HLP.href = url;
            return PVI.HLP.href;
        },

        isEnlargeable: function (img, oImg, isOverflow) {
            if (!img) return true;
            if (PVI.CNT && PVI.CNT !== PVI.IMG) return true;
            if (!oImg) oImg = img;
            var w = img.clientWidth;
            var h = img.clientHeight;
            var ow = oImg.naturalWidth;
            var oh = oImg.naturalHeight;
            if ((ow <= 64 && oh <= 64 && !isOverflow) || ow <= 1 || oh <= 1) return false;
            if (isOverflow) {
                w = img.getBoundingClientRect();
                ow = oImg.getBoundingClientRect();
                if (ow.right - 10 > w.right || ow.bottom - 10 > w.bottom || ow.left + 10 < w.left || ow.top + 10 < w.top) return true;
                return false;
            }
            if (img === oImg) {
                if (ow < 600 && oh < 600 && Math.abs(ow / 2 - (img.width || w)) < 8 && Math.abs(oh / 2 - (img.height || h)) < 8) return false;
            } else if (/^[^?#]+\.(?:gif|apng)(?:$|[?#])/.test(oImg.src)) return true;
            if ((w >= ow || h >= oh) && Math.abs(ow / oh - w / h) <= 0.2) return false;
            return (w < runtime.state.topWinW * 0.9 && 100 - (w * 100) / ow >= runtime.cfg.current.hz.zoomresized) || (h < runtime.state.topWinH * 0.9 && 100 - (h * 100) / oh >= runtime.cfg.current.hz.zoomresized);
        },

        not_enlargeable: function () {
            PVI.resetNode(PVI.TRG);
            PVI.TRG.IMGS_c = true;
            PVI.reset();
            if (!runtime.cfg.current.hz.markOnHovered) return;
            if (runtime.cfg.current.hz.markOnHovered === "cr" || runtime.cfg.current.hz.markOnHovered === "both") {
                PVI.lastTRGStyle.cursor = PVI.TRG.style.cursor;
                PVI.TRG.style.cursor = "not-allowed";
                return;
            }
            if (PVI.lastTRGStyle.outline === null) PVI.lastTRGStyle.outline = PVI.TRG.style.outline;
            PVI.lastScrollTRG = PVI.TRG;
            PVI.TRG.style.outline = "1px solid purple";
        },
    });
})();
