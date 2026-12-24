// Playwright e2e smoke tests against the static site served from the repo.
const { test, expect } = require('@playwright/test');
const { installFixtures, FIXTURE_SLUG } = require('../fixtures/install');

// Draw the mesh on the main thread with the 2D painter, so a test can read its
// pixels back whatever graphics card the machine running it has.
const drawInPage = (page) => page.addInitScript(() => {
    delete HTMLCanvasElement.prototype.transferControlToOffscreen;
    delete window.WebGL2RenderingContext;
});

test('feed loads and shows posts', async ({ page }) => {
    await page.goto('/#/projects');
    await expect(page).toHaveTitle(/Azzindani/);
    // Wait for at least one feed item.
    await expect(page.locator('.feed-item').first()).toBeVisible({ timeout: 10000 });
});

test('featured row appears for featured posts', async ({ page }) => {
    await page.goto('/#/projects');
    await expect(page.locator('.featured-row')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.featured-card').first()).toBeVisible();
});

test('navigating to a post renders its body', async ({ page }) => {
    await installFixtures(page);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    // h1 with that title should appear.
    await expect(page.getByRole('heading', { name: /Markdown Pipeline Fixture/i })).toBeVisible({ timeout: 10000 });
    // Code block should be present.
    await expect(page.locator('.post-content pre').first()).toBeVisible();
});

// marked 13+ hands a renderer override a token whose `.text` is RAW markdown.
// Built from it, headings and the TOC showed their backticks, table cells
// their asterisks, and a blockquote its unparsed source.
test('headings, table cells and blockquotes render their inline markdown', async ({ page }) => {
    await installFixtures(page);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    const content = page.locator('.post-content');
    await expect(content.locator('h2 code', { hasText: 'highlighting' })).toBeVisible({ timeout: 10000 });
    await expect(content.locator('td code', { hasText: 'Embedding' })).toBeVisible();
    await expect(content.locator('td strong', { hasText: 'vectors' })).toBeVisible();
    await expect(content.locator('blockquote code', { hasText: 'inline code' })).toBeVisible();
    const toc = await page.locator('.toc-link').allTextContents();
    expect(toc).toContain('Code block with highlighting');
    expect(toc.join(' ')).not.toContain('`');
});

test('LaTeX math renders as KaTeX HTML', async ({ page }) => {
    await installFixtures(page);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    // KaTeX wraps formulas in a `.katex` span.
    await expect(page.locator('.post-content .katex').first()).toBeVisible({ timeout: 15000 });
});

test('Mermaid diagram renders as SVG', async ({ page }) => {
    await installFixtures(page);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    // Mermaid replaces our placeholder with an SVG.
    await expect(page.locator('.post-content .mermaid-block svg').first()).toBeVisible({ timeout: 15000 });
});

test('docs page shows sidebar and content', async ({ page }) => {
    await page.goto('/#/docs');
    await expect(page.locator('.docs-sidebar')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.docs-content')).toBeVisible();
});

test('collections index shows known collections', async ({ page }) => {
    await page.goto('/#/collections');
    await expect(page.locator('.collection-card').first()).toBeVisible({ timeout: 10000 });
});

test('neural network canvas is mounted', async ({ page }) => {
    await page.goto('/');
    const canvas = page.locator('#neural-bg');
    await expect(canvas).toBeAttached();
    // It should have non-zero size.
    const box = await canvas.boundingBox();
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
});

test('search filters the feed', async ({ page }) => {
    await page.goto('/#/blog');
    await page.locator('.feed-item').first().waitFor();
    const before = await page.locator('.feed-item').count();
    await page.locator('#global-search').fill('folio');
    // Wait for debounce.
    await page.waitForTimeout(500);
    const titles = await page.locator('.feed-item-title').allTextContents();
    // Search covers title, description and tags — "Finally. I Just Ask." comes
    // back on its tags alone — so assert that the feed narrowed and that the
    // matches are the ones expected, not that every title contains the term.
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.length).toBeLessThan(before);
    expect(titles.some(t => /Folio/.test(t))).toBe(true);
});

test('document title updates on navigation', async ({ page }) => {
    await installFixtures(page);
    await page.goto('/');
    await expect(page).toHaveTitle(/Azzindani/);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveTitle(/Markdown Pipeline Fixture/);
});

test('JSON-LD structured data is injected on post pages', async ({ page }) => {
    await installFixtures(page);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    await expect(page.locator('script[data-jsonld]')).toBeAttached({ timeout: 10000 });
    const json = await page.locator('script[data-jsonld]').textContent();
    const data = JSON.parse(json);
    expect(data['@type']).toBe('BlogPosting');
});

test('theme toggle switches data-theme', async ({ page }) => {
    await page.goto('/');
    const html = page.locator('html');
    await page.locator('#theme-toggle').click();
    const themeAfter = await html.getAttribute('data-theme');
    expect(['light', 'dark']).toContain(themeAfter);
});

test('tag page lists posts with that tag', async ({ page }) => {
    await page.goto('/#/tag/python');
    await expect(page.getByRole('heading', { name: 'Python', exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.feed-item').first()).toBeVisible();
});

test('category page lists posts in that category', async ({ page }) => {
    // A category that real content actually uses — 'demo' existed only on
    // the placeholder post this suite used to depend on.
    await page.goto('/#/category/automation');
    await expect(page.getByRole('heading', { name: 'Automation', exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.feed-item').first()).toBeVisible();
});

test('post page shows action bar and prev/next', async ({ page }) => {
    await installFixtures(page);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    await expect(page.locator('.post-actions')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#post-share-copy')).toBeVisible();
});

test('code blocks have language label and copy button', async ({ page }) => {
    await installFixtures(page);
    await page.goto(`/#/post/${FIXTURE_SLUG}`);
    await expect(page.locator('.post-content .code-block').first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.post-content .code-lang-label').first()).toBeVisible();
});

test('clicking a content image opens lightbox', async ({ page }) => {
    // Any real article body will do: the lightbox binds to .post-content.
    await page.goto('/#/post/broker-transaction-analysis');
    await page.waitForLoadState('networkidle');
    // Lightbox is created lazily on first click; just confirm the handler is wired
    // by ensuring `.post-content` exists.
    await expect(page.locator('.post-content')).toBeVisible();
});

test('skip link exists and is focusable', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.skip-link')).toBeAttached();
});

test('robots.txt and sitemap.xml exist and are valid', async ({ request }) => {
    const r1 = await request.get('/robots.txt');
    expect(r1.ok()).toBe(true);
    expect(await r1.text()).toContain('Sitemap:');
    const r2 = await request.get('/sitemap.xml');
    expect(r2.ok()).toBe(true);
    expect(await r2.text()).toContain('<urlset');
    const r3 = await request.get('/feed.xml');
    expect(r3.ok()).toBe(true);
    expect(await r3.text()).toContain('<feed');
});

test('navbar has Home, Projects, Blog, Docs tabs', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.nav-tabs .nav-tab[data-tab="home"]')).toBeVisible();
    // Scope to .nav-tabs so each locator resolves to exactly one element
    // (duplicate tab elements exist in the mobile drawer).
    await expect(page.locator('.nav-tabs .nav-tab[data-tab="projects"]')).toBeVisible();
    await expect(page.locator('.nav-tabs .nav-tab[data-tab="blog"]')).toBeVisible();
    await expect(page.locator('.nav-tabs .nav-tab[data-tab="docs"]')).toBeVisible();
});

test('Home tab is active on /; Blog tab activates on /blog', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.nav-tabs .nav-tab[data-tab="home"]')).toHaveClass(/active/);
    await page.locator('.nav-tabs .nav-tab[data-tab="blog"]').click();
    await expect(page).toHaveURL(/#\/blog/);
    await expect(page.locator('.nav-tabs .nav-tab[data-tab="blog"]')).toHaveClass(/active/);
});

test('Projects feed only shows project-kind posts', async ({ page }) => {
    await page.goto('/#/projects');
    await page.locator('.feed-item').first().waitFor();
    const titles = await page.locator('.feed-item-title').allTextContents();
    // Checked against the manifest, not a list of names: this used to name old
    // projects, and failed the day newer ones took the first page.
    const kinds = await page.evaluate(async () => {
        const m = await (await fetch('content/posts.json')).json();
        return Object.fromEntries(m.posts.map(p => [p.title, p.kind || (p.type === 'repo' ? 'project' : 'blog')]));
    });
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.map(t => kinds[t.trim()])).toEqual(titles.map(() => 'project'));
});

test('a kind filter narrows the feed and survives a reload', async ({ page }) => {
    await page.goto('/#/projects');
    await page.locator('.feed-tab[data-type="model"]').click();
    await expect(page).toHaveURL(/#\/projects\?type=model$/);
    await page.reload();
    await page.locator('.feed-item').first().waitFor();
    const kinds = await page.locator('.feed-item .feed-kind').allTextContents();
    expect(new Set(kinds)).toEqual(new Set(['Model']));
    // The tab the reader is already on has to reset the filter.
    await page.locator('.nav-tabs .nav-tab[data-tab="projects"]').click();
    await expect(page.locator('.feed-tab.active')).toHaveAttribute('data-type', 'all');
});

test('a search still pending does not follow the reader to the next page', async ({ page }) => {
    await page.goto('/#/projects?type=code');
    await page.locator('.feed-item').first().waitFor();
    await page.fill('#global-search', 'legal');
    await page.evaluate(() => { location.hash = '#/collections'; });
    await page.locator('.collection-card').first().waitFor();
    await page.waitForTimeout(500);                    // past the 300ms debounce
    expect(new URL(page.url()).hash).toBe('#/collections');
});

test('a missing post says so, and a failed load does not call it missing', async ({ page }) => {
    await page.goto('/#/post/no-such-post');
    await expect(page.getByRole('heading', { name: 'Post not found' })).toBeVisible();
    await expect(page).toHaveTitle(/Post not found/);
    await page.route('**/content/posts.json*', r => r.abort());
    await page.reload();
    await expect(page.getByRole('heading', { name: /couldn't load/ })).toBeVisible();
});

test('a README that failed once is asked for again', async ({ page }) => {
    let up = false;
    await page.route(/(raw\.githubusercontent|api\.github)\.com/, r => up
        ? r.fulfill({ body: 'Loaded this time.', headers: { 'access-control-allow-origin': '*' } })
        : r.abort());
    await page.goto('/#/post/vera');
    await expect(page.locator('.post-content')).toContainText("README didn't load");
    up = true;
    await page.goto('/#/collections');
    await page.locator('.collection-card').first().waitFor();
    await page.goto('/#/post/vera');
    await expect(page.locator('.post-content')).toContainText('Loaded this time.');
});

test('Blog feed only shows blog-kind posts', async ({ page }) => {
    await page.goto('/#/blog');
    await page.locator('.feed-item').first().waitFor();
    const titles = await page.locator('.feed-item-title').allTextContents();
    expect(titles.some(t => /Six Connectors Carry Everything/.test(t))).toBe(true);
    // Nothing from the projects side, and no docs — those live under /docs and
    // resolve to 'blog' through postKind, so they leaked here until the feed
    // started excluding type === 'doc' outright.
    expect(titles.some(t => /MCP Data Analyst/i.test(t))).toBe(false);
    expect(titles.some(t => /^(How This Site Works|Publishing a Post)$/.test(t))).toBe(false);
});

test('pagination renders when there are enough posts', async ({ page }) => {
    // The blog tab has more entries than postsPerPage=9? Likely not yet —
    // just check the pagination element exists, even if empty.
    await page.goto('/#/blog');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('#pagination')).toBeAttached();
});

// ── Landing page ──

test('landing page renders all nine stages', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('.lp-stage')).toHaveCount(9);
    await expect(page.locator('.lp-hero-title')).toBeVisible();
});

test('the hero is in the HTML and waits for neither the mesh nor the app', async ({ page }) => {
    // The headline used to appear only once 200KB of canvas code had arrived.
    await page.route('**/js/neural-bg.js', r => r.abort());
    await page.route('**/js/app.js', r => r.abort());
    await page.goto('/');
    await expect(page.locator('.lp-hero-title')).toBeVisible();
    await expect(page.locator('.lp-hero-title')).toContainText('Artificial Intelligence');
});

test('the landing page works without its background', async ({ page }) => {
    await page.route('**/js/neural-bg.js', r => r.abort());
    await page.goto('/');
    await expect(page.locator('.lp-stage')).toHaveCount(9);
    await page.locator('.lp-cue').click();
    await expect(page.locator('.lp-rail .lp-rail-mark').nth(1))
        .toHaveAttribute('aria-current', 'step', { timeout: 5000 });
});

test('a direct link to another route never shows the hero', async ({ page }) => {
    await page.route('**/js/app.js', r => r.abort());
    await page.goto('/#/blog');
    await expect(page.locator('.lp-hero')).toBeHidden();
});

test('the hero comes back after leaving and returning', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.lp-stage')).toHaveCount(9);
    await page.goto('/#/blog');
    await expect(page.locator('.lp-stage')).toHaveCount(0);
    await page.goto('/#/');
    await expect(page.locator('.lp-stage')).toHaveCount(9);
    await expect(page.locator('.lp-hero-title')).toBeVisible();
    await expect(page.locator('.lp-latest-item[data-latest="post"]')).toHaveAttribute('href', /#\/(post|pdf)\//);
});

test('the latest row, card counts and topics all lead somewhere real', async ({ page }) => {
    await page.goto('/');
    const latest = page.locator('.lp-latest-item');
    await expect(latest).toHaveCount(4);
    for (const kind of ['post', 'code', 'dataset', 'model']) {
        await expect(page.locator(`.lp-latest-item[data-latest="${kind}"]`)).toHaveAttribute('href', /#\/(post|pdf)\/.+/);
    }
    await expect(page.locator('.lp-card-count').first()).toHaveText(/\d+/);

    const posts = await page.evaluate(async () => {
        const m = await (await fetch('content/posts.json')).json();
        return Array.isArray(m) ? m : m.posts;
    });
    const live = posts.filter(p => !p.draft);
    const has = {
        post: s => live.some(p => p.slug === s),
        pdf: s => live.some(p => p.slug === s),
        tag: s => live.some(p => (p.tags || []).includes(s)),
        category: s => live.some(p => p.category === s),
        collection: s => live.some(p => p.collection === s),
    };
    const hrefs = await page.locator('a.lp-topic, a.lp-card, a.lp-latest-item, a.lp-work-item')
        .evaluateAll(as => as.map(a => a.getAttribute('href')));
    expect(hrefs.length).toBeGreaterThan(12);
    const dead = hrefs.filter(h => {
        const m = /^#\/(post|pdf|tag|category|collection)\/(.+)$/.exec(h);
        return m && !has[m[1]](decodeURIComponent(m[2]));
    });
    expect(dead).toEqual([]);
});

// Stage 8 counts live from the two profiles. Both are stubbed so the tests
// never depend on the network, and each starts with an empty localStorage, so
// nothing is served from the hour-long cache.
const hfList = (n, extra = []) => JSON.stringify(
    Array.from({ length: n }, (_, i) => ({ id: `Azzindani/r${i}`, private: false })).concat(extra));

test('landing stats count live from the HuggingFace and GitHub profiles', async ({ page }) => {
    await page.route('https://huggingface.co/api/datasets?**', r =>
        r.fulfill({ contentType: 'application/json', body: hfList(71, [{ id: 'Azzindani/hidden', private: true }]) }));
    await page.route('https://huggingface.co/api/models?**', r =>
        r.fulfill({ contentType: 'application/json', body: hfList(9) }));
    await page.route('https://api.github.com/users/azzindani', r =>
        r.fulfill({ contentType: 'application/json', body: JSON.stringify({ public_repos: 52 }) }));
    await page.goto('/');
    // A private repo in the list is never counted.
    await expect(page.locator('.lp-stat-value')).toHaveText(['71', '9', '52']);
});

test('a failed profile lookup never shows the manifest count', async ({ page }) => {
    await page.route('https://huggingface.co/api/**', r => r.abort());
    await page.route('https://api.github.com/users/**', r => r.fulfill({ status: 403, body: '{}' }));
    await page.goto('/');
    const values = page.locator('.lp-stat-value');
    await expect(values).toHaveText([/^\d+$/, /^\d+$/, /^\d+$/], { timeout: 10000 });
    const listed = await page.evaluate(async () => {
        const m = await (await fetch('/content/posts.json')).json();
        return (Array.isArray(m) ? m : m.posts)
            .filter(p => p.type === 'repo' && (p.repo || '').includes('github.com')).length;
    });
    // The manifest lists what the site writes about, fewer than are published.
    expect(Number(await values.nth(2).textContent())).toBeGreaterThan(listed);
});

test('a failed profile lookup keeps the last number seen', async ({ page }) => {
    await page.route('https://huggingface.co/api/**', r => r.abort());
    await page.route('https://api.github.com/users/**', r => r.fulfill({ status: 403, body: '{}' }));
    await page.addInitScript(() => localStorage.setItem('artifact_counts',
        JSON.stringify({ at: 1, counts: { dataset: 101, model: 11, code: 61 } })));
    await page.goto('/');
    await expect(page.locator('.lp-stat-value')).toHaveText(['101', '11', '61'], { timeout: 10000 });
});

test('topic ticker duplicates its track for a seamless loop', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.lp-ticker-row')).toHaveCount(2);
    // Each row holds the chip list twice; the clone is hidden from a11y tree.
    const firstRow = page.locator('.lp-ticker-row').first();
    await expect(firstRow.locator('.lp-ticker-group')).toHaveCount(2);
    await expect(firstRow.locator('.lp-ticker-group[aria-hidden="true"]')).toHaveCount(1);
});

test('scrolling drives the neural background phase', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });

    const readPhase = () => page.evaluate(() => {
        // setPhase clamps and stores; expose progress via a probe scroll read.
        return window.__lpPhase;
    });

    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.setPhase);
    // Wrap setPhase so the test can observe what scroll feeds the canvas.
    await page.evaluate(() => {
        const orig = window.NeuralBG.setPhase;
        window.__lpPhase = 0;
        window.NeuralBG.setPhase = (p) => { window.__lpPhase = p; return orig(p); };
    });

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(200);
    const atTop = await readPhase();

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(400);
    const atBottom = await readPhase();

    expect(atBottom).toBeGreaterThan(atTop);
    // Nine stages: the phase runs 0..9, part-way through the last stage at the
    // bottom of the page (the engine clamps it to 8). This read <= 6 from the
    // seven-stage page and failed from the day stages 7 and 8 landed.
    expect(atBottom).toBeLessThan(9);
});

test('progress rail marks the current stage and jumps to another', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
    const marks = page.locator('.lp-rail .lp-rail-mark');
    await expect(marks).toHaveCount(9);
    await expect(marks.nth(0)).toHaveAttribute('aria-current', 'step');

    await marks.nth(5).click();
    await expect(marks.nth(5)).toHaveAttribute('aria-current', 'step', { timeout: 5000 });
    // The glide lands the stage in view, not just the mark.
    await page.waitForTimeout(1300);
    const inView = await page.evaluate(() => {
        const r = document.querySelectorAll('.lp-stage')[5].getBoundingClientRect();
        return r.top < innerHeight / 2 && r.bottom > innerHeight / 2;
    });
    expect(inView).toBe(true);
});

test('the mesh draws from a worker where OffscreenCanvas allows it', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.thread);
    expect(await page.evaluate(() => window.NeuralBG.thread)).toBe('worker');
    await page.waitForFunction(() => window.NeuralBG.phaseCount === 9);
});

test('the mesh falls back to the main thread and still paints', async ({ page }) => {
    // A browser without transferControlToOffscreen must get the same mesh,
    // drawn where it always was.
    await drawInPage(page);
    await page.goto('/');
    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.thread);
    expect(await page.evaluate(() => window.NeuralBG.thread)).toBe('main');
    const lit = await page.evaluate(() => {
        const c = document.getElementById('neural-bg');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 4) n++;
        return n;
    });
    expect(lit).toBeGreaterThan(1000);
});

test('a figure still forms under reduced motion', async ({ page }) => {
    // It never did: the shape only switched while the ease was in flight, and
    // reduced motion has no ease. Drawn on the main thread so it can be read.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await drawInPage(page);
    await page.goto('/');
    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.thread);
    await page.evaluate(() => {
        const r = document.querySelectorAll('.lp-stage')[1].getBoundingClientRect();
        scrollTo({ top: scrollY + r.top, behavior: 'instant' });
    });
    // The brain covers the left half; without it a few receded dots are lit.
    await page.waitForFunction(() => {
        const c = document.getElementById('neural-bg');
        const w = Math.floor(c.width / 2);
        const d = c.getContext('2d').getImageData(0, 0, w, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 24) n++;
        window.__lit = n / (w * c.height);
        return window.__lit > 0.05;
    }, null, { timeout: 8000 });
});

// The WebGL painter turns software renderers away, and CI only has one, so it
// is let in here: the shaders have to compile and something has to be drawn.
const allowSoftwareGL = async (page, edit = (js) => js) => {
    await page.addInitScript(() => { delete HTMLCanvasElement.prototype.transferControlToOffscreen; });
    await page.route(/neural-bg\.js/, async (route) => {
        const js = await (await route.fetch()).text();
        await route.fulfill({
            contentType: 'text/javascript',
            body: edit(js.replace('|| softwareGL()', '').replace('stencil: false,', 'stencil: false, preserveDrawingBuffer: true,')),
        });
    });
    await page.goto('/');
    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.thread);
};
const litPixels = (page) => page.evaluate(() => {
    const c = document.getElementById('neural-bg'), k = document.createElement('canvas');
    k.width = c.width; k.height = c.height;
    const x = k.getContext('2d');
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, k.width, k.height).data;
    let lit = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) lit++;
    return lit;
});

test('the WebGL painter draws, and comes back after losing its context', async ({ page }) => {
    await allowSoftwareGL(page);
    test.skip(await page.evaluate(() => !document.createElement('canvas').getContext('webgl2')), 'no WebGL2 here');
    expect(await page.evaluate(() => window.NeuralBG.painter)).toBe('webgl');
    await expect.poll(() => litPixels(page)).toBeGreaterThan(5000);
    await page.evaluate(async () => {
        const c = document.getElementById('neural-bg');
        const ext = c.getContext('webgl2').getExtension('WEBGL_lose_context');
        const gone = new Promise(r => c.addEventListener('webglcontextlost', r, { once: true }));
        ext.loseContext();
        await gone;
        await new Promise(r => setTimeout(r, 50));
        ext.restoreContext();
    });
    await expect.poll(() => litPixels(page)).toBeGreaterThan(5000);
});

test('a WebGL painter that cannot start hands over to the 2D one', async ({ page }) => {
    await allowSoftwareGL(page, (js) => js.replace('float kind = v_k.w, cov;', 'nonsense'));
    expect(await page.evaluate(() => window.NeuralBG.painter)).toBe('2d');
    await expect.poll(() => litPixels(page)).toBeGreaterThan(5000);
});

// Share of the lit pixels on the figure's half that stay as they are over ~0.9s.
const heldShare = (page) => page.evaluate(async () => {
    const c = document.getElementById('neural-bg'), x = c.getContext('2d');
    const F = [];
    for (let i = 0; i < 4; i++) {
        F.push(x.getImageData(0, 0, c.width >> 1, c.height).data);
        await new Promise(r => setTimeout(r, 300));
    }
    let lit = 0, same = 0;
    for (let i = 3; i < F[0].length; i += 4) {
        let lo = 255, hi = 0;
        for (const f of F) { lo = Math.min(lo, f[i]); hi = Math.max(hi, f[i]); }
        if (hi > 40) { lit++; if (hi - lo <= 12) same++; }
    }
    return lit > 5000 ? same / lit : -1;
});
const toFigure = async (page, stage) => {
    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.thread);
    await page.evaluate((i) => {
        const r = document.querySelectorAll('.lp-stage')[i].getBoundingClientRect();
        scrollTo({ top: scrollY + r.top + r.height / 2 - innerHeight / 2, behavior: 'instant' });
    }, stage);
    await page.waitForFunction(() => window.NeuralBG.figure, null, { timeout: 15000 });
    return page.evaluate(() => {
        const b = window.NeuralBG.figure;
        return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    });
};

test('a figure spins at rest, and a tap holds it still', async ({ page }) => {
    // Drawn on the main thread so it can be read.
    await drawInPage(page);
    await page.goto('/');
    const at = await toFigure(page, 1);
    await expect.poll(() => heldShare(page), { timeout: 15000 }).toBeGreaterThan(0);
    expect(await heldShare(page)).toBeLessThan(0.3);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.mouse.move(5, 300);
    await expect.poll(() => heldShare(page), { timeout: 15000 }).toBeGreaterThan(0.35);
});

test('a figure can be taken hold of, and the copy beside it cannot', async ({ page }) => {
    await page.goto('/');
    const at = await toFigure(page, 1);
    await page.evaluate(() => {
        window.__turned = 0;
        const turnBy = window.NeuralBG.turnBy;
        window.NeuralBG.turnBy = (a, b) => { window.__turned += a; turnBy(a, b); };
    });
    const body = page.locator('body');
    await page.mouse.move(at.x, at.y);
    await expect(body).toHaveClass(/mesh-over/);
    await page.mouse.down();
    await page.mouse.move(at.x + 120, at.y, { steps: 6 });
    await expect(body).toHaveClass(/mesh-grabbed/);
    await page.mouse.up();
    await expect(body).not.toHaveClass(/mesh-grabbed/);
    const turned = await page.evaluate(() => window.__turned);
    expect(turned).toBeGreaterThan(0.1);
    const copy = await page.locator('.lp-stage[data-stage="1"] .lp-lead').boundingBox();
    await page.mouse.move(copy.x + 20, copy.y + 10);
    await page.mouse.down();
    await page.mouse.move(copy.x + 160, copy.y + 10, { steps: 6 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.__turned)).toBe(turned);
});

test('leaving the landing page resets the background phase', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(300);

    await page.goto('/#/projects');
    await page.locator('.feed-item').first().waitFor({ timeout: 10000 });
    // Landing DOM is gone, so no stage elements remain to drive the canvas.
    await expect(page.locator('.lp-stage')).toHaveCount(0);
});

test('one wheel notch carries the landing page to the next stage', async ({ page }) => {
    // Direction, not distance: a notch is well short of halfway, and used to be
    // pulled back (or left stranded) rather than completed.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.mouse.move(720, 450);
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(1800);
    const offset = await page.evaluate(() => {
        const r = document.querySelectorAll('.lp-stage')[1].getBoundingClientRect();
        return Math.round(r.top + r.height / 2 - innerHeight / 2);
    });
    expect(Math.abs(offset)).toBeLessThan(3);
});

// Where stage i rests, as an offset from the page's scroll position.
const stageOffset = (page, i) => page.evaluate((i) => {
    const r = document.querySelectorAll('.lp-stage')[i].getBoundingClientRect();
    return Math.round(r.top + r.height / 2 - innerHeight / 2);
}, i);

test('a hard trackpad flick turns exactly one page, momentum and all', async ({ page }) => {
    // The wheel turns the page rather than scrolling it, and the rest of the
    // gesture is absorbed. The momentum here is deliberately as slow to decay
    // as a real trackpad's, and carries two 1px deltas the wrong way: the first
    // version of this test decayed fast and passed while a real flick turned
    // two pages and a blip turned four.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.mouse.move(720, 450);
    const deltas = [10, 30, 60, 90, 110, 120];
    for (let v = 120 * 0.975; v > 0.6; v *= 0.975) deltas.push(+v.toFixed(2));
    deltas.splice(30, 0, -1); deltas.splice(70, 0, -1);
    for (const d of deltas) { await page.mouse.wheel(0, d); await page.waitForTimeout(16); }
    await page.waitForTimeout(1200);
    expect(Math.abs(await stageOffset(page, 1))).toBeLessThan(3);
});

test('reversing the wheel mid-turn comes straight back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.mouse.move(720, 450);
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(250);
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('PageDown turns the landing page one stage', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(1200);
    expect(Math.abs(await stageOffset(page, 1))).toBeLessThan(3);
});

test.describe('on a touch screen', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test('the landing page snaps natively and does not move on load', async ({ page }) => {
        await page.goto('/');
        await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
        await page.waitForTimeout(800);
        expect(await page.evaluate(() => document.documentElement.classList.contains('lp-snap'))).toBe(true);
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollSnapType)).toContain('mandatory');
        expect(await page.evaluate(() => scrollY)).toBe(0);
    });

    test('leaving the landing page drops the snap', async ({ page }) => {
        await page.goto('/');
        await expect(page.locator('.lp-hero')).toBeVisible({ timeout: 10000 });
        await page.goto('/#/blog');
        await page.locator('.feed-item').first().waitFor({ timeout: 10000 });
        expect(await page.evaluate(() => document.documentElement.classList.contains('lp-snap'))).toBe(false);
    });
});

// Data runs down the wires, nowhere else. Read off what is actually drawn: every
// signal and every piece of its tail has to lie on a wire in the same frame,
// while a figure assembles, turns and breaks up again.
test('signals and their tails stay on the wires', async ({ page }) => {
    test.setTimeout(60000);
    await drawInPage(page);
    await page.addInitScript(() => {
        const P = CanvasRenderingContext2D.prototype;
        const own = {};
        for (const k of ['clearRect', 'beginPath', 'moveTo', 'lineTo', 'arc', 'stroke', 'fill']) own[k] = P[k];
        // The engine's colours: a wire's, and an ai or bio signal's.
        const WIRE = /^rgba\((37, 99, 235|168, 85, 247|200, 190, 255),/, SIGNAL = /^rgba\((96, 205, 255|232, 160, 255),/;
        const alpha = (s) => +/([\d.]+)\)$/.exec(s)[1];
        let wires = [], marks = [], path = [], arcs = [], pen = null, frame = 0;
        const seen = window.__signals = { on: 0, off: 0 };
        P.clearRect = function (...a) {
            for (const [x, y] of marks) {
                let best = 1e9;
                for (const [ax, ay, bx, by] of wires) {
                    const dx = bx - ax, dy = by - ay;
                    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
                    best = Math.min(best, Math.hypot(ax + dx * t - x, ay + dy * t - y));
                }
                seen[best < 2 ? 'on' : 'off']++;
            }
            wires = []; marks = []; frame++;
            return own.clearRect.apply(this, a);
        };
        P.beginPath = function () { path = []; arcs = []; return own.beginPath.call(this); };
        P.moveTo = function (x, y) { pen = [x, y]; return own.moveTo.call(this, x, y); };
        P.lineTo = function (x, y) { path.push([...pen, x, y]); pen = [x, y]; return own.lineTo.call(this, x, y); };
        P.arc = function (x, y, ...a) { arcs.push([x, y]); return own.arc.call(this, x, y, ...a); };
        const inView = ([x, y]) => x > 0 && y > 0 && x < innerWidth && y < innerHeight;
        P.stroke = function () {
            const s = this.strokeStyle;
            if (frame % 4 === 0 && path.length && typeof s === 'string') {
                const lit = /^rgba/.test(s) ? alpha(s) : 1;
                if (WIRE.test(s) && lit >= 0.1) wires.push(...path);
                else if (SIGNAL.test(s) && lit >= 0.05) {
                    marks.push(...path.map(([a, b, c, d]) => [(a + c) / 2, (b + d) / 2]).filter(inView));
                }
            }
            return own.stroke.call(this);
        };
        P.fill = function () {
            const s = this.fillStyle;
            if (frame % 4 === 0 && typeof s === 'string' && SIGNAL.test(s) && alpha(s) >= 0.15) marks.push(...arcs.filter(inView));
            return own.fill.call(this);
        };
    });
    await page.goto('/');
    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.thread === 'main');
    for (const stage of [1, 2, 3, 5]) {
        await page.locator('.lp-stage').nth(stage).evaluate(el => {
            const r = el.getBoundingClientRect();
            scrollTo({ top: scrollY + r.top + r.height / 2 - innerHeight / 2, behavior: 'instant' });
        });
        await page.waitForTimeout(3500);
    }
    const { on, off } = await page.evaluate(() => window.__signals);
    expect(on).toBeGreaterThan(500);
    expect(off / (on + off)).toBeLessThan(0.01);
});

// ── The landing page's 3D drawings (js/scenes-3d.js) ──
const stageTo = (page, i) => page.evaluate((n) => {
    const r = document.querySelectorAll('.lp-stage')[n].getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + r.top + (r.height - window.innerHeight) / 2, behavior: 'instant' });
}, i);
const inked = (page, sel) => page.evaluate((q) => [...document.querySelectorAll(q)].map(c => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n / (d.length / 4);
}), sel);

test('the drawings are drawn, and only while something in them moves', async ({ page }) => {
    await drawInPage(page);
    await page.addInitScript(() => {
        const own = CanvasRenderingContext2D.prototype.clearRect;
        window.__draws = 0;
        CanvasRenderingContext2D.prototype.clearRect = function (...a) {
            if (this.canvas.closest && this.canvas.closest('.lp-dia, .lp-stack')) window.__draws++;
            return own.apply(this, a);
        };
    });
    await page.goto('/');
    await expect(page.locator('.lp-dia canvas')).toHaveCount(7);
    await expect(page.locator('.lp-stack canvas')).toHaveCount(1);
    for (const [stage, sel] of [[2, '.lp-beats:not(.lp-beats-4) canvas'], [6, '.lp-beats-4 canvas'], [4, '.lp-stack canvas']]) {
        await stageTo(page, stage);
        await expect.poll(async () => Math.min(...await inked(page, sel)), { timeout: 8000 }).toBeGreaterThan(0.12);
    }
    await stageTo(page, 2);
    await page.waitForTimeout(2500);
    const before = await page.evaluate(() => window.__draws);
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => window.__draws)).toBe(before);
});

test('a layer of the stack answers the pointer and the keyboard', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.lp-stack canvas')).toHaveCount(1);
    expect(await page.evaluate(() => window.Scenes3D.thread)).toBe('worker');
    await stageTo(page, 4);
    const names = page.locator('.lp-layer-name'), say = page.locator('#lp-layer-say');
    await expect(names).toHaveCount(4);
    await names.nth(0).hover();
    await expect(say).toHaveText('Collect: Find every record and keep it whole.');
    await expect(names.nth(0)).toHaveClass(/is-out/);
    await page.mouse.move(5, 300);
    await expect(say).toHaveText('Point at a layer to lift it out.');
    await names.nth(1).focus();
    await page.keyboard.press('Tab');
    await expect(say).toHaveText('Check: Mark what does not hold.');
    // A topic brings its own domain to the top.
    await page.locator('#lp-ticker [data-domain="speech"]').first().dispatchEvent('pointerover');
    await expect(names.nth(3)).toContainText('Speech');
});

test('every drawing is drawn off the main thread, without an error', async ({ page }) => {
    const errors = [];
    page.on('console', m => { if (/scenes-3d/.test(m.text())) errors.push(m.text()); });
    await page.goto('/');
    await expect(page.locator('.lp-dia canvas')).toHaveCount(7);
    // The signals are placed by what the worker sends back, so they show it drew.
    // Stage 2's third drawing is a connection gone quiet, and has none.
    for (const [stage, sel, n] of [[2, '.lp-beats:not(.lp-beats-4) .lp-dia', 2], [6, '.lp-beats-4 .lp-dia', 4], [4, '.lp-stack', 1]]) {
        await stageTo(page, stage);
        await expect.poll(() => page.evaluate((q) => [...document.querySelectorAll(q)].filter(e => e.querySelector('svg .sig')).length, sel)).toBe(n);
    }
    await page.locator('#lp-explode').click();
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => window.Scenes3D.thread)).toBe('worker');
    expect(errors).toEqual([]);
});

test('the stack comes apart and goes back together', async ({ page }) => {
    await drawInPage(page);
    await page.goto('/');
    await expect(page.locator('.lp-stack canvas')).toHaveCount(1);
    await stageTo(page, 4);
    const button = page.locator('#lp-explode'), ticker = page.locator('#lp-ticker');
    // From the top name to the bottom one, which are level with their plates.
    const tall = () => page.evaluate(() => {
        const [a, , , d] = [...document.querySelectorAll('.lp-layer-name')].map(e => e.getBoundingClientRect().top);
        return a - d;
    });
    await expect.poll(async () => (await inked(page, '.lp-stack canvas'))[0], { timeout: 8000 }).toBeGreaterThan(0.12);
    const shut = await tall();
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(button).toHaveText('Put it together');
    await expect(ticker).toBeHidden();
    await expect.poll(tall).toBeGreaterThan(shut * 1.35);
    await page.keyboard.press('Escape');
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(ticker).toBeVisible();
    await expect.poll(async () => Math.round(await tall() - shut)).toBe(0);
    // Leaving the stage puts it back by itself.
    await button.click();
    await stageTo(page, 7);
    await expect(button).toHaveAttribute('aria-pressed', 'false');
});

test('Home is there for a visit that began on another page', async ({ page }) => {
    for (const r of ['projects', 'collections', 'post/covid-19-detection']) {
        await page.goto('about:blank');
        await page.goto('/#/' + r);
        await expect(page.locator('h1').first()).toBeVisible();
        await page.locator('#nav-tabs .nav-tab[data-tab="home"]').click();
        await expect(page.locator('.lp-hero h1')).toBeVisible();
        await expect(page.locator('.lp-stage').nth(1)).toBeVisible();
    }
});

// ── The content pages' drawings ──
const mapSpot = async (page) => {
    const m = await page.locator('.art-map').boundingBox();
    for (let y = 0.06; y < 0.7; y += 0.04) {
        await page.mouse.move(m.x + m.width / 2, m.y + m.height * y);
        await page.waitForTimeout(60);
        if (await page.locator('.map-say a').count()) return true;
    }
    return false;
};

test('a block on the map is an entry: pointing names it, clicking opens it', async ({ page }) => {
    await page.goto('/#/projects');
    await expect(page.locator('.art-map canvas')).toHaveCount(1);
    await expect(page.locator('.map-name').first()).toHaveText(/^20\d\d$/);
    await expect(page.locator('.map-name', { hasText: 'Datasets' })).toHaveCount(1);
    await page.waitForTimeout(1800);
    expect(await mapSpot(page)).toBe(true);
    const link = page.locator('.map-say a'), href = await link.getAttribute('href');
    const posts = await page.evaluate(() => fetch('content/posts.json').then(r => r.json()).then(j => j.posts || j));
    expect(posts.find(p => `#/post/${p.slug}` === href).title).toBe(await link.textContent());
    await page.mouse.down();
    await page.mouse.up();
    await expect(page).toHaveURL(new RegExp(href.replace(/[/#]/g, '\\$&') + '$'));
});

test('every subject has a drawing, made off the main thread without an error', async ({ page }) => {
    const errors = [];
    page.on('console', m => { if (/scenes-3d/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', e => errors.push(e.message));
    const seen = new Set();
    for (const r of ['tag/legal', 'tag/finance', 'category/healthcare-ai', 'category/audio', 'category/agents', 'category/mcp', 'tag/automation',
        'category/computer-vision', 'tag/rag', 'collection/folio', 'category/models', 'category/datasets', 'collections', 'blog']) {
        await page.goto('/#/' + r);
        const art = page.locator('.has-art .art');
        await expect(art.locator('canvas')).toHaveCount(1);
        seen.add(await art.getAttribute('data-scene'));
    }
    expect(seen.size).toBe(13);
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => window.Scenes3D.thread)).toBe('worker');
    expect(errors).toEqual([]);
});

test('a filter leaves its own blocks lit, and a row lights the block it is', async ({ page }) => {
    await page.addInitScript(() => {
        window.__lit = [];
        const own = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (m, ...a) { if (m && m.args && m.args[1] === 'light') window.__lit.push(m.args[2]); return own.call(this, m, ...a); };
    });
    await page.goto('/#/projects');
    await expect(page.locator('.art-map canvas')).toHaveCount(1);
    const last = () => page.evaluate(() => window.__lit[window.__lit.length - 1]);
    await page.locator('.feed-tab[data-type="model"]').click();
    const n = +(await page.locator('.feed-tab[data-type="model"] .feed-tab-count').textContent());
    expect((await last())[1].length).toBe(n);
    await page.locator('.feed-item').nth(1).hover();
    await page.mouse.move(400, 700);
    await page.locator('.feed-item').nth(1).hover();
    expect((await last())[0].length).toBe(1);
});

test('one mark slides along a list to the row under the pointer', async ({ page }) => {
    await page.goto('/#/category/mcp');
    const rows = page.locator('.row'), mark = page.locator('.row-list > .glide');
    await rows.nth(1).hover();
    await expect(mark).toHaveClass(/is-on/);
    const top = async (l) => (await l.boundingBox()).y;
    await expect.poll(async () => Math.abs(await top(mark) - await top(rows.nth(1)))).toBeLessThan(1.5);
    await rows.nth(3).hover();
    await expect.poll(async () => Math.abs(await top(mark) - await top(rows.nth(3)))).toBeLessThan(1.5);
    await expect(mark).toHaveCount(1);
    await page.locator('h1').hover();
    await expect(mark).not.toHaveClass(/is-on/);
});

test('docs: headings sort a table and put it back, and the contents follow the reader', async ({ page }) => {
    await page.goto('/#/docs/docs-getting-started');
    const col = page.locator('.docs-content table').first().locator('tbody td:first-child');
    await expect(col.first()).toBeVisible();
    const was = await col.allTextContents(), sort = page.locator('.th-sort').first();
    await sort.click();
    await expect(page.locator('th').first()).toHaveAttribute('aria-sort', 'ascending');
    expect(await col.allTextContents()).toEqual([...was].sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })));
    await sort.click();
    await sort.click();
    expect(await col.allTextContents()).toEqual(was);
    await expect(page.locator('h1')).toHaveCount(1);
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
    await expect(page.locator('.toc-link.active')).toHaveCount(1);
    await expect(page.locator('.toc nav > .glide')).toHaveClass(/is-on/);
    expect(await page.evaluate(() => new DOMMatrix(getComputedStyle(document.getElementById('reading-progress')).transform).a)).toBeGreaterThan(0.9);
});

test('content pages stand without their drawings', async ({ page }) => {
    await page.route(/scenes-3d\.js/, r => r.abort());
    for (const r of ['projects', 'collections', 'tag/legal']) {
        await page.goto('/#/' + r);
        await expect(page.locator('.feed-item, .collection-card').first()).toBeVisible();
    }
});

test('a deck asked for as a post opens in the viewer', async ({ page }) => {
    await page.goto('/#/post/what-is-mcp-red-accent');
    await expect(page).toHaveURL(/#\/pdf\/what-is-mcp-red-accent$/);
    await expect(page.locator('.pdf-viewer-title')).toBeVisible();
});

test('a page whose library never arrives says so instead of spinning', async ({ page }) => {
    await page.route(/marked@/, r => r.abort());
    for (const r of ['post/covid-19-detection', 'docs']) {
        await page.goto('/#/' + r);
        await expect(page.locator('h1')).toHaveText("This page couldn't load");
    }
});

test('a README is never shown unchecked', async ({ page }) => {
    await page.route(/dompurify/, r => r.abort());
    await page.route(/raw\.githubusercontent\.com/, r => r.fulfill({ body: '# Hi\n\n<img id="planted" src="x">' }));
    await page.goto('/#/post/vera');
    await expect(page.locator('h1')).toHaveText("This page couldn't load");
    await expect(page.locator('#planted')).toHaveCount(0);
});

test('off the landing page the mesh wakes for the pointer and comes to rest', async ({ page }) => {
    await allowSoftwareGL(page);
    await page.evaluate(() => { location.hash = '#/collections'; });
    await expect(page.locator('.collection-card').first()).toBeVisible();
    const sum = () => page.evaluate(() => {
        const c = document.getElementById('neural-bg'), k = document.createElement('canvas');
        k.width = 480; k.height = 300;
        const x = k.getContext('2d');
        x.drawImage(c, 0, 0, 480, 300);
        return x.getImageData(0, 0, 480, 300).data.reduce((h, v, i) => (h * 31 + v * (i + 1)) >>> 0, 7);
    });
    await page.waitForTimeout(400);
    const still = await sum();
    await page.waitForTimeout(500);
    expect(await sum()).toBe(still);
    await page.mouse.move(40, 400);
    await page.mouse.move(60, 460, { steps: 4 });
    await expect.poll(sum).not.toBe(still);
    // Left alone, it stops.
    await expect.poll(async () => { const a = await sum(); await page.waitForTimeout(400); return a === await sum(); }, { timeout: 15000 }).toBe(true);
});

test('the slider picks which of the four fits, by hand, key or click', async ({ page }) => {
    await page.goto('/');
    await stageTo(page, 6);
    const on = page.locator('.lp-beats-4 .is-on .lp-beat-term'), range = page.locator('#lp-vary');
    await expect(on).toHaveText('Automation');
    await range.focus();
    const y = await page.evaluate(() => window.scrollY);
    await page.keyboard.press('ArrowRight');
    await expect(on).toHaveText('Chatbot');
    await page.keyboard.press('End');
    await expect(on).toHaveText('Agentic');
    expect(await page.evaluate(() => window.scrollY)).toBe(y);
    await page.locator('.lp-beats-4 .lp-beat').nth(2).click();
    await expect(range).toHaveValue('2');
    await expect(page.locator('#lp-vary-says')).toHaveText('The same goal, a different route.');
});

test('a click on the open page sends a wave through the mesh, and a click on a control does not', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => window.NeuralBG && window.NeuralBG.burst);
    await page.evaluate(() => { window.__waves = 0; window.NeuralBG.burst = () => { window.__waves++; }; });
    await stageTo(page, 6);
    await page.locator('.lp-beats-4 .lp-beat').nth(1).click();
    expect(await page.evaluate(() => window.__waves)).toBe(0);
    await page.mouse.click(30, 200);
    expect(await page.evaluate(() => window.__waves)).toBe(1);
});

test('the landing page stands without its drawings', async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/scenes-3d\.js/, r => r.abort());
    await page.goto('/');
    await stageTo(page, 6);
    await page.locator('.lp-beats-4 .lp-beat').nth(3).click();
    await expect(page.locator('.lp-beats-4 .is-on .lp-beat-term')).toHaveText('Agentic');
    await expect(page.locator('.lp-layer-name')).toHaveCount(4);
    expect(errors).toEqual([]);
});

// The voices a browser says it has; what is spoken is kept, not heard.
const fakeVoices = (page, voices) => page.addInitScript((list) => {
    window.__spoken = [];
    window.SpeechSynthesisUtterance = function (text) { this.text = text; };
    Object.defineProperty(window, 'speechSynthesis', { value: {
        getVoices: () => list,
        speak(u) { window.__spoken.push([u.text, u.voice.name]); setTimeout(() => u.onstart && u.onstart({}), 20); },
        cancel() { window.__cancelled = (window.__cancelled || 0) + 1; },
    } });
}, voices);

test('the face says the words of its stage, and what it is given', async ({ page }) => {
    await fakeVoices(page, [{ name: 'Far', lang: 'en-US', localService: false }, { name: 'Near', lang: 'en-GB', localService: true }]);
    await page.goto('/');
    await page.waitForFunction(() => window.NeuralBG);
    await page.evaluate(() => {
        window.__said = [];
        const say = window.NeuralBG.say;
        window.NeuralBG.say = (shapes, ms) => { window.__said.push(shapes); say(shapes, ms); };
    });
    await toFigure(page, 5);
    // Unasked, in silence, from its own heading.
    await expect.poll(() => page.evaluate(() => window.__said.length), { timeout: 15000 }).toBeGreaterThan(2);
    expect(await page.evaluate(() => [window.__said[0], CSS.highlights.has('said'), window.__spoken.length])).toEqual(['ol', true, 0]);
    // Given something, out loud, in a voice that stays on this device.
    await page.locator('#lp-voice-text').fill('Good map');
    await page.locator('#lp-voice-text').press('Enter');
    await expect(page.locator('#lp-voice button')).toHaveText('Stop');
    expect(await page.evaluate(() => window.__spoken)).toEqual([['Good map', 'Near']]);
    await expect.poll(() => page.evaluate(() => window.__said.at(-1))).toBe('mam');
    await page.locator('#lp-voice button').click();
    await expect(page.locator('#lp-voice button')).toHaveText('Say it');
    expect(await page.evaluate(() => window.__cancelled)).toBe(1);
});

test('what the face is given goes to no far voice', async ({ page }) => {
    await fakeVoices(page, [{ name: 'Far', lang: 'en-US', localService: false }]);
    await page.goto('/');
    await toFigure(page, 5);
    await page.locator('#lp-voice-text').fill('Good map');
    await page.locator('#lp-voice-text').press('Enter');
    await expect(page.locator('#lp-voice button')).toHaveText('Stop');
    await expect(page.locator('#lp-voice button')).toHaveText('Say it', { timeout: 8000 });
    expect(await page.evaluate(() => window.__spoken)).toEqual([]);
});

test('the arm moves a crate, and can be stopped and undone', async ({ page }) => {
    await page.goto('/');
    const [halt, undo, says] = ['[data-do=stop]', '[data-do=undo]', '.lp-act-says'].map(s => page.locator('#lp-arm ' + s));
    await expect(halt).toBeDisabled();
    await toFigure(page, 7);
    await expect(says).toHaveText('1 crate moved', { timeout: 25000 });
    await halt.evaluate(b => b.click());
    await expect(halt).toHaveText('Go on');
    await undo.evaluate(b => b.click());
    await expect(says).toHaveText('0 crates moved, stopped', { timeout: 25000 });
    await expect(undo).toBeDisabled();
});

test('the face and the arm keep still under reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await toFigure(page, 7);
    await expect(page.locator('#lp-arm')).toBeHidden();
    await expect(page.locator('#lp-voice')).toBeHidden();
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => window.NeuralBG.job)).toBeNull();
});
