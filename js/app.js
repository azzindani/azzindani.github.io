/* ============================================
   Phase 1: Configuration, Utilities & Router
   ============================================ */

const CONFIG = {
    siteName: 'Azzindani',
    siteDescription: 'Open AI tools, datasets and models — legal retrieval, MCP servers, agents, office automation and computer vision.',
    author: 'Azzindani',
    authorInitial: 'A',
    // Absolute, because og:image and canonical are read by crawlers that do
    // not resolve relative paths reliably. defaultImage is the fallback share
    // card — see tools/make-og-card.js and the note in index.html's <head>.
    siteUrl: 'https://azzindani.github.io/',
    defaultImage: 'https://azzindani.github.io/og-card.png',
    github: { username: 'azzindani', repo: 'azzindani.github.io', branch: 'main' },
    social: {
        linkedin: 'https://www.linkedin.com/in/azzindan1',
        email: 'afzaazzindani@gmail.com',
        huggingface: 'https://huggingface.co/Azzindani',
        github: 'https://github.com/azzindani'
    },
    postsPerPage: 9,
    contentPath: 'content',
    uploadsPath: 'uploads'
};

// ── Utilities ──

const Utils = {
    formatDate(d) {
        if (!d) return '';
        return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    },
    slugify(t) {
        return t.toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/[\s_]+/g, '-').replace(/-+/g, '-');
    },
    debounce(fn, ms) {
        let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
    },
    escapeHtml(s) {
        const d = document.createElement('div'); d.textContent = s; return d.innerHTML;
    },
    readingTime(text) {
        return `${Math.max(1, Math.ceil((text || '').trim().split(/\s+/).length / 200))} min read`;
    },
    // Collection names are slugs, and plain capitalising made "id-legal-rag"
    // read "Id Legal Rag" and "mcp-tools" "Mcp Tools" on /collections.
    titleCase(s) {
        const ACRONYMS = new Set(['ai', 'api', 'cv', 'gguf', 'id', 'llm', 'mcp', 'ml', 'nlp', 'ocr', 'pdf', 'qa', 'rag']);
        return String(s || '').replace(/[-_]+/g, ' ').replace(/\b\w+/g, w =>
            ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1));
    },
    parseFrontmatter(content) {
        const text = String(content || '').replace(/\r\n/g, '\n');
        const m = text.match(/^---\n([\s\S]*?)\n---/);
        if (!m) return { meta: {}, body: text };
        const meta = {};
        m[1].split('\n').forEach(line => {
            const i = line.indexOf(':');
            if (i === -1) return;
            const key = line.slice(0, i).trim();
            let val = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
            if (val.startsWith('[') && val.endsWith(']'))
                val = val.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, ''));
            if (val === 'true') val = true;
            if (val === 'false') val = false;
            meta[key] = val;
        });
        return { meta, body: text.slice(m[0].length).trim() };
    },
    extractYouTubeId(url) {
        const m = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
        return m ? m[1] : null;
    }
};

// Repo URL helpers live in js/lib/pure.js (window.Pure). They're loaded
// by index.html before this script. Aliases for readability:
const parseRepoUrl = Pure.parseRepoUrl;
const rewriteRelativeAssetPaths = Pure.rewriteRelativeAssetPaths;

// Smooth-scrolls to an in-page heading, accounting for the fixed navbar height.
function scrollToAnchor(id) {
    if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    const offset = (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--nav-height')) || 56) + 16;
    const y = el.getBoundingClientRect().top + window.scrollY - offset;
    window.scrollTo({ top: y, behavior: 'smooth' });
}

// Friendly 404 page — full post-card aesthetic so it doesn't look like an error.
// `what` names the missing thing for a route that exists but whose slug does not
// (a post, a deck, a collection), which used to get a bare box or one line of text.
function renderNotFound(badPath, what) {
    if (what && ContentService.failed) return renderOffline();
    Head.set({ title: what ? `${what} not found` : 'Page not found', description: 'That page doesn\'t exist on this site.' });
    const safe = Utils.escapeHtml(badPath || '');
    document.getElementById('app').innerHTML = `
    <div class="page not-found">
        ${pageHead({
            kicker: '404',
            title: what ? `${what} not found` : 'This page wandered off',
            art: artBox('check'),
            sub: safe ? `<code>${what ? '' : '#'}${safe}</code> ${what ? 'isn\'t here. It may have been renamed or taken down.' : 'doesn\'t match any page on this site.'}` : 'It doesn\'t exist or has been moved.',
        })}
        <div class="not-found-actions">
            <a href="#/projects" class="btn btn-primary">Browse projects</a>
            <a href="#/blog" class="btn btn-secondary">Read the blog</a>
            <a href="#/" class="btn btn-secondary">Home</a>
        </div>
        <p class="not-found-hint">Or search from anywhere with <kbd>⌘ K</kbd> / <kbd>Ctrl K</kbd>.</p>
    </div>`;
    setupArt(document.querySelector('.not-found .art'));
}

// The list of posts never arrived, so nothing can be said to be missing from it.
function renderOffline() {
    Head.set({ title: 'Couldn\'t load' });
    document.getElementById('app').innerHTML = `
    <div class="page not-found">
        ${pageHead({ title: 'This page couldn\'t load', sub: 'Something it needs didn\'t arrive. Check the connection and try again.' })}
        <div class="not-found-actions"><button type="button" class="btn btn-primary" onclick="location.reload()">Try again</button></div>
    </div>`;
}

// The opening of every page but the landing one: where back goes, what kind of
// page this is, its name, one line. `sub` is HTML; the rest is escaped here.
// it is, its name, and `art`: a drawing to its right (artBox, mapBox).
function pageHead({ back, kicker, title, sub, art }) {
    return `<header class="page-head${art ? ' has-art' : ''}">
        ${art ? '<div class="page-head-words">' : ''}
        ${back ? `<a href="${back.href}" class="post-back">${ICON.chevronLeft} ${Utils.escapeHtml(back.label)}</a>` : ''}
        ${kicker ? `<p class="page-kicker">${Utils.escapeHtml(kicker)}</p>` : ''}
        <h1>${Utils.escapeHtml(title)}</h1>
        ${sub ? `<p class="page-sub">${sub}</p>` : ''}
        ${art ? `${art.say || ''}</div>${art.box}` : ''}
    </header>`;
}

// ── Glides ──
//
// One mark per list, that slides to the thing it marks: the row under the pointer,
// the tab that is on, the heading being read. Only its transform is animated. One
// listener serves every list on every page, so a list needs no set-up of its own:
// add it here. `rest` is where the mark waits; without one it fades out.
const GLIDES = [
    { box: '.row-list', item: '.row', bleed: 18, light: true },
    { box: '.feed-list', item: '.feed-item', bleed: 18, light: true },
    { box: '.featured-row', item: '.featured-card', bleed: 14, light: true },
    { box: '.related-grid', item: '.related-card', bleed: 14, light: true },
    { box: '.sidebar-list', item: '.sidebar-row', bleed: 10, light: true },
    { box: '.nav-tabs', item: '.nav-tab', rest: '.active' },
];
function glideTo(box, el, { bleed = 0, light = false } = {}) {
    let g = box.querySelector(':scope > .glide');
    if (!el) { if (g) g.classList.remove('is-on'); return; }
    if (!g) {
        g = document.createElement('i');
        g.className = 'glide';
        g.setAttribute('aria-hidden', 'true');
        if (light) g.append(document.createElement('b'));
        box.append(g);
    }
    // Coming from nowhere it appears in place; from another row it travels.
    const fresh = !g.classList.contains('is-on');
    if (fresh) g.style.transitionProperty = 'opacity';
    g.style.width = `${el.offsetWidth + bleed * 2}px`;
    g.style.height = `${el.offsetHeight}px`;
    g.style.transform = `translate(${el.offsetLeft - bleed}px, ${el.offsetTop}px)`;
    if (fresh) { void g.offsetWidth; g.style.transitionProperty = ''; }
    g.classList.add('is-on');
}
const glideRest = (sel, on = '.active') => document.querySelectorAll(sel).forEach(box => glideTo(box, box.querySelector(on)));
function setupGlides() {
    let box = null, el = null, kind = null, light = null;
    const leave = () => { if (box && box.isConnected) glideTo(box, kind.rest ? box.querySelector(kind.rest) : null, kind); box = el = light = null; };
    document.addEventListener('pointerover', (e) => {
        if (e.pointerType !== 'mouse' || !(e.target instanceof Element)) return;
        for (const k of GLIDES) {
            const it = e.target.closest(k.item), b = it && it.closest(k.box);
            if (!b) continue;
            if (it === el) return;
            if (b !== box) leave();
            box = b; el = it; kind = k;
            glideTo(b, it, k);
            light = k.light ? b.querySelector(':scope > .glide > b') : null;
            return;
        }
        if (box && !box.contains(e.target)) leave();
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    // The light under the pointer, in a row that is lit.
    window.addEventListener('pointermove', (e) => {
        if (!light) return;
        const r = el.getBoundingClientRect();
        light.style.transform = `translate(${e.clientX - r.left + kind.bleed}px, ${e.clientY - r.top}px)`;
    }, { passive: true });
    // Words settle at their real width once the font is in.
    const settle = () => glideRest('.nav-tabs, .feed-tabs, .toc nav');
    window.addEventListener('resize', settle, { passive: true });
    if (document.fonts) document.fonts.ready.then(settle);
}

// ── The mesh in the margins ──
//
// Off the landing page the mesh stands still. The pointer over open ground wakes
// it: cells near it fire, a click sends a wave, and it slows to a stop after. Only
// where a graphics card draws it, so a reading page never pays for it in frames.
function setupPageMesh() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ground = 'html, body, #app, .feed-layout, .page, .post-layout, .docs-layout, .pdf-viewer';
    const open = (e) => !document.body.classList.contains('on-landing') && window.NeuralBG && window.NeuralBG.painter === 'webgl'
        && e.target instanceof Element && e.target.matches(ground);
    let at = 0;
    window.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse' || e.timeStamp - at < 110 || !open(e)) return;
        at = e.timeStamp;
        window.NeuralBG.stir(e.clientX, e.clientY);
    }, { passive: true });
    window.addEventListener('click', (e) => {
        if (open(e) && !String(window.getSelection())) window.NeuralBG.stir(e.clientX, e.clientY, true);
    });
}

// ── What every page of text can do ── (posts and docs)
//
// How far down it the reader is, which heading they are under, code to copy,
// pictures to enlarge, tables to sort.
function setupReading(content, items) {
    if (!content) return;
    initLightbox('.post-content');
    content.querySelectorAll('.code-block').forEach(block => {
        const btn = document.createElement('button');
        btn.className = 'code-copy-btn';
        btn.type = 'button';
        btn.textContent = 'Copy';
        btn.setAttribute('aria-label', 'Copy code to clipboard');
        btn.addEventListener('click', () => {
            const code = block.querySelector('code');
            navigator.clipboard.writeText(code ? code.textContent : block.textContent)
                .then(() => { btn.textContent = 'Copied!'; setTimeout(() => { btn.textContent = 'Copy'; }, 2000); })
                .catch(() => showToast('Copy failed', 'error'));
        });
        block.appendChild(btn);
    });
    content.querySelectorAll('table').forEach(setupSort);

    const bar = document.getElementById('reading-progress');
    const toc = document.querySelector('.toc'), nav = toc && toc.querySelector('nav');
    const links = nav ? [...nav.querySelectorAll('.toc-link')] : [];
    const headings = items.map(i => document.getElementById(i.id)).filter(Boolean);
    let queued = false, now = null;
    const read = () => {
        queued = false;
        const r = content.getBoundingClientRect();
        // Done when its last line is on screen, not when it has left the top.
        const span = Math.max(1, r.height - window.innerHeight * 0.6);
        if (bar) bar.style.transform = `scaleX(${Math.min(1, Math.max(0, -r.top / span))})`;
        if (!links.length) return;
        let id = '';
        for (const h of headings) { if (h.getBoundingClientRect().top < 130) id = h.id; else break; }
        if (id === now) return;
        now = id;
        links.forEach(l => l.classList.toggle('active', l.dataset.id === id));
        const on = links.find(l => l.dataset.id === id);
        glideTo(nav, on);
        // A long list of headings keeps the current one in view.
        if (on && toc.scrollHeight > toc.clientHeight) toc.scrollTop = on.offsetTop - toc.clientHeight / 2;
    };
    const onScroll = () => { if (!queued) { queued = true; requestAnimationFrame(read); } };
    window.addEventListener('scroll', onScroll, { passive: true });
    Cleanup.add(() => { window.removeEventListener('scroll', onScroll); if (bar) bar.style.transform = 'scaleX(0)'; });
    read();
}

// A table's headings sort it: numbers from the largest, words from A, a third
// press puts it back. A column whose numbers are in different units is left
// alone, because sorting it would put 900 MB above 8 GB.
function setupSort(table) {
    const head = table.tHead && table.tHead.rows[0], body = table.tBodies[0];
    if (!head || !body || body.rows.length < 3 || table.querySelector('[colspan], [rowspan]')) return;
    const first = [...body.rows];
    const text = (row, i) => (row.cells[i] ? row.cells[i].textContent.trim() : '');
    [...head.cells].forEach((th, i) => {
        const kind = Pure.columnKind(first.map(r => text(r, i)));
        if (!kind || !th.textContent.trim()) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'th-sort';
        btn.append(...th.childNodes);
        th.append(btn);
        btn.addEventListener('click', () => {
            const ways = kind === 'number' ? ['descending', 'ascending'] : ['ascending', 'descending'];
            const way = [...ways, null][ways.indexOf(th.getAttribute('aria-sort')) + 1];
            [...head.cells].forEach(c => c.removeAttribute('aria-sort'));
            if (way) th.setAttribute('aria-sort', way);
            const rows = way ? Pure.sortRows(first, r => text(r, i), kind, way === 'descending') : first;
            const was = new Map(rows.map(r => [r, r.offsetTop]));
            body.append(...rows);
            if (rows.length > 60 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            const by = rows.map(r => was.get(r) - r.offsetTop);
            rows.forEach((r, k) => { if (by[k]) r.animate([{ transform: `translateY(${by[k]}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' }); });
        });
    });
}

// ── The content pages' drawings ── (js/scenes-3d.js)
//
// Two kinds. A MAP, on Projects, Blog and Collections, has one block for every
// entry the page lists: point at one for its name, click to open it. An ART box, on
// everything narrower, is one of the engine's scenes, picked by what the entries
// are about. Both turn when dragged. Neither carries anything the page does not
// also say in words, so both are hidden from screen readers and nothing waits for them.

// First match wins: what a thing is about says more than what kind of file it is.
const ART = [
    ['law', ['legal', 'legislation', 'regulation', 'regulations', 'case-law', 'law', 'legal-corpora', 'id-legal-rag']],
    ['finance', ['finance', 'stock-market', 'financial-statements', 'stock-exchange-pipeline']],
    ['medicine', ['healthcare-ai', 'medical-imaging', 'medical', 'biomedical', 'chemistry', 'cv-medical-imaging']],
    ['speech', ['audio', 'speech', 'speech-recognition', 'tts']],
    ['agent', ['agents']],
    ['agentic', ['mcp', 'mcp-tools', 'mcp-explained']],
    ['automation', ['automation', 'power-automate', 'excel', 'office', 'web-scraping']],
    ['check', ['computer-vision', 'ocr', 'facial-recognition', 'image']],
    ['structure', ['rag', 'retrieval', 'embeddings', 'knowledge-graph']],
    ['deck', ['pdf', 'doc', 'docs', 'site-guide', 'design', 'folio']],
    ['network', ['model', 'models', 'machine-learning', 'deep-learning', 'nlp', 'llm', 'fine-tuning', 'learning-journey']],
    ['collect', ['dataset', 'datasets', 'data-engineering', 'data-science', 'data-analytics']],
];
const artFor = (words) => (ART.find(([, about]) => about.some(w => words.includes(w))) || ['code'])[0];
// A list's own name first; failing that, what most of it is.
function artForList(slug, posts) {
    const named = artFor([slug]);
    if (named !== 'code') return named;
    const n = {};
    posts.forEach(p => { const a = artForPost(p); n[a] = (n[a] || 0) + 1; });
    return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || 'code';
}
const artForPost = (p) => artFor([...(p.tags || []), p.category, p.collection, postFormat(p)]);
const artBox = (scene) => ({ box: `<div class="art" data-scene="${scene}" aria-hidden="true"></div>` });

// A drawing that comes alive in view, leans after the pointer and can be dragged.
// `opts` is Scenes3D.mount's; `on` may hold ready(scene), over(x, y, tap) and
// press(x, y). Resolves to nothing: a page never waits for it.
function setupArt(host, opts = {}, on = {}) {
    if (!host || !host.clientWidth) return;       // a phone does without some of them
    let gone = false, scene = null, id = null, x = 0, moved = 0, trail = [], inside = false;
    const head = host.closest('header') || host;
    const at = (e) => { const b = host.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    const seen = new IntersectionObserver(([e]) => {
        if (scene && e.isIntersecting) scene.enter();
        host.classList.toggle('is-live', e.isIntersecting);
    }, { threshold: 0.15 });
    LibLoader.loadScenes().then(lib => {
        if (!lib || gone) return;
        scene = lib.mount(host, host.dataset.scene, opts);
        seen.observe(host);
        if (on.ready) on.ready(scene);
    });
    const down = (e) => {
        if (id !== null || e.button || !scene) return;
        id = e.pointerId; x = e.clientX; moved = 0; trail = [[e.timeStamp, x]];
        if (e.pointerType === 'mouse') e.preventDefault();
    };
    const move = (e) => {
        if (!scene) return;
        if (id === null) {
            if (e.pointerType !== 'mouse' || !(e.target instanceof Node)) return;
            const near = head.contains(e.target), b = host.getBoundingClientRect();
            scene.leanBy(near ? (b.left + b.width / 2 - e.clientX) / window.innerWidth * 1.4 : 0);
            // Told once on the way out: the rows below light blocks of their own.
            const was = inside;
            inside = host.contains(e.target);
            if (on.over && (inside || was)) on.over(...(inside ? at(e) : [-1, -1]));
            return;
        }
        if (e.pointerId !== id) return;
        const dx = e.clientX - x;
        x = e.clientX;
        trail.push([e.timeStamp, x]);
        while (trail.length > 2 && e.timeStamp - trail[0][0] > 100) trail.shift();
        const was = moved;
        moved += Math.abs(dx);
        if (moved < 6) return;
        if (was < 6) { scene.hold(true); host.classList.add('is-held'); if (on.over) on.over(-1, -1); }
        scene.turn(-dx / host.clientWidth * 3);
    };
    const end = (e) => {
        if (e.pointerId !== id) return;
        id = null;
        host.classList.remove('is-held');
        if (moved >= 6) {
            const [a, z] = [trail[0], trail[trail.length - 1]];
            scene.hold(false, z[0] > a[0] && e.timeStamp - z[0] < 60 ? -(z[1] - a[1]) / host.clientWidth * 3 / (z[0] - a[0]) * 16.667 : 0);
        } else if (e.type === 'pointerup') {
            if (e.pointerType === 'mouse') { if (on.press) on.press(...at(e)); } else if (on.over) on.over(...at(e));
        }
    };
    host.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    Cleanup.add(() => {
        gone = true;
        seen.disconnect();
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        if (scene) scene.drop();
    });
}

// Where each entry stands: time along one side, newest first, and `laneOf` along
// the other, the fullest at the back. Years, or quarters when there are few years.
function mapOf(posts, laneOf) {
    const years = posts.map(p => +p.date.slice(0, 4)), byYear = Math.max(...years) - Math.min(...years) > 1;
    const when = (p) => { const y = +p.date.slice(0, 4); return byYear ? y : y * 4 + Math.floor((p.date.slice(5, 7) - 1) / 3); };
    const last = Math.max(...posts.map(when)), cols = last - Math.min(...posts.map(when)) + 1;
    const n = {};
    posts.forEach(p => { n[laneOf(p)] = (n[laneOf(p)] || 0) + 1; });
    let lanes = Object.keys(n).sort((a, b) => n[b] - n[a]);
    lanes = lanes.filter(l => l !== 'Other');
    if (lanes.length > 4 || n.Other) lanes = [...lanes.slice(0, 3), 'Other'];
    // Oldest first, so that the newest lies on top of its pile.
    const order = posts.slice().sort((a, b) => a.date.localeCompare(b.date));
    return {
        cols, lanes: lanes.length, posts: order,
        items: order.map(p => ({ col: last - when(p), lane: Math.max(0, lanes.includes(laneOf(p)) ? lanes.indexOf(laneOf(p)) : lanes.length - 1), shape: postFormat(p) })),
        words: [...Array.from({ length: cols }, (_, i) => byYear ? `${last - i}` : `Q${(last - i) % 4 + 1} ${Math.floor((last - i) / 4)}`), ...lanes],
    };
}
const MAP_REST = `Each block is one entry. ${window.matchMedia('(hover: hover)').matches ? 'Point at one, or drag to turn.' : 'Tap one to see it.'}`;
const mapBox = (map) => ({
    say: `<p class="map-say">${MAP_REST}</p>`,
    box: `<div class="art art-map" data-scene="map" aria-hidden="true">${(map.words || []).map(w => `<span class="map-name">${Utils.escapeHtml(w)}</span>`).join('')}</div>`,
});
// `keys` names each block, and blocks may share one; `about(key)` is { href, title,
// side }; `keyOf(row)` is the key of a row of `list`, whose blocks light with it.
// Returns show(keys): only these are what was asked for, or null for all.
function setupMap(map, { keys, about, list, row, keyOf }) {
    const host = document.querySelector('.art-map'), say = document.querySelector('.map-say');
    let scene = null, lit = null, only = null;
    const with_ = (k) => keys.flatMap((q, i) => q === k ? [i] : []);
    const draw = () => { if (scene) scene.light(lit === null ? [] : with_(lit), only && keys.flatMap((k, i) => only.has(k) ? [i] : [])); };
    const pick = (k, tell = true) => {
        if (k === lit) return;
        lit = k;
        draw();
        if (!tell) return;
        const a = k === null ? null : about(k);
        host.classList.toggle('is-on', !!a);
        // It stays when the pointer moves off, so that its link can be reached.
        if (a) say.innerHTML = `<a href="${a.href}">${Utils.escapeHtml(a.title)}</a> <span>${a.side}</span>`;
    };
    const under = (x, y) => { const i = x < 0 || !scene ? -1 : scene.block(x, y); return i < 0 ? null : keys[i]; };
    const names = [...host.querySelectorAll('.map-name')];
    setupArt(host, { map: { ...map, names, side: names.length ? [34, map.right || 46, 0] : null } }, {
        ready: (s) => { scene = s; draw(); },
        over: (x, y) => pick(under(x, y)),
        press: (x, y) => { const k = under(x, y); if (k !== null) window.location.hash = about(k).href; },
    });
    if (list) {
        list.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse') { const r = e.target.closest(row); pick(r ? keyOf(r) : null, false); } });
        list.addEventListener('pointerleave', () => pick(null, false));
    }
    return (some) => { only = some && new Set(some); draw(); };
}

// Inline SVG glyphs replacing unicode arrows so the typography stays
// consistent with the rest of the site's stroked-icon style.
const ICON = {
    external: '<svg class="icon" width="0.95em" height="0.95em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>',
    chevronLeft:  '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
    chevronRight: '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
    arrowDown:    '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>',
    arrowUp:      '<svg class="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
};

// Pre-process a fetched GitHub/HF/GitLab README so it renders cleanly in the
// SPA. GitHub READMEs commonly contain things that break or look ugly here:
//
//  • `---` immediately after a paragraph turns that paragraph into a setext
//    H2 heading in CommonMark. We insert a blank line so it becomes a real HR.
//  • `<a id="readme-top"></a>` anchors and `(back to top)` widgets are pointless
//    in our SPA (they target page IDs that don't exist on this domain).
//  • `<details><summary>Table of Contents</summary>…</details>` duplicates the
//    auto-TOC the site renders in the right column.
//  • `[!NOTE]` / `[!TIP]` GitHub admonition blocks stay as the existing
//    callout pipeline already handles them.
function cleanReadmeMarkdown(md) {
    if (!md) return md;
    let out = String(md).replace(/\r\n/g, '\n');

    // Ensure a blank line precedes any standalone `---` (HR marker) so the
    // line above isn't reinterpreted as a setext heading.
    out = out.replace(/^([^\n].*)\n(---+)\s*$/gm, '$1\n\n$2');

    // Strip readme-top anchors and "back to top" widgets.
    out = out.replace(/<a\s+id=["']readme-top["']><\/a>\s*/gi, '');
    out = out.replace(/<p\s+align=["']right["']>\s*\(\s*<a\s+href=["']#readme-top["']>\s*back to top\s*<\/a>\s*\)\s*<\/p>\s*/gi, '');

    // Strip the legacy <details><summary>Table of Contents</summary>…</details>
    // block — the site renders its own TOC from the headings.
    out = out.replace(/<details>\s*<summary>\s*(?:<strong>)?\s*table of contents\s*(?:<\/strong>)?\s*<\/summary>[\s\S]*?<\/details>\s*/gi, '');

    return out;
}

// ── Lazy library loader ──

const LibLoader = {
    _hljs: null,
    _pdfjs: null,
    _marked: null,

    // marked was a plain <script> in the <head>'s tail, loaded on EVERY route.
    // The landing page never parses markdown, so a first-time visitor paid a
    // third-party round trip for a library that stage 0 has no use for — and
    // paid it before the page could finish loading. It joins the other four
    // here: fetched the first time something actually renders markdown.
    loadMarked() {
        if (this._marked) return this._marked;
        this._marked = new Promise((resolve, reject) => {
            if (window.marked) { resolve(window.marked); return; }
            const s = document.createElement('script');
            // PINNED. Unversioned, jsDelivr follows marked's latest release, and
            // marked 16 dropped the root marked.min.js this path names — the
            // renderer overrides below are written against 15's token API.
            s.src = 'https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js';
            s.onload = () => resolve(window.marked);
            s.onerror = reject;
            document.head.appendChild(s);
        });
        return this._marked;
    },

    // The highlight.js THEME, which shipped as an eager <link> alongside it.
    // The stylesheet is useless without the library, so it loads with it.
    loadHighlightCss() {
        if (document.getElementById('hljs-dark')) return;
        const l = document.createElement('link');
        l.id = 'hljs-dark';
        l.rel = 'stylesheet';
        l.href = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark.min.css';
        document.head.appendChild(l);
    },

    // The neural background is 137KB of decorative canvas, and it used to be a
    // plain <script> in index.html — downloaded, parsed and initialised before
    // DOMContentLoaded on EVERY route. Measured on /blog at 4x CPU over slow
    // 4G: FCP 884ms and DCL 1213ms with it, against 696ms and 809ms without,
    // for a mesh that does not even animate there.
    //
    // It is fetched eagerly on the landing route (the mesh IS that page) and
    // after the load event everywhere else, so a reader opening a post link
    // gets their article first and the texture a moment later.
    _mesh: null,
    loadNeuralBG() {
        if (this._mesh) return this._mesh;
        this._mesh = new Promise((resolve) => {
            if (window.NeuralBG) { resolve(window.NeuralBG); return; }
            const s = document.createElement('script');
            s.src = 'js/neural-bg.js';
            // Resolves either way: the mesh is decoration, and a page that
            // cannot fetch it should still work rather than hang on a promise.
            s.onload = () => resolve(window.NeuralBG || null);
            s.onerror = () => resolve(null);
            document.body.appendChild(s);
        });
        return this._mesh;
    },

    // The landing page's 3D drawings. Resolves either way, for the same reason.
    loadScenes() {
        if (this._scenes) return this._scenes;
        this._scenes = new Promise((resolve) => {
            const add = () => {
                const s = document.createElement('script');
                s.src = 'js/scenes-3d.js';
                s.onload = () => resolve(window.Scenes3D || null);
                s.onerror = () => resolve(null);
                document.body.appendChild(s);
            };
            // Nothing on the first screen needs it.
            if (document.readyState === 'complete') add();
            else window.addEventListener('load', () => setTimeout(add, 0), { once: true });
        });
        return this._scenes;
    },

    loadHighlightJs() {
        this.loadHighlightCss();
        if (this._hljs) return this._hljs;
        this._hljs = new Promise((resolve, reject) => {
            if (window.hljs) { resolve(window.hljs); return; }
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js';
            s.onload = () => resolve(window.hljs);
            s.onerror = () => resolve(null);   // code without colours is still code
            document.head.appendChild(s);
        });
        return this._hljs;
    },

    loadPdfJs() {
        if (this._pdfjs) return this._pdfjs;
        this._pdfjs = new Promise((resolve, reject) => {
            if (window.pdfjsLib) { resolve(window.pdfjsLib); return; }
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
            s.onload = () => {
                window.pdfjsLib.GlobalWorkerOptions.workerSrc =
                    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
                resolve(window.pdfjsLib);
            };
            s.onerror = reject;
            document.head.appendChild(s);
        });
        return this._pdfjs;
    },

    _mermaid: null,
    loadMermaid() {
        if (this._mermaid) return this._mermaid;
        this._mermaid = new Promise((resolve, reject) => {
            if (window.mermaid) { resolve(window.mermaid); return; }
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js';
            s.onload = () => {
                const dark = (document.documentElement.getAttribute('data-theme') ||
                    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
                window.mermaid.initialize({ startOnLoad: false, securityLevel: 'loose',
                    theme: dark ? 'dark' : 'default' });
                resolve(window.mermaid);
            };
            s.onerror = reject;
            document.head.appendChild(s);
        });
        return this._mermaid;
    },

    _purify: null,
    loadPurify() {
        if (this._purify) return this._purify;
        this._purify = new Promise((resolve, reject) => {
            if (window.DOMPurify) { resolve(window.DOMPurify); return; }
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.min.js';
            s.onload = () => resolve(window.DOMPurify);
            s.onerror = reject;
            document.head.appendChild(s);
        });
        return this._purify;
    },

    _katex: null,
    loadKatex() {
        if (this._katex) return this._katex;
        this._katex = new Promise((resolve, reject) => {
            if (window.katex) { resolve(window.katex); return; }
            // CSS first
            if (!document.querySelector('link[data-katex]')) {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css';
                link.setAttribute('data-katex', '1');
                document.head.appendChild(link);
            }
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js';
            s.onload = () => resolve(window.katex);
            s.onerror = reject;
            document.head.appendChild(s);
        });
        return this._katex;
    }
};

// ── Toast notifications ──

function showToast(message, type = 'info') {
    const c = document.getElementById('toast-container');
    const t = document.createElement('div');
    t.className = `toast toast-${type}`;
    t.textContent = message;
    c.appendChild(t);
    setTimeout(() => { t.classList.add('toast-exit'); setTimeout(() => t.remove(), 300); }, 3000);
}

// ── Cleanup registry (for observers, listeners) ──

const Cleanup = {
    _fns: [],
    add(fn) { this._fns.push(fn); },
    run() { this._fns.forEach(fn => fn()); this._fns = []; }
};

// ── Head: per-route document title, description, OG/Twitter, JSON-LD ──
//
// Updates the tags that already exist in index.html and (optionally) injects
// a JSON-LD <script type="application/ld+json"> for posts so search engines
// understand them as articles.

const SITE_ORIGIN = (typeof window !== 'undefined' && window.location && window.location.origin)
    ? window.location.origin
    : '';

const Head = {
    _setMeta(selector, attr, value) {
        const el = document.querySelector(selector);
        if (el) el.setAttribute(attr, value);
    },
    set({ title, description, image, url, type = 'website', publishedDate }) {
        const fullTitle = title ? `${title} — ${CONFIG.siteName}` : CONFIG.siteName;
        document.title = fullTitle;
        const desc = description || CONFIG.siteDescription;
        const canonical = url || (SITE_ORIGIN + window.location.pathname + window.location.hash);

        this._setMeta('meta[name="description"]', 'content', desc);
        this._setMeta('meta[property="og:title"]', 'content', fullTitle);
        this._setMeta('meta[property="og:description"]', 'content', desc);
        this._setMeta('meta[property="og:type"]', 'content', type);
        this._setMeta('meta[name="twitter:title"]', 'content', fullTitle);
        this._setMeta('meta[name="twitter:description"]', 'content', desc);
        this._setMeta('link[rel="canonical"]', 'href', canonical);

        // og:url & og:image are added/removed dynamically.
        const setOrCreate = (selector, attr, value) => {
            let el = document.querySelector(selector);
            if (!value) { if (el) el.remove(); return; }
            if (!el) {
                el = document.createElement('meta');
                if (selector.includes('property')) {
                    el.setAttribute('property', selector.match(/property="([^"]+)"/)[1]);
                } else {
                    el.setAttribute('name', selector.match(/name="([^"]+)"/)[1]);
                }
                document.head.appendChild(el);
            }
            el.setAttribute(attr, value);
        };
        setOrCreate('meta[property="og:url"]', 'content', canonical);
        // Falls back to the default card rather than removing the tag. A post
        // without a cover — 81 of 91 of them — otherwise shared as a large
        // empty box, because twitter:card is summary_large_image. Absolute,
        // since crawlers do not resolve a relative og:image reliably.
        const img = image ? new URL(image, CONFIG.siteUrl).href : CONFIG.defaultImage;
        setOrCreate('meta[property="og:image"]', 'content', img);
        setOrCreate('meta[name="twitter:image"]', 'content', img);

        // Article-specific OG fields
        setOrCreate('meta[property="article:published_time"]', 'content', publishedDate || '');
    },
    setJsonLd(json) {
        let s = document.querySelector('script[data-jsonld]');
        if (!json) { if (s) s.remove(); return; }
        if (!s) {
            s = document.createElement('script');
            s.type = 'application/ld+json';
            s.setAttribute('data-jsonld', '1');
            document.head.appendChild(s);
        }
        s.textContent = JSON.stringify(json);
    },
    reset() {
        this.set({ title: '', description: '' });
        this.setJsonLd(null);
    }
};

// ── Router ──

const Router = {
    routes: {},
    currentRoute: null,
    query: new URLSearchParams(),

    add(pattern, handler) { this.routes[pattern] = handler; },

    resolve() {
        // Hash format: #/path?key=value#anchor   ← only the route part is used
        // for route matching; the in-page #anchor is restored after render so
        // TOC links of the form #/post/foo#section still work correctly.
        let fullHash = window.location.hash.slice(1) || '/';
        const aIdx = fullHash.indexOf('#');
        const anchor = aIdx >= 0 ? fullHash.slice(aIdx + 1) : '';
        if (aIdx >= 0) fullHash = fullHash.slice(0, aIdx);
        const qIdx = fullHash.indexOf('?');
        const hash = qIdx >= 0 ? fullHash.slice(0, qIdx) : fullHash;
        const queryStr = qIdx >= 0 ? fullHash.slice(qIdx + 1) : '';

        // Same route, only the in-page anchor changed → don't re-render the
        // whole page. Just scroll to the new heading.
        const sameRoute = (this._lastHash === hash) && (this._lastQuery === queryStr);
        this._lastHash = hash;
        this._lastQuery = queryStr;
        this.query = new URLSearchParams(queryStr);
        if (sameRoute) {
            scrollToAnchor(anchor);
            return;
        }

        Cleanup.run(); // destroy observers, PDF docs, listeners from previous page
        window.scrollTo(0, 0);

        // Hide reading progress bar unless on post page
        const prog = document.getElementById('reading-progress');
        if (prog) prog.style.transform = 'scaleX(0)';

        // Highlight current navbar tab
        document.querySelectorAll('.nav-tab').forEach(b => b.classList.remove('active'));
        const tabKey = hash === '/' ? 'home'
            : hash.startsWith('/projects') ? 'projects'
            : hash.startsWith('/blog') ? 'blog'
            : hash.startsWith('/docs') ? 'docs'
            : hash.startsWith('/admin') ? 'admin'
            : '';
        if (tabKey) document.querySelectorAll(`.nav-tab[data-tab="${tabKey}"]`).forEach(t => t.classList.add('active'));

        glideRest('.nav-tabs');

        const finishRender = () => { if (anchor) requestAnimationFrame(() => scrollToAnchor(anchor)); };
        if (this.routes[hash]) {
            this.currentRoute = hash;
            const r = this.routes[hash]();
            Promise.resolve(r).finally(finishRender);
            return;
        }
        for (const pattern of Object.keys(this.routes)) {
            const paramNames = [];
            const re = pattern.replace(/:([^/]+)/g, (_, n) => { paramNames.push(n); return '([^/]+)'; });
            const match = hash.match(new RegExp(`^${re}$`));
            if (match) {
                const params = {};
                paramNames.forEach((n, i) => params[n] = decodeURIComponent(match[i + 1]));
                this.currentRoute = pattern;
                const r = this.routes[pattern](params);
                Promise.resolve(r).finally(finishRender);
                return;
            }
        }
        this.currentRoute = '/404';
        renderNotFound(hash);
    },

    init() {
        window.addEventListener('hashchange', () => this.resolve());
        this.resolve();
    }
};

/* ============================================
   Phase 2: Content Service + Repo README
   ============================================ */

const ContentService = {
    _cache: null,
    _postCache: new Map(),
    _readmeCache: new Map(),

    async getPosts(includeDrafts = false) {
        if (this._cache) {
            return includeDrafts ? this._cache : this._cache.filter(p => !p.draft);
        }
        try {
            const r = await fetch(`${CONFIG.contentPath}/posts.json`);
            if (!r.ok) throw new Error('Cannot load manifest');
            const data = await r.json();
            data.posts.sort((a, b) => new Date(b.date) - new Date(a.date));
            this._cache = data.posts;
            this.failed = false;
            return includeDrafts ? this._cache : this._cache.filter(p => !p.draft);
        } catch (e) { console.error('getPosts:', e); this.failed = true; return []; }
    },

    async getPost(slug) {
        if (this._postCache.has(slug)) return this._postCache.get(slug);
        const posts = await this.getPosts(true);
        const entry = posts.find(p => p.slug === slug);
        if (!entry) return null;

        // Repo type: fetch README from GitHub/HuggingFace
        if (entry.type === 'repo' && entry.repo) {
            const body = await this.getRepoReadme(entry.repo);
            const result = { ...entry, body: body || `The README didn't load. It is on [${repoHost(entry.repo)}](${entry.repo}).` };
            if (body) this._postCache.set(slug, result);
            return result;
        }

        // Regular post: fetch markdown file
        try {
            const r = await fetch(`${CONFIG.contentPath}/posts/${entry.file}`);
            if (!r.ok) throw new Error('Not found');
            const raw = await r.text();
            const { meta, body } = Utils.parseFrontmatter(raw);
            // Manifest fields should win over markdown frontmatter so the manifest
            // is single-source-of-truth (matches docs in CLAUDE.md).
            const result = { ...meta, ...entry, body };
            this._postCache.set(slug, result);
            return result;
        } catch (e) { console.error('getPost:', e); return null; }
    },

    async getRepoReadme(repoUrl) {
        if (this._readmeCache.has(repoUrl)) return this._readmeCache.get(repoUrl);
        try {
            const info = parseRepoUrl(repoUrl);
            if (!info) throw new Error('Unsupported repo URL');

            let body = '', branch = info.branch;
            if (info.host === 'github') {
                // Anonymous github.com API is 60 req/h per IP — too tight for
                // a portfolio with many repo posts. Try raw.githubusercontent.com
                // first (no rate limit, always works for public repos), only fall
                // back to the API if raw misses (uncommon README casing, etc.) and
                // a stored PAT is available to lift the limit.
                const tryRaw = async (b) => {
                    for (const fname of ['README.md', 'readme.md', 'README.MD', 'Readme.md']) {
                        const r = await fetch(`https://raw.githubusercontent.com/${info.owner}/${info.name}/${b}/${fname}`);
                        if (r.ok) return { text: await r.text(), branch: b };
                    }
                    return null;
                };
                const raw = await tryRaw('main') || await tryRaw('master');
                if (raw) {
                    body = raw.text;
                    branch = raw.branch;
                } else {
                    const token = (() => { try { return localStorage.getItem('gh_token') || ''; } catch { return ''; } })();
                    const headers = { 'Accept': 'application/vnd.github.v3+json' };
                    if (token) headers.Authorization = `Bearer ${token}`;
                    const r = await fetch(`https://api.github.com/repos/${info.owner}/${info.name}/readme`, { headers });
                    if (!r.ok) throw new Error(`GitHub ${r.status}`);
                    const data = await r.json();
                    // atob gives bytes, not text: read as text, every accent and emoji broke.
                    body = new TextDecoder().decode(Uint8Array.from(atob(data.content.replace(/\n/g, '')), c => c.charCodeAt(0)));
                    branch = data.url?.match(/ref=([^&]+)/)?.[1] || 'main';
                }
            } else if (info.host === 'huggingface') {
                // Try main, then master. Owner may be empty for canonical datasets.
                let pathPart;
                if (info.subtype) {
                    pathPart = info.owner
                        ? `${info.subtype}/${info.owner}/${info.name}`
                        : `${info.subtype}/${info.name}`;
                } else {
                    pathPart = `${info.owner}/${info.name}`;
                }
                const base = `https://huggingface.co/${pathPart}`;
                let r = await fetch(`${base}/raw/main/README.md`);
                if (!r.ok) r = await fetch(`${base}/raw/master/README.md`);
                if (!r.ok) throw new Error(`HuggingFace ${r.status}`);
                body = await r.text();
                branch = 'main';
            } else if (info.host === 'gitlab') {
                let r = await fetch(
                    `https://gitlab.com/${info.owner}/${info.name}/-/raw/main/README.md`
                );
                if (!r.ok) r = await fetch(
                    `https://gitlab.com/${info.owner}/${info.name}/-/raw/master/README.md`
                );
                if (!r.ok) throw new Error(`GitLab ${r.status}`);
                body = await r.text();
            }

            const { body: cleanBody } = Utils.parseFrontmatter(body);
            const cleaned = cleanReadmeMarkdown(cleanBody);
            const rewritten = rewriteRelativeAssetPaths(cleaned, info, branch);
            this._readmeCache.set(repoUrl, rewritten);
            return rewritten;
        } catch (e) {
            console.error('getRepoReadme:', e);
            // Not cached: one dropped request used to blank this page for the visit.
            return null;
        }
    },

    getCategories(posts) {
        const cats = new Set();
        posts.forEach(p => { if (p.category) cats.add(p.category); });
        return Array.from(cats).sort();
    },

    filterPosts(posts, { search = '', category = 'all', type = 'all' } = {}) {
        return posts.filter(p => {
            const t = search.toLowerCase();
            const ms = !t || p.title.toLowerCase().includes(t) ||
                (p.description || '').toLowerCase().includes(t) ||
                (p.tags || []).some(tag => tag.toLowerCase().includes(t));
            const mc = category === 'all' || p.category === category;
            const mt = type === 'all' || p.type === type;
            return ms && mc && mt;
        });
    },

    invalidateCache() { this._cache = null; this._postCache.clear(); }
};

// ── Media embed helpers ──

function renderMediaEmbed(media) {
    if (!media || !media.url) return '';
    switch (media.type) {
        case 'youtube': {
            const id = Utils.extractYouTubeId(media.url);
            if (!id) return '';
            return `<div class="media-embed media-youtube">
                <iframe src="https://www.youtube-nocookie.com/embed/${id}" frameborder="0"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowfullscreen loading="lazy"></iframe></div>`;
        }
        case 'audio':
            return `<div class="media-embed media-audio">
                <audio controls preload="metadata" src="${Utils.escapeHtml(media.url)}"></audio></div>`;
        case 'gif':
            return `<div class="media-embed media-gif">
                <img src="${Utils.escapeHtml(media.url)}" alt="Media" loading="lazy"></div>`;
        default: return '';
    }
}

function getYouTubeRenderer() {
    return {
        paragraph(src) {
            // marked v5+ passes {tokens, raw, text}; v4 passes the rendered string.
            // Use the *raw* (unparsed) text to detect a bare YouTube URL line; if
            // not YouTube, fall back to inline-rendering the tokens so links,
            // images, badges, etc. all render correctly.
            let raw, rendered;
            if (typeof src === 'object' && src !== null) {
                raw = (src.raw || src.text || '').trim();
                rendered = src.tokens && this.parser
                    ? this.parser.parseInline(src.tokens)
                    : (src.text || '');
            } else {
                raw = String(src || '').replace(/<[^>]+>/g, '').trim();
                rendered = src;
            }
            const id = Utils.extractYouTubeId(raw);
            if (id && /^https?:\/\//.test(raw) && !raw.includes('\n')) {
                return `<div class="media-embed media-youtube">
                    <iframe src="https://www.youtube-nocookie.com/embed/${id}" frameborder="0"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowfullscreen loading="lazy"></iframe></div>`;
            }
            return `<p>${rendered}</p>`;
        }
    };
}

// ── LaTeX / KaTeX support ──
//
// We extract math expressions BEFORE marked.parse so its tokenizer can't
// mangle them (e.g. underscores becoming italic). Each expression is
// replaced with a placeholder span; after marked, we swap placeholders
// for KaTeX-rendered HTML.

const MathExtractor = {
    _store: new Map(),

    reset() { this._store.clear(); },

    // Replace each math span with a placeholder span that survives marked.parse.
    // Skips fenced code blocks and inline code so we don't touch syntax inside.
    extract(md) {
        if (!md) return md;
        this._store.clear();

        const codeBlocks = [];
        let safe = md.replace(/```[\s\S]*?```/g, (m) => {
            codeBlocks.push(m); return `CB${codeBlocks.length - 1}`;
        });
        const inlineCode = [];
        safe = safe.replace(/`[^`\n]+`/g, (m) => {
            inlineCode.push(m); return `IC${inlineCode.length - 1}`;
        });

        const place = (display, expr) => {
            const id = `kx-${this._store.size}`;
            this._store.set(id, { display, expr });
            return `<span class="math-placeholder" data-id="${id}"></span>`;
        };

        safe = safe.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => place(true, expr.trim()));
        safe = safe.replace(
            /(^|[^\\$])\$([^\s$][^$\n]*?[^\s$]|[^\s$])\$(?!\d)/g,
            (_, pre, expr) => `${pre}${place(false, expr)}`
        );

        safe = safe.replace(/IC(\d+)/g, (_, i) => inlineCode[+i]);
        safe = safe.replace(/CB(\d+)/g, (_, i) => codeBlocks[+i]);
        return safe;
    },

    // After marked.parse, swap placeholder spans for KaTeX HTML.
    async render(html) {
        if (this._store.size === 0) return html;
        let katex;
        try { katex = await LibLoader.loadKatex(); }
        catch { return html.replace(/<span class="math-placeholder"[^>]*><\/span>/g, ''); }

        return html.replace(
            /<span class="math-placeholder" data-id="(kx-\d+)"><\/span>/g,
            (_, id) => {
                const item = this._store.get(id);
                if (!item) return '';
                try {
                    return katex.renderToString(item.expr, {
                        displayMode: item.display,
                        throwOnError: false,
                        output: 'html',
                    });
                } catch (e) {
                    return `<span class="katex-error" title="${Utils.escapeHtml(e.message || '')}">${Utils.escapeHtml(item.expr)}</span>`;
                }
            }
        );
    }
};

// Parse markdown (with math support) and place rendered HTML into a target.
async function renderMarkdownInto(targetEl, markdown) {
    await LibLoader.loadMarked();
    const withPlaceholders = MathExtractor.extract(markdown || '');
    const rawHtml = marked.parse(withPlaceholders);
    targetEl.innerHTML = await MathExtractor.render(rawHtml);
}

// ── Mermaid rendering helper ──

async function renderMermaidBlocks(containerSelector) {
    const sel = (containerSelector || '') + ' .mermaid-block:not([data-rendered="1"])';
    const containers = document.querySelectorAll(sel.trim() ? sel : '.mermaid-block:not([data-rendered="1"])');
    if (containers.length === 0) return;
    try {
        const mermaid = await LibLoader.loadMermaid();
        for (let i = 0; i < containers.length; i++) {
            const el = containers[i];
            const code = el.getAttribute('data-mermaid');
            if (!code) continue;
            const id = `mermaid-${Date.now()}-${i}`;
            try {
                const { svg } = await mermaid.render(id, code);
                el.innerHTML = svg;
                el.classList.add('mermaid-rendered');
                el.setAttribute('data-rendered', '1');
            } catch (e) {
                el.innerHTML = `<pre class="mermaid-error">Mermaid syntax error:\n${Utils.escapeHtml(e.message || String(e))}</pre>`;
            }
        }
    } catch (e) {
        containers.forEach(el => {
            el.innerHTML = `<pre class="mermaid-error">Failed to load Mermaid library</pre>`;
        });
    }
}

// ── Shared marked configuration ──

// From marked 13 on, a renderer override receives a TOKEN, and its `.text` is
// the RAW markdown of that span — so a heading built from `.text` printed
// "`run_eda`" with its backticks, table cells showed `**bold**` literally, and
// a blockquote dumped its fenced code as one unbroken line that pushed a phone
// layout 64px past the screen. The rendered form is the token's own `tokens`,
// run back through the parser the override was called from.
function inlineHtml(renderer, token) {
    if (token && token.tokens && renderer && renderer.parser) return renderer.parser.parseInline(token.tokens);
    return (token && token.text) || '';
}

// Rendered heading HTML to the plain words the TOC and the anchor id use.
function htmlToText(html) {
    const el = document.createElement('div');
    el.innerHTML = html;
    return (el.textContent || '').trim();
}

// Async because marked is now lazy-loaded (see LibLoader.loadMarked). Every
// caller already sits inside an async render function, and the promise is
// memoised, so the await costs nothing after the first markdown page.
async function configureMarked(options = {}) {
    await LibLoader.loadMarked();
    const renderer = new marked.Renderer();
    const ytRenderer = getYouTubeRenderer();
    renderer.paragraph = ytRenderer.paragraph;

    // Mermaid code blocks → placeholder div; other code → highlighted
    const defaultCode = new marked.Renderer().code;
    renderer.code = function(src, language) {
        // marked v5+ may pass an object {text, lang} as first arg
        let code = src, lang = language;
        if (typeof src === 'object' && src !== null) { code = src.text; lang = src.lang; }
        if (lang === 'mermaid') {
            const encoded = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            return `<div class="mermaid-block" data-mermaid="${encoded}"><div class="mermaid-loading">Loading diagram...</div></div>`;
        }
        // Wrap every code block in .code-block so we can show a language label
        // and a copy button via CSS / a single delegated event listener.
        const labelText = lang ? Utils.escapeHtml(lang) : 'code';
        const wrap = (inner) => `<div class="code-block" data-lang="${labelText}">
            <span class="code-lang-label">${labelText}</span>
            ${inner}
        </div>`;
        if (options.hljs && lang && options.hljs.getLanguage(lang)) {
            const highlighted = options.hljs.highlight(code, { language: lang }).value;
            return wrap(`<pre><code class="hljs language-${lang}">${highlighted}</code></pre>`);
        }
        if (options.hljs) {
            const highlighted = options.hljs.highlightAuto(code).value;
            return wrap(`<pre><code class="hljs">${highlighted}</code></pre>`);
        }
        return wrap(`<pre><code>${Utils.escapeHtml(code)}</code></pre>`);
    };

    // Heading anchors + TOC collection
    if (options.tocItems) {
        renderer.heading = function(src, level) {
            // marked v5+ passes {text, depth, raw} object
            let text = src, lvl = level;
            if (typeof src === 'object' && src !== null) { text = inlineHtml(this, src); lvl = src.depth || level; }
            const plain = htmlToText(text);
            const id = Utils.slugify(plain);
            if (lvl === 2 || lvl === 3) {
                options.tocItems.push({ id, text: plain, level: lvl });
            }
            const anchor = options.slug ? `#/post/${options.slug}#${id}` : `#${id}`;
            return `<h${lvl} id="${id}"><a class="heading-anchor" href="${anchor}">#</a>${text}</h${lvl}>`;
        };
    }

    // Table support — ensure GFM tables render with proper classes
    renderer.table = function(header, body) {
        // marked v5+ passes {header, rows} object
        if (typeof header === 'object' && header !== null && 'header' in header) {
            const cell = (c, tag) => {
                const align = c.align ? ` style="text-align:${c.align}"` : '';
                return `<${tag}${align}>${inlineHtml(this, c)}</${tag}>`;
            };
            const h = header.header.map(c => cell(c, 'th')).join('');
            const rows = header.rows.map(row => `<tr>${row.map(c => cell(c, 'td')).join('')}</tr>`).join('');
            return `<div class="table-wrapper"><table><thead><tr>${h}</tr></thead><tbody>${rows}</tbody></table></div>`;
        }
        return `<div class="table-wrapper"><table><thead>${header}</thead><tbody>${body}</tbody></table></div>`;
    };

    // Callout / admonition blocks — GitHub-style > [!NOTE] syntax
    renderer.blockquote = function(src) {
        let body = src;
        if (typeof src === 'object' && src !== null) {
            body = src.tokens && this.parser ? this.parser.parse(src.tokens) : (src.body || src.text || '');
        }
        const typeMap = {
            note:      { icon: 'ℹ',  label: 'Note'      },
            tip:       { icon: '✦',  label: 'Tip'       },
            important: { icon: '★',  label: 'Important' },
            warning:   { icon: '⚠',  label: 'Warning'   },
            caution:   { icon: '⚡', label: 'Caution'   },
        };
        const m = body.match(/^<p>\[!(note|tip|important|warning|caution)\](<br\s*\/?>|<\/p>)/i);
        if (m) {
            const type = m[1].toLowerCase();
            const { icon, label } = typeMap[type];
            const content = body
                .replace(/^<p>\[![\w]+\]<br\s*\/?>/i, '<p>')
                .replace(/^<p>\[![\w]+\]<\/p>/i, '')
                .trim();
            return `<div class="callout callout-${type}">` +
                   `<div class="callout-header"><span class="callout-icon">${icon}</span><span class="callout-title">${label}</span></div>` +
                   `<div class="callout-body">${content}</div>` +
                   `</div>`;
        }
        return `<blockquote>${body}</blockquote>`;
    };

    // breaks: false, as GitHub renders a README: a single newline is a space.
    // With true, every hard-wrapped line (the docs, most READMEs) broke mid-sentence.
    marked.setOptions({ breaks: false, gfm: true, renderer });
    return renderer;
}

/* ============================================
   Phase 3: Feed Page + Feed Item Renderer
   ============================================ */

// Where a repo entry lives, spelled as the host spells itself.
function repoHost(url) {
    const u = String(url || '');
    return u.includes('huggingface') ? 'Hugging Face' : u.includes('gitlab') ? 'GitLab' : 'GitHub';
}

// What an entry IS, in one word. Every project used to wear the same "REPO"
// badge, which on a list of datasets, models and code said nothing.
const FORMATS = {
    code:    { one: 'Code',     many: 'Code',     noun: ['repository', 'repositories'] },
    dataset: { one: 'Dataset',  many: 'Datasets', noun: ['dataset', 'datasets'] },
    model:   { one: 'Model',    many: 'Models',   noun: ['model', 'models'] },
    article: { one: 'Article',  many: 'Articles', noun: ['article', 'articles'] },
    pdf:     { one: 'Slides',   many: 'Slides',   noun: ['deck', 'decks'] },
    doc:     { one: 'Doc',      many: 'Docs',     noun: ['doc', 'docs'] },
};
function postFormat(p) {
    return p.type === 'repo' ? artifactKind(p) : FORMATS[p.type] ? p.type : 'article';
}
// "21 datasets" when they are all one thing, "7 entries" when they are not.
function countOf(posts) {
    const kinds = new Set(posts.map(postFormat));
    const [one, many] = kinds.size === 1 ? FORMATS[[...kinds][0]].noun : ['entry', 'entries'];
    return `${posts.length} ${posts.length === 1 ? one : many}`;
}
function kindLabel(p) {
    const k = postFormat(p);
    return `<span class="feed-kind feed-kind-${k}">${k === 'pdf' && isImageMedia(p.pdf) ? 'Image' : FORMATS[k].one}</span>`;
}
function tagLinks(tags) {
    return tags.map(t =>
        `<a class="tag" href="#/tag/${encodeURIComponent(t)}">${Utils.escapeHtml(t.replace(/-/g, ' '))}</a>`).join('');
}

// A ruled row, not a card: what it is and when on the left, what it does on the
// right. No author (one person wrote everything), no reading time (it was
// computed from the one-line description), and no "Read more": the title is the
// link, and the host is the way out to the thing itself.
function renderFeedItem(post) {
    let mediaZone = '';
    if (post.type === 'pdf' && post.pdf) {
        mediaZone = `<div class="inline-pdf" data-pdf="${Utils.escapeHtml(post.pdf)}" data-slug="${post.slug}">
            <div class="inline-pdf-loading"><div class="spinner"></div></div></div>`;
    } else if (post.media && post.media.url) {
        mediaZone = renderMediaEmbed(post.media);
    } else if (post.image) {
        mediaZone = `<div class="feed-image"><img src="${Utils.escapeHtml(post.image)}" alt="${Utils.escapeHtml(post.title)}" loading="lazy" onerror="this.parentElement.remove()"></div>`;
    }
    const tags = tagLinks((post.tags || []).slice(0, 4));

    return `
    <article class="feed-item" id="feed-${post.slug}">
        <div class="feed-item-meta">
            ${kindLabel(post)}
            <time datetime="${Utils.escapeHtml(post.date || '')}">${Utils.formatDate(post.date)}</time>
            ${post.type === 'repo' && post.repo
                ? `<a href="${Utils.escapeHtml(post.repo)}" class="feed-repo-link" target="_blank" rel="noopener noreferrer">${repoHost(post.repo)} ${ICON.external}</a>` : ''}
        </div>
        <div class="feed-item-main">
            <a href="${postHref(post)}" class="feed-item-body">
                <h3 class="feed-item-title">${Utils.escapeHtml(post.title)}</h3>
                <p class="feed-item-excerpt">${Utils.escapeHtml(post.description || '')}</p>
            </a>
            ${mediaZone}
            ${tags ? `<div class="feed-item-tags">${tags}</div>` : ''}
        </div>
    </article>`;
}

// kindFilter: 'project' | 'blog' | null (null = all kinds, used by /collection etc.)
async function renderFeedPage(opts = {}) {
    const kindFilter = opts.kindFilter || null;
    // Both /projects and /blog are explicitly separate routes and both get a
    // title. This used to leave /projects unlabelled, on the reasoning that the
    // home page WAS the projects feed — true until the landing page took `/`,
    // after which the Projects tab simply had no page title and its browser tab
    // and history entry read "Azzindani" like every other route.
    // The bare site name is now only for an unfiltered feed, which no route
    // reaches: /collection and friends render their own pages.
    Head.set({
        title: kindFilter === 'blog' ? 'Blog' : kindFilter === 'project' ? 'Projects' : '',
        description: kindFilter === 'blog' ? 'Write-ups on automation, data and the work behind them.'
            : kindFilter === 'project' ? 'Datasets, models and tools, each one published where it can be checked.'
            : CONFIG.siteDescription,
    });

    const app = document.getElementById('app');
    const allPosts = await ContentService.getPosts();
    if (ContentService.failed) return renderOffline();
    // Apply kind filter at the top so featured / counts / categories all reflect the page.
    // Docs are excluded from every feed, not just the unfiltered one. postKind
    // has no case for them — a doc carries no `kind` and is not a repo, so it
    // falls through to 'blog' — and they were showing up on /blog as untyped,
    // unbadged rows that link nowhere useful.
    const kindMatch = (p) => {
        if (p.type === 'doc') return false;              // docs live under /docs
        if (!kindFilter) return true;
        if (kindFilter === 'project') return postKind(p) === 'project';
        if (kindFilter === 'blog')    return postKind(p) === 'blog';
        return true;
    };
    const scopedPosts = allPosts.filter(kindMatch);
    const categories = ContentService.getCategories(scopedPosts);

    const globalSearch = document.getElementById('global-search');
    const searchVal = globalSearch ? globalSearch.value : '';

    // Featured strip at the top — only shows when not searching/filtering.
    const featured = scopedPosts.filter(p => p.featured).slice(0, 3);
    const featuredHtml = featured.length ? `
        <section class="featured-row" id="featured-row" aria-label="Featured">
            ${featured.map(p => `<a class="featured-card" href="${postHref(p)}">
                <span class="featured-label">Featured</span>
                <h3>${Utils.escapeHtml(p.title)}</h3>
                <p>${Utils.escapeHtml(p.description || '')}</p>
            </a>`).join('')}
        </section>` : '';

    // Only the formats this feed holds, each with its count. The bar was the
    // same four buttons everywhere, so Blog offered a "Repos" that never matched.
    const formatCounts = {};
    scopedPosts.forEach(p => { const f = postFormat(p); formatCounts[f] = (formatCounts[f] || 0) + 1; });
    const formats = Object.keys(FORMATS).filter(f => formatCounts[f]);
    const tab = (key, label, n) =>
        `<button type="button" class="feed-tab" data-type="${key}">${label} <span class="feed-tab-count">${n}</span></button>`;

    const heading = kindFilter === 'project' ? 'Projects'
        : kindFilter === 'blog' ? 'Blog'
        : 'Latest';

    const map = scopedPosts.length ? mapOf(scopedPosts, kindFilter === 'blog'
        ? p => p.collection ? Utils.titleCase(p.collection) : 'Other' : p => FORMATS[postFormat(p)].many) : null;
    if (map && kindFilter === 'blog') map.right = 88;

    app.innerHTML = `
    <div class="feed-layout">
        <div class="feed-page">
            ${pageHead({
                title: heading,
                sub: kindFilter === 'project' ? 'Datasets, models and tools, each one published where it can be checked.'
                    : kindFilter === 'blog' ? 'Write-ups on automation, data and the work behind them.'
                    : 'Recent posts and projects.',
                art: map && mapBox(map),
            })}
            ${featuredHtml}
            <div class="feed-filter-bar" id="feed-filter-bar">
                ${formats.length > 1 ? `<div class="feed-tabs" id="feed-tabs" role="group" aria-label="Filter by kind">
                    ${tab('all', 'All', scopedPosts.length)}
                    ${formats.map(f => tab(f, FORMATS[f].many, formatCounts[f])).join('')}
                </div>` : `<span class="feed-total">${countOf(scopedPosts)}</span>`}
                <select class="filter-select filter-select-sm" id="feed-category" aria-label="Filter by topic">
                    <option value="all">All topics</option>
                    ${categories.map(c => `<option value="${c}">${Utils.titleCase(c)}</option>`).join('')}
                </select>
            </div>
            <div class="feed-list" id="feed-list"></div>
            <nav class="pagination" id="pagination" aria-label="Pagination"></nav>
        </div>
        <aside class="feed-sidebar" id="feed-sidebar"></aside>
    </div>`;

    function toggleFeatured() {
        const row = document.getElementById('featured-row');
        if (!row) return;
        const search = document.getElementById('global-search')?.value?.trim() || '';
        const isFiltering = search || currentType !== 'all' || currentCat !== 'all' || currentPage > 1;
        row.style.display = isFiltering ? 'none' : '';
    }

    const bySlug = new Map(scopedPosts.map(p => [p.slug, p]));
    const showOnMap = map ? setupMap(map, {
        keys: map.posts.map(p => p.slug),
        about: (k) => { const p = bySlug.get(k); return { href: postHref(p), title: p.title, side: `${kindLabel(p)} ${Utils.formatDate(p.date)}` }; },
        list: document.getElementById('feed-list'), row: '.feed-item', keyOf: (r) => r.id.slice(5),
    }) : () => {};

    let filtered = [...scopedPosts];
    const wanted = Router.query.get('type');
    let currentType = formats.includes(wanted) ? wanted : 'all';
    // A row is a few lines now; a blog row still carries a whole deck.
    const perPage = kindFilter === 'project' ? 15 : CONFIG.postsPerPage;
    let currentCat = 'all';
    let currentPage = Math.max(1, parseInt(Router.query.get('p') || '1', 10) || 1);

    // The search box is debounced, so its last keystroke can land after the reader
    // has left. Unchecked, it wrote this feed's filter into the next page's URL.
    let left = false;
    Cleanup.add(() => { left = true; });

    function applyFilters({ resetPage = true } = {}) {
        if (left) return;
        const search = document.getElementById('global-search')?.value || '';
        filtered = ContentService.filterPosts(scopedPosts, { search, category: currentCat })
            .filter(p => currentType === 'all' || postFormat(p) === currentType);
        if (resetPage) currentPage = 1;
        document.querySelectorAll('.feed-tab').forEach(t => {
            const on = t.dataset.type === currentType;
            t.classList.toggle('active', on);
            t.setAttribute('aria-pressed', on);
        });
        glideRest('.feed-tabs');
        if (resetPage) syncUrl();
        showOnMap(filtered.length < scopedPosts.length ? filtered.map(p => p.slug) : null);
        renderPage();
        toggleFeatured();
    }

    function renderPage() {
        const list = document.getElementById('feed-list');
        if (!list) return;
        const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
        if (currentPage > totalPages) currentPage = totalPages;
        const startIdx = (currentPage - 1) * perPage;
        const slice = filtered.slice(startIdx, startIdx + perPage);

        if (slice.length === 0) {
            list.innerHTML = `<div class="empty-state"><h3>Nothing matches</h3><p>Try another kind, topic or search term.</p></div>`;
        } else {
            list.innerHTML = slice.map(renderFeedItem).join('');
            initInlinePdfs();
        }
        renderPagination(totalPages);
    }

    function renderPagination(totalPages) {
        const el = document.getElementById('pagination');
        if (!el) return;
        if (totalPages <= 1) { el.innerHTML = ''; return; }

        const cur = currentPage;
        // Build a small range around current page with ellipses.
        const pages = [];
        const add = (n) => pages.push(n);
        const range = (a, b) => { for (let i = a; i <= b; i++) add(i); };
        if (totalPages <= 7) range(1, totalPages);
        else if (cur <= 4)             { range(1, 5); add('…'); add(totalPages); }
        else if (cur >= totalPages - 3) { add(1); add('…'); range(totalPages - 4, totalPages); }
        else                            { add(1); add('…'); range(cur - 1, cur + 1); add('…'); add(totalPages); }

        const link = (n, label = n, extraClass = '') => {
            const active = n === cur ? 'active' : '';
            return `<button type="button" class="pagination-btn ${extraClass} ${active}" data-page="${n}" ${active ? 'aria-current="page"' : ''}>${label}</button>`;
        };

        el.innerHTML = `
            <button type="button" class="pagination-btn pagination-arrow" data-page="${Math.max(1, cur - 1)}" ${cur === 1 ? 'disabled' : ''} aria-label="Previous page">${ICON.chevronLeft}</button>
            ${pages.map(p => p === '…' ? '<span class="pagination-ellipsis">…</span>' : link(p)).join('')}
            <button type="button" class="pagination-btn pagination-arrow" data-page="${Math.min(totalPages, cur + 1)}" ${cur === totalPages ? 'disabled' : ''} aria-label="Next page">${ICON.chevronRight}</button>
            <span class="pagination-meta">Page ${cur} of ${totalPages}</span>
        `;
        el.querySelectorAll('button[data-page]').forEach(btn => {
            btn.addEventListener('click', () => goToPage(+btn.dataset.page));
        });
    }

    // The kind and the page live in the URL, so a filtered list can be shared.
    // replaceState fires no hashchange (this page renders in place), so the router
    // is told as well: it compares against the last query it saw, and without this
    // the Projects tab did nothing from page 2 of Projects.
    function syncUrl() {
        const q = new URLSearchParams();
        if (currentType !== 'all') q.set('type', currentType);
        if (currentPage > 1) q.set('p', currentPage);
        const base = window.location.hash.split('?')[0] || '#/';
        Router._lastQuery = q.toString();
        history.replaceState(null, '', q.toString() ? `${base}?${q}` : base);
    }

    function goToPage(n) {
        currentPage = n;
        syncUrl();
        renderPage();
        toggleFeatured();
        // Scroll to feed top so the new page is in view
        document.getElementById('feed-filter-bar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Tab click handlers
    document.querySelectorAll('.feed-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            currentType = tab.dataset.type;
            applyFilters();
        });
    });

    document.getElementById('feed-category').addEventListener('change', (e) => {
        currentCat = e.target.value;
        applyFilters();
    });

    if (globalSearch) {
        const handler = Utils.debounce(() => applyFilters(), 300);
        globalSearch.addEventListener('input', handler);
        Cleanup.add(() => globalSearch.removeEventListener('input', handler));
    }

    // Initial render uses query-param page if present
    applyFilters({ resetPage: false });

    if (searchVal) applyFilters();

    renderSidebar(scopedPosts);
}

// What kind is a post? Defaults to 'blog' if not explicitly set, with one
// heuristic: type=='repo' is treated as a project unless overridden.
// Where a post's back link goes. "#/" was the feed until the landing page took
// it, after which every "Back to feed" dropped the reader at the top of the
// landing page instead of the list they came from.
function feedOf(p) {
    return postKind(p) === 'project' ? { href: '#/projects', label: 'Projects' } : { href: '#/blog', label: 'Blog' };
}

function postKind(p) {
    if (p.kind === 'project' || p.kind === 'blog') return p.kind;
    if (p.type === 'repo') return 'project';
    return 'blog';
}

// Convenience routes that delegate to renderFeedPage with a kind filter.
function renderProjectsPage() { return renderFeedPage({ kindFilter: 'project' }); }
function renderBlogPage()     { return renderFeedPage({ kindFilter: 'blog' }); }

// ── Landing page ──
//
// The site's front door. Scroll position drives the shared neural background
// through a sequence of phases (see NeuralBG.setPhase in js/neural-bg.js):
//
//   stage 0  hero      full mesh, drifting          — title only
//   stage 1  anatomy   BRAIN graph + ai ghost       — panel right
//   stage 2  plasticity        recombined, drifting — full width
//   stage 3  accumulation      NETWORK band + ghost — panel BELOW the band
//   stage 4  transfer          recombined, drifting — full width
//   stage 5  multimodality     HEAD graph + ghost   — panel right
//   stage 6  orchestration     recombined, drifting — full width
//   stage 7  action    ARM graph + bio ghost        — panel LEFT (the only one)
//   stage 8  contribution      recombined, drifting — full width, stats
//
// On a figure stage the copy sits to one side and the departing kind RECEDES
// rather than leaving — see the ghost field in CLAUDE.md. Stage 3 is the
// exception to the split: the network is a full-bleed band with the copy under
// it. The mesh tears apart at each transition rather than morphing one figure
// into the next.
//
// Adding or removing a stage means LANDING_STAGES, PHASE_STOPS and
// RUPTURE_POINTS in neural-bg.js, and the e2e test that counts .lp-stage —
// all four together.
const LANDING_STAGES = 9;

// Stage 0 lives in index.html, so it paints with the stylesheet instead of
// waiting for this file. Lifted here before the router first runs; the element
// itself is reused on a first visit, and the markup on a return.
const LANDING_HERO = (document.querySelector('.lp-hero') || {}).outerHTML || '';

// The page's drawings are 3D scenes, plates one over another with solid things on
// them, drawn by js/scenes-3d.js once the page is up. All of it is decoration
// beside words that say the same thing: until it arrives, or if it never does,
// each is an empty box of the right size.
// Stage 2 is the SAME connection three times, so what differs is the argument.
// Stage 6 puts the plan on the upper plate and the work on the lower one, and
// colours each by who decides it: purple a person, blue the machine.
const sceneBox = (name) => `<div class="lp-dia" data-scene="${name}" aria-hidden="true"></div>`;

// Stage 4: three layers that stay and one that is rebuilt, in the order the
// scene stacks them. The top one is any of the four domains.
const LANDING_LAYERS = [
    { name: 'Collect', say: 'Find every record and keep it whole.' },
    { name: 'Structure', say: 'Join what belongs together.' },
    { name: 'Check', say: 'Mark what does not hold.' },
];
const LANDING_DOMAINS = [
    { key: 'law', name: 'Law' }, { key: 'finance', name: 'Finance' },
    { key: 'medicine', name: 'Medicine' }, { key: 'speech', name: 'Speech' },
];
const LANDING_STACK = `<div class="lp-stack reveal" id="lp-stack" role="group" aria-label="Four layers. Collect, structure and check are kept from one domain to the next; only the top one, the domain, is rebuilt.">
    ${[...LANDING_LAYERS, LANDING_DOMAINS[0]].map((l, i) =>
        `<button type="button" class="lp-layer-name"><span>${l.name}</span><small>${i < 3 ? 'kept' : 'rebuilt'}</small></button>`).join('')}
</div>`;

// The drawings: each assembles as it comes into view, and turns a little to
// follow the pointer while it is over its stage.
function setupLandingScenes() {
    const hosts = [...document.querySelectorAll('.lp-dia[data-scene]')];
    const stackHost = document.getElementById('lp-stack');
    let gone = false, seen = null;
    const scenes = new Map(), off = [];
    LibLoader.loadScenes().then(lib => {
        if (!lib || gone) return;
        hosts.forEach(el => scenes.set(el, lib.mount(el, el.dataset.scene)));
        const stack = lib.mount(stackHost, 'stack', { labels: [...stackHost.querySelectorAll('.lp-layer-name')] });
        scenes.set(stackHost, stack);
        lib.warm();
        seen = new IntersectionObserver(list => list.forEach(e => {
            if (e.isIntersecting) { scenes.get(e.target).enter(); seen.unobserve(e.target); }
        }), { threshold: 0.2 });
        scenes.forEach((s, el) => seen.observe(el));
        new Set([...scenes.keys()].map(el => el.closest('.lp-stage'))).forEach(stage => {
            const own = [...scenes].filter(([el]) => stage.contains(el));
            const lean = (e) => {
                if (e.pointerType !== 'mouse') return;
                own.forEach(([el, s]) => {
                    const b = el.getBoundingClientRect();
                    s.leanBy((b.left + b.width / 2 - e.clientX) / window.innerWidth * 1.6);
                });
            };
            const rest = () => own.forEach(([, s]) => s.leanBy(0));
            stage.addEventListener('pointermove', lean, { passive: true });
            stage.addEventListener('pointerleave', rest);
        });
        off.push(setupLandingStack(stackHost, stack));
    });
    Cleanup.add(() => {
        gone = true;
        if (seen) seen.disconnect();
        off.forEach(f => f());
        scenes.forEach(s => s.drop());
    });
}

const POINT = window.matchMedia('(hover: hover)').matches ? 'Point at' : 'Tap';
const REST_SAY = `${POINT} a layer to lift it out.`;

// The stack can be taken hold of. Drag it round; point at a layer, tap it or tab
// to it, and it slides out and says what it does. The top layer changes every
// few seconds, and to the domain of a topic being pointed at.
function setupLandingStack(host, scene) {
    const ticker = document.getElementById('lp-ticker'), say = document.getElementById('lp-layer-say');
    const names = [...host.querySelectorAll('.lp-layer-name')], stage = host.closest('.lp-stage');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const button = document.getElementById('lp-explode');
    let open = false;
    let top = 0, out = -1, held = false, id = null, moved = 0, x = 0, trail = [];

    const pick = (n, again) => {
        if (n === out && !again) return;
        out = n;
        scene.lift(n);
        names.forEach((el, k) => el.classList.toggle('is-out', k === n));
        const l = n < 3 ? LANDING_LAYERS[n] : { name: LANDING_DOMAINS[top].name, say: 'Learn what the records of this field mean.' };
        say.textContent = l ? `${l.name}: ${l.say}` : open ? `Drag to turn it. ${POINT} a layer to see what it does.` : REST_SAY;
        say.classList.toggle('is-on', !!l);
    };
    const show = (n) => {
        if (n === top || n < 0) return;
        top = n;
        scene.put(n);
        host.dataset.domain = LANDING_DOMAINS[n].key;
        names[3].firstElementChild.textContent = LANDING_DOMAINS[n].name;
    };
    host.dataset.domain = LANDING_DOMAINS[0].key;
    // The exploded view: the plates part, and what stands on each comes away from
    // it. It takes the room of the topics below, so those step aside until it is
    // put back: by the button, by Escape, or by leaving the stage.
    const explode = (on) => {
        if (on === open) return;
        open = on;
        scene.explode(on);
        stage.classList.toggle('is-open', on);
        ticker.inert = on;
        button.setAttribute('aria-pressed', on);
        button.lastElementChild.textContent = on ? 'Put it together' : 'Take it apart';
        pick(-1, true);
    };
    const flip = () => explode(!open);
    const escape = (e) => { if (e.key === 'Escape' && open) explode(false); };
    const left = new IntersectionObserver(([e]) => { if (!e.isIntersecting) explode(false); }, { threshold: 0.15 });
    left.observe(stage);
    button.addEventListener('click', flip);
    window.addEventListener('keydown', escape);
    const at = (e) => {
        const el = e.target.closest('.lp-layer-name');
        if (el) return names.indexOf(el);
        const b = host.getBoundingClientRect();
        return scene.under(e.clientX - b.left, e.clientY - b.top);
    };

    // Dragging. A finger turns it sideways only; up and down is still the page.
    const down = (e) => {
        if (id !== null || e.button || e.target.closest('a, button') || at(e) < 0) return;
        id = e.pointerId; x = e.clientX; moved = 0; trail = [[e.timeStamp, x]];
        if (e.pointerType === 'mouse') e.preventDefault();
        scene.hold(true);
        stage.classList.add('is-held');
    };
    const move = (e) => {
        if (id === null) {
            if (e.pointerType !== 'mouse' || !(e.target instanceof Element) || !stage.contains(e.target)) return;
            const n = e.target.closest('.lp-ticker, .lp-explode') ? -1 : at(e);
            stage.classList.toggle('is-over', n >= 0);
            pick(n);
            return;
        }
        if (e.pointerId !== id) return;
        const dx = e.clientX - x;
        x = e.clientX;
        moved += Math.abs(dx);
        trail.push([e.timeStamp, x]);
        while (trail.length > 2 && e.timeStamp - trail[0][0] > 100) trail.shift();
        if (moved < 6) return;
        if (e.pointerType === 'mouse') pick(-1);
        scene.turn(-dx / host.clientWidth * 3);
    };
    const end = (e) => {
        if (e.pointerId !== id) return;
        id = null;
        stage.classList.remove('is-held');
        const [a, z] = [trail[0], trail[trail.length - 1]];
        const live = moved >= 6 && a !== z && e.timeStamp - z[0] < 60 && z[0] > a[0];
        scene.hold(false, live ? -(z[1] - a[1]) / host.clientWidth * 3 / (z[0] - a[0]) * 16.667 : 0);
        // A tap picks a layer; the same one again, or anywhere else, puts it back.
        if (e.type === 'pointerup' && moved < 6 && e.pointerType !== 'mouse') { const n = at(e); pick(n === out ? -1 : n); }
    };
    const away = (e) => { if (e.pointerType === 'mouse') pick(-1); };
    const tap = (e) => {
        if (e.pointerType === 'mouse' || !e.detail || e.target.closest('a')) return;
        const el = e.target.closest('.lp-layer-name');
        if (el) { const n = names.indexOf(el); pick(n === out ? -1 : n); }
        else if (!host.contains(e.target) && at(e) < 0) pick(-1);
    };
    const press = (e) => { if (!e.detail) { const n = names.indexOf(e.target.closest('.lp-layer-name')); if (n >= 0) pick(n === out ? -1 : n); } };
    stage.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    stage.addEventListener('pointerleave', away);
    stage.addEventListener('click', tap);
    host.addEventListener('click', press);
    host.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) pick(names.indexOf(e.target)); });
    host.addEventListener('focusout', () => pick(-1));

    const point = (e) => {
        const a = e.target.closest('[data-domain]');
        held = !!a;
        if (a) show(LANDING_DOMAINS.findIndex(d => d.key === a.dataset.domain));
    };
    const leave = () => { held = false; };
    ticker.addEventListener('pointerover', point);
    ticker.addEventListener('focusin', point);
    ticker.addEventListener('pointerleave', leave);
    ticker.addEventListener('focusout', leave);
    const timer = calm ? 0 : setInterval(() => {
        if (held || open || id !== null || out >= 0 || document.hidden || !stage.classList.contains('is-live')) return;
        show((top + 1) % LANDING_DOMAINS.length);
    }, 4200);
    return () => {
        clearInterval(timer);
        left.disconnect();
        window.removeEventListener('keydown', escape);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
    };
}

// Stage 6: the stage's own question, put to the reader. The slider lights the
// one of the four that fits, and picking one of the four moves the slider.
const LANDING_VARIES = [
    'The same steps every time.',
    'A new question each time, one answer.',
    'The same goal, a different route.',
    'A case nobody planned for.',
];
function setupLandingSlider() {
    const range = document.getElementById('lp-vary'), says = document.getElementById('lp-vary-says');
    const row = document.querySelector('.lp-beats-4');
    if (!range || !says || !row) return;
    const beats = [...row.children], stage = row.closest('.lp-stage');
    const names = beats.map(b => b.querySelector('.lp-beat-term').textContent);
    let on = -1, timer = 0;
    const light = () => {
        range.style.setProperty('--at', range.value / 3);
        const n = Math.round(range.value);
        if (n === on) return;
        on = n;
        beats.forEach((b, k) => b.classList.toggle('is-on', k === n));
        says.textContent = LANDING_VARIES[n];
        range.setAttribute('aria-valuetext', `${LANDING_VARIES[n]} ${names[n]}`);
    };
    const set = (v) => { range.value = Math.max(0, Math.min(3, v)); light(); };
    // Until the reader has touched it, all four read alike.
    const taken = () => { clearInterval(timer); row.classList.add('is-picking'); };
    range.addEventListener('input', () => { taken(); light(); });
    // It drags freely, but a key goes to the next of the four.
    range.addEventListener('keydown', (e) => {
        const n = Math.round(range.value);
        const to = { ArrowRight: n + 1, ArrowUp: n + 1, PageUp: n + 1, ArrowLeft: n - 1, ArrowDown: n - 1, PageDown: n - 1, Home: 0, End: 3 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        taken(); set(to);
    });
    beats.forEach((b, k) => b.addEventListener('click', () => { taken(); set(k); }));
    set(0);
    // A phone shows one of the four at a time, so there it moves on by itself
    // until it is taken hold of.
    if (window.matchMedia('(max-width: 560px)').matches && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        timer = setInterval(() => {
            if (!document.hidden && stage.classList.contains('is-live')) set((on + 1) % 4);
        }, 3600);
        Cleanup.add(() => clearInterval(timer));
    }
}

function renderLandingPage() {
    Head.set({ title: '', description: CONFIG.siteDescription });
    // Set by index.html when the visit began on another page, to hide the static
    // hero until that page drew. Left on, it hides the whole landing page.
    document.body.classList.remove('boot-route');

    const app = document.getElementById('app');
    // The static hero is already on screen on a first visit. Replacing it
    // would repaint the largest thing on the page for nothing.
    if (!app.querySelector('#landing .lp-hero')) {
        app.innerHTML = `<div class="landing" id="landing">${LANDING_HERO}</div>`;
    }
    document.getElementById('landing').insertAdjacentHTML('beforeend', `
        <section class="lp-stage lp-split lp-split-right" data-stage="1">
            <div class="lp-panel">
                <p class="lp-kicker reveal">01 — Anatomy</p>
                <h2 class="reveal">Specialised parts, one system</h2>
                <p class="lp-lead reveal">No part of the brain does everything. Regions divide the work, then
                    cooperate — and systems that hold up are built the same way.</p>
                <div class="lp-cards">
                    <a class="lp-card reveal" href="#/category/datasets" data-fire="0.5,0.7,0.19,0.14">
                        <h3>Memory <span class="lp-card-count" data-count="category:datasets"></span></h3>
                        <p>The hippocampus files every fact with its connections.
                            Knowledge that persists.</p>
                    </a>
                    <a class="lp-card reveal" href="#/category/automation" data-fire="0.22,0.82,0.17,0.16">
                        <h3>Reflex <span class="lp-card-count" data-count="category:automation"></span></h3>
                        <p>The cerebellum runs what has already been practised.
                            Skill that needs no attention.</p>
                    </a>
                    <a class="lp-card reveal" href="#/category/models" data-fire="0.84,0.42,0.17,0.3">
                        <h3>Judgment <span class="lp-card-count" data-count="category:models"></span></h3>
                        <p>The frontal lobe weighs one option against another.
                            Preference that had to be taught.</p>
                    </a>
                </div>
            </div>
        </section>

        <section class="lp-stage lp-full" data-stage="2">
            <div class="lp-panel lp-panel-wide">
                <header class="lp-head">
                    <div>
                        <p class="lp-kicker reveal">02 — Plasticity</p>
                        <h2 class="reveal">Learning is physical</h2>
                    </div>
                    <p class="lp-lead reveal">A connection used often grows stronger; one left alone fades.
                        Nothing is filed away for later — the practice becomes the structure itself.</p>
                </header>
                <!-- No name, no date, no quotation. The aphorism everyone reaches
                     for here ("neurons that fire together wire together") is Carla
                     Shatz's summary, not Hebb's words, and Hebbian learning is not
                     how modern networks train — backpropagation is. The mechanism
                     below is true of a brain and of a network without claiming the
                     two share a rule. -->
                <div class="lp-beats">
                    <div class="lp-beat reveal">
                        ${sceneBox('repetition')}
                        <span class="lp-beat-term">Repetition</span>
                        <span class="lp-beat-note">what gets done again</span>
                    </div>
                    <div class="lp-beat reveal">
                        ${sceneBox('strength')}
                        <span class="lp-beat-term">Strength</span>
                        <span class="lp-beat-note">what the doing leaves behind</span>
                    </div>
                    <div class="lp-beat reveal">
                        ${sceneBox('decay')}
                        <span class="lp-beat-term">Decay</span>
                        <span class="lp-beat-note">what is allowed to go</span>
                    </div>
                </div>
            </div>
        </section>

        <!-- Stage 3 is the one stage that is not a split. The network spans
             the full viewport width as a band (NET_FIT_W in js/neural-bg.js)
             and the copy sits underneath it, so nothing covers the input
             layers and the left-to-right flow reads end to end. -->
        <section class="lp-stage lp-band" data-stage="3">
            <div class="lp-panel lp-panel-band">
                <header class="lp-head">
                    <div>
                        <p class="lp-kicker reveal">03 — Accumulation</p>
                        <h2 class="reveal">Nothing was ever replaced</h2>
                    </div>
                    <p class="lp-lead reveal">Every layer added capacity without retiring the one beneath
                        it. People still type, and spreadsheets still run under the system that was meant
                        to replace them.</p>
                </header>
                <!-- The chart carries no numbers on purpose. Any figure here
                     would be invented, and the claim the stage makes is about
                     shape, not size: five bands stacking, none of them ending.
                     The era labels below double as the axis, so the grid and
                     the chart share one set of columns. -->
                <div class="lp-chart reveal" id="lp-chart"></div>
                <div class="lp-eras" id="lp-eras"></div>
            </div>
        </section>

        <section class="lp-stage lp-full lp-topics" data-stage="4">
            <div class="lp-panel lp-panel-wide">
                <header class="lp-head">
                    <div>
                        <p class="lp-kicker reveal">04 — Transfer</p>
                        <h2 class="reveal">The domain is the variable</h2>
                        <p class="lp-lead reveal">Every domain keeps part of the last one and rebuilds the rest.
                            Knowing which is which is the whole skill.</p>
                        <p class="lp-layer-say reveal" id="lp-layer-say" aria-live="polite">${REST_SAY}</p>
                        <button type="button" class="btn btn-secondary btn-sm lp-explode" id="lp-explode" aria-pressed="false">
                            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5.5 8 2.5l6 3-6 3zM2 10.5l6 3 6-3"/></svg><span>Take it apart</span></button>
                    </div>
                    ${LANDING_STACK}
                </header>
            </div>
            <div class="lp-ticker" id="lp-ticker"></div>
        </section>

        <section class="lp-stage lp-split lp-split-right" data-stage="5">
            <div class="lp-panel">
                <p class="lp-kicker reveal">05 — Multimodality</p>
                <h2 class="reveal">One form is never the whole record</h2>
                <p class="lp-lead reveal">A document is a scan, a block of text, a set of relations and a
                    question. Each form drops what another keeps, and an answer that survives all four is
                    worth trusting.</p>
                <div class="lp-cards">
                    <a class="lp-card reveal" href="#/tag/computer-vision" data-fire="0.72,0.46,0.24,0.1">
                        <h3>Seeing <span class="lp-card-count" data-count="tag:computer-vision"></span></h3>
                        <p>A scan holds what its text never did — layout, tables, stamps, handwriting.
                            Reading is what comes after.</p>
                    </a>
                    <a class="lp-card reveal" href="#/tag/legal" data-fire="0.8,0.8,0.24,0.12">
                        <h3>Reading <span class="lp-card-count" data-count="tag:legal"></span></h3>
                        <p>The same page becomes sentences, then relations, then questions.
                            Four forms of one fact.</p>
                    </a>
                    <a class="lp-card reveal" href="#/tag/audio" data-fire="0.16,0.52,0.14,0.2">
                        <h3>Hearing <span class="lp-card-count" data-count="tag:audio"></span></h3>
                        <p>A transcript drops the pace, the tone and the pause.
                            The voice is a record too.</p>
                    </a>
                </div>
                <!-- The face says it: see setupLandingVoice. -->
                <form class="lp-act reveal" id="lp-voice" autocomplete="off">
                    <input type="text" id="lp-voice-text" maxlength="140" enterkeyhint="go"
                        aria-label="Something for the face to say" placeholder="Give it something to say">
                    <button type="submit" class="lp-btn">Say it</button>
                </form>
            </div>
        </section>

        <!-- Orchestration is not one of the four below it — it is the act of
             choosing between them per task and holding the plan while they
             run, which is why it is the stage rather than a beat in the row.
             Agentic AI generates its own control structure; orchestration
             imposes one from outside, and can coordinate automation, tools and
             people as readily as agents. -->
        <section class="lp-stage lp-full" data-stage="6">
            <div class="lp-panel lp-panel-wide">
                <header class="lp-head">
                    <div>
                        <p class="lp-kicker reveal">06 — Orchestration</p>
                        <h2 class="reveal">The question is whether the work varies</h2>
                    </div>
                    <p class="lp-lead reveal">A pipeline breaks when its inputs change. That is the trade that
                        makes it cheap. Orchestration is choosing which of these a task actually needs, and
                        holding the plan while it runs.</p>
                </header>
                <div class="lp-vary reveal">
                    <label for="lp-vary">How much does the work vary?</label>
                    <output id="lp-vary-says" for="lp-vary"></output>
                    <p class="lp-key">Plan above, work below.
                        <span class="bio">Decided by a person</span><span class="ai">Decided by the machine</span></p>
                    <input type="range" id="lp-vary" min="0" max="3" step="0.01" value="0">
                </div>
                <div class="lp-beats lp-beats-4">
                    <div class="lp-beat reveal">
                        ${sceneBox('automation')}
                        <span class="lp-beat-term">Automation</span>
                        <span class="lp-beat-note">every step written down in advance. Perfect while the
                            inputs hold, and free to repeat forever.</span>
                    </div>
                    <div class="lp-beat reveal">
                        ${sceneBox('chatbot')}
                        <span class="lp-beat-term">Chatbot</span>
                        <span class="lp-beat-note">answers when asked, and only that. No goal, no action,
                            no memory of why.</span>
                    </div>
                    <div class="lp-beat reveal">
                        ${sceneBox('agent')}
                        <span class="lp-beat-term">Agent</span>
                        <span class="lp-beat-note">given a goal, it picks the steps inside bounds someone
                            set, and stops when the goal is met.</span>
                    </div>
                    <div class="lp-beat reveal">
                        ${sceneBox('agentic')}
                        <span class="lp-beat-term">Agentic</span>
                        <span class="lp-beat-note">plans, runs, checks its own work, and decides when it is
                            done. For the cases nobody wrote a pipeline for.</span>
                    </div>
                </div>
            </div>
        </section>

        <!-- The one stage whose panel sits on the LEFT. Everything else puts
             the copy on the right, so the mesh has spent the whole page on the
             left half; handing the arm the other side is what makes it read as
             a reply to the four decisions above rather than another of them.
             The figure is mirrored in neural-bg.js so it faces the copy. -->
        <section class="lp-stage lp-split lp-split-left" data-stage="7">
            <div class="lp-panel">
                <p class="lp-kicker reveal">07 — Action</p>
                <h2 class="reveal">Reliability is a method</h2>
                <!-- The closed-book exam is the anchor because it is school, not
                     science: stage 7's figure is a machine, so the biology that
                     carries every stage above it would be borrowed here. The two
                     objects in the second sentence — a calculator and a shelf —
                     are the two cards, in order.
                     "The time goes into the next one" is the productivity claim,
                     and it carries no number deliberately: every available figure
                     for what tools save is contested by an order of magnitude,
                     and a stage about answers you can check cannot open with one
                     you cannot. Stage 3 lost its multipliers for the same reason. -->
                <p class="lp-lead reveal">AI with nothing to reach for is sitting a closed-book
                    exam: fluent, fast, and impossible to check. With a calculator and a shelf
                    within reach, the answer arrives finished, and the time goes into the next
                    one.</p>
                <div class="lp-cards">
                    <!-- Execution before Retrieval, matching the lead's order, the
                         kicker, and the arm. The route holds actual servers — Math,
                         File System, Web Browser, Office, Documents and more — so
                         "the tool that fits it" is literal. Supervision comes last:
                         it is what checks the other two. -->
                    <a class="lp-card reveal" href="#/category/mcp" data-fire="0.12,0.42,0.18,0.24">
                        <h3>Execution <span class="lp-card-count" data-count="category:mcp"></span></h3>
                        <p>Work runs in steps, and each step takes the tool that fits it. What
                            one returns is what the next runs on — a chain.</p>
                    </a>
                    <!-- The rag tag: the retrieval server, the compiler behind it and
                         the corpora it reads. It OVERLAPS stage 5's #/tag/legal, an
                         accepted cost: stage 5 is one record in several forms, stage
                         7 is the answer built against the record. -->
                    <a class="lp-card reveal" href="#/tag/rag" data-fire="0.78,0.84,0.3,0.22">
                        <h3>Retrieval <span class="lp-card-count" data-count="tag:rag"></span></h3>
                        <p>The answer is built against the records themselves — the actual page,
                            the actual row, the actual number.</p>
                    </a>
                    <a class="lp-card reveal" href="#/category/agents" data-fire="0.4,0.22,0.24,0.2">
                        <h3>Supervision <span class="lp-card-count" data-count="category:agents"></span></h3>
                        <p>An agent works where a person can watch it, stop it, and undo
                            what it did.</p>
                    </a>
                </div>
                <!-- That last card, made good on: see setupLandingArm. -->
                <div class="lp-act reveal" id="lp-arm" role="group" aria-label="The robot arm">
                    <button type="button" class="lp-btn" data-do="stop" disabled>Stop</button>
                    <button type="button" class="lp-btn" data-do="undo" disabled>Undo</button>
                    <span class="lp-act-says">0 crates moved</span>
                </div>
            </div>
        </section>

        <section class="lp-stage lp-full" data-stage="8">
            <div class="lp-panel lp-panel-wide">
                <header class="lp-head">
                    <div>
                        <p class="lp-kicker reveal">08 — Contribution</p>
                        <h2 class="reveal">The work belongs to whoever runs it</h2>
                    </div>
                    <!-- The close submits the page to stage 7's own standard: every
                     claim above this is a claim until the work behind it can be
                     run by someone else. Publishing is what makes the argument
                     checkable rather than told, which is why the last stage is
                     contribution and not a summary.
                     The stat row below says WHAT was given away; the lead names
                     the same three things in words, so the row does not repeat
                     it — it answers "how much". -->
                    <p class="lp-lead reveal">The datasets, the models and the pipelines are public and
                        free to take. Anyone can clone it today, without asking and without
                        paying.</p>
                </header>
                <div class="lp-stats" id="lp-stats">
                    ${['Datasets', 'Models', 'Code'].map(l => `<span class="lp-stat reveal">
                        <span class="lp-stat-value">—</span><span class="lp-stat-label">${l}</span></span>`).join('')}
                </div>
                <nav class="lp-work" id="lp-work" aria-label="Selected work"></nav>
                <div class="lp-cta reveal">
                    <!-- Blog rather than docs: the docs are two pages about how
                         this site works, which is of interest to nobody the
                         landing page is written for. The labels also avoid
                         repeating a verb — "Browse" then "Read". -->
                    <a href="#/projects" class="lp-btn lp-btn-primary">Browse projects</a>
                    <a href="#/blog" class="lp-btn">Read the blog</a>
                </div>
            </div>
        </section>`);

    // The background wash is landing-only, so it rides the route the same way
    // .has-toc does — added here, removed by Cleanup on the way out.
    document.body.classList.add('on-landing');
    Cleanup.add(() => document.body.classList.remove('on-landing'));

    // The mesh ANIMATES here and nowhere else. It rides the same route gate as
    // the wash, for a stronger version of the same reason: a gradient behind
    // body text is noise, but an animated canvas behind body text is noise
    // that costs a frame budget. Measured on /blog at 4x CPU it was the
    // difference between a 36.1ms and a 22.8ms median.
    //
    // Nothing here waits for it. This used to `await` the script before wiring
    // up a single section, and every section starts at opacity 0 — so on slow
    // 4G the headline was invisible until 200KB of canvas code had arrived.
    let gone = false;
    LibLoader.loadNeuralBG().then(bg => {
        if (gone || !bg || !bg.setActive) return;
        bg.setActive(true);
        syncPhase();
    });
    Cleanup.add(() => {
        gone = true;
        if (window.NeuralBG && window.NeuralBG.setActive) window.NeuralBG.setActive(false);
    });

    const posts = ContentService.getPosts();
    renderLandingLatest(posts);
    renderLandingCounts(posts);
    renderLandingChart();
    renderLandingEras();
    renderLandingTicker();
    setupLandingScenes();
    setupLandingSlider();
    renderLandingWork();
    setupLandingSections(app);
    const syncPhase = setupLandingScroll();
    setupLandingPointer();
    setupLandingSpin(setupLandingVoice());
    setupLandingArm();

    // The live counts are two other hosts and the last thing on the page, so
    // they wait until the page has loaded and gone quiet.
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
    const count = () => idle(() => { if (!gone) renderLandingStats(); }, { timeout: 2000 });
    if (document.readyState === 'complete') count();
    else window.addEventListener('load', count, { once: true });
}

// The hero's bottom row: the newest post, code, dataset and model, so the first
// screen shows work rather than only describing it. One of each kind rather
// than the four newest, which are usually four parts of one series.
function renderLandingLatest(postsPromise) {
    postsPromise.then(posts => {
        const host = document.getElementById('lp-latest');
        if (!host) return;                                   // route changed
        const repos = posts.filter(p => p.type === 'repo' && p.repo);
        host.querySelectorAll('[data-latest]').forEach(el => {
            const kind = el.dataset.latest;
            const p = kind === 'post'
                ? posts.find(q => q.type !== 'doc' && postKind(q) === 'blog')
                : repos.find(q => artifactKind(q) === kind);
            if (!p) { el.remove(); return; }
            el.href = postHref(p);
            el.querySelector('.lp-latest-title').textContent = p.title;
        });
        host.classList.add('ready');
    });
}

// How much is behind each card, counted the way the route it links to counts.
function renderLandingCounts(postsPromise) {
    postsPromise.then(posts => {
        document.querySelectorAll('.lp-card-count').forEach(el => {
            const [by, key] = el.dataset.count.split(':');
            const n = posts.filter(p => by === 'tag' ? (p.tags || []).includes(key) : p[by] === key).length;
            if (n) el.textContent = `${n} ${n === 1 ? 'entry' : 'entries'}`;
        });
    });
}

const postHref = (p) => `#/${p.type === 'pdf' ? 'pdf' : 'post'}/${p.slug}`;

// The mesh answers the pointer: the cell nearest it fires down its own wires.
// Throttled by time and distance — it is a message to the worker, not a frame
// of work here — and mouse only, since a touch is already a scroll.
function setupLandingPointer() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let at = 0, px = 0, py = 0;
    const onMove = (e) => {
        if (e.pointerType !== 'mouse' || e.timeStamp - at < 110) return;
        if (Math.abs(e.clientX - px) + Math.abs(e.clientY - py) < 24) return;
        at = e.timeStamp; px = e.clientX; py = e.clientY;
        if (window.NeuralBG && window.NeuralBG.poke) window.NeuralBG.poke(px, py);
    };
    // A click or a tap on the open page, the figures included, sends a wave out
    // from that point: each cell it reaches fires. Not at the end of a drag, and
    // not on anything that has a use of its own.
    let dx = 0, dy = 0;
    const onDown = (e) => { dx = e.clientX; dy = e.clientY; };
    const onClick = (e) => {
        if (!(e.target instanceof Element) || !e.target.closest('.landing')) return;
        if (e.target.closest('a, button, input, label, .lp-beats-4, .lp-stack, .is-over')) return;
        if (Math.abs(e.clientX - dx) + Math.abs(e.clientY - dy) > 6 || String(window.getSelection())) return;
        if (window.NeuralBG && window.NeuralBG.burst) window.NeuralBG.burst(e.clientX, e.clientY);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('click', onClick);
    Cleanup.add(() => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerdown', onDown);
        window.removeEventListener('click', onClick);
    });
}

// The figure can be taken hold of: drag it round, flick it to spin it faster, tap
// it to stop and start it. The engine owns the motion; this only says where the
// pointer went. It starts inside the figure's own box and never on the copy, so
// text still selects and links still work. A finger turns it sideways only
// (`touch-action: pan-y` on these stages): up and down is still the page.
function setupLandingSpin(onFigure) {
    const body = document.body, HINT = 'mesh_turned';
    let id = null, x = 0, y = 0, moved = 0, touch = false, hint = null, hintTimer = 0;
    let trail = [];                          // [time, x] over the last tenth of a second
    const box = () => window.NeuralBG && window.NeuralBG.figure;
    const over = (e) => {
        const b = box();
        return !!b && e.clientX > b.x && e.clientX < b.x + b.w && e.clientY > b.y && e.clientY < b.y + b.h
            && e.target instanceof Element && !!e.target.closest('.landing')
            && !e.target.closest('a, button, input, .lp-panel, .lp-rail');
    };
    // Once per reader, until they have done it: nothing else says it can be done.
    const hideHint = () => { clearTimeout(hintTimer); if (hint) hint.classList.remove('is-on'); };
    const showHint = () => {
        hideHint();
        const b = box();
        if (!b || localStorage.getItem(HINT)) return;
        hintTimer = setTimeout(() => {
            if (!hint) {
                hint = document.createElement('div');
                hint.className = 'lp-spin-hint';
                hint.setAttribute('aria-hidden', 'true');
                hint.textContent = 'Drag to turn';
                document.body.appendChild(hint);
            }
            hint.style.left = `${b.x + b.w / 2}px`;
            hint.style.top = `${window.innerWidth < 900 ? b.y - 24 : Math.min(b.y + b.h + 26, window.innerHeight - 36)}px`;
            hint.classList.add('is-on');
        }, 1200);
    };
    const end = (e) => {
        if (e.pointerId !== id) return;
        id = null;
        body.classList.remove('mesh-grabbed');
        // The speed it is let go at: 0 if the hand had already stopped.
        const b = box(), a = trail[0], z = trail[trail.length - 1];
        const live = b && a !== z && e.timeStamp - z[0] < 60 && moved >= 6;
        const v = live ? (z[1] - a[1]) / (Math.max(b.w, b.h) / 2) / (z[0] - a[0]) * 16.667 : 0;
        window.NeuralBG.grab(false, v);
        if (e.type === 'pointerup' && moved < 6) window.NeuralBG.holdSpin();
    };
    const down = (e) => {
        if (id !== null || e.button || !over(e)) return;
        id = e.pointerId; x = e.clientX; y = e.clientY; moved = 0;
        trail = [[e.timeStamp, x]];
        touch = e.pointerType !== 'mouse';
        if (!touch) { e.preventDefault(); body.classList.add('mesh-grabbed'); }
        window.NeuralBG.grab(true);
    };
    const move = (e) => {
        if (id === null) {
            if (e.pointerType === 'mouse') body.classList.toggle('mesh-over', over(e));
            return;
        }
        if (e.pointerId !== id) return;
        const dx = e.clientX - x, dy = e.clientY - y, b = box();
        x = e.clientX; y = e.clientY;
        trail.push([e.timeStamp, x]);
        while (trail.length > 2 && e.timeStamp - trail[0][0] > 100) trail.shift();
        const was = moved;
        moved += Math.abs(dx) + Math.abs(dy);
        if (moved < 6 || !b) return;
        if (was < 6) { hideHint(); try { localStorage.setItem(HINT, '1'); } catch (err) { /* private mode */ } }
        // The near side follows the pointer: half the figure's width is a radian.
        const r = Math.max(b.w, b.h) / 2;
        window.NeuralBG.turnBy(dx / r, touch ? 0 : dy / r);
    };
    const on = [['pointerdown', down], ['pointermove', move], ['pointerup', end], ['pointercancel', end]];
    on.forEach(([type, fn]) => window.addEventListener(type, fn));
    let gone = false;
    LibLoader.loadNeuralBG().then(bg => { if (bg && !gone) { bg.onfigure = () => { showHint(); onFigure(); }; bg.onfigure(); } });
    Cleanup.add(() => {
        gone = true;
        on.forEach(([type, fn]) => window.removeEventListener(type, fn));
        body.classList.remove('mesh-over', 'mesh-grabbed');
        hideHint();
        if (hint) hint.remove();
        if (window.NeuralBG) { window.NeuralBG.onfigure = null; if (id !== null) window.NeuralBG.grab(false); }
    });
}

// Stage 5 — the face talks. Arriving, it says the stage's own opening, once, with
// no sound, and the words light up as it gets to them; resting on a card, it says
// that card. Given something to say, it says it out loud, in a voice the reader's
// own device has: one that is not `localService` would send what was typed to
// somebody's server, so without a local one the mouth moves and nothing is heard.
// Returns what to call when the figure on screen changes.
function setupLandingVoice() {
    const form = document.getElementById('lp-voice');
    if (!form || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
    const stage = form.closest('.lp-stage'), input = form.querySelector('input'), button = form.querySelector('button');
    const synth = window.speechSynthesis;
    const marks = window.Highlight && window.CSS && CSS.highlights;
    let timer = 0, wait = 0, run = 0, aloud = false, opened = false;

    // Every word of these elements, and where it is on the page.
    const wordsOf = (...els) => els.flatMap(el => {
        const out = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n; (n = walk.nextNode());) {
            if (n.parentElement.closest('.lp-card-count')) continue;
            for (const m of n.data.matchAll(/\S+/g)) out.push({ text: m[0], node: n, at: m.index });
        }
        return out;
    });
    const stop = () => {
        run++;
        clearTimeout(timer); clearTimeout(wait);
        if (aloud && synth) synth.cancel();
        aloud = false;
        button.textContent = 'Say it';
        if (marks) CSS.highlights.delete('said');
    };
    // One word: how long it takes, with the breath after it.
    const utter = (w) => {
        const shapes = Pure.mouthShapes(w.text), ms = shapes ? 90 + 68 * shapes.length : 0;
        if (shapes && window.NeuralBG) window.NeuralBG.say(shapes, ms);
        if (marks && w.node) {
            const r = new Range();
            r.setStart(w.node, w.at); r.setEnd(w.node, w.at + w.text.length);
            CSS.highlights.set('said', new Highlight(r));
        }
        return ms + (/[.?!]$/.test(w.text) ? 330 : /[,;:—]$/.test(w.text) ? 170 : 0);
    };
    const quietly = (list, i = 0) => {
        if (i >= list.length) { stop(); return; }
        timer = setTimeout(() => quietly(list, i + 1), utter(list[i]));
    };
    const voice = () => {
        const all = (synth ? synth.getVoices() : []).filter(v => v.localService);
        const of = (lang) => all.find(v => v.lang.toLowerCase().startsWith(lang));
        return of((navigator.language || 'en').slice(0, 2).toLowerCase()) || of('en') || all[0];
    };
    const outLoud = (list) => {
        const v = voice();
        button.textContent = 'Stop';
        aloud = true;
        if (!v) { quietly(list); return; }
        const mine = run, u = new SpeechSynthesisUtterance(list.map(w => w.text).join(' '));
        const starts = [];
        list.reduce((at, w) => { starts.push(at); return at + w.text.length + 1; }, 0);
        u.voice = v; u.lang = v.lang;
        const ours = (f) => (e) => { if (mine === run) f(e); };
        // Most voices say when they reach a word. For one that does not, guess.
        u.onstart = ours(() => { timer = setTimeout(() => quietlyTo(list, 0), 500); });
        const quietlyTo = (l, i) => { if (i < l.length) timer = setTimeout(() => quietlyTo(l, i + 1), utter(l[i])); };
        u.onboundary = ours((e) => {
            if (e.name && e.name !== 'word') return;
            clearTimeout(timer);
            let i = starts.length - 1;
            while (i > 0 && starts[i] > e.charIndex) i--;
            utter(list[i]);
        });
        u.onend = u.onerror = ours(stop);
        synth.speak(u);
    };
    if (synth) synth.getVoices();            // some browsers only start looking when asked

    const opening = () => wordsOf(stage.querySelector('h2'), stage.querySelector('.lp-lead'));
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (aloud) { stop(); return; }
        stop();
        const typed = input.value.trim();
        outLoud(typed ? typed.split(/\s+/).map(text => ({ text })) : opening());
    });
    stage.querySelectorAll('.lp-card').forEach(card => {
        const start = () => {
            if (aloud) return;
            stop();
            wait = setTimeout(() => quietly(wordsOf(...card.querySelectorAll('h3, p'))), 220);
        };
        const done = () => { if (!aloud) stop(); };
        card.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') start(); });
        card.addEventListener('pointerleave', done);
        card.addEventListener('focus', () => { if (card.matches(':focus-visible')) start(); });
        card.addEventListener('blur', done);
    });
    const gone = 'IntersectionObserver' in window && new IntersectionObserver(([e]) => { if (!e.isIntersecting) stop(); });
    if (gone) gone.observe(stage);
    Cleanup.add(() => { stop(); if (gone) gone.disconnect(); });

    return () => {
        const r = stage.getBoundingClientRect(), mid = window.innerHeight / 2;
        if (opened || !window.NeuralBG.figure || r.top > mid || r.bottom < mid) return;
        opened = true;
        wait = setTimeout(() => quietly(opening()), 700);
    };
}

// Stage 7 — the arm can be stopped where it is, and what it did undone, a crate at
// a time. The engine does the work and says how far it has got (NeuralBG.onwork).
function setupLandingArm() {
    const box = document.getElementById('lp-arm');
    if (!box) return;
    const [halt, undo] = box.querySelectorAll('button'), says = box.querySelector('.lp-act-says');
    let on = null;
    const show = (job) => {
        on = job;
        halt.disabled = !job;
        halt.textContent = job && job.stopped ? 'Go on' : 'Stop';
        undo.disabled = !job || !(job.moved || job.held);
        const n = job ? job.moved : 0;
        says.textContent = job && job.undoing ? 'Putting it back'
            : `${n} ${n === 1 ? 'crate' : 'crates'} moved${job && job.stopped ? ', stopped' : ''}`;
    };
    halt.addEventListener('click', () => window.NeuralBG.work(on && on.stopped ? 'go' : 'stop'));
    undo.addEventListener('click', () => window.NeuralBG.work('undo'));
    let gone = false;
    LibLoader.loadNeuralBG().then(bg => { if (bg && !gone) { bg.onwork = show; show(bg.job); } });
    Cleanup.add(() => { gone = true; if (window.NeuralBG) window.NeuralBG.onwork = null; });
}

// Stage 8 — what was given away, counted LIVE from the two profiles the cells
// link to. Fills in asynchronously so the landing page paints immediately.
//
// Each number is the one the page behind its link shows: public datasets and
// models on HuggingFace, public repositories on GitHub. It used to count the
// `type: "repo"` entries in posts.json, and that went stale the moment work was
// published faster than the manifest was edited — it read 27 / 7 / 20 against
// 71 / 9 / 52 on the profiles. Both APIs return public work only when called
// without a token, so the count is public by construction, which is what a
// heading about contribution needs.
//
// When a source cannot be read — down, slow, or rate-limited, and GitHub allows
// only 60 anonymous calls an hour per ADDRESS, which a shared one uses up — the
// cell falls back to the last number this browser saw, then to
// ARTIFACT_SNAPSHOT. It used to fall back to the manifest, which lists what the
// site writes about rather than what is published, and so read 20 against 52.
// A complete answer is kept for an hour in localStorage, so returning to the
// landing page does not spend calls.
//
// The latest row splits repos by what the thing IS. Host is a good enough proxy
// for two of the three — HuggingFace separates datasets from models in the URL —
// but not for GitHub, which carries datasets too. So an entry may declare
// `artifact` and override the guess.

// The profiles' public totals on 2026-12-24. Only a floor under a failed lookup;
// refresh it when passing.
const ARTIFACT_SNAPSHOT = { dataset: 83, model: 9, code: 52 };
const ARTIFACT_LINKS = {
    dataset: 'https://huggingface.co/Azzindani',
    model:   'https://huggingface.co/Azzindani',
    code:    'https://github.com/azzindani',
};
const ARTIFACT_COUNT_TTL = 60 * 60 * 1000;
const ARTIFACT_COUNT_KEY = 'artifact_counts';

function artifactKind(post) {
    if (post.artifact) return post.artifact;
    const url = post.repo || '';
    if (!url.includes('huggingface.co')) return 'code';
    return url.includes('/datasets/') ? 'dataset' : 'model';
}

// One count per kind. Never null: see ARTIFACT_SNAPSHOT.
async function fetchArtifactCounts() {
    let last = {};
    try {
        const c = JSON.parse(localStorage.getItem(ARTIFACT_COUNT_KEY) || 'null');
        if (c && Date.now() - c.at < ARTIFACT_COUNT_TTL) return c.counts;
        last = (c && c.counts) || {};
    } catch { /* unreadable cache: fetch */ }

    const getJson = async (url) => {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 6000);
        try {
            const r = await fetch(url, { signal: ctl.signal });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return await r.json();
        } finally { clearTimeout(timer); }
    };
    const hfCount = (type) =>
        getJson(`https://huggingface.co/api/${type}?author=Azzindani&limit=1000`)
            .then(list => Array.isArray(list) ? list.filter(r => !r.private).length : null)
            .catch(() => null);
    const ghCount = getJson('https://api.github.com/users/azzindani')
        .then(u => Number.isInteger(u.public_repos) ? u.public_repos : null)
        .catch(() => null);

    const [dataset, model, code] = await Promise.all([hfCount('datasets'), hfCount('models'), ghCount]);
    const live = { dataset, model, code };
    const counts = {};
    for (const k of Object.keys(live)) counts[k] = live[k] ?? last[k] ?? ARTIFACT_SNAPSHOT[k];
    // An incomplete answer is stored already expired: its numbers are kept, and
    // the failed source is retried next visit.
    const complete = Object.values(live).every(v => v !== null);
    try {
        localStorage.setItem(ARTIFACT_COUNT_KEY, JSON.stringify({ at: complete ? Date.now() : 0, counts }));
    } catch { /* storage off: counted again next time */ }
    return counts;
}

function renderLandingStats() {
    const host = document.getElementById('lp-stats');
    if (!host) return;
    const cell = (label, value, href) =>
        `<a class="lp-stat reveal" href="${href}" target="_blank" rel="noopener noreferrer">
         <span class="lp-stat-value">${value}</span>
         <span class="lp-stat-label">${label}</span></a>`;
    const row = (d, m, c) =>
        cell('Datasets', d, ARTIFACT_LINKS.dataset) +
        cell('Models', m, ARTIFACT_LINKS.model) +
        cell('Code', c, ARTIFACT_LINKS.code);
    fetchArtifactCounts().then(n => {
        if (!document.getElementById('lp-stats')) return;   // route changed
        host.innerHTML = row(n.dataset, n.model, n.code);
        host.querySelectorAll('.reveal').forEach(el => el.classList.add('in-view'));
    });
}

// Stage 3 — the five eras of capacity, as stacked bands. Hand-rolled inline
// SVG: the site ships no charting library and shouldn't start now.
//
// There are no values anywhere, and that is the design. Any number here would
// be invented, and the claim is about shape: each era ADDS a band and no band
// ever ends, so the picture says "nothing was replaced" before a word is read.
// A rising line would have said only "it got better".
//
// Bands keep growing after the next one starts, rather than flattening — the
// truer reading, since the older layers really are still spreading.
const LANDING_ERAS = [
    { term: 'By hand',   note: 'one person, one task at a time',      start: 0.00 },
    { term: 'Recorded',  note: 'systems that track what was done',    start: 0.20 },
    { term: 'Digitised', note: 'the work itself moves into software', start: 0.40 },
    { term: 'Automated', note: 'the steps run without anyone watching', start: 0.60 },
    { term: 'Delegated', note: 'judgment handed over, and supervised', start: 0.80 },
];

function renderLandingChart() {
    const host = document.getElementById('lp-chart');
    if (!host) return;

    const W = 1000, H = 260, top = 26, bottom = 2;
    const plot = H - top - bottom;
    const N = 120;
    // Smoothstep: zero slope at both ends, so a band arrives and settles
    // without a corner. Same curve the settle glide uses.
    const ease = (t) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10);

    // Each era ramps in over the segment after it starts, then keeps climbing
    // gently for the rest of the width.
    const value = (era, x) => {
        if (x <= era.start) return 0;
        const s = (x - era.start) / (1 - era.start);
        return ease(Math.min(1, s * 2.6)) * (1 + 0.55 * s);
    };

    // Sample once, stack, then normalise so the tallest column just fits.
    const cols = [];
    for (let k = 0; k <= N; k++) {
        const x = k / N;
        let acc = 0;
        cols.push(LANDING_ERAS.map(e => (acc += value(e, x))));
    }
    const peak = cols[N][LANDING_ERAS.length - 1] || 1;
    const px = (k) => (k / N) * W;
    const py = (v) => top + plot - (v / peak) * plot;

    // One filled band per era: forward along its own top edge, back along the
    // top edge of the era below it.
    const bands = LANDING_ERAS.map((e, i) => {
        let d = '';
        for (let k = 0; k <= N; k++) d += `${k ? 'L' : 'M'}${px(k).toFixed(1)} ${py(cols[k][i]).toFixed(1)}`;
        for (let k = N; k >= 0; k--) {
            const below = i === 0 ? 0 : cols[k][i - 1];
            d += `L${px(k).toFixed(1)} ${py(below).toFixed(1)}`;
        }
        return `<path class="lp-band-area" d="${d}Z" style="--band-i:${i}"></path>`;
    }).join('');

    host.innerHTML =
        `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${bands}</svg>
         <span class="lp-chart-axis">capacity</span>`;

    // The chart is decorative on its own — the sentence below is what a screen
    // reader needs, and it says the same thing the bands do.
    host.setAttribute('role', 'img');
    host.setAttribute('aria-label',
        'Five bands stacking left to right — ' + LANDING_ERAS.map(e => e.term).join(', ') +
        ' — each one added on top of the last, none of them ending.');
}

// The era labels under the chart. They double as its axis, so the grid and the
// bands share one set of five columns.
function renderLandingEras() {
    const host = document.getElementById('lp-eras');
    if (!host) return;
    // One era per layer of the network above, left to right, so each names its
    // own column of it (data-fire, see setupLandingScroll).
    host.innerHTML = LANDING_ERAS.map((e, i) =>
        `<div class="lp-era reveal" style="--band-i:${i}" data-fire="${i / 4},0.5,0.06,0.8">
            <span class="lp-era-term">${Utils.escapeHtml(e.term)}</span>
            <span class="lp-era-note">${Utils.escapeHtml(e.note)}</span>
         </div>`).join('');
}

// Stage 4 — the looping topic ticker. Two rows drifting in opposite
// directions; the track is duplicated so the wrap point is invisible, and the
// duplicate is hidden from assistive tech so topics aren't announced twice.
// Motion is pure CSS (no rAF) so it never competes with the canvas.
// The third entry is the layer the topic belongs to on the stack above it.
const LANDING_TOPICS = [
    ['Indonesian regulations', 'indonesian-laws', 'law'],
    ['French case law', 'french-case-law', 'law'],
    ['Financial statements', 'financial-statement-scraping', 'finance'],
    ['Medical scans', 'carys', 'medicine'],
    ['Office documents', 'syn'],
    ['Japanese laws', 'japanese-laws', 'law'],
    ['Broker transactions', 'broker-transaction-automation', 'finance'],
    ['Quantum chemistry', 'orca-viewer'],
    ['Graphic design', 'folio'],
    ['EU court judgments', 'eu-case-law', 'law'],
    ['Speech', 'qwen-omni', 'speech'],
    ['US federal rules', 'us-federal-register', 'law'],
    ['Chest X-rays', 'covid-19-detection', 'medicine'],
    ['Crypto markets', 'kestrel', 'finance'],
    ['Swedish parliament', 'swedish-parliamentary-record', 'law'],
    ['Invoices', 'business-documents', 'finance'],
    ['World events', 'thoth'],
    ['Facial identity', 'facial-recognition-large'],
];

// Stage 8 — the projects the counts above them are made of. Named by hand,
// because "newest" is what the hero's row already shows; each line says what the
// thing does, from its own README. A slug that leaves the manifest fails the e2e
// test, so a project taken down cannot stay on the front page.
// Only projects with a tagged release belong here; the tests cannot see that.
const LANDING_WORK = [
    ['Vera', 'vera', 'Searches the law and cites every answer'],
    ['Ravel', 'ravel', 'Turns public records into searchable text'],
    ['Folio', 'folio', 'Graphic design an agent writes and a person edits'],
    ['Syn', 'syn', 'An agent inside the applications already open'],
    ['MCP Documents', 'mcp-documents', 'Reads and edits documents, and works offline'],
    ['Carys', 'carys', 'Medical imaging in the browser, nothing uploaded'],
];

function renderLandingWork() {
    const host = document.getElementById('lp-work');
    if (!host) return;
    host.innerHTML = LANDING_WORK.map(([name, slug, line]) =>
        `<a class="lp-work-item reveal" href="#/post/${slug}">
            <span class="lp-work-name">${Utils.escapeHtml(name)}</span>
            <span class="lp-work-line">${Utils.escapeHtml(line)}</span></a>`).join('');
}

function renderLandingTicker() {
    const host = document.getElementById('lp-ticker');
    if (!host) return;
    // Subjects, not disciplines — and written out here rather than derived from
    // the manifest. The manifest's categories are disciplines (datasets, nlp,
    // mcp), and a ticker reading "data-science, nlp, mcp" under a heading that
    // says the SUBJECT is what varies argues against itself.
    //
    // The cost is that this list does not know when something new is published,
    // so add to it when the work reaches a domain that isn't here. Every entry
    // must trace to a real post — this is evidence for the claim above it, and
    // a subject nothing was ever built for would be a lie in the shop window.
    // Each one links to the work it names, which is what makes it evidence. A
    // slug that leaves the manifest fails the e2e test.
    const topic = ([text, slug, domain], clone) =>
        `<a class="lp-topic" href="#/post/${slug}"${domain ? ` data-domain="${domain}"` : ''}${clone ? ' tabindex="-1"' : ''}>${Utils.escapeHtml(text)}</a>`;
    const group = (items, clone) =>
        `<div class="lp-ticker-group"${clone ? ' aria-hidden="true"' : ''}>${items.map(t => topic(t, clone)).join('')}</div>`;
    const row = (items, dir) => `
        <div class="lp-ticker-row lp-ticker-${dir}">
            <div class="lp-ticker-track">${group(items)}${group(items, true)}</div>
        </div>`;
    const topics = LANDING_TOPICS;
    const half = Math.ceil(topics.length / 2);
    host.innerHTML = row(topics.slice(0, half), 'ltr') + row(topics.slice(half), 'rtl');
}

// Staggered entrance for anything marked .reveal.
function setupLandingSections(app) {
    const targets = app.querySelectorAll('.reveal');
    // Counted within each stage. Counted down the page, a stage's heading could
    // be sixth in line and arrive a third of a second after the stage did.
    const stages = app.querySelectorAll('.lp-stage');
    stages.forEach(st => st.querySelectorAll('.reveal')
        .forEach((el, i) => el.style.setProperty('--reveal-i', Math.min(i, 6))));

    if (!('IntersectionObserver' in window)) {
        targets.forEach(el => el.classList.add('in-view'));
        stages.forEach(el => el.classList.add('is-live'));
        return;
    }
    const io = new IntersectionObserver((entries) => {
        entries.forEach(e => {
            if (e.isIntersecting) {
                e.target.classList.add('in-view');
                io.unobserve(e.target);
            }
        });
    }, { rootMargin: '0px 0px -3% 0px', threshold: 0.15 });

    targets.forEach(el => io.observe(el));
    // Stage 2, 4 and 6 move on their own, and a CSS animation keeps running
    // with nobody looking at it. They play only while their stage is on screen.
    const live = new IntersectionObserver((entries) => {
        entries.forEach(e => e.target.classList.toggle('is-live', e.isIntersecting));
    });
    stages.forEach(el => live.observe(el));
    Cleanup.add(() => { io.disconnect(); live.disconnect(); });
}

// Maps scroll position onto the background's phase timeline. One passive
// listener, coalesced into a single rAF — the canvas keeps its own loop and
// we never write layout-triggering styles here.
function setupLandingScroll() {
    const stages = Array.from(document.querySelectorAll('.lp-stage'));
    // Looked up per call: the mesh may still be downloading, and the page must
    // scroll, page and mark its rail without it. Returns a function that hands
    // the mesh the current phase once it does arrive.
    const setPhase = (p) => { if (window.NeuralBG) window.NeuralBG.setPhase(p); };
    if (!stages.length) return () => {};

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let bounds = [];
    const measure = () => {
        const top = window.scrollY || window.pageYOffset;
        bounds = stages.map(el => {
            const r = el.getBoundingClientRect();
            return { top: r.top + top, height: Math.max(1, r.height) };
        });
    };

    const phaseFromScroll = () => {
        if (!bounds.length) return 0;
        // Reference line sits mid-viewport: a stage "owns" the phase while it
        // covers the middle of the screen.
        const ref = (window.scrollY || window.pageYOffset) + window.innerHeight * 0.5;
        if (ref <= bounds[0].top) return 0;
        for (let i = 0; i < bounds.length; i++) {
            const b = bounds[i];
            if (ref >= b.top && ref < b.top + b.height) {
                return i + (ref - b.top) / b.height;
            }
        }
        return LANDING_STAGES - 1;
    };

    // ── Progress rail ──
    // Nine full-screen stages gave no sense of where you were or how much was
    // left. One mark per stage, the current one drawn long; each is a button
    // that glides to its stage. It is updated from the scroll handler below,
    // so it costs no loop of its own. Inside #landing, so the route takes it
    // down with everything else; position: fixed escapes .landing's clip.
    const rail = document.createElement('nav');
    rail.className = 'lp-rail';
    rail.setAttribute('aria-label', 'Sections');
    rail.innerHTML = stages.map((el, i) => {
        const kicker = el.querySelector('.lp-kicker');
        const label = kicker ? kicker.textContent.replace(/^\s*\d+\s*—\s*/, '').trim() : 'Introduction';
        const num = String(i).padStart(2, '0');
        return `<button type="button" class="lp-rail-mark" data-i="${i}"
            aria-label="${num} ${Utils.escapeHtml(label)}"><span class="lp-rail-label">${Utils.escapeHtml(label)}</span></button>`;
    }).join('');
    (document.getElementById('landing') || document.body).appendChild(rail);
    const marks = Array.from(rail.querySelectorAll('.lp-rail-mark'));
    let railAt = -1;
    const markRail = (p) => {
        const i = Math.max(0, Math.min(marks.length - 1, Math.floor(p)));
        if (i === railAt) return;
        if (railAt >= 0) marks[railAt].removeAttribute('aria-current');
        marks[i].setAttribute('aria-current', 'step');
        railAt = i;
        introduce(i);
    };
    // ── The copy points at the figure ──
    // Anything with data-fire names part of the figure beside it ("u,v,ru,rv",
    // an ellipse in fractions of the figure's box): the hippocampus card, the
    // gripper card, an era and its layer. Pointing at one, or tabbing to it,
    // makes those cells fire. When a stage comes to rest each of its parts
    // fires once in turn, which is how a reader finds out — and how a phone,
    // with nothing to hover, gets it at all.
    let fireTimer = 0, firing = null;
    const fire = (el) => {
        if (firing) firing.classList.remove('is-firing');
        firing = el;
        if (el) el.classList.add('is-firing');
        if (!window.NeuralBG || !window.NeuralBG.focus) return;
        if (!el) { window.NeuralBG.focus(null); return; }
        const [u, v, ru, rv] = el.dataset.fire.split(',').map(Number);
        window.NeuralBG.focus({ u, v, ru, rv });
    };
    const clearFire = () => { clearTimeout(fireTimer); fire(null); };
    const introduce = (i) => {
        clearFire();
        const parts = Array.from(stages[i].querySelectorAll('[data-fire]'));
        if (!parts.length || reduceMotion.matches) return;
        let k = 0;
        const next = () => {
            fire(parts[k] || null);
            if (k++ < parts.length) fireTimer = setTimeout(next, 1300);
        };
        fireTimer = setTimeout(next, 1500);       // the figure takes this long to gather
    };
    stages.forEach(st => st.querySelectorAll('[data-fire]').forEach(el => {
        const on = () => { clearTimeout(fireTimer); fire(el); };
        const off = () => { if (firing === el) clearFire(); };
        el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') on(); });
        el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') off(); });
        el.addEventListener('focus', on);
        el.addEventListener('blur', off);
    }));

    const jumpTo = (i) => {
        const stops = stopPositions();
        const target = stops[i];
        if (target === undefined) return;
        cancelSettle();
        const y = window.scrollY || window.pageYOffset;
        // Under native snap a per-frame instant scrollTo would be re-snapped on
        // every frame; a native smooth scroll to the snap point is not.
        if (reduceMotion.matches) window.scrollTo({ top: target, behavior: 'instant' });
        else if (nativeSnap) window.scrollTo({ top: target, behavior: 'smooth' });
        else glideTo(y, target, 1100);
    };
    rail.addEventListener('click', (e) => {
        const btn = e.target.closest('.lp-rail-mark');
        if (btn) jumpTo(+btn.dataset.i);
    });
    const cue = stages[0].querySelector('.lp-cue');
    if (cue) cue.addEventListener('click', () => jumpTo(1));

    let ticking = false;
    const onScroll = () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
            ticking = false;
            const p = phaseFromScroll();
            setPhase(p);
            markRail(p);
        });
    };

    measure();
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure);

    // ── Settling ──
    // Align the nearest stage to the middle of the screen once scrolling has
    // STOPPED. CSS `scroll-snap-type` does this natively and was tried first,
    // but it re-snaps on every discrete wheel event, and a mouse wheel sends
    // exactly that: measured here, 1800px of wheel input travelled 1649px
    // BACKWARD and never left the first stage, where the same input with
    // snapping off scrolled a clean 1856px. Acting after the gesture ends
    // instead leaves the scroll alone while it is moving.
    //
    // Centre, not top: phaseFromScroll reads the stage under the mid-viewport
    // line, so a centred stage rests at phase i + 0.5 — inside PHASE_HOLD,
    // where the formation is fully held rather than half-morphed.
    // ── Touch screens snap natively ──
    // Everything below (the settle glide) is for wheels and trackpads. On a
    // touch screen it was the source of the stutter: a swipe's momentum ran
    // out, the page sat still for ~230ms, and then the glide started a SECOND
    // motion to the stage — measured as a fling stopping at 605px and the page
    // then moving on its own to 799 over the next 370ms. Stop, pause, move
    // again reads as jitter however smooth each half is, and the glide is a
    // scrollTo per frame on the main thread besides.
    //
    // CSS scroll-snap is the right tool there: the browser aims the fling AT
    // the snap point, so momentum and snap are one motion, on the compositor.
    // It was rejected for wheels (it re-snaps every wheel tick — see the
    // "Section settling" note in CLAUDE.md), which is why it is scoped to
    // coarse pointers and switched on per route with a class on <html>.
    const nativeSnap = window.matchMedia('(pointer: coarse)').matches;
    if (nativeSnap) {
        document.documentElement.classList.add('lp-snap');
        Cleanup.add(() => document.documentElement.classList.remove('lp-snap'));
    }
    const SETTLE_MIN_MS = 260;
    const SETTLE_MAX_MS = 600;
    let settleTimer = 0, settleRaf = 0, settling = false;
    // The glide in flight, so a new one can start from where it is AND how
    // fast it is going (see glideTo).
    let glide = null;

    const stopPositions = () => {
        const half = window.innerHeight / 2;
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        // Each stage centred, plus the end of the document. The end has to be
        // one of them — without it the last stage pulls back from the bottom
        // and the footer can never be reached.
        // A stage taller than the screen rests on its TOP, not its centre.
        // Centred, it shows its own middle — the start of the copy cut off above
        // and, on a phone, the figure (which heads the stage there) half gone.
        // At its top the reference line is still inside PHASE_HOLD, so the
        // figure is fully formed when the stage lands.
        const vh = window.innerHeight;
        // Native snap aligns every stage by its top (scroll-snap-align: start),
        // so a jump from the rail must aim there too or the browser re-snaps it.
        const stops = bounds.map(b => Math.max(0, Math.min(max,
            nativeSnap || b.height > vh + 1 ? b.top : b.top + b.height / 2 - half)));
        // The hero rests at the very top of the page. Its centred stop lands
        // 56px down (it starts below the navbar padding), which made a page at
        // the top read as already 56px past it — and the first wheel notch,
        // only 44px further on, was pulled back.
        if (stops.length) stops[0] = 0;
        stops.push(max);
        return stops;
    };

    // Ease the page to `target` ourselves rather than with `behavior: 'smooth'`,
    // which picks its own duration (the peak speed rises with the distance) and
    // cannot be turned around mid-flight.
    //
    // A QUINTIC HERMITE from where the page is, at the speed it is already
    // moving, to the target at rest. Position, velocity and acceleration are
    // all continuous at both ends, so the motion is picked up and set down
    // rather than switched on — and when a new glide replaces one in flight
    // (a reversal, a rail click mid-glide) it carries on from the old one's
    // speed instead of stopping dead and starting again. From rest with no
    // initial speed it is exactly the 6t^5 - 15t^4 + 10t^3 smoothstep the
    // settle has always used. `v0` is px/ms.
    //
    // This rAF is transient and ends itself; it is not a second render loop.
    // `maxMs` is longer for a jump from the progress rail, which can cross the
    // whole page: at the settle's 600ms cap that would be thousands of pixels in
    // a blink.
    const glideVelocity = (g, now) => {
        if (!g) return 0;
        if (g.t0 === null) return g.v0;                 // not yet on its first frame
        const T = g.ms, s = Math.min(1, Math.max(0, (now - g.t0) / T));
        const dh0 = -30 * s * s + 60 * s ** 3 - 30 * s ** 4;
        const dh1 = 1 - 18 * s * s + 32 * s ** 3 - 15 * s ** 4;
        return (g.from * dh0 - g.target * dh0) / T + g.v0 * dh1;   // dh3 = -dh0
    };
    const glideTo = (from, target, maxMs = SETTLE_MAX_MS, minMs = SETTLE_MIN_MS, v0 = 0, msOver = null) => {
        if (settleRaf) { cancelAnimationFrame(settleRaf); settleRaf = 0; }
        const dist = target - from;
        const ms = msOver || Math.min(maxMs, Math.max(minMs, SETTLE_MIN_MS + Math.abs(dist) * 0.8));
        // A glide that starts MOVING (a page turn has a speed from the outset)
        // takes its first step right here, one frame in, so the page answers in
        // the frame the input arrived in. Waiting for the next animation frame
        // instead cost a frame and a half: Chrome delivers a wheel event AFTER
        // that frame's callbacks, so 41-45ms from notch to movement against
        // 26 for a key. Any animation frame that lands within a few ms of that
        // step is skipped — moving twice in one frame split its motion into
        // 31px then 1px, a hitch at the start of every turn.
        // A glide from rest (the settle) starts its clock on its first frame.
        const lead = v0 ? 16.7 : 0;
        const g = glide = { from, target, ms, v0, t0: null, at: -1 };
        settling = true;
        const step = (now) => {
            if (!settling || glide !== g) return;
            if (g.t0 === null) g.t0 = now - lead;
            if (now - g.at < 8) { settleRaf = requestAnimationFrame(step); return; }
            g.at = now;
            const s = Math.min(1, Math.max(0, (now - g.t0) / ms));
            const s3 = s * s * s, s4 = s3 * s, s5 = s4 * s;
            const h3 = 10 * s3 - 15 * s4 + 6 * s5;                // to the target
            const h1 = s - 6 * s3 + 8 * s4 - 3 * s5;              // the initial speed
            // 'instant' is not optional: html carries scroll-behavior: smooth,
            // so a bare scrollTo would hand each of our frames back to the
            // browser's own easing and the two would compound.
            window.scrollTo({ top: from + dist * h3 + v0 * ms * h1, behavior: 'instant' });
            // Drive the phase from here too. Left to the scroll listener it
            // costs a frame to schedule and another for the canvas to draw it,
            // so through the whole glide the mesh trails the page it belongs to.
            const p = phaseFromScroll();
            setPhase(p);
            markRail(p);
            if (s < 1) settleRaf = requestAnimationFrame(step);
            else { settleRaf = 0; settling = false; glide = null; lastY = target; }
        };
        if (lead) step(performance.now());
        else settleRaf = requestAnimationFrame(step);
    };

    // ── Which way, not how near ──
    // The settle used to reach for the NEAREST stop within a bounded distance,
    // and past that bound it left the page where it was. Both halves read
    // badly: a stop just short of halfway was pulled BACK against the gesture,
    // and a stop past the bound was stranded between two stages. Measured on a
    // phone, three swipes out of four ended either reversed or stranded.
    //
    // It now follows the direction of travel. Once the page has moved more
    // than SNAP_COMMIT of a gap (capped at SNAP_COMMIT_MAX px) past a stop, the
    // gesture is read as "next" and completed; less than that is read as a
    // nudge and returned. So one wheel notch or a short flick turns the page,
    // a jiggle does not, and nothing is ever left between two stages.
    const SNAP_COMMIT = 0.08;
    const SNAP_COMMIT_MAX = 72;
    let lastY = window.scrollY || window.pageYOffset, dir = 0;

    const settle = () => {
        if (reduceMotion.matches || nativeSnap || bounds.length < 2) return;
        const y = window.scrollY || window.pageYOffset;
        if (insideTallStage(y)) return;     // reading a stage taller than the screen
        let prev = -Infinity, next = Infinity;
        for (const s of stopPositions()) {
            if (s <= y + 1) { if (s > prev) prev = s; }
            else if (s < next) next = s;
        }
        if (prev !== -Infinity && y - prev < 2) return;        // already resting
        let target;
        if (prev === -Infinity) target = next;
        else if (next === Infinity) target = prev;
        else {
            const commit = Math.min((next - prev) * SNAP_COMMIT, SNAP_COMMIT_MAX);
            target = dir >= 0
                ? (y - prev >= commit ? next : prev)
                : (next - y >= commit ? prev : next);
        }
        if (Math.abs(target - y) < 2) return;
        glideTo(y, target);
    };

    // When to settle. `scrollend` fires once the browser's own scrolling has
    // finished — the last wheel notch's smooth animation, a trackpad's momentum
    // — which a timer can only guess at: 180ms after the last scroll event
    // either cut a slow trackpad glide short or waited on a fast one. The timer
    // stays as the trigger where scrollend does not exist, and as a backstop
    // where it does.
    const hasScrollEnd = 'onscrollend' in window;
    const scheduleSettle = () => {
        if (settling) return;              // our own glide fires scroll events
        const y = window.scrollY || window.pageYOffset;
        if (y !== lastY) { dir = Math.sign(y - lastY); lastY = y; }
        clearTimeout(settleTimer);
        settleTimer = setTimeout(settle, hasScrollEnd ? 700 : 180);
    };
    const onScrollEnd = () => {
        if (settling) return;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(settle, 40);
    };
    // Any fresh input cancels a settle in flight, so it can never fight a user
    // who has started scrolling again.
    const cancelSettle = () => {
        settling = false;
        glide = null;
        if (settleRaf) { cancelAnimationFrame(settleRaf); settleRaf = 0; }
        clearTimeout(settleTimer);
    };

    // ── Wheel and key PAGING ──
    // The settle above corrects a scroll after it has happened: the wheel moves
    // the page natively, the browser animates that, scrollend fires, and only
    // then does a second motion carry the page to its stop. Move, pause, move
    // again — measured at 1440x900 as a 100ms dead stop in the middle of every
    // notch and 35 stalls in one trackpad swipe, with the page coming to rest
    // 0.7-1.9s after the gesture. However smooth each half is, that is lag.
    //
    // So on a desktop the wheel does not scroll the page; it TURNS it. The
    // first wheel event of a gesture starts one glide straight to the next stop
    // in its direction, and the rest of the gesture is absorbed — a trackpad's
    // momentum tail would otherwise turn three pages for one swipe. A gesture
    // is a burst of events with no gap over WHEEL_GAP_MS between them, and it
    // ends early if the direction reverses.
    //
    // A gesture earns a second page only from new intent — a reversal, a new
    // swipe, or a wheel still being spun; see onWheel. A momentum tail never
    // qualifies, however long or strong it is.
    //
    // Phones keep native snap (see above), and reduced motion keeps native
    // scrolling with no paging at all. A pinch-zoom (ctrlKey), a horizontal
    // gesture, a scroller of its own under the pointer and the command palette
    // are all left to the browser.
    const WHEEL_GAP_MS = 200;       // a pause this long ends a gesture
    const WHEEL_MIN_PX = 6;         // ...and this much delta starts one
    const WHEEL_CHAIN_AT = 0.85;    // a spinning wheel may turn again past here
    const WHEEL_NOTCH_PX = 50;      // the smallest delta read as a wheel notch
    const WHEEL_REVERSE_PX = 16;    // this much against a gesture reverses it
    const TALL_STEP = 0.82;         // inside a tall stage, page by this much of a screen

    // The stops a page turn may land on: every settle stop, plus stepping
    // stops down through any stage taller than the screen, so its bottom can be
    // read instead of being skipped by a turn to the next stage.
    const tallRange = (b, vh) => [b.top, b.top + b.height - vh];
    const insideTallStage = (y) => {
        const vh = window.innerHeight;
        return bounds.some(b => {
            if (b.height <= vh + 1) return false;
            const [a, z] = tallRange(b, vh);
            return y > a + 2 && y < z - 2;
        });
    };
    const pageStops = () => {
        const stops = stopPositions();
        const vh = window.innerHeight;
        for (const b of bounds) {
            if (b.height <= vh + 1) continue;
            const [a, z] = tallRange(b, vh);
            const n = Math.ceil((z - a) / (vh * TALL_STEP));
            for (let k = 1; k <= n; k++) stops.push(a + (z - a) * k / n);
        }
        return stops.sort((p, q) => p - q);
    };
    const stopBeyond = (y, d) => {
        let best = null;
        for (const s of pageStops()) {
            if (d > 0 ? s > y + 2 && (best === null || s < best)
                      : s < y - 2 && (best === null || s > best)) best = s;
        }
        return best;
    };

    // One page turn. A glide already heading this way counts from where it is
    // GOING, so a second turn goes one stop further rather than back to the one
    // it is passing; a reversal counts from where the page is.
    const turnPage = (d) => {
        const now = performance.now();
        const y = window.scrollY || window.pageYOffset;
        const g = glide;
        const base = g && Math.sign(g.target - y) === d ? g.target : y;
        const target = stopBeyond(base, d);
        if (target === null) return false;
        const dist = target - y;
        const ms = Math.min(760, Math.max(460, 300 + Math.abs(dist) * 0.45));
        // From rest, start at speed and ease OUT to the stop — 1.4x the average
        // speed, which never accelerates past its first frame — so the page
        // answers the input at once instead of easing in from nothing. If a
        // glide is already moving, keep the speed it has: a chained turn that
        // jumped to a fresh start speed measured as a kick (20 to 49 px/frame
        // in one frame), and a reversal turns round rather than stopping dead.
        // Only a glide that has nearly stopped is lifted to half a fresh start.
        const vNow = glideVelocity(g, now);
        const vFresh = 1.4 * dist / ms;
        const v0 = !g ? vFresh
                 : Math.sign(vNow) === d ? d * Math.max(Math.abs(vNow), 0.5 * Math.abs(vFresh))
                 : vNow;
        clearTimeout(settleTimer);
        glideTo(y, target, 0, 0, v0, ms);
        return true;
    };

    const pagingOff = () => reduceMotion.matches || nativeSnap || bounds.length < 2 ||
        !!document.querySelector('[aria-modal="true"]:not([hidden])');
    const ownScroller = (el, d) => {
        for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
            if (el.scrollHeight <= el.clientHeight + 1) continue;
            const oy = getComputedStyle(el).overflowY;
            if (oy !== 'auto' && oy !== 'scroll') continue;
            if (d > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
        }
        return false;
    };

    // Gesture state. `hist` is the recent sizes in this gesture; `decayed`
    // turns true once they have fallen well under the peak (momentum), and
    // only after that can a RISE mean a new swipe.
    let wAt = 0, wDir = 0, wAcc = 0, wPeak = 0, wTurned = false, wDecayed = false, wBack = 0;
    let wHist = [];
    const mean = (arr, from, to) => {
        let t = 0;
        for (let i = from; i < to; i++) t += arr[i];
        return t / Math.max(1, to - from);
    };
    // A wheel sends NOTCHES: every delta the same size, or a whole multiple of
    // it when the browser coalesces two (100, 100, 200, 100). A trackpad's
    // momentum changes size on every event, however slowly it decays — and a
    // hard flick stays notch-sized for a second, so size alone (the first
    // version of the spin rule) read it as a spinning wheel and turned up to
    // six pages for one swipe.
    // EXACT multiples, over six deltas: a slowly decaying tail measured four
    // consecutive deltas inside 1.5% of each other (67.1, 67.2, 67.2, 66.9).
    const notches = (arr) => {
        const last = arr.slice(-6);
        const base = Math.min(...last);
        if (last.length < 6 || base < WHEEL_NOTCH_PX) return false;
        return last.every(v => { const r = v / base; return Math.abs(r - Math.round(r)) <= 0.002; });
    };
    const startGesture = (d) => {
        wDir = d; wAcc = 0; wPeak = 0; wTurned = false; wDecayed = false; wBack = 0; wHist = [];
    };
    const onWheel = (e) => {
        if (e.ctrlKey || pagingOff()) { cancelSettle(); return; }
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
        const dy = e.deltaY * unit;
        if (!dy || Math.abs(e.deltaX * unit) > Math.abs(dy)) return;
        const d = Math.sign(dy), a = Math.abs(dy);
        if (ownScroller(e.target, d)) { cancelSettle(); return; }
        e.preventDefault();

        const now = performance.now();
        // Gaps by the event's own timestamp: events queued behind a busy main
        // thread keep their real spacing instead of arriving as one late gap
        // that reads as the start of a new gesture.
        const at = e.timeStamp > 0 ? e.timeStamp : now;
        const gap = at - wAt;
        wAt = at;
        const lastA = wHist.length ? wHist[wHist.length - 1] : 0;
        if (gap > WHEEL_GAP_MS) {
            // ...and a short gap in a tail that is still decaying, resumed at
            // no more than its last size, is the same momentum, not a swipe.
            const resumed = gap < WHEEL_GAP_MS * 3 && d === wDir && wDecayed && a <= lastA * 1.15;
            if (!resumed) startGesture(d);
        } else if (d !== wDir) {
            // Against the gesture. A trackpad's momentum tail throws the odd
            // 1px delta the wrong way; read as a reversal, it restarted the
            // gesture and the momentum after it turned the page AGAIN — four
            // pages for one flick. It reverses only once it adds up to real
            // movement.
            wBack += a;
            if (wBack < WHEEL_REVERSE_PX) return;
            startGesture(d);
            wAcc = wBack;
        } else wBack = 0;

        wHist.push(a);
        if (wHist.length > 24) wHist.shift();
        if (!wTurned) {
            wPeak = Math.max(wPeak, a);
            wAcc += a;
            if (wAcc >= WHEEL_MIN_PX) wTurned = turnPage(d) || true;
            return;
        }
        if (a < wPeak * 0.6) wDecayed = true;
        wPeak = Math.max(wPeak, a);
        const n = wHist.length;
        if (n < 9) return;
        const recent = mean(wHist, n - 3, n), before = mean(wHist, n - 9, n - 3);

        // A second page needs new intent; how big the deltas still are proves
        // nothing. This used to turn again on any delta still 70% of the peak
        // once the glide was 62% done — and a real trackpad's momentum is that
        // strong at that point, so a flick turned two pages and a long swipe
        // five. Two kinds of input qualify:
        //  - A NEW SWIPE: after the gesture has decayed, the sizes RISE again.
        //    Momentum only ever falls, so a rise is a finger. It turns at once,
        //    chained from the glide in flight.
        //  - A SPINNING WHEEL: a run of notches (above), once the glide is
        //    nearly there.
        const g = glide;
        const swipe = wDecayed && recent > before * 1.3 && a >= wPeak * 0.4;
        const spin = notches(wHist) && (!g || (now - g.t0) / g.ms >= WHEEL_CHAIN_AT);
        if (swipe || spin) {
            turnPage(d);
            wPeak = a; wDecayed = false; wHist = [];
        }
    };

    const PAGE_KEYS = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 };
    const onKey = (e) => {
        let d = PAGE_KEYS[e.key];
        if (e.key === ' ') d = e.shiftKey ? -1 : 1;
        const t = e.target;
        // Typing, and a space that would press a focused control, stay native.
        const typing = t && t.closest && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) ||
            (e.key === ' ' && t.closest('button, a, summary, [role="button"]')));
        if (!d || typing || e.altKey || e.ctrlKey || e.metaKey || pagingOff()) { cancelSettle(); return; }
        if (ownScroller(t, d)) { cancelSettle(); return; }
        e.preventDefault();
        if (!e.repeat || !glide) turnPage(d);
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('touchstart', cancelSettle, { passive: true });
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', scheduleSettle, { passive: true });
    if (hasScrollEnd) window.addEventListener('scrollend', onScrollEnd, { passive: true });

    Cleanup.add(() => {
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', measure);
        window.removeEventListener('scroll', scheduleSettle);
        window.removeEventListener('scrollend', onScrollEnd);
        window.removeEventListener('wheel', onWheel);
        window.removeEventListener('touchstart', cancelSettle);
        window.removeEventListener('keydown', onKey);
        cancelSettle();
        clearFire();
        if (window.NeuralBG) window.NeuralBG.reset();
    });

    return () => setPhase(phaseFromScroll());
}

// ── Sidebar ──

function renderSidebar(posts) {
    const sidebar = document.getElementById('feed-sidebar');
    if (!sidebar) return;

    // Collect tag frequencies
    const tagCounts = {};
    posts.forEach(p => {
        (p.tags || []).forEach(t => { tagCounts[t] = (tagCounts[t] || 0) + 1; });
    });
    const topTags = Object.entries(tagCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(e => e[0]);

    // Collections, not recent posts: the feed beside this is already sorted by
    // date, so "Recent" repeated its first five rows.
    const collections = {};
    posts.forEach(p => { if (p.collection) (collections[p.collection] ||= []).push(p); });
    const topCollections = Object.entries(collections).sort((a, b) => b[1].length - a[1].length).slice(0, 6);

    sidebar.innerHTML = `
        <section class="sidebar-card sidebar-card-profile">
            <div class="sidebar-profile-name"><svg class="logo-icon" aria-hidden="true" focusable="false"><use href="#brand-mark"/></svg> ${Utils.escapeHtml(CONFIG.author)}</div>
            <p class="sidebar-profile-bio">${Utils.escapeHtml(CONFIG.siteDescription)}</p>
            <div class="sidebar-social">
                <a href="${CONFIG.social.github}" target="_blank" rel="noopener noreferrer">GitHub</a>
                <a href="${CONFIG.social.huggingface}" target="_blank" rel="noopener noreferrer">Hugging Face</a>
                <a href="${CONFIG.social.linkedin}" target="_blank" rel="noopener noreferrer">LinkedIn</a>
                <a href="mailto:${CONFIG.social.email}">Email</a>
            </div>
        </section>
        ${topCollections.length ? `
        <section class="sidebar-card">
            <h2>Collections</h2>
            <div class="sidebar-list">${topCollections.map(([name, list]) => `<a class="sidebar-row" href="#/collection/${encodeURIComponent(name)}">
                <span>${Utils.escapeHtml(Utils.titleCase(name))}</span><span class="sidebar-count">${list.length}</span></a>`).join('')}
            <a class="sidebar-row sidebar-all" href="#/collections">All collections</a></div>
        </section>` : ''}
        ${topTags.length ? `
        <section class="sidebar-card">
            <h2>Tags</h2>
            <div class="sidebar-tags">${tagLinks(topTags)}</div>
        </section>` : ''}`;
}

// ── Image lightbox ──
//
// Single global lightbox element, lazily created. Delegates clicks from the
// container selector — any <img> inside, except those wrapped in <a>, opens
// the lightbox.
function initLightbox(containerSelector) {
    const container = document.querySelector(containerSelector);
    if (!container) return;
    let box = document.querySelector('.lightbox');
    if (!box) {
        box = document.createElement('div');
        box.className = 'lightbox';
        box.innerHTML = '<button class="lightbox-close" aria-label="Close" type="button">&times;</button><img alt="">';
        document.body.appendChild(box);
        const close = () => box.classList.remove('open');
        box.querySelector('.lightbox-close').addEventListener('click', close);
        box.addEventListener('click', (e) => { if (e.target === box) close(); });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && box.classList.contains('open')) close();
        });
    }
    const handler = (e) => {
        const img = e.target.closest('img');
        if (!img || img.closest('a') || img.closest('.feed-avatar')) return;
        e.preventDefault();
        const lb = box.querySelector('img');
        lb.src = img.src;
        lb.alt = img.alt || '';
        box.classList.add('open');
    };
    container.addEventListener('click', handler);
    Cleanup.add(() => container.removeEventListener('click', handler));
}

// ── LinkedIn-style PDF carousel ──
//
// `mountCarousel(pdfDoc, stage, opts)` builds a horizontal flex track with one
// slide per page, sized to leave a peek of the neighbours visible. The user
// drags the whole track with pointer events; on release we snap to the
// nearest slide. PDF pages are rendered lazily into their slide canvases on
// demand (current ± 1) to keep memory bounded for long documents.
async function mountCarousel(pdfDoc, stage, opts = {}) {
    const total = pdfDoc.numPages;
    const peek = opts.peek ?? 32;            // px of next slide visible past the right edge
    const gap  = opts.gap  ?? 14;
    const onChange = opts.onChange || (() => {});
    let current = 1;

    // Determine slide aspect from the first page.
    const firstPage = await pdfDoc.getPage(1);
    const fp = firstPage.getViewport({ scale: 1 });
    const aspect = fp.height / fp.width;

    // Build track + slides.
    const track = document.createElement('div');
    track.className = 'pdf-track';
    const slides = [];
    for (let i = 1; i <= total; i++) {
        const slide = document.createElement('div');
        slide.className = 'pdf-slide';
        const placeholder = document.createElement('div');
        placeholder.className = 'pdf-slide-placeholder';
        placeholder.textContent = `Page ${i}`;
        slide.appendChild(placeholder);
        const canvas = document.createElement('canvas');
        slide.appendChild(canvas);
        slide._canvas = canvas;
        slide._rendered = false;
        slide._placeholder = placeholder;
        track.appendChild(slide);
        slides.push(slide);
    }
    stage.innerHTML = '';
    stage.appendChild(track);

    // ── sizing ──
    let slideW = 0, slideH = 0, baseOffset = 0;
    function layout() {
        const stageW = stage.clientWidth || stage.getBoundingClientRect().width;
        slideW = Math.max(120, stageW - peek);
        // A portrait deck sized to the stage's WIDTH came out taller than the
        // screen — 1140px in a 900px window, so a slide could never be seen
        // whole. maxH caps it by height instead; the neighbours then show
        // either side, which is what a carousel should look like anyway.
        const maxH = typeof opts.maxH === 'function' ? opts.maxH() : opts.maxH;
        if (maxH && slideW * aspect > maxH) slideW = Math.max(120, Math.round(maxH / aspect));
        slideH = Math.round(slideW * aspect);
        for (const s of slides) {
            s.style.width  = slideW + 'px';
            s.style.height = slideH + 'px';
        }
        baseOffset = (stageW - slideW) / 2;     // centres the first slide, leaves equal peek both sides
        stage.style.height = slideH + 'px';
        applyTransform(0, false);
    }

    // ── transform helpers ──
    function offsetForIndex(i) {
        return baseOffset - i * (slideW + gap);
    }
    function applyTransform(extraDx = 0, animate = true) {
        const x = offsetForIndex(current - 1) + extraDx;
        track.style.transition = animate ? '' : 'none';
        track.style.transform = `translateX(${x}px)`;
        if (!animate) {
            // re-flow so the next paint has transition restored
            // eslint-disable-next-line no-unused-expressions
            track.offsetHeight;
            track.style.transition = '';
        }
    }

    // ── page rendering (lazy) ──
    async function renderSlide(idx) {
        const slide = slides[idx - 1];
        if (!slide || slide._rendered || slide._renderingPromise) return slide?._renderingPromise;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        slide._renderingPromise = (async () => {
            const page = await pdfDoc.getPage(idx);
            const vp1 = page.getViewport({ scale: 1 });
            const cssScale = slideW / vp1.width;
            const viewport = page.getViewport({ scale: cssScale * dpr });
            const cv = slide._canvas;
            cv.width  = Math.round(viewport.width);
            cv.height = Math.round(viewport.height);
            cv.style.width  = '100%';
            cv.style.height = '100%';
            await page.render({ canvasContext: cv.getContext('2d'), viewport }).promise;
            slide._rendered = true;
            slide._placeholder.remove();
        })();
        return slide._renderingPromise;
    }
    function renderNeighbors() {
        renderSlide(current);
        if (current > 1)     renderSlide(current - 1);
        if (current < total) renderSlide(current + 1);
    }

    function goTo(n) {
        const next = Math.min(Math.max(1, n), total);
        if (next === current) { applyTransform(0, true); return; }
        current = next;
        applyTransform(0, true);
        renderNeighbors();
        onChange(current, total);
    }

    // ── pointer drag ──
    let dragging = false, startX = 0, pointerId = null, lastDx = 0;
    function onDown(e) {
        if (e.button !== undefined && e.button !== 0) return;
        // Don't hijack clicks on overlay UI (fullscreen icon, etc).
        if (e.target.closest('a, button')) return;
        dragging = true;
        startX = e.clientX;
        lastDx = 0;
        pointerId = e.pointerId;
        try { stage.setPointerCapture(pointerId); } catch (_) {}
        stage.classList.add('dragging');
    }
    function onMove(e) {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const atStart = current === 1 && dx > 0;
        const atEnd   = current === total && dx < 0;
        const eff = (atStart || atEnd) ? dx * 0.3 : dx;
        lastDx = eff;
        applyTransform(eff, false);
    }
    function onUp() {
        if (!dragging) return;
        dragging = false;
        stage.classList.remove('dragging');
        try { stage.releasePointerCapture(pointerId); } catch (_) {}
        const stageW = stage.clientWidth;
        const threshold = Math.max(40, stageW * 0.12);
        if (Math.abs(lastDx) > threshold) {
            goTo(current + (lastDx < 0 ? 1 : -1));
        } else {
            applyTransform(0, true);
        }
    }
    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup',     onUp);
    stage.addEventListener('pointercancel', onUp);
    stage.addEventListener('dragstart', e => e.preventDefault());

    // ── responsive re-layout ──
    let rt;
    const onResize = () => {
        clearTimeout(rt);
        rt = setTimeout(() => {
            layout();
            // re-render visible slides at the new size for crispness
            for (const s of slides) { s._rendered = false; s._renderingPromise = null; }
            renderNeighbors();
        }, 200);
    };
    window.addEventListener('resize', onResize);

    layout();
    renderNeighbors();
    onChange(current, total);

    return {
        goTo,
        getCurrent: () => current,
        total,
        destroy() {
            window.removeEventListener('resize', onResize);
        }
    };
}

// ── Inline PDF Carousel ──

// A "pdf" post may point at a single image instead. It takes the same slot in
// the feed and the same #/pdf/:slug route, it is just one page rather than
// many — pdf.js would reject the file outright, so both render sites branch
// before they load the library.
const MEDIA_IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg'];
function isImageMedia(src) {
    const clean = String(src || '').split('?')[0].split('#')[0].toLowerCase();
    return MEDIA_IMAGE_EXT.some(ext => clean.endsWith(ext));
}

function initInlinePdfs() {
    document.querySelectorAll('.inline-pdf:not([data-init])').forEach(container => {
        container.setAttribute('data-init', '1');
        const pdfPath = container.dataset.pdf;
        const slug = container.dataset.slug;

        // Use IntersectionObserver to lazy-load
        const observer = new IntersectionObserver(async (entries) => {
            if (!entries[0].isIntersecting) return;
            observer.disconnect();

            // One page, no carousel, no library.
            if (isImageMedia(pdfPath)) {
                container.innerHTML = `
                    <div class="inline-pdf-stage inline-pdf-single">
                        <img src="${Utils.escapeHtml(pdfPath)}" alt="" loading="lazy">
                    </div>
                    <a href="#/pdf/${slug}" class="inline-pdf-fullscreen" title="Fullscreen">&#x26F6;</a>`;
                container.style.position = 'relative';
                return;
            }

            try {
                const pdfjsLib = await LibLoader.loadPdfJs();
                const pdfDoc = await pdfjsLib.getDocument(pdfPath).promise;
                const totalPages = pdfDoc.numPages;

                const dotsHtml = totalPages <= 12
                    ? `<div class="inline-pdf-dots">${Array.from({length: totalPages}, (_, i) =>
                        `<span class="inline-pdf-dot${i === 0 ? ' active' : ''}"></span>`).join('')}</div>`
                    : '';

                container.innerHTML = `
                    <div class="inline-pdf-stage"></div>
                    <span class="inline-pdf-page-indicator">1 / ${totalPages}</span>
                    <a href="#/pdf/${slug}" class="inline-pdf-fullscreen" title="Fullscreen">&#x26F6;</a>
                    ${dotsHtml}`;
                // The indicator + fullscreen pills are siblings of the stage so
                // they sit visually on the carousel without absorbing pointer events.
                container.style.position = 'relative';
                const stage = container.querySelector('.inline-pdf-stage');
                const indicator = container.querySelector('.inline-pdf-page-indicator');
                const dots = container.querySelectorAll('.inline-pdf-dot');

                const carousel = await mountCarousel(pdfDoc, stage, {
                    peek: 32, gap: 14,
                    // In a feed a portrait deck ran ~1000px a card; one screen
                    // of feed should show more than one slide of one post.
                    maxH: () => Math.min(600, window.innerHeight * 0.7),
                    onChange: (n) => {
                        indicator.textContent = `${n} / ${totalPages}`;
                        dots.forEach((d, i) => d.classList.toggle('active', i === n - 1));
                    },
                });

                Cleanup.add(() => { carousel.destroy(); pdfDoc.destroy(); });

            } catch (err) {
                container.innerHTML = `<div class="inline-pdf-error">Could not load PDF preview</div>`;
            }
        }, { rootMargin: '300px' });

        observer.observe(container);
        Cleanup.add(() => observer.disconnect());
    });
}

/* ============================================
   Phase 4: Post View (enhanced)
   ============================================ */

async function renderPostPage({ slug }) {
    const app = document.getElementById('app');
    app.innerHTML = '<div class="post-layout"><div class="post-view"><div class="loading-state"><div class="spinner"></div></div></div></div>';

    // A README can take seconds. If the reader has moved on by then, this page must
    // not draw itself over the one they are on.
    let left = false;
    Cleanup.add(() => { left = true; });

    // A deck has no words of its own here: its page is the viewer. Asked for as a
    // post, it used to be called missing.
    const entry = (await ContentService.getPosts(true)).find(p => p.slug === slug);
    if (left) return;
    if (!entry) return renderNotFound(slug, 'Post');
    if (entry.type === 'pdf' && !entry.file) { window.location.replace(postHref(entry)); return; }

    const post = await ContentService.getPost(slug);
    if (left) return;
    if (!post) return renderOffline();

    // Load highlight.js
    const hljs = await LibLoader.loadHighlightJs();

    // Configure marked with YouTube auto-embed, heading anchors, mermaid, tables
    const tocItems = [];
    try { await configureMarked({ hljs, tocItems, slug }); } catch (e) { if (!left) renderOffline(); return; }

    if (left) return;

    // SEO / sharing tags for this post
    Head.set({
        title: post.title,
        description: post.description || '',
        image: post.image ? new URL(post.image, SITE_ORIGIN + '/').href : '',
        type: 'article',
        publishedDate: post.date,
    });
    Head.setJsonLd({
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: post.title,
        datePublished: post.date,
        author: { '@type': 'Person', name: CONFIG.author },
        description: post.description || '',
        image: post.image ? [new URL(post.image, SITE_ORIGIN + '/').href] : undefined,
        keywords: (post.tags || []).join(', '),
        articleSection: post.category || undefined,
        url: SITE_ORIGIN + '/#/post/' + slug,
    });

    // Run math extraction *before* marked, KaTeX render *after*.
    const withMath = MathExtractor.extract(post.body);
    let rawHtml = marked.parse(withMath);
    // External-source content (repo READMEs) is sanitized with DOMPurify
    // before being injected — it contained user-written HTML we don't trust.
    if (post.type === 'repo') {
        try {
            const DOMPurify = await LibLoader.loadPurify();
            rawHtml = DOMPurify.sanitize(rawHtml, {
                ADD_TAGS: ['span'], // allow KaTeX placeholder spans
                ADD_ATTR: ['data-id', 'data-mermaid'],
                FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
            });
        } catch (e) {
            // Never shown unchecked: what a README holds is not ours to trust.
            if (!left) renderOffline();
            return;
        }
    }
    const htmlContent = dropRepeatedTitle(await MathExtractor.render(rawHtml), post.title);
    const readTime = Utils.readingTime(post.body);
    const tags = (post.tags || []).map(t =>
        `<a class="tag tag-primary" href="#/tag/${encodeURIComponent(t)}">${Utils.escapeHtml(t.replace(/-/g, ' '))}</a>`
    ).join('');

    const coverHtml = post.image
        ? `<img class="post-cover" src="${post.image}" alt="${Utils.escapeHtml(post.title)}" onerror="this.style.display='none'">`
        : '';

    // Media embed in post
    const mediaHtml = (post.media && post.media.url) ? renderMediaEmbed(post.media) : '';

    // A repo page is a README; the thing itself is one click away, so that click is
    // a button, and its one-line description stands in when the README cannot load.
    const isRepo = post.type === 'repo' && post.repo;

    // Table of Contents
    let tocHtml = '';
    if (tocItems.length > 2) {
        tocHtml = `<aside class="toc" id="toc">
            <div class="toc-header">Contents</div>
            <nav>${tocItems.map(item =>
                `<a href="#/post/${slug}#${item.id}" class="toc-link toc-level-${item.level}" data-id="${item.id}">${Utils.escapeHtml(item.text)}</a>`
            ).join('')}</nav></aside>`;
    }

    const allPosts = await ContentService.getPosts();
    if (left) return;

    // Prev / next navigation
    // Within the feed this post belongs to: a blog post's neighbour is a blog post.
    const linearList = allPosts.filter(p => p.type !== 'doc' && postKind(p) === postKind(post));
    const myIdx = linearList.findIndex(p => p.slug === slug);
    const prev = myIdx > 0 ? linearList[myIdx - 1] : null;
    const next = myIdx >= 0 && myIdx < linearList.length - 1 ? linearList[myIdx + 1] : null;
    // The same collection first, then the same subject, then shared tags. The first
    // three that matched ANY of them were simply the three newest. Not the two
    // neighbours, which are linked just above.
    const mine = new Set(post.tags || []);
    const closeness = p => (p.collection && p.collection === post.collection ? 6 : 0)
        + (p.category && p.category === post.category ? 3 : 0)
        + (p.tags || []).filter(t => mine.has(t)).length;
    const related = allPosts
        .filter(p => p !== prev && p !== next && p.slug !== slug && p.type !== 'doc')
        .map(p => [closeness(p), p]).filter(([n]) => n > 1)
        .sort((a, b) => b[0] - a[0]).slice(0, 3).map(([, p]) => p);

    const prevNextHtml = (prev || next) ? `
        <nav class="post-prev-next" aria-label="Previous and next post">
            ${prev ? `<a class="post-prev" href="${postHref(prev)}">
                <span class="post-prev-next-label">${ICON.chevronLeft} Newer</span>
                <span class="post-prev-next-title">${Utils.escapeHtml(prev.title)}</span>
            </a>` : '<div></div>'}
            ${next ? `<a class="post-next" href="${postHref(next)}">
                <span class="post-prev-next-label">Older ${ICON.chevronRight}</span>
                <span class="post-prev-next-title">${Utils.escapeHtml(next.title)}</span>
            </a>` : '<div></div>'}
        </nav>` : '';

    // Share + edit-on-github action bar
    const postUrl = `${SITE_ORIGIN}/#/post/${slug}`;
    const shareLinks = {
        linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(postUrl)}`,
    };
    const editPath = post.file
        ? `https://github.com/${CONFIG.github.username}/${CONFIG.github.repo}/edit/${CONFIG.github.branch}/${CONFIG.contentPath}/posts/${post.file}`
        : null;
    const actionBarHtml = `
        <div class="post-actions" role="toolbar" aria-label="Post actions">
            <button class="post-action-btn" id="post-share-copy" type="button" title="Copy link">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                Copy link
            </button>
            <a class="post-action-btn" href="${shareLinks.linkedin}" target="_blank" rel="noopener noreferrer" title="Share on LinkedIn">Share on LinkedIn</a>
            ${editPath ? `<a class="post-action-btn" href="${editPath}" target="_blank" rel="noopener noreferrer" title="Edit this page on GitHub">Edit on GitHub</a>` : ''}
        </div>`;

    const relatedHtml = related.length > 0 ? `
        <div class="related-posts">
            <h2>Related</h2>
            <div class="related-grid">
                ${related.map(r => `<a href="${postHref(r)}" class="related-card">
                    <span class="related-date">${kindLabel(r)} ${Utils.formatDate(r.date)}</span>
                    <h3>${Utils.escapeHtml(r.title)}</h3>
                </a>`).join('')}
            </div>
        </div>` : '';

    app.innerHTML = `
        <div class="post-layout">
            <article class="post-view">
                <header class="post-header${post.image ? '' : ' has-art'}">
                    <div class="page-head-words">
                    <a href="${feedOf(post).href}" class="post-back">${ICON.chevronLeft} ${feedOf(post).label}</a>
                    <h1 class="post-title">${Utils.escapeHtml(post.title)}</h1>
                    <div class="post-meta-bar">
                        ${kindLabel(post)}
                        <time datetime="${Utils.escapeHtml(post.date || '')}">${Utils.formatDate(post.date)}</time>
                        <span>${readTime}</span>
                        ${post.category ? `<a href="#/category/${encodeURIComponent(post.category)}">${Utils.escapeHtml(Utils.titleCase(post.category))}</a>` : ''}
                    </div>
                    ${isRepo ? `<p class="post-lead">${Utils.escapeHtml(post.description || '')}</p>
                    <a href="${Utils.escapeHtml(post.repo)}" class="btn btn-primary btn-sm post-source" target="_blank" rel="noopener noreferrer">Open on ${repoHost(post.repo)} ${ICON.external}</a>` : ''}
                    </div>
                    ${post.image ? '' : artBox(artForPost(post)).box}
                </header>
                ${coverHtml}
                ${mediaHtml}
                <div class="post-content">${htmlContent}</div>
                ${tags ? `<div class="post-tags">${tags}</div>` : ''}
                ${actionBarHtml}
                ${prevNextHtml}
                ${relatedHtml}
            </article>
            ${tocHtml}
        </div>
        ${tocItems.length > 2 ? '<button class="toc-mobile-toggle" type="button" id="toc-mobile-toggle" aria-label="Show table of contents">Contents</button>' : ''}
    `;
    document.body.classList.toggle('has-toc', tocItems.length > 2);
    setupArt(app.querySelector('.art'));

    // Wire copy-link button
    const copyBtn = document.getElementById('post-share-copy');
    if (copyBtn) {
        copyBtn.addEventListener('click', () => {
            navigator.clipboard.writeText(postUrl)
                .then(() => showToast('Link copied!', 'success'))
                .catch(() => showToast('Copy failed', 'error'));
        });
    }

    // Mobile TOC toggle
    const tocToggle = document.getElementById('toc-mobile-toggle');
    const tocEl = document.querySelector('.toc');
    if (tocToggle && tocEl) {
        tocToggle.addEventListener('click', () => {
            const open = tocEl.getAttribute('data-mobile-open') === '1';
            tocEl.setAttribute('data-mobile-open', open ? '0' : '1');
        });
        // Tap outside to close
        document.addEventListener('click', (e) => {
            if (!tocEl.contains(e.target) && e.target !== tocToggle) {
                tocEl.setAttribute('data-mobile-open', '0');
            }
        });
        Cleanup.add(() => document.body.classList.remove('has-toc'));
    } else {
        Cleanup.add(() => document.body.classList.remove('has-toc'));
    }

    // Render mermaid diagrams
    renderMermaidBlocks('.post-content');

    setupReading(document.querySelector('.post-content'), tocItems);

    // Scroll to anchor if hash has one (e.g. #/post/slug#heading-id)
    const anchor = window.location.hash.split('#').pop();
    if (anchor && anchor !== slug) {
        const el = document.getElementById(anchor);
        if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth' }), 100);
    }
}

/* ============================================
   Phase 5: Full-page PDF Viewer
   ============================================ */

// A README opens with its own name as an H1, directly under the page's title
// — the same words twice, the second one larger. Drop it when it is the first
// thing with any text and says what the title says; a wrapper it leaves empty
// (the usual <div align="center">) goes with it.
function dropRepeatedTitle(html, title) {
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const t = document.createElement('template');
    t.innerHTML = html;
    const h1 = t.content.querySelector('h1');
    if (!h1 || norm(h1.textContent) !== norm(title)) return html;
    const before = [...t.content.querySelectorAll('p, ul, ol, table, pre, blockquote, h2, h3')]
        .some(el => (el.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING) && el.textContent.trim());
    if (before) return html;
    let gone = h1;
    while (gone.parentNode && gone.parentNode !== t.content && gone.parentNode.textContent.trim() === gone.textContent.trim()
           && !gone.parentNode.querySelector('img')) gone = gone.parentNode;
    gone.remove();
    return t.innerHTML;
}

async function renderPdfPage({ slug }) {
    const app = document.getElementById('app');
    const posts = await ContentService.getPosts(true);
    const post = posts.find(p => p.slug === slug);

    if (post) Head.set({ title: post.title, description: post.description, type: 'article' });

    if (!post || !post.pdf) {
        renderNotFound(slug, 'Deck');
        return;
    }

    const header = `
        <header class="pdf-viewer-header">
            <a href="${feedOf(post).href}" class="post-back">${ICON.chevronLeft} ${feedOf(post).label}</a>
            <div class="pdf-viewer-bar">
                <h1 class="pdf-viewer-title">${Utils.escapeHtml(post.title)}</h1>
                <a href="${Utils.escapeHtml(post.pdf)}" download class="btn btn-sm btn-secondary">${ICON.arrowDown} Download</a>
            </div>
        </header>`;

    // Single-image media: same header and download, no pager and no thumbnails.
    if (isImageMedia(post.pdf)) {
        app.innerHTML = `
        <div class="pdf-viewer">
            ${header}
            <div class="pdf-stage pdf-stage-image">
                <img src="${Utils.escapeHtml(post.pdf)}" alt="${Utils.escapeHtml(post.title)}">
            </div>
        </div>`;
        return;
    }

    app.innerHTML = `
    <div class="pdf-viewer">
        ${header}
        <div class="pdf-stage" id="pdf-stage">
            <div class="pdf-loading" id="pdf-loading"><div class="spinner"></div><p class="loading-text">Loading PDF...</p></div>
            <div class="pdf-canvas-wrap" id="pdf-canvas-wrap" style="display:none;">
                <canvas id="pdf-canvas"></canvas>
            </div>
        </div>
        <div class="pdf-controls" id="pdf-controls" style="display:none;">
            <span class="pdf-page-info" id="pdf-page-info">Slide 1 of 1</span>
        </div>
        <div class="pdf-thumbnails" id="pdf-thumbs"></div>
    </div>`;

    try {
        const pdfjsLib = await LibLoader.loadPdfJs();
        const pdfDoc = await pdfjsLib.getDocument(post.pdf).promise;
        const totalPages = pdfDoc.numPages;
        const thumbCanvases = [];

        Cleanup.add(() => pdfDoc.destroy());

        // The dedicated viewer is just a bigger version of the inline carousel:
        // hide the loading spinner + the legacy single-canvas wrap, mount the
        // multi-slide track straight into .pdf-stage.
        document.getElementById('pdf-loading').style.display = 'none';
        document.getElementById('pdf-canvas-wrap').style.display = 'none';
        document.getElementById('pdf-controls').style.display = 'flex';

        const stage = document.getElementById('pdf-stage');
        const carousel = await mountCarousel(pdfDoc, stage, {
            peek: 56, gap: 20,
            // Header, pager and thumbnails stay on screen with the slide.
            maxH: () => Math.max(360, window.innerHeight - 345),
            onChange: (n) => {
                document.getElementById('pdf-page-info').textContent = `Slide ${n} of ${totalPages}`;
                thumbCanvases.forEach((tc, i) => tc.parentElement.classList.toggle('active', i === n - 1));
                if (thumbCanvases[n - 1]) {
                    thumbCanvases[n - 1].parentElement.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
                }
            },
        });
        Cleanup.add(() => carousel.destroy());

        async function renderThumb(num) {
            const page = await pdfDoc.getPage(num);
            const vp = page.getViewport({ scale: 0.18 });
            const wrap = document.createElement('div');
            wrap.className = 'pdf-thumb';
            wrap.addEventListener('click', () => carousel.goTo(num));
            const tc = document.createElement('canvas');
            tc.width = vp.width; tc.height = vp.height;
            await page.render({ canvasContext: tc.getContext('2d'), viewport: vp }).promise;
            wrap.appendChild(tc);
            document.getElementById('pdf-thumbs').appendChild(wrap);
            thumbCanvases.push(tc);
        }

        const keyHandler = (e) => {
            if (Router.currentRoute !== '/pdf/:slug') { document.removeEventListener('keydown', keyHandler); return; }
            const cur = carousel.getCurrent();
            if (['ArrowLeft','ArrowUp','PageUp'].includes(e.key))   { e.preventDefault(); carousel.goTo(cur - 1); }
            if (['ArrowRight','ArrowDown','PageDown'].includes(e.key)) { e.preventDefault(); carousel.goTo(cur + 1); }
            if (e.key === 'Home') carousel.goTo(1);
            if (e.key === 'End')  carousel.goTo(totalPages);
        };
        document.addEventListener('keydown', keyHandler);
        Cleanup.add(() => document.removeEventListener('keydown', keyHandler));

        for (let i = 1; i <= totalPages; i++) {
            await renderThumb(i);
            if (i === 1 && thumbCanvases[0]) thumbCanvases[0].parentElement.classList.add('active');
        }

    } catch (err) {
        document.getElementById('pdf-loading').innerHTML = `<div class="pdf-error"><h3>Could not load PDF</h3><p>${Utils.escapeHtml(err.message)}</p></div>`;
    }
}

/* ============================================
   Phase 6: GitHub API + Admin + Editor + Upload
   ============================================ */

// UTF-8 safe base64 encode (replaces deprecated unescape(encodeURIComponent(...)))
function b64EncodeUtf8(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

// Read file → base64 (no data: prefix)
function fileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const r = reader.result;
            const idx = r.indexOf(',');
            resolve(idx >= 0 ? r.slice(idx + 1) : r);
        };
        reader.onerror = () => reject(new Error('Read failed'));
        reader.readAsDataURL(file);
    });
}

// Surface a useful error from a GitHub API response.
async function ghError(r, defaultMsg) {
    let detail = defaultMsg || `GitHub API ${r.status}`;
    try {
        const e = await r.json();
        if (e && e.message) detail = e.message;
        if (r.status === 403 && r.headers.get('X-RateLimit-Remaining') === '0') {
            const reset = +r.headers.get('X-RateLimit-Reset');
            const waitS = reset ? Math.max(0, reset - Math.floor(Date.now() / 1000)) : 60;
            detail = `Rate-limited — retry in ${Math.ceil(waitS / 60)} min`;
        }
        if (r.status === 422) detail = `${detail} (file may already exist or path invalid)`;
    } catch { /* swallow */ }
    return new Error(detail);
}

const GitHubAPI = {
    GITHUB_FILE_LIMIT: 100 * 1024 * 1024, // 100 MB hard ceiling
    UPLOAD_WARN_LIMIT: 25 * 1024 * 1024,  // warn at 25 MB

    getToken() { return localStorage.getItem('gh_token') || ''; },
    setToken(t) { localStorage.setItem('gh_token', t); },
    clearToken() { localStorage.removeItem('gh_token'); },
    isAuthenticated() { return !!this.getToken(); },
    headers() {
        return {
            'Authorization': `token ${this.getToken()}`,
            'Accept': 'application/vnd.github.v3+json',
            'Content-Type': 'application/json',
        };
    },

    async getFile(path) {
        const r = await fetch(
            `https://api.github.com/repos/${CONFIG.github.username}/${CONFIG.github.repo}/contents/${path}?ref=${CONFIG.github.branch}`,
            { headers: this.headers() }
        );
        if (r.status === 404) return null;
        if (!r.ok) throw await ghError(r, 'getFile failed');
        const d = await r.json();
        return { content: atob(d.content.replace(/\n/g, '')), sha: d.sha };
    },

    async putFile(path, content, message, sha) {
        const body = { message, content: b64EncodeUtf8(content), branch: CONFIG.github.branch };
        if (sha) body.sha = sha;
        const r = await fetch(
            `https://api.github.com/repos/${CONFIG.github.username}/${CONFIG.github.repo}/contents/${path}`,
            { method: 'PUT', headers: this.headers(), body: JSON.stringify(body) }
        );
        if (!r.ok) throw await ghError(r, 'Save failed');
        return r.json();
    },

    // Binary upload with size validation and optional progress callback (0..1).
    async uploadBinary(path, file, message, onProgress) {
        if (file.size > this.GITHUB_FILE_LIMIT) {
            throw new Error(`File too large (${(file.size / 1024 / 1024).toFixed(1)} MB). GitHub limit is 100 MB.`);
        }
        if (onProgress) onProgress(0.05);
        const b64 = await fileToBase64(file);
        if (onProgress) onProgress(0.4);

        // If file already exists, fetch its sha so PUT can overwrite.
        let existingSha = null;
        try {
            const existing = await this.getFile(path);
            if (existing) existingSha = existing.sha;
        } catch { /* probably 404, fine */ }

        const body = { message, content: b64, branch: CONFIG.github.branch };
        if (existingSha) body.sha = existingSha;

        const r = await fetch(
            `https://api.github.com/repos/${CONFIG.github.username}/${CONFIG.github.repo}/contents/${path}`,
            { method: 'PUT', headers: this.headers(), body: JSON.stringify(body) }
        );
        if (!r.ok) throw await ghError(r, 'Upload failed');
        if (onProgress) onProgress(1);
        return r.json();
    },

    async deleteFile(path, sha, message) {
        const r = await fetch(
            `https://api.github.com/repos/${CONFIG.github.username}/${CONFIG.github.repo}/contents/${path}`,
            { method: 'DELETE', headers: this.headers(), body: JSON.stringify({ message, sha, branch: CONFIG.github.branch }) }
        );
        if (!r.ok) throw await ghError(r, 'Delete failed');
    }
};

// ── Admin ──

function renderAdminLogin() {
    document.getElementById('app').innerHTML = `
        <div class="admin-auth">
            <h2>Admin Access</h2>
            <p>Enter your GitHub Personal Access Token.<br>Stored only in your browser's localStorage.</p>
            <div class="form-group"><label class="form-label">GitHub Token</label>
                <input type="password" class="form-input" id="admin-token" placeholder="ghp_xxxxxxxxxxxx"></div>
            <button class="btn btn-primary" id="admin-login-btn" style="width:100%;">Sign In</button>
            <p style="margin-top:16px;font-size:0.8rem;color:var(--color-text-muted);">Requires <code>repo</code> scope.</p>
        </div>`;

    async function doLogin() {
        const btn = document.getElementById('admin-login-btn');
        const t = document.getElementById('admin-token').value.trim();
        if (!t) { showToast('Enter a token', 'error'); return; }
        btn.disabled = true;
        btn.textContent = 'Verifying...';
        try {
            // Validate token against GitHub API before saving
            const r = await fetch(`https://api.github.com/repos/${CONFIG.github.username}/${CONFIG.github.repo}`, {
                headers: { 'Authorization': `token ${t}`, 'Accept': 'application/vnd.github.v3+json' }
            });
            if (r.status === 401) { showToast('Invalid token — check your PAT', 'error'); return; }
            if (r.status === 404) { showToast('Repo not found — check token scope (needs repo)', 'error'); return; }
            if (!r.ok) { showToast(`GitHub API error: ${r.status}`, 'error'); return; }
            GitHubAPI.setToken(t);
            renderAdminDashboard();
        } catch (e) {
            showToast('Connection error: ' + e.message, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'Sign In'; }
        }
    }

    document.getElementById('admin-login-btn').addEventListener('click', doLogin);
    document.getElementById('admin-token').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
}

async function renderAdminDashboard() {
    if (!GitHubAPI.isAuthenticated()) { renderAdminLogin(); return; }
    // Admin is noindex by nature but still owes Head.set a call: without one
    // the tab keeps whatever public route came before it.
    Head.set({ title: 'Admin', description: 'Post management.' });
    const app = document.getElementById('app');
    app.innerHTML = `
        <div class="admin-container">
            <div class="admin-header">
                <h1>Dashboard</h1>
                <div style="display:flex;gap:8px;">
                    <a href="#/admin/new" class="btn btn-primary btn-sm">+ New Post</a>
                    <a href="#/admin/upload" class="btn btn-secondary btn-sm">Upload</a>
                    <button class="btn btn-ghost btn-sm" id="admin-logout">Sign Out</button>
                </div>
            </div>
            <div class="admin-tabs">
                <button class="admin-tab active" data-tab="posts">Posts</button>
                <button class="admin-tab" data-tab="files">Files</button>
            </div>
            <div id="admin-tab-content"><div class="loading-state"><div class="spinner"></div></div></div>
        </div>`;

    document.getElementById('admin-logout').addEventListener('click', () => { GitHubAPI.clearToken(); showToast('Signed out'); renderAdminLogin(); });
    document.querySelectorAll('.admin-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            if (tab.dataset.tab === 'posts') loadAdminPosts();
            if (tab.dataset.tab === 'files') loadAdminFiles();
        });
    });
    await loadAdminPosts();
}

async function loadAdminPosts() {
    const c = document.getElementById('admin-tab-content');
    c.innerHTML = '<div class="loading-state"><div class="spinner"></div></div>';
    try {
        ContentService.invalidateCache();
        const posts = await ContentService.getPosts(true);
        if (!posts.length) { c.innerHTML = '<div class="empty-state"><h3>No posts</h3><a href="#/admin/new" class="btn btn-primary" style="margin-top:12px;">+ New Post</a></div>'; return; }
        c.innerHTML = `<div class="admin-posts-list">${posts.map(p => `
            <div class="admin-post-item">
                <div class="admin-post-info"><h4>${Utils.escapeHtml(p.title)}${p.draft ? ' <span style="color:var(--color-warning);font-size:0.8rem;">(draft)</span>' : ''}</h4>
                    <p>${Utils.formatDate(p.date)} &middot; ${p.type}${p.category ? ' &middot; ' + p.category : ''}</p></div>
                <div class="admin-post-actions">
                    <a href="#/admin/edit/${p.slug}" class="btn btn-ghost btn-sm">Edit</a>
                    <button class="btn btn-ghost btn-sm" data-delete="${p.slug}" style="color:var(--color-danger);">Delete</button>
                </div>
            </div>`).join('')}</div>`;
        c.querySelectorAll('[data-delete]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!confirm(`Delete "${btn.dataset.delete}"?`)) return;
                try { await deletePost(btn.dataset.delete); showToast('Deleted', 'success'); loadAdminPosts(); }
                catch (e) { showToast('Delete failed: ' + e.message, 'error'); }
            });
        });
    } catch (e) { c.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${e.message}</p></div>`; }
}

async function deletePost(slug) {
    const f = await GitHubAPI.getFile(`${CONFIG.contentPath}/posts.json`);
    if (!f) throw new Error('Manifest not found');
    const m = JSON.parse(f.content);
    const idx = m.posts.findIndex(p => p.slug === slug);
    if (idx === -1) throw new Error('Not in manifest');
    const post = m.posts[idx];
    if (post.file) {
        const mf = await GitHubAPI.getFile(`${CONFIG.contentPath}/posts/${post.file}`);
        if (mf) await GitHubAPI.deleteFile(`${CONFIG.contentPath}/posts/${post.file}`, mf.sha, `Delete: ${post.title}`);
    }
    m.posts.splice(idx, 1);
    await GitHubAPI.putFile(`${CONFIG.contentPath}/posts.json`, JSON.stringify(m, null, 2), `Remove ${post.title}`, f.sha);
    ContentService.invalidateCache();
}

async function loadAdminFiles() {
    const c = document.getElementById('admin-tab-content');
    c.innerHTML = '<div class="loading-state"><div class="spinner"></div></div>';
    try {
        const r = await fetch(`https://api.github.com/repos/${CONFIG.github.username}/${CONFIG.github.repo}/contents/${CONFIG.uploadsPath}`, { headers: GitHubAPI.headers() });
        const items = r.ok ? await r.json() : [];
        let all = [];
        for (const item of (Array.isArray(items) ? items : [])) {
            if (item.type === 'dir') {
                const sr = await fetch(item.url, { headers: GitHubAPI.headers() });
                if (sr.ok) all = all.concat((await sr.json()).filter(f => f.type === 'file' && f.name !== '.gitkeep'));
            } else if (item.type === 'file' && item.name !== '.gitkeep') all.push(item);
        }
        if (!all.length) { c.innerHTML = '<div class="empty-state"><h3>No files</h3><a href="#/admin/upload" class="btn btn-primary" style="margin-top:12px;">Upload</a></div>'; return; }
        c.innerHTML = `<div class="admin-posts-list">${all.map(f => `
            <div class="admin-post-item"><div class="admin-post-info"><h4>${Utils.escapeHtml(f.name)}</h4><p>${f.path} &middot; ${(f.size/1024).toFixed(1)} KB</p></div>
                <div class="admin-post-actions"><button class="btn btn-ghost btn-sm" onclick="navigator.clipboard.writeText('${f.path}');showToast('Copied!');">Copy Path</button></div></div>`).join('')}</div>`;
    } catch (e) { c.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${e.message}</p></div>`; }
}

// ── Editor (with draft, media, repo fields) ──

async function renderEditorPage({ slug } = {}) {
    if (!GitHubAPI.isAuthenticated()) { renderAdminLogin(); return; }
    const isEdit = !!slug;
    Head.set({ title: isEdit ? 'Edit post' : 'New post', description: 'Post editor.' });
    let post = null, existingBody = '';
    if (isEdit) {
        post = await ContentService.getPost(slug);
        if (!post) { showToast('Not found', 'error'); window.location.hash = '#/admin'; return; }
        existingBody = post.body || '';
    }

    const app = document.getElementById('app');
    app.innerHTML = `
    <div class="editor-container">
        <div class="editor-toolbar">
            <div class="editor-toolbar-left"><a href="#/admin" class="btn btn-ghost btn-sm">${ICON.chevronLeft} Dashboard</a><span style="color:var(--color-text-muted);font-size:0.9rem;">${isEdit ? 'Edit' : 'New'} Post</span></div>
            <div class="editor-toolbar-right"><button class="btn btn-primary btn-sm" id="editor-save">${isEdit ? 'Update' : 'Publish'}</button></div>
        </div>
        <div class="editor-meta">
            <div class="form-group"><label class="form-label">Title</label><input type="text" class="form-input" id="ed-title" value="${isEdit ? Utils.escapeHtml(post.title) : ''}"></div>
            <div class="form-group"><label class="form-label">Slug</label><input type="text" class="form-input" id="ed-slug" value="${isEdit ? slug : ''}" ${isEdit ? 'readonly' : ''}></div>
            <div class="form-group"><label class="form-label">Description</label><input type="text" class="form-input" id="ed-desc" value="${isEdit ? Utils.escapeHtml(post.description||'') : ''}"></div>
            <div class="form-group"><label class="form-label">Category</label><input type="text" class="form-input" id="ed-cat" value="${isEdit ? Utils.escapeHtml(post.category||'') : ''}"></div>
            <div class="form-group"><label class="form-label">Tags (comma separated)</label><input type="text" class="form-input" id="ed-tags" value="${isEdit && post.tags ? post.tags.join(', ') : ''}"></div>
            <div class="form-group"><label class="form-label">Cover Image Path</label><input type="text" class="form-input" id="ed-image" value="${isEdit ? Utils.escapeHtml(post.image||'') : ''}"></div>
            <div class="form-group"><label class="form-label">Type</label>
                <select class="form-select" id="ed-type">
                    <option value="article" ${!isEdit || post.type === 'article' ? 'selected' : ''}>Article</option>
                    <option value="pdf" ${isEdit && post.type === 'pdf' ? 'selected' : ''}>PDF</option>
                    <option value="repo" ${isEdit && post.type === 'repo' ? 'selected' : ''}>Repo</option>
                    <option value="doc" ${isEdit && post.type === 'doc' ? 'selected' : ''}>Doc</option>
                </select></div>
            <div class="form-group"><label class="form-label">Kind (which tab does this appear in?)</label>
                <select class="form-select" id="ed-kind">
                    <option value="blog" ${(!isEdit || (post.kind || (post.type === 'repo' ? 'project' : 'blog')) === 'blog') ? 'selected' : ''}>Blog post</option>
                    <option value="project" ${(isEdit && (post.kind === 'project' || (!post.kind && post.type === 'repo'))) ? 'selected' : ''}>Project (showcase)</option>
                </select></div>
            <div class="form-group"><label class="form-label">Collection (groups posts as a series)</label>
                <input type="text" class="form-input" id="ed-collection" placeholder="e.g. intro-to-ml" value="${isEdit && post.collection ? Utils.escapeHtml(post.collection) : ''}"></div>
            <div class="form-group"><label class="form-label">Order (within collection)</label>
                <input type="number" class="form-input" id="ed-order" placeholder="1" value="${isEdit && post.order != null ? post.order : ''}"></div>
            <div class="form-group"><label class="form-label" style="display:flex;align-items:center;gap:8px;">
                <input type="checkbox" id="ed-featured" ${isEdit && post.featured ? 'checked' : ''}> Featured (pin to top)</label></div>
            <div class="form-group"><label class="form-label" style="display:flex;align-items:center;gap:8px;">
                <input type="checkbox" id="ed-draft" ${isEdit && post.draft ? 'checked' : ''}> Draft (hidden from feed)</label></div>
            <div class="form-group" id="ed-pdf-group" style="${isEdit && post.type === 'pdf' ? '' : 'display:none;'}">
                <label class="form-label">PDF File</label>
                <input type="text" class="form-input" id="ed-pdf" placeholder="uploads/pdfs/file.pdf" value="${isEdit && post.pdf ? Utils.escapeHtml(post.pdf) : ''}">
                <div class="editor-pdf-upload" id="ed-pdf-upload">
                    <div>&#128196; Click or drop a PDF here to upload</div>
                    <div class="editor-pdf-upload-state" id="ed-pdf-upload-state"></div>
                    <div class="editor-pdf-upload-progress" id="ed-pdf-upload-progress" style="display:none;">
                        <div class="editor-pdf-upload-progress-bar" id="ed-pdf-upload-bar" style="width:0%;"></div>
                    </div>
                    <input type="file" id="ed-pdf-file" accept="application/pdf" hidden>
                </div></div>
            <div class="form-group" id="ed-repo-group" style="${isEdit && post.type === 'repo' ? '' : 'display:none;'}">
                <label class="form-label">Repo URL</label><input type="text" class="form-input" id="ed-repo" placeholder="https://github.com/user/repo" value="${isEdit && post.repo ? Utils.escapeHtml(post.repo) : ''}"></div>
            <div class="form-group" id="ed-media-group">
                <label class="form-label">Media Embed</label>
                <select class="form-select" id="ed-media-type" style="margin-bottom:8px;">
                    <option value="none" ${!isEdit || !post.media ? 'selected' : ''}>None</option>
                    <option value="youtube" ${isEdit && post.media?.type === 'youtube' ? 'selected' : ''}>YouTube</option>
                    <option value="audio" ${isEdit && post.media?.type === 'audio' ? 'selected' : ''}>Audio</option>
                    <option value="gif" ${isEdit && post.media?.type === 'gif' ? 'selected' : ''}>GIF</option>
                </select>
                <input type="text" class="form-input" id="ed-media-url" placeholder="Media URL" value="${isEdit && post.media?.url ? Utils.escapeHtml(post.media.url) : ''}" style="${isEdit && post.media ? '' : 'display:none;'}">
            </div>
        </div>
        <div class="editor-split" id="ed-split">
            <div class="editor-pane">
                <div class="editor-pane-header">
                    <span>Markdown</span>
                    <div class="md-toolbar" id="md-toolbar">
                        <button type="button" class="md-btn" data-action="bold" title="Bold (Ctrl+B)"><b>B</b></button>
                        <button type="button" class="md-btn" data-action="italic" title="Italic (Ctrl+I)"><i>I</i></button>
                        <button type="button" class="md-btn" data-action="strikethrough" title="Strikethrough"><s>S</s></button>
                        <span class="md-sep"></span>
                        <button type="button" class="md-btn" data-action="h2" title="Heading 2">H2</button>
                        <button type="button" class="md-btn" data-action="h3" title="Heading 3">H3</button>
                        <span class="md-sep"></span>
                        <button type="button" class="md-btn" data-action="link" title="Link">&#128279;</button>
                        <button type="button" class="md-btn" data-action="image" title="Image">&#128247;</button>
                        <button type="button" class="md-btn" data-action="code" title="Inline Code">&lt;/&gt;</button>
                        <button type="button" class="md-btn" data-action="codeblock" title="Code Block">&#9635;</button>
                        <span class="md-sep"></span>
                        <button type="button" class="md-btn" data-action="ul" title="Bullet List">&#8226;</button>
                        <button type="button" class="md-btn" data-action="ol" title="Numbered List">1.</button>
                        <button type="button" class="md-btn" data-action="quote" title="Blockquote">&#8221;</button>
                        <button type="button" class="md-btn" data-action="table" title="Table">&#9638;</button>
                        <button type="button" class="md-btn" data-action="hr" title="Horizontal Rule">&#8213;</button>
                        <span class="md-sep"></span>
                        <button type="button" class="md-btn md-btn-mermaid" data-action="mermaid" title="Mermaid Diagram">&#9672; Mermaid</button>
                    </div>
                </div>
                <textarea class="editor-textarea" id="ed-body">${existingBody}</textarea>
            </div>
            <div class="editor-pane"><div class="editor-pane-header"><span>Preview</span></div><div class="editor-preview post-content" id="ed-preview"></div></div>
        </div>
    </div>`;

    // Type field toggles
    const typeEl = document.getElementById('ed-type');
    typeEl.addEventListener('change', () => {
        document.getElementById('ed-pdf-group').style.display = typeEl.value === 'pdf' ? '' : 'none';
        document.getElementById('ed-repo-group').style.display = typeEl.value === 'repo' ? '' : 'none';
        document.getElementById('ed-split').style.display = typeEl.value === 'repo' ? 'none' : '';
    });
    if (isEdit && post.type === 'repo') document.getElementById('ed-split').style.display = 'none';

    // Media type toggle
    document.getElementById('ed-media-type').addEventListener('change', (e) => {
        document.getElementById('ed-media-url').style.display = e.target.value === 'none' ? 'none' : '';
    });

    // PDF inline upload — drag/drop or click
    const pdfDrop  = document.getElementById('ed-pdf-upload');
    const pdfInput = document.getElementById('ed-pdf-file');
    const pdfPathInput = document.getElementById('ed-pdf');
    const pdfState = document.getElementById('ed-pdf-upload-state');
    const pdfProg  = document.getElementById('ed-pdf-upload-progress');
    const pdfBar   = document.getElementById('ed-pdf-upload-bar');

    if (pdfDrop) {
        pdfDrop.addEventListener('click', (e) => {
            // ignore clicks on the path input itself
            if (e.target.tagName === 'INPUT') return;
            pdfInput.click();
        });
        pdfDrop.addEventListener('dragover', (e) => { e.preventDefault(); pdfDrop.classList.add('drag-over'); });
        pdfDrop.addEventListener('dragleave', () => pdfDrop.classList.remove('drag-over'));
        pdfDrop.addEventListener('drop', (e) => {
            e.preventDefault();
            pdfDrop.classList.remove('drag-over');
            if (e.dataTransfer.files[0]) handlePdfUpload(e.dataTransfer.files[0]);
        });
        pdfInput.addEventListener('change', (e) => {
            if (e.target.files[0]) handlePdfUpload(e.target.files[0]);
        });
    }

    async function handlePdfUpload(file) {
        if (file.type && file.type !== 'application/pdf') {
            showToast('Not a PDF', 'error'); return;
        }
        const sizeMb = (file.size / 1024 / 1024).toFixed(1);
        if (file.size > GitHubAPI.GITHUB_FILE_LIMIT) {
            showToast(`File too large (${sizeMb} MB) — GitHub limit 100 MB`, 'error');
            return;
        }
        if (file.size > GitHubAPI.UPLOAD_WARN_LIMIT) {
            showToast(`Large file (${sizeMb} MB) — upload may take a while`, 'info');
        }
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const path = `${CONFIG.uploadsPath}/pdfs/${safeName}`;
        pdfState.textContent = `Uploading ${safeName} (${sizeMb} MB)…`;
        pdfState.style.color = 'var(--color-text-secondary)';
        pdfProg.style.display = '';
        pdfBar.style.width = '0%';
        try {
            await GitHubAPI.uploadBinary(path, file, `Upload PDF: ${safeName}`,
                (frac) => { pdfBar.style.width = `${Math.round(frac * 100)}%`; });
            pdfPathInput.value = path;
            pdfState.innerHTML = `Uploaded &#10004; <code>${Utils.escapeHtml(path)}</code>`;
            pdfState.style.color = 'var(--color-success)';
            showToast('PDF uploaded', 'success');
        } catch (e) {
            pdfState.textContent = `Upload failed: ${e.message}`;
            pdfState.style.color = 'var(--color-danger)';
            showToast(`Upload failed: ${e.message}`, 'error');
        }
    }

    // Auto slug
    if (!isEdit) {
        document.getElementById('ed-title').addEventListener('input', (e) => {
            document.getElementById('ed-slug').value = Utils.slugify(e.target.value);
        });
    }

    // Markdown toolbar actions
    const edBody = document.getElementById('ed-body');
    document.getElementById('md-toolbar').addEventListener('click', (e) => {
        const btn = e.target.closest('.md-btn');
        if (!btn) return;
        const action = btn.dataset.action;
        const ta = edBody;
        const start = ta.selectionStart, end = ta.selectionEnd;
        const sel = ta.value.substring(start, end);
        let insert = '', cursorOffset = 0;

        switch (action) {
            case 'bold':    insert = `**${sel || 'bold text'}**`; cursorOffset = sel ? 0 : -2; break;
            case 'italic':  insert = `*${sel || 'italic text'}*`; cursorOffset = sel ? 0 : -1; break;
            case 'strikethrough': insert = `~~${sel || 'text'}~~`; cursorOffset = sel ? 0 : -2; break;
            case 'h2':      insert = `\n## ${sel || 'Heading 2'}\n`; break;
            case 'h3':      insert = `\n### ${sel || 'Heading 3'}\n`; break;
            case 'link':    insert = `[${sel || 'link text'}](url)`; cursorOffset = sel ? -1 : -4; break;
            case 'image':   insert = `![${sel || 'alt text'}](image-url)`; cursorOffset = sel ? -1 : -10; break;
            case 'code':    insert = `\`${sel || 'code'}\``; cursorOffset = sel ? 0 : -1; break;
            case 'codeblock': insert = `\n\`\`\`\n${sel || 'code here'}\n\`\`\`\n`; cursorOffset = sel ? 0 : -5; break;
            case 'ul':      insert = `\n- ${sel || 'list item'}\n`; break;
            case 'ol':      insert = `\n1. ${sel || 'list item'}\n`; break;
            case 'quote':   insert = `\n> ${sel || 'quote'}\n`; break;
            case 'hr':      insert = `\n---\n`; break;
            case 'table':
                insert = `\n| Column 1 | Column 2 | Column 3 |\n| -------- | -------- | -------- |\n| Cell 1   | Cell 2   | Cell 3   |\n| Cell 4   | Cell 5   | Cell 6   |\n`;
                break;
            case 'mermaid':
                insert = `\n\`\`\`mermaid\n${sel || 'graph TD\n    A[Start] --> B{Decision}\n    B -->|Yes| C[Result 1]\n    B -->|No| D[Result 2]'}\n\`\`\`\n`;
                break;
            default: return;
        }

        ta.focus();
        ta.setRangeText(insert, start, end, 'end');
        if (cursorOffset) ta.selectionStart = ta.selectionEnd = ta.selectionEnd + cursorOffset;
        ta.dispatchEvent(new Event('input'));
    });

    // Keyboard shortcuts in editor
    edBody.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'b') {
            e.preventDefault();
            document.querySelector('.md-btn[data-action="bold"]').click();
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'i') {
            e.preventDefault();
            document.querySelector('.md-btn[data-action="italic"]').click();
        }
        // Tab key inserts 4 spaces instead of changing focus
        if (e.key === 'Tab') {
            e.preventDefault();
            const s = edBody.selectionStart, end = edBody.selectionEnd;
            edBody.setRangeText('    ', s, end, 'end');
            edBody.dispatchEvent(new Event('input'));
        }
    });

    // ── Draft autosave ──
    // Snapshots all editor fields to localStorage every 2s of inactivity.
    // On load, if a draft exists for this slug (or the "new" key), offer it.
    const DRAFT_KEY = `editor_draft:${isEdit ? slug : '__new'}`;
    function captureDraft() {
        return {
            ts: Date.now(),
            title: document.getElementById('ed-title')?.value || '',
            slug: document.getElementById('ed-slug')?.value || '',
            description: document.getElementById('ed-desc')?.value || '',
            category: document.getElementById('ed-cat')?.value || '',
            tags: document.getElementById('ed-tags')?.value || '',
            image: document.getElementById('ed-image')?.value || '',
            type: document.getElementById('ed-type')?.value || 'article',
            collection: document.getElementById('ed-collection')?.value || '',
            kind: document.getElementById('ed-kind')?.value || 'blog',
            order: document.getElementById('ed-order')?.value || '',
            featured: document.getElementById('ed-featured')?.checked || false,
            draft: document.getElementById('ed-draft')?.checked || false,
            pdf: document.getElementById('ed-pdf')?.value || '',
            repo: document.getElementById('ed-repo')?.value || '',
            mediaType: document.getElementById('ed-media-type')?.value || 'none',
            mediaUrl: document.getElementById('ed-media-url')?.value || '',
            body: document.getElementById('ed-body')?.value || '',
        };
    }
    const saveDraft = Utils.debounce(() => {
        try {
            const d = captureDraft();
            // Don't save empty drafts.
            if (!d.title && !d.body) return;
            localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
        } catch {}
    }, 2000);

    // Restore prompt: if there's a draft newer than what we just rendered, offer it.
    try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (raw) {
            const d = JSON.parse(raw);
            const ageMin = Math.round((Date.now() - (d.ts || 0)) / 60000);
            const currentBody = document.getElementById('ed-body').value;
            if (d.body && d.body !== currentBody) {
                const restore = confirm(`A local draft from ~${ageMin} min ago exists. Restore it?`);
                if (restore) {
                    document.getElementById('ed-title').value = d.title;
                    document.getElementById('ed-slug').value = d.slug;
                    document.getElementById('ed-desc').value = d.description;
                    document.getElementById('ed-cat').value = d.category;
                    document.getElementById('ed-tags').value = d.tags;
                    document.getElementById('ed-image').value = d.image;
                    document.getElementById('ed-type').value = d.type;
                    document.getElementById('ed-type').dispatchEvent(new Event('change'));
                    document.getElementById('ed-collection').value = d.collection;
                    if (document.getElementById('ed-kind') && d.kind) document.getElementById('ed-kind').value = d.kind;
                    document.getElementById('ed-order').value = d.order;
                    document.getElementById('ed-featured').checked = d.featured;
                    document.getElementById('ed-draft').checked = d.draft;
                    document.getElementById('ed-pdf').value = d.pdf;
                    document.getElementById('ed-repo').value = d.repo;
                    document.getElementById('ed-media-type').value = d.mediaType;
                    document.getElementById('ed-media-type').dispatchEvent(new Event('change'));
                    document.getElementById('ed-media-url').value = d.mediaUrl;
                    document.getElementById('ed-body').value = d.body;
                }
            }
        }
    } catch {}

    // Listen on every input in the editor for autosave.
    document.querySelector('.editor-container').addEventListener('input', saveDraft);
    document.querySelector('.editor-container').addEventListener('change', saveDraft);

    // Live preview with full rendering (highlight.js, mermaid, YouTube, tables)
    const textarea = document.getElementById('ed-body');
    const preview = document.getElementById('ed-preview');
    let _editorHljs = null;
    async function updatePreview() {
        if (!_editorHljs) {
            try { _editorHljs = await LibLoader.loadHighlightJs(); } catch (e) { _editorHljs = null; }
        }
        await configureMarked({ hljs: _editorHljs });
        await renderMarkdownInto(preview, textarea.value || '*Start typing...*');
        renderMermaidBlocks('#ed-preview');
    }
    textarea.addEventListener('input', Utils.debounce(updatePreview, 400));
    updatePreview();

    // Save
    document.getElementById('editor-save').addEventListener('click', async () => {
        const title = document.getElementById('ed-title').value.trim();
        const postSlug = document.getElementById('ed-slug').value.trim();
        if (!title || !postSlug) { showToast('Title and slug required', 'error'); return; }

        const desc = document.getElementById('ed-desc').value.trim();
        const cat = document.getElementById('ed-cat').value.trim();
        const tags = document.getElementById('ed-tags').value.trim().split(',').map(t => t.trim()).filter(Boolean);
        const image = document.getElementById('ed-image').value.trim();
        const type = document.getElementById('ed-type').value;
        const draft = document.getElementById('ed-draft').checked;
        const featured = document.getElementById('ed-featured').checked;
        const kind = document.getElementById('ed-kind')?.value || 'blog';
        const collection = document.getElementById('ed-collection').value.trim();
        const orderRaw = document.getElementById('ed-order').value.trim();
        const order = orderRaw ? parseInt(orderRaw, 10) : null;
        const pdfPath = document.getElementById('ed-pdf').value.trim();
        const repoUrl = document.getElementById('ed-repo').value.trim();
        const mediaType = document.getElementById('ed-media-type').value;
        const mediaUrl = document.getElementById('ed-media-url').value.trim();
        const body = textarea.value;
        const date = isEdit ? post.date : new Date().toISOString().split('T')[0];
        const fileName = `${postSlug}.md`;

        const entry = { slug: postSlug, title, description: desc, date, category: cat, tags, image, type, draft };
        if (type !== 'repo') entry.file = fileName;
        if (type === 'pdf' && pdfPath) entry.pdf = pdfPath;
        if (type === 'repo' && repoUrl) entry.repo = repoUrl;
        if (mediaType !== 'none' && mediaUrl) entry.media = { type: mediaType, url: mediaUrl };
        if (featured) entry.featured = true;
        if (collection) entry.collection = collection;
        if (order != null && !Number.isNaN(order)) entry.order = order;
        if (kind && kind !== 'blog') entry.kind = kind;

        try {
            document.getElementById('editor-save').disabled = true;
            document.getElementById('editor-save').textContent = 'Saving...';

            // Save markdown file (skip for repo type)
            if (type !== 'repo') {
                const fm = ['---', `title: "${title}"`, `description: "${desc}"`, `date: "${date}"`, `category: "${cat}"`,
                    `tags: [${tags.map(t => `"${t}"`).join(', ')}]`, image ? `image: "${image}"` : null,
                    `type: "${type}"`, type === 'pdf' && pdfPath ? `pdf: "${pdfPath}"` : null, `draft: ${draft}`, '---'].filter(Boolean).join('\n');
                let mdSha = null;
                if (isEdit) { const ex = await GitHubAPI.getFile(`${CONFIG.contentPath}/posts/${fileName}`); if (ex) mdSha = ex.sha; }
                await GitHubAPI.putFile(`${CONFIG.contentPath}/posts/${fileName}`, `${fm}\n\n${body}`, `${isEdit ? 'Update' : 'Add'}: ${title}`, mdSha);
            }

            // Update manifest
            const mf = await GitHubAPI.getFile(`${CONFIG.contentPath}/posts.json`);
            let manifest = { posts: [] }, mSha = null;
            if (mf) { manifest = JSON.parse(mf.content); mSha = mf.sha; }
            const idx = manifest.posts.findIndex(p => p.slug === postSlug);
            if (idx >= 0) manifest.posts[idx] = entry; else manifest.posts.push(entry);
            await GitHubAPI.putFile(`${CONFIG.contentPath}/posts.json`, JSON.stringify(manifest, null, 2), `Manifest: ${title}`, mSha);

            ContentService.invalidateCache();
            try { localStorage.removeItem(DRAFT_KEY); } catch {}
            showToast(isEdit ? 'Updated!' : 'Published!', 'success');
            window.location.hash = '#/admin';
        } catch (e) {
            showToast('Save failed: ' + e.message, 'error');
            document.getElementById('editor-save').disabled = false;
            document.getElementById('editor-save').textContent = isEdit ? 'Update' : 'Publish';
        }
    });
}

// ── Upload page ──

function renderUploadPage() {
    if (!GitHubAPI.isAuthenticated()) { renderAdminLogin(); return; }
    Head.set({ title: 'Upload', description: 'Image and PDF uploads.' });
    document.getElementById('app').innerHTML = `
    <div class="editor-container">
        <div class="editor-toolbar"><div class="editor-toolbar-left"><a href="#/admin" class="btn btn-ghost btn-sm">${ICON.chevronLeft} Dashboard</a><span style="color:var(--color-text-muted);font-size:0.9rem;">Upload Files</span></div></div>
        <div class="form-row" style="margin-bottom:24px;">
            <div><h3 style="margin-bottom:16px;">Images</h3>
                <div class="file-upload-area" id="img-area"><div class="file-upload-icon">&#128247;</div><p><strong>Drop images here</strong> or click</p><input type="file" id="img-input" accept="image/*" multiple hidden></div>
                <div class="uploaded-files" id="img-list"></div></div>
            <div><h3 style="margin-bottom:16px;">PDFs</h3>
                <div class="file-upload-area" id="pdf-area"><div class="file-upload-icon">&#128196;</div><p><strong>Drop PDFs here</strong> or click</p><input type="file" id="pdf-input" accept=".pdf" multiple hidden></div>
                <div class="uploaded-files" id="pdf-list"></div></div>
        </div></div>`;

    function setup(areaId, inputId, listId, subdir) {
        const area = document.getElementById(areaId), input = document.getElementById(inputId), list = document.getElementById(listId);
        area.addEventListener('click', () => input.click());
        area.addEventListener('dragover', e => { e.preventDefault(); area.classList.add('drag-over'); });
        area.addEventListener('dragleave', () => area.classList.remove('drag-over'));
        area.addEventListener('drop', e => { e.preventDefault(); area.classList.remove('drag-over'); handle(e.dataTransfer.files); });
        input.addEventListener('change', e => handle(e.target.files));
        async function handle(files) {
            for (const file of files) {
                const name = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
                const path = `${CONFIG.uploadsPath}/${subdir}/${name}`;
                const item = document.createElement('div'); item.className = 'uploaded-file';
                const sizeMb = (file.size / 1024 / 1024).toFixed(1);
                item.innerHTML = `
                    <span>${Utils.escapeHtml(name)} <span style="color:var(--color-text-muted);font-size:0.8em;">(${sizeMb} MB)</span></span>
                    <span class="upload-status" style="color:var(--color-text-muted);">uploading...</span>
                    <div class="editor-pdf-upload-progress"><div class="editor-pdf-upload-progress-bar" style="width:0%;"></div></div>`;
                list.appendChild(item);
                if (file.size > GitHubAPI.UPLOAD_WARN_LIMIT) {
                    showToast(`Large file (${sizeMb} MB) — upload may take a while`, 'info');
                }
                const status = item.querySelector('.upload-status');
                const bar = item.querySelector('.editor-pdf-upload-progress-bar');
                try {
                    await GitHubAPI.uploadBinary(path, file, `Upload ${subdir}: ${name}`,
                        (frac) => { bar.style.width = `${Math.round(frac * 100)}%`; });
                    item.innerHTML = `<span>${Utils.escapeHtml(name)}</span>
                        <button class="uploaded-file-remove" data-path="${Utils.escapeHtml(path)}">Copy Path</button>`;
                    item.querySelector('button').addEventListener('click', () => {
                        navigator.clipboard.writeText(path).then(() => showToast('Copied!', 'success'));
                    });
                    showToast(`Uploaded: ${name}`, 'success');
                } catch (e) {
                    status.textContent = e.message || 'failed';
                    status.style.color = 'var(--color-danger)';
                    bar.style.background = 'var(--color-danger)';
                }
            }
        }
    }
    setup('img-area', 'img-input', 'img-list', 'images');
    setup('pdf-area', 'pdf-input', 'pdf-list', 'pdfs');
}

/* ============================================
   Phase 6b: Collections (post series)
   ============================================ */

// A series is read from its first part; anything else is a set, newest first.
// `order` decides which: the legal corpora and the models carry none, and used
// to open numbered 1 to 21 from the oldest, as if they were chapters.
const isSeries = list => list.some(p => p.order != null);
function sortCollection(list) {
    return isSeries(list)
        ? list.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || new Date(a.date) - new Date(b.date))
        : list.sort((a, b) => new Date(b.date) - new Date(a.date));
}

async function renderCollectionsIndex() {
    const sub = 'Sets of related work, and series to read in order.';
    Head.set({ title: 'Collections', description: sub });
    const app = document.getElementById('app');
    const posts = await ContentService.getPosts();
    if (ContentService.failed) return renderOffline();

    const groups = new Map();
    posts.forEach(p => {
        // The site's own guide is under Docs, not among the work.
        if (!p.collection || p.type === 'doc') return;
        if (!groups.has(p.collection)) groups.set(p.collection, []);
        groups.get(p.collection).push(p);
    });
    const rows = [...groups].sort((a, b) => b[1].length - a[1].length);
    // One pile each, the biggest at the back.
    const cols = Math.ceil(Math.sqrt(rows.length)), lanes = Math.ceil(rows.length / (cols || 1));
    const cells = Array.from({ length: cols * lanes }, (_, i) => [i % cols, Math.floor(i / cols)]).sort((a, b) => a[0] + a[1] - b[0] - b[1]);
    const blocks = rows.flatMap(([name, list], i) => list.map(p => ({ name, col: cells[i][0], lane: cells[i][1], shape: postFormat(p) })));
    const map = rows.length ? { cols, lanes, items: blocks.map(({ col, lane, shape }) => ({ col, lane, shape })) } : null;

    app.innerHTML = `
        <div class="page">
            ${pageHead({ title: 'Collections', sub: rows.length ? sub : 'No collections yet. Add a <code>collection</code> field to a post to start one.', art: map && mapBox(map) })}
            <div class="row-list">
                ${rows.map(([name, list]) => {
                    sortCollection(list);
                    return `<a class="collection-card row" data-name="${Utils.escapeHtml(name)}" href="#/collection/${encodeURIComponent(name)}">
                        <span class="row-side">${countOf(list)}</span>
                        <span class="row-main">
                            <h2>${Utils.escapeHtml(Utils.titleCase(name))}</h2>
                            <p>${list.slice(0, 3).map(p => Utils.escapeHtml(p.title)).join(' &middot; ')}${list.length > 3 ? ` <span class="row-more">and ${list.length - 3} more</span>` : ''}</p>
                        </span>
                    </a>`;
                }).join('')}
            </div>
        </div>`;
    if (map) setupMap(map, {
        keys: blocks.map(b => b.name),
        about: (k) => ({ href: `#/collection/${encodeURIComponent(k)}`, title: Utils.titleCase(k), side: countOf(groups.get(k)) }),
        list: app.querySelector('.row-list'), row: '.row', keyOf: (r) => r.dataset.name,
    });
}

async function renderCollectionDetail({ slug }) {
    const posts = await ContentService.getPosts();
    const list = sortCollection(posts.filter(p => p.collection === slug));
    if (!list.length) return renderNotFound(slug, 'Collection');
    // Without this the title, description, canonical and JSON-LD from whatever
    // route came before are still in <head>. Every route that renders into #app
    // owes Head.set a call.
    const name = Utils.titleCase(slug);
    const series = isSeries(list);
    const sub = series ? `${countOf(list)}, in reading order.` : `${countOf(list)}, newest first.`;
    Head.set({ title: name, description: `${name}: ${sub}` });
    renderListPage({
        back: { href: '#/collections', label: 'Collections' },
        kicker: series ? 'Series' : 'Collection', title: name, sub, posts: list, numbered: series, art: artForList(slug, list),
    });
}

/* ============================================
   Phase 6d: Tag & Category index pages
   ============================================ */

async function renderTagPage({ slug }) {
    const posts = (await ContentService.getPosts()).filter(p => (p.tags || []).includes(slug));
    renderTaxonomyPage('Tag', slug, posts);
}

async function renderCategoryPage({ slug }) {
    const posts = (await ContentService.getPosts()).filter(p => p.category === slug);
    renderTaxonomyPage('Topic', slug, posts);
}

function renderTaxonomyPage(kind, slug, posts) {
    if (!posts.length) return renderNotFound(slug, kind);
    const name = Utils.titleCase(slug);
    Head.set({ title: name, description: `${countOf(posts)} on ${name.toLowerCase()}, newest first.` });
    // Back to the feed they all came from, or to Projects when it is a mix.
    renderListPage({
        back: posts.every(p => postKind(p) === 'blog') ? feedOf(posts[0]) : { href: '#/projects', label: 'Projects' },
        kicker: kind, title: name, sub: posts.length > 1 ? `${countOf(posts)}, newest first.` : `${countOf(posts)}.`, posts, art: artForList(slug, posts),
    });
}

// Tag, topic and collection pages: every entry on one page as short rows. No
// covers and no decks, which is what made 28 entries 6,600px tall and started
// pdf.js for a list; the feed is where those belong.
function renderListPage({ back, kicker, title, sub, posts, numbered, art }) {
    document.getElementById('app').innerHTML = `
        <div class="page">
            ${pageHead({ back, kicker, title, sub, art: artBox(art) })}
            <div class="row-list">
                ${posts.map((p, i) => `<a class="feed-item row" href="${postHref(p)}">
                    <span class="row-side">${numbered ? `<span class="row-num">${i + 1}</span>` : ''}${kindLabel(p)}<time datetime="${Utils.escapeHtml(p.date || '')}">${Utils.formatDate(p.date)}</time></span>
                    <span class="row-main">
                        <h2 class="feed-item-title">${Utils.escapeHtml(p.title)}</h2>
                        <p>${Utils.escapeHtml(p.description || '')}</p>
                    </span>
                </a>`).join('')}
            </div>
        </div>`;
    setupArt(document.querySelector('.art'));
}

/* ============================================
   Phase 6c: Docs (GitHub-Pages style)
   ============================================ */

async function renderDocsPage({ slug } = {}) {
    const app = document.getElementById('app');
    const posts = await ContentService.getPosts();
    if (ContentService.failed) return renderOffline();
    const docs = posts.filter(p => p.type === 'doc');
    Head.set({ title: 'Docs', description: 'Documentation and tutorials.' });

    if (docs.length === 0) {
        app.innerHTML = `<div class="collection-detail">
            <a href="#/" class="post-back">${ICON.chevronLeft} Home</a>
            <h1>Documentation</h1>
            <p class="collection-desc">No docs yet. Add a post with <code>type: "doc"</code> to start writing.</p>
        </div>`;
        return;
    }

    // Group docs by collection (sidebar sections)
    const groups = new Map();
    docs.forEach(d => {
        const g = d.collection || 'General';
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(d);
    });
    for (const list of groups.values()) {
        list.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    }

    const target = slug ? docs.find(d => d.slug === slug) : docs[0];
    if (!target) return renderNotFound(slug, 'Doc');

    Head.set({
        title: target.title || 'Docs',
        description: target.description || 'Documentation and tutorials.',
    });

    app.innerHTML = `
        <div class="docs-layout">
            <button class="docs-mobile-toggle" type="button" id="docs-nav-toggle">All docs</button>
            <aside class="docs-sidebar" id="docs-sidebar">
                ${[...groups.entries()].map(([name, list]) => `
                    <h4>${Utils.escapeHtml(Utils.titleCase(name))}</h4>
                    ${list.map(d => `
                        <a class="${d.slug === target.slug ? 'active' : ''}" href="#/docs/${d.slug}">
                            ${Utils.escapeHtml(d.title)}
                        </a>`).join('')}
                `).join('')}
            </aside>
            <div class="docs-main">
            ${pageHead({ title: target.title, sub: Utils.escapeHtml(target.description || ''), art: artBox('deck') })}
            <article class="docs-content post-content" id="docs-content">
                <div class="loading-state"><div class="spinner"></div></div>
            </article>
            </div>
            <aside class="toc" id="docs-toc" aria-label="On this page" hidden>
                <div class="toc-header">On this page</div>
                <nav id="docs-toc-nav"></nav>
            </aside>
        </div>
        <button class="toc-mobile-toggle" type="button" id="toc-mobile-toggle" aria-label="Show on-page contents" hidden>Contents</button>
    `;

    // Wire mobile docs-sidebar toggle + backdrop
    const navToggle = document.getElementById('docs-nav-toggle');
    const sidebar = document.getElementById('docs-sidebar');
    if (navToggle && sidebar) {
        const backdrop = document.createElement('div');
        backdrop.className = 'docs-sidebar-backdrop';
        document.body.appendChild(backdrop);
        Cleanup.add(() => backdrop.remove());

        const openSidebar = () => {
            sidebar.setAttribute('data-mobile-open', '1');
            backdrop.classList.add('visible');
        };
        const closeSidebar = () => {
            sidebar.setAttribute('data-mobile-open', '0');
            backdrop.classList.remove('visible');
        };

        navToggle.addEventListener('click', () => {
            sidebar.getAttribute('data-mobile-open') === '1' ? closeSidebar() : openSidebar();
        });
        backdrop.addEventListener('click', closeSidebar);
    }

    // Load and render the target doc
    let left = false;
    Cleanup.add(() => { left = true; });
    const post = await ContentService.getPost(target.slug);
    if (left) return;
    if (!post) return renderOffline();

    // Same configureMarked path as posts so headings are slugged into a TOC.
    const hljs = await LibLoader.loadHighlightJs();
    const docTocItems = [];
    try { await configureMarked({ hljs, tocItems: docTocItems }); } catch (e) { if (!left) renderOffline(); return; }
    if (left) return;
    const body = document.getElementById('docs-content');
    await renderMarkdownInto(body, post.body);
    body.innerHTML = dropRepeatedTitle(body.innerHTML, target.title);
    setupArt(document.querySelector('.docs-layout .art'));
    renderMermaidBlocks('#docs-content');

    // Populate the on-this-page TOC if the doc has enough headings.
    if (docTocItems.length > 1) {
        const tocAside = document.getElementById('docs-toc');
        const tocNav = document.getElementById('docs-toc-nav');
        tocNav.innerHTML = docTocItems.map(item =>
            `<a href="#/docs/${target.slug}#${item.id}" class="toc-link toc-level-${item.level}" data-id="${item.id}">${Utils.escapeHtml(item.text)}</a>`
        ).join('');
        tocAside.removeAttribute('hidden');
        document.body.classList.add('has-toc');
        Cleanup.add(() => document.body.classList.remove('has-toc'));
        const tocToggle = document.getElementById('toc-mobile-toggle');
        if (tocToggle) {
            tocToggle.removeAttribute('hidden');
            tocToggle.addEventListener('click', () => {
                const open = tocAside.getAttribute('data-mobile-open') === '1';
                tocAside.setAttribute('data-mobile-open', open ? '0' : '1');
            });
        }
    }
    setupReading(document.getElementById('docs-content'), docTocItems);
}

/* ============================================
   Phase 7: Route Registration & Init
   ============================================ */

Router.add('/', renderLandingPage);
Router.add('/projects', renderProjectsPage);
Router.add('/blog', renderBlogPage);
Router.add('/post/:slug', renderPostPage);
Router.add('/pdf/:slug', renderPdfPage);
Router.add('/collections', renderCollectionsIndex);
Router.add('/collection/:slug', renderCollectionDetail);
Router.add('/tag/:slug', renderTagPage);
Router.add('/category/:slug', renderCategoryPage);
Router.add('/docs', renderDocsPage);
Router.add('/docs/:slug', renderDocsPage);
Router.add('/admin', renderAdminDashboard);
Router.add('/admin/new', renderEditorPage);
Router.add('/admin/edit/:slug', renderEditorPage);
Router.add('/admin/upload', renderUploadPage);

/* ============================================
   Phase 9: Command Palette (⌘K)
   ============================================ */

const CommandPalette = (() => {
    let overlay = null, input = null, results = null;
    let items = [], activeIdx = -1;

    function build() {
        if (overlay) return;
        overlay = document.createElement('div');
        overlay.id = 'cmd-palette-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'Command palette');
        overlay.hidden = true;
        overlay.innerHTML = `
            <div class="cmd-palette">
                <div class="cmd-palette-header">
                    <svg class="cmd-palette-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>
                    <input type="text" class="cmd-palette-input" placeholder="Search posts, docs, tags…" autocomplete="off" spellcheck="false">
                    <kbd class="cmd-palette-esc">esc</kbd>
                </div>
                <div class="cmd-palette-results" role="listbox"></div>
                <div class="cmd-palette-footer">
                    <span><kbd>↑↓</kbd> navigate</span>
                    <span><kbd>⏎</kbd> open</span>
                    <span><kbd>esc</kbd> close</span>
                </div>
            </div>`;
        input = overlay.querySelector('.cmd-palette-input');
        results = overlay.querySelector('.cmd-palette-results');
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
        overlay.querySelector('.cmd-palette-esc').addEventListener('click', close);
        input.addEventListener('input', () => render(input.value));
        input.addEventListener('keydown', e => {
            if (e.key === 'Escape') { e.preventDefault(); close(); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
            else if (e.key === 'Enter') { e.preventDefault(); selectActive(); }
        });
        document.body.appendChild(overlay);
    }

    async function open() {
        build();
        overlay.hidden = false;
        document.body.classList.add('cmd-open');
        setTimeout(() => { input.focus(); input.select(); }, 10);
        const posts = await ContentService.getPosts();
        render(input.value, posts);
    }

    function close() {
        if (!overlay) return;
        overlay.hidden = true;
        document.body.classList.remove('cmd-open');
        input.value = '';
        results.innerHTML = '';
        items = [];
        activeIdx = -1;
    }

    function render(query, allPosts) {
        const posts = allPosts || ContentService._cache || [];
        const q = query.trim().toLowerCase();
        const filtered = q
            ? posts.filter(p =>
                (p.title || '').toLowerCase().includes(q) ||
                (p.description || '').toLowerCase().includes(q) ||
                (p.tags || []).some(t => t.toLowerCase().includes(q)) ||
                (p.category || '').toLowerCase().includes(q))
            : posts.slice(0, 8);

        items = [];
        let html = '';
        const docs = filtered.filter(p => p.type === 'doc').slice(0, 4);
        const others = filtered.filter(p => p.type !== 'doc').slice(0, 6);

        const iconFor = p => p.type === 'pdf' ? '📄' : p.type === 'repo' ? '📦' : p.type === 'doc' ? '📖' : '📝';
        const hrefFor = p => p.type === 'pdf' ? `#/pdf/${p.slug}` : p.type === 'doc' ? `#/docs/${p.slug}` : `#/post/${p.slug}`;

        const row = p => {
            const idx = items.length;
            items.push({ href: hrefFor(p) });
            return `<div class="cmd-item" data-idx="${idx}" role="option">
                <span class="cmd-item-icon">${iconFor(p)}</span>
                <span class="cmd-item-body">
                    <span class="cmd-item-title">${Utils.escapeHtml(p.title)}</span>
                    ${p.description ? `<span class="cmd-item-sub">${Utils.escapeHtml(p.description)}</span>` : ''}
                </span>
                ${p.date ? `<span class="cmd-item-date">${p.date.slice(0, 7)}</span>` : ''}
            </div>`;
        };

        if (others.length) { html += `<div class="cmd-group">${q ? 'Results' : 'Recent Posts'}</div>`; html += others.map(row).join(''); }
        if (docs.length)   { html += `<div class="cmd-group">Documentation</div>`; html += docs.map(row).join(''); }

        if (q) {
            const tagSet = new Set();
            posts.forEach(p => (p.tags || []).forEach(t => { if (t.toLowerCase().includes(q)) tagSet.add(t); }));
            const tags = [...tagSet].slice(0, 3);
            if (tags.length) {
                html += `<div class="cmd-group">Tags</div>`;
                tags.forEach(t => {
                    const idx = items.length;
                    items.push({ href: `#/tag/${encodeURIComponent(t)}` });
                    html += `<div class="cmd-item" data-idx="${idx}" role="option">
                        <span class="cmd-item-icon">#</span>
                        <span class="cmd-item-body"><span class="cmd-item-title">${Utils.escapeHtml(t)}</span></span>
                    </div>`;
                });
            }
        }

        if (!html) html = `<div class="cmd-empty">No results for "<strong>${Utils.escapeHtml(query)}</strong>"</div>`;

        results.innerHTML = html;
        activeIdx = -1;
        results.querySelectorAll('.cmd-item').forEach(el => {
            el.addEventListener('click', () => go(parseInt(el.dataset.idx, 10)));
            el.addEventListener('mouseenter', () => { activeIdx = parseInt(el.dataset.idx, 10); highlight(); });
        });
    }

    function move(dir) {
        if (!items.length) return;
        activeIdx = (activeIdx + dir + items.length) % items.length;
        highlight();
        results.querySelector(`.cmd-item[data-idx="${activeIdx}"]`)?.scrollIntoView({ block: 'nearest' });
    }

    function highlight() {
        results.querySelectorAll('.cmd-item').forEach(el =>
            el.classList.toggle('active', parseInt(el.dataset.idx, 10) === activeIdx));
    }

    function selectActive() {
        if (activeIdx >= 0 && activeIdx < items.length) go(activeIdx);
    }

    function go(idx) {
        const item = items[idx];
        if (!item) return;
        close();
        window.location.hash = item.href;
    }

    return {
        open,
        close,
        init() {
            document.addEventListener('keydown', e => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); open(); }
            });
            document.addEventListener('keydown', e => {
                if (e.key === 'Escape' && overlay && !overlay.hidden) close();
            });
        }
    };
})();

document.addEventListener('DOMContentLoaded', () => {
    setupGlides();
    setupPageMesh();
    // ── Footer year ──
    // Static markup carries the year the file was last touched, which goes
    // stale silently. One line here keeps it right without a build step.
    const yearEl = document.getElementById('footer-year');
    if (yearEl) yearEl.textContent = String(new Date().getFullYear());

    // ── Mobile nav drawer ──
    const navMenu = document.getElementById('nav-mobile-menu');
    const navDrawer = document.getElementById('nav-mobile-drawer');
    if (navMenu && navDrawer) {
        const closeDrawer = () => navDrawer.setAttribute('hidden', '');
        const openDrawer  = () => navDrawer.removeAttribute('hidden');
        navMenu.addEventListener('click', (e) => {
            e.stopPropagation();
            navDrawer.hasAttribute('hidden') ? openDrawer() : closeDrawer();
        });
        // Tap a link inside the drawer or anywhere outside → close
        navDrawer.addEventListener('click', (e) => {
            if (e.target.closest('.nav-tab')) closeDrawer();
        });
        document.addEventListener('click', (e) => {
            if (!navDrawer.hasAttribute('hidden')
                && !navDrawer.contains(e.target)
                && !navMenu.contains(e.target)) closeDrawer();
        });
        // Close on route change
        window.addEventListener('hashchange', closeDrawer);
    }

    // ── Theme toggle ──
    // Effective theme = explicit data-theme, else the OS preference. When it
    // changes we (a) set data-theme, (b) swap the active hljs stylesheet, and
    // (c) re-render any visible mermaid diagrams with the matching theme.
    const themeToggle = document.getElementById('theme-toggle');
    function effectiveTheme() {
        return document.documentElement.getAttribute('data-theme')
            || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    }
    function syncThemeAssets() {
        const t = effectiveTheme();
        if (window.mermaid) {
            try {
                window.mermaid.initialize({ startOnLoad: false, securityLevel: 'loose',
                    theme: t === 'dark' ? 'dark' : 'default' });
            } catch (_) {}
            // Re-render any already-rendered mermaid blocks so they pick up the new theme.
            document.querySelectorAll('.mermaid-block[data-rendered="1"]').forEach(el => {
                el.removeAttribute('data-rendered');
                el.innerHTML = `<div class="mermaid-loading">Loading diagram...</div>`;
            });
            if (typeof renderMermaidBlocks === 'function') renderMermaidBlocks();
        }
    }
    syncThemeAssets();
    if (themeToggle) {
        themeToggle.addEventListener('click', () => {
            const current = document.documentElement.getAttribute('data-theme');
            // Cycle: (system) → light → dark → system
            const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            const next =
                !current ? (prefersDark ? 'light' : 'dark') :
                current === 'light' ? 'dark' :
                'light';
            try { localStorage.setItem('theme', next); } catch {}
            if (next) document.documentElement.setAttribute('data-theme', next);
            else document.documentElement.removeAttribute('data-theme');
            syncThemeAssets();
        });
    }
    // Follow the OS if the user hasn't picked an explicit theme.
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
        if (!document.documentElement.getAttribute('data-theme')) syncThemeAssets();
    });

    // ── Coalesced scroll listener (replaces multiple individual ones) ──
    let scrollRaf = null;
    window.addEventListener('scroll', () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
            scrollRaf = null;
            const y = window.scrollY;
            const nav = document.getElementById('navbar');
            if (nav) nav.classList.toggle('scrolled', y > 10);
            const btt = document.getElementById('back-to-top');
            // On the landing page the button sat on every stage's copy — on a
            // phone over the card arrows and the last line of a stage — while
            // the rail and the page keys already move between stages. There it
            // appears only once the footer is in view, at the end of the page.
            const onLanding = document.body.classList.contains('on-landing');
            const atEnd = y + window.innerHeight > document.documentElement.scrollHeight - 200;
            if (btt) btt.classList.toggle('visible', onLanding ? atEnd : y > 400);
        });
    }, { passive: true });

    // Back-to-top — visibility is handled by the coalesced scroll listener above.
    const btt = document.getElementById('back-to-top');
    if (btt) btt.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

    // Admin gear toggle — if already on admin, go home; otherwise go to admin
    const adminBtn = document.querySelector('.nav-action-btn[aria-label="Admin"]');
    if (adminBtn) {
        adminBtn.addEventListener('click', e => {
            e.preventDefault();
            const current = window.location.hash.slice(1) || '/';
            window.location.hash = current.startsWith('/admin') ? '#/' : '#/admin';
        });
    }

    // ⌘K command palette
    CommandPalette.init();
    const cmdBtn = document.getElementById('cmd-palette-btn');
    if (cmdBtn) cmdBtn.addEventListener('click', () => CommandPalette.open());

    // Start router
    Router.init();

    // The background is decoration, so it never blocks a reading route. On the
    // landing route it IS the page, so it starts at once.
    const onLanding = !location.hash || location.hash === '#' || location.hash === '#/';
    if (onLanding) LibLoader.loadNeuralBG();
    else window.addEventListener('load', () => LibLoader.loadNeuralBG(), { once: true });
});
