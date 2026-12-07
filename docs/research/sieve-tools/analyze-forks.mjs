#!/usr/bin/env node
/**
 * analyze-forks.mjs — Quantitative & qualitative comparison of Imagus sieves across all 4 forks
 * (plus packaged release variants) for docs/research/sieve.md.
 *
 * Usage:
 *   node docs/research/sieve-tools/analyze-forks.mjs [--json] [--sites] [--dead]
 *
 * Fork sources are read from `<repo>/other/` (the read-only reference checkouts). Set BAIM_OTHER_DIR to use another
 * location, for example when running from a git worktree that has no `other/` directory.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateSieve, loadAcornAndTransformer, REBORN_ASYNC_TRIGGER } from "./validate-sieve.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../../..");
const OTHER_DIR = path.resolve(process.env.BAIM_OTHER_DIR || path.join(REPO_ROOT, "other"));

const DEFAULT_SOURCES = {
    reborn: path.join(REPO_ROOT, "src/data/sieve.json"),
    md: path.join(OTHER_DIR, "imagus-mass-download-mod/src-mv3-overlay-firefox/data/sieve.json"),
    mod: path.join(OTHER_DIR, "imagus-mod/src/sieve.jsn"),
    orig: path.join(OTHER_DIR, "imagus-original-mirror/src/sieve.jsn"),
};

const EXTRA_PACKAGES = {
    orig_amo: path.join(OTHER_DIR, "firefox-packages/imagus-original-0.9.8.74/sieve.jsn"),
    mod_amo: path.join(OTHER_DIR, "firefox-packages/imagus-mod-0.10.15-amo/sieve.jsn"),
};

/**
 * Normalize a rule name across eras so rules renamed by R_/O_ prefix or -x/-p/-g/-h/-m/-q/-s/-b
 * suffix or parens obfuscation ("Po)rn") can still be matched across forks.
 */
export function normalizeRuleName(name) {
    return name
        .replace(/^[\[\]]+|[\[\]]+$/g, "")
        .replace(/^(?:R_|O_)/, "")
        .replace(/[()]/g, "")
        .replace(/((?:-[a-z]{1,3})+)$/i, "")
        .replace(/-(?:CDN|Test|ru)$/i, "")
        // normalize Cyrillic homographs found in RuBoard rules (e.g. TWITCH_Сlips, DomСlick.ru)
        .replace(/\u0421/g, "C")
        .replace(/\u0441/g, "c")
        .toLowerCase()
        .replace(/[\s._-]+/g, "");
}

function summarizeFork(name, filePath) {
    const raw = fs.readFileSync(filePath, "utf8");
    const data = JSON.parse(raw);
    const validation = validateSieve(raw, { repoRoot: REPO_ROOT });
    const keys = Object.keys(data);

    const fieldCounts = {};
    const bitmasks = { ci: {}, dc: {}, loop: {} };
    const conventions = {
        resJs: 0,
        resRegexSingle: 0,
        resRegexMulti: 0,
        toJs: 0,
        toMultiLine: 0,
        toSingleStr: 0,
        toHashFallback: 0,
        urlJs: 0,
        urlStr: 0,
        urlDataUri: 0,
        thisNode: 0,
        thisTrg: 0,
        thisCntFilename: 0,
        thisFind: 0,
        thisStack: 0,
        thisDiv: 0,
        docRef: 0,
        winRef: 0,
        domParser: 0,
        fetchApi: 0,
        xhrAny: 0,
        xhrSyncRes: 0,
        xhrAsyncRes: 0,
        xhrInTo: 0,
        imagusExt: 0,
        smhMention: 0,
        noteRu: 0,
        noteTags: 0,
        offCount: 0,
        useimgCount: 0,
        keepCount: 0,
        cyrillicInName: 0,
        underscorePrefixed: 0,
        bracketedName: 0,
    };

    for (const ruleName of keys) {
        if (/[\u0400-\u04FF]/.test(ruleName)) conventions.cyrillicInName++;
        if (ruleName.startsWith("_")) conventions.underscorePrefixed++;
        if (ruleName.startsWith("[") && ruleName.endsWith("]")) conventions.bracketedName++;

        const r = data[ruleName];
        if (!r || typeof r !== "object" || r.link === "^sieve_date$") continue;

        for (const k of Object.keys(r)) {
            fieldCounts[k] = (fieldCounts[k] || 0) + 1;
            if (k === "ci" || k === "dc" || k === "loop") {
                const v = String(r[k]);
                bitmasks[k][v] = (bitmasks[k][v] || 0) + 1;
            }
        }
        if (r.off) conventions.offCount++;
        if (r.useimg) conventions.useimgCount++;
        if (r.keep) conventions.keepCount++;

        if (typeof r.res === "string" && r.res) {
            if (r.res.startsWith(":\n")) conventions.resJs++;
            else if (r.res.includes("\n")) conventions.resRegexMulti++;
            else conventions.resRegexSingle++;
        }
        if (typeof r.to === "string" && r.to) {
            if (/^:\n\s*\S/.test(r.to)) conventions.toJs++;
            else if (r.to.includes("\n")) conventions.toMultiLine++;
            else conventions.toSingleStr++;
            if (/#[^#\s]+#/.test(r.to) || /^#/.test(r.to)) conventions.toHashFallback++;
        }
        if (typeof r.url === "string" && r.url) {
            if (/^:\s*\S/.test(r.url)) conventions.urlJs++;
            else conventions.urlStr++;
            if (r.url.includes("data:,")) conventions.urlDataUri++;
        }

        const jsJoined = [
            typeof r.res === "string" && r.res.startsWith(":\n") ? r.res.slice(2) : "",
            typeof r.to === "string" && /^:\n\s*\S/.test(r.to) ? r.to.slice(1) : "",
            typeof r.url === "string" && /^:\s*\S/.test(r.url) ? r.url.slice(1) : "",
        ].join("\n");

        if (jsJoined.trim()) {
            if (/\bthis\.node\b/.test(jsJoined)) conventions.thisNode++;
            if (/\bthis\.TRG\b/.test(jsJoined)) conventions.thisTrg++;
            if (/\bthis\.CNT\.filename\b/.test(jsJoined)) conventions.thisCntFilename++;
            if (/\bthis\.find\s*\(/.test(jsJoined)) conventions.thisFind++;
            if (/\bthis\.stack\b/.test(jsJoined)) conventions.thisStack++;
            if (/\bthis\.DIV\b/.test(jsJoined)) conventions.thisDiv++;
            if (/\bdocument\b/.test(jsJoined)) conventions.docRef++;
            if (/\bwindow\b|\blocation\b|\blocalStorage\b|\bsessionStorage\b/.test(jsJoined)) conventions.winRef++;
            if (/\bDOMParser\b/.test(jsJoined)) conventions.domParser++;
            if (/\bfetch\s*\(/.test(jsJoined)) conventions.fetchApi++;
            if (/\bXMLHttpRequest\b/.test(jsJoined)) conventions.xhrAny++;
            if (/imagus:\/\/extension/i.test(jsJoined)) conventions.imagusExt++;
        }
        if (typeof r.res === "string" && r.res.startsWith(":\n") && /\bXMLHttpRequest\b/.test(r.res)) {
            if (/\.open\s*\([^;]*,\s*(?:false|0|!1)\s*(?:,|\))/.test(r.res)) conventions.xhrSyncRes++;
            else conventions.xhrAsyncRes++;
        }
        if (typeof r.to === "string" && /^:\n/.test(r.to) && /\bXMLHttpRequest\b/.test(r.to)) {
            conventions.xhrInTo++;
        }
        if (typeof r.note === "string" && r.note) {
            if (/SMH|Simple[- ]?Mod(?:ify)?[- ]?Header/i.test(r.note) || /#[a-z0-9_]+_header\b/i.test(jsJoined)) conventions.smhMention++;
            if (/[\u0400-\u04FF]/.test(r.note)) conventions.noteRu++;
            if (/##[A-Za-z]+/.test(r.note)) conventions.noteTags++;
        }
    }

    return {
        name,
        filePath,
        bytes: Buffer.byteLength(raw, "utf8"),
        lines: (raw.match(/\n/g) || []).length,
        minified: (raw.match(/\n/g) || []).length === 0,
        totalKeys: keys.length,
        realRules: keys.length - validation.metadataEntries.length,
        metadata: validation.metadataEntries,
        fieldCounts,
        bitmasks,
        conventions,
        validationStats: validation.stats,
        validationErrors: validation.errors.length,
        validationWarnings: validation.warnings,
        data,
    };
}

function canonicalRuleJson(rule) {
    if (!rule || typeof rule !== "object") return JSON.stringify(rule);
    const out = {};
    for (const k of ["link", "img", "url", "res", "to", "ci", "dc", "loop", "useimg", "off"]) {
        if (rule[k] !== undefined && rule[k] !== "") out[k] = rule[k];
    }
    return JSON.stringify(out);
}

function computeOverlap(forks) {
    const names = Object.keys(forks);
    const pairMatrix = {};

    for (const a of names) {
        pairMatrix[a] = {};
        const aKeys = Object.keys(forks[a].data).filter(k => forks[a].data[k]?.link !== "^sieve_date$");
        const aNormMap = new Map();
        for (const k of aKeys) {
            const nk = normalizeRuleName(k);
            if (!aNormMap.has(nk)) aNormMap.set(nk, []);
            aNormMap.get(nk).push(k);
        }

        for (const b of names) {
            const bKeys = Object.keys(forks[b].data).filter(k => forks[b].data[k]?.link !== "^sieve_date$");
            const bSet = new Set(bKeys);
            const bNormMap = new Map();
            for (const k of bKeys) {
                const nk = normalizeRuleName(k);
                if (!bNormMap.has(nk)) bNormMap.set(nk, []);
                bNormMap.get(nk).push(k);
            }

            let exactName = 0;
            let exactIdenticalBody = 0;
            let exactDiffBody = 0;
            let normMatch = 0;
            let normIdenticalBody = 0;
            let normDiffBody = 0;

            for (const k of aKeys) {
                if (bSet.has(k)) {
                    exactName++;
                    if (canonicalRuleJson(forks[a].data[k]) === canonicalRuleJson(forks[b].data[k])) {
                        exactIdenticalBody++;
                    } else {
                        exactDiffBody++;
                    }
                }
                const nk = normalizeRuleName(k);
                if (bNormMap.has(nk)) {
                    normMatch++;
                    const anyIdentical = bNormMap.get(nk).some(bk =>
                        canonicalRuleJson(forks[a].data[k]) === canonicalRuleJson(forks[b].data[bk])
                    );
                    if (anyIdentical) normIdenticalBody++;
                    else normDiffBody++;
                }
            }

            pairMatrix[a][b] = {
                aCount: aKeys.length,
                bCount: bKeys.length,
                exactName,
                exactIdenticalBody,
                exactDiffBody,
                normMatch,
                normIdenticalBody,
                normDiffBody,
                uniqueToAExact: aKeys.length - exactName,
                uniqueToANorm: aKeys.length - normMatch,
            };
        }
    }
    return pairMatrix;
}

// Known defunct / dead / shut-down image & media hosts to probe across all 4 sieves
const DEFUNCT_PATTERNS = [
    { service: "Gfycat (shut down Sep 2023)", re: /gfycat/i },
    { service: "TwitPic (archived/dead 2014)", re: /twitpic/i },
    { service: "TinyPic (shut down Sep 2019)", re: /tinypic/i },
    { service: "Yfrog / ImageShack legacy (dead)", re: /yfrog/i },
    { service: "Vine (shut down 2017)", re: /\bvine\.co\b|^vine$/i },
    { service: "Minus / iminus (shut down 2015)", re: /minus\.com|iminus/i },
    { service: "Photobucket (legacy/broken hotlink)", re: /photobucket/i },
    { service: "Mixtape.moe / Pomf (shut down 2019)", re: /mixtape\.moe|pomf\./i },
    { service: "Streamja (shut down 2023)", re: /streamja/i },
    { service: "Streamye / Streamwo / Streamgg (dead)", re: /streamye|streamwo|streamgg/i },
    { service: "Google+ / Picasaweb (shut down 2019)", re: /picasa|plus\.google|fb-g\+/i },
    { service: "Lockerz / Plixi / TweetPhoto (dead)", re: /lockerz|plixi|tweetphoto/i },
    { service: "ASK.fm (shut down Dec 2024)", re: /ask\.fm/i },
    { service: "AnandTech (shut down Aug 2024)", re: /anandtech/i },
    { service: "Nuum.ru (shut down Jun 2025)", re: /nuum\.ru/i },
    { service: "Cohost (shut down Oct 2024)", re: /cohost/i },
    { service: "Imgsrc / Radikal.ru (shut down Mar 2022)", re: /radikal\.ru/i },
    { service: "Clip2net / Joxi / Gyazo legacy", re: /radikal|savepic|keep4u|rghost/i },
    { service: "Vidble / EksiUp / Diberie / CloudApp", re: /vidble|getcloudapp|cl\.ly/i },
    { service: "MySpace / LiveLeak (shut down May 2021)", re: /liveleak|myspace/i },
    { service: "500px legacy / Panoramio (shut down 2016)", re: /panoramio/i },
    { service: "Wanelo / Polyvore / Keek / Mobypicture", re: /mobypicture|polyvore|keek|yfrog/i },
    { service: "Foto.mail.ru / Fotki.yandex (shut down 2018)", re: /fotki\.yandex|img-fotki/i },
    { service: "Nitter (upstream instances largely dead 2024+)", re: /\bnitter\b/i },
    { service: "Imgur album/v1 legacy endpoints", re: /api\.imgur\.com\/3|imgur\.com\/a\/|imgur\.com\/gallery/i },
];

function probeDeadRules(forks) {
    const out = {};
    for (const def of DEFUNCT_PATTERNS) {
        out[def.service] = {};
        for (const [fk, f] of Object.entries(forks)) {
            const hits = [];
            for (const [rn, r] of Object.entries(f.data)) {
                if (!r || typeof r !== "object") continue;
                const hay = `${rn} ${r.link || ""} ${r.img || ""} ${r.url || ""}`;
                if (def.re.test(hay)) hits.push(rn + (r.off ? " [OFF]" : ""));
            }
            out[def.service][fk] = hits;
        }
    }
    return out;
}

// 35 popular sites to sample & compare across all 4 forks
const POPULAR_SITES = [
    { site: "Reddit", match: /reddit|redd\.it/i },
    { site: "Imgur", match: /\bimgur\b/i },
    { site: "X / Twitter", match: /twitter|\bx\.com\b|twimg|nitter|sotwe/i },
    { site: "Instagram", match: /instagram|imginn/i },
    { site: "YouTube", match: /youtube|youtu\.be/i },
    { site: "Flickr", match: /flickr/i },
    { site: "DeviantArt", match: /deviantart/i },
    { site: "Pinterest", match: /pinterest|pinimg/i },
    { site: "Tumblr", match: /tumblr/i },
    { site: "Wikipedia / Wikimedia", match: /wiki/i },
    { site: "GitHub", match: /github/i },
    { site: "Google Images", match: /google[_ ]?images|googleimages/i },
    { site: "Bing", match: /\bbing\b/i },
    { site: "DuckDuckGo", match: /duckduckgo|\bddg\b/i },
    { site: "4chan", match: /4chan/i },
    { site: "ArtStation", match: /artstation/i },
    { site: "Pixiv", match: /pixiv/i },
    { site: "Steam", match: /steam/i },
    { site: "Amazon", match: /amazon/i },
    { site: "eBay", match: /\bebay\b/i },
    { site: "TikTok", match: /tiktok/i },
    { site: "Twitch", match: /twitch/i },
    { site: "Facebook", match: /facebook|fbcdn/i },
    { site: "Bluesky", match: /bluesky|bsky/i },
    { site: "Discord", match: /discord/i },
    { site: "Vimeo", match: /vimeo/i },
    { site: "Bilibili", match: /bilibili/i },
    { site: "VK", match: /^\[?R?_?vk\]?$|vk\.com|vkvideo|userapi/i },
    { site: "Danbooru / Gelbooru", match: /danbooru|gelbooru/i },
    { site: "RedGIFs / Gfycat", match: /redgif|gfycat/i },
    { site: "Streamable", match: /streamable/i },
    { site: "Giphy / Tenor", match: /giphy|tenor/i },
    { site: "SoundCloud / Bandcamp", match: /soundcloud|bandcamp/i },
    { site: "IMDb / TMDb", match: /\bimdb\b|\btmdb\b|themoviedb/i },
    { site: "AliExpress", match: /aliexpress/i },
    { site: "LinkedIn", match: /linkedin/i },
    { site: "Medium", match: /^medium\b/i },
    { site: "Patreon / CivitAI", match: /patreon|civitai/i },
    { site: "Weibo / Xiaohongshu", match: /weibo|xiaohongshu/i },
    { site: "E-Hentai / ExHentai", match: /e-?hentai|exhentai/i },
];

function summarizeSiteRule(r) {
    const parts = [];
    if (r.off) parts.push("OFF");
    if (r.link) parts.push(`link(${r.link.length})`);
    if (r.img) parts.push(`img(${r.img.length})`);
    if (r.url) parts.push(r.url.startsWith(":") ? `url:JS(${r.url.length})` : `url(${r.url.length})`);
    if (r.res) {
        if (r.res.startsWith(":\n")) {
            const flags = [];
            if (/\bXMLHttpRequest\b/.test(r.res)) flags.push("XHR");
            if (/\bfetch\s*\(/.test(r.res)) flags.push("fetch");
            if (/\bawait\b/.test(r.res)) flags.push("await");
            if (/imagus:\/\/extension/i.test(r.res)) flags.push("HLS/EXT");
            if (/this\.CNT\.filename/.test(r.res)) flags.push("fn");
            parts.push(`res:JS(${r.res.length}${flags.length ? "," + flags.join("+") : ""})`);
        } else {
            parts.push(`res:RE(${r.res.length})`);
        }
    }
    if (r.to) parts.push(r.to.startsWith(":\n") ? `to:JS(${r.to.length})` : `to(${r.to.length})`);
    if (r.loop) parts.push(`loop=${r.loop}`);
    return parts.join(" ");
}

function comparePopularSites(forks) {
    const results = [];
    for (const item of POPULAR_SITES) {
        const entry = { site: item.site, forks: {} };
        for (const [fk, f] of Object.entries(forks)) {
            const matched = [];
            for (const [rn, r] of Object.entries(f.data)) {
                if (!r || typeof r !== "object" || r.link === "^sieve_date$") continue;
                if (item.match.test(rn)) {
                    matched.push({
                        name: rn,
                        summary: summarizeSiteRule(r),
                        canonical: canonicalRuleJson(r),
                        noteHead: (r.note || "").split("\n").slice(0, 3).join(" | ").slice(0, 140),
                    });
                }
            }
            entry.forks[fk] = matched;
        }
        results.push(entry);
    }
    return results;
}

// CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    const args = process.argv.slice(2);
    const jsonFlag = args.includes("--json");
    const sitesFlag = args.includes("--sites");
    const deadFlag = args.includes("--dead");

    const forks = {};
    for (const [k, p] of Object.entries(DEFAULT_SOURCES)) {
        forks[k] = summarizeFork(k, p);
    }
    const extras = {};
    for (const [k, p] of Object.entries(EXTRA_PACKAGES)) {
        if (fs.existsSync(p)) extras[k] = summarizeFork(k, p);
    }

    const overlap = computeOverlap(forks);
    const dead = probeDeadRules(forks);
    const sites = comparePopularSites(forks);

    if (jsonFlag) {
        const stripData = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => {
            const { data, ...rest } = v;
            return [k, rest];
        }));
        console.log(JSON.stringify({ forks: stripData(forks), extras: stripData(extras), overlap, dead, sites }, null, 2));
        process.exit(0);
    }

    if (!sitesFlag && !deadFlag) {
        console.log("=== FORK SUMMARY ===");
        for (const f of [...Object.values(forks), ...Object.values(extras)]) {
            console.log(`\n[${f.name}] ${f.filePath}`);
            console.log(`  bytes=${f.bytes}, lines=${f.lines}, keys=${f.totalKeys}, realRules=${f.realRules}, off=${f.conventions.offCount}, meta=${JSON.stringify(f.metadata)}`);
            console.log(`  fields=${JSON.stringify(f.fieldCounts)}`);
            console.log(`  bitmasks=${JSON.stringify(f.bitmasks)}`);
            console.log(`  conventions=${JSON.stringify(f.conventions)}`);
            console.log(`  validation=${JSON.stringify(f.validationStats)} errors=${f.validationErrors} warnings=${f.validationWarnings.length}`);
        }

        console.log("\n=== PAIRWISE OVERLAP MATRIX (row -> col) ===");
        for (const [a, row] of Object.entries(overlap)) {
            for (const [b, m] of Object.entries(row)) {
                if (a === b) continue;
                console.log(`  ${a.padEnd(7)} -> ${b.padEnd(7)}: exact=${String(m.exactName).padStart(3)} (same=${String(m.exactIdenticalBody).padStart(3)}, diff=${String(m.exactDiffBody).padStart(3)}) | norm=${String(m.normMatch).padStart(3)} (same=${String(m.normIdenticalBody).padStart(3)}, diff=${String(m.normDiffBody).padStart(3)}) | uniqNorm=${m.uniqueToANorm}`);
            }
        }
    }

    if (deadFlag) {
        console.log("=== DEAD / LEGACY SERVICE PROBE ===");
        for (const [svc, perFork] of Object.entries(dead)) {
            const any = Object.values(perFork).some(a => a.length > 0);
            if (!any) continue;
            console.log(`\n* ${svc}`);
            for (const [fk, hits] of Object.entries(perFork)) {
                console.log(`    ${fk.padEnd(7)}: ${hits.length ? hits.join(", ") : "(none)"}`);
            }
        }
    }

    if (sitesFlag) {
        console.log("=== 40 POPULAR SITES COMPARISON ===");
        for (const s of sites) {
            console.log(`\n### ${s.site}`);
            for (const [fk, rules] of Object.entries(s.forks)) {
                if (!rules.length) {
                    console.log(`  ${fk.padEnd(7)}: (none)`);
                } else {
                    for (const r of rules) {
                        console.log(`  ${fk.padEnd(7)}: ${r.name} => ${r.summary}`);
                    }
                }
            }
            // Check equality between reborn and md for matched rules
            const rMap = new Map(s.forks.reborn.map(x => [normalizeRuleName(x.name), x]));
            const mdMap = new Map(s.forks.md.map(x => [normalizeRuleName(x.name), x]));
            const modMap = new Map(s.forks.mod.map(x => [normalizeRuleName(x.name), x]));
            const diffs = [];
            for (const [nk, rr] of rMap) {
                const mr = mdMap.get(nk);
                const m16 = modMap.get(nk);
                if (mr && rr.canonical === mr.canonical) diffs.push(`${rr.name}==MD`);
                else if (mr) diffs.push(`${rr.name}!=MD(${mr.name})`);
                if (m16 && rr.canonical === m16.canonical) diffs.push(`${rr.name}==Mod`);
                else if (m16) diffs.push(`${rr.name}!=Mod(${m16.name})`);
            }
            if (diffs.length) console.log(`  [delta] ${diffs.join(" ; ")}`);
        }
    }
}
