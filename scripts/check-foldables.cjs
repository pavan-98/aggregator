// Dev helper: checks the layout at folded, unfolded and desktop sizes, in every language,
// and that folding or unfolding keeps the reader's place. Needs Playwright.
//   node scripts/check-foldables.cjs [site-url] [screenshot-dir]
// Defaults to a local build served on port 8080 (see "Run locally" in the README).
const { chromium } = require('playwright');
const path = require('path');

const SITE = (process.argv[2] || 'http://localhost:8080/').replace(/\/?$/, '/');
const SHOTS = process.argv[3];
// Typical CSS sizes of foldable screens, plus both sides of every layout breakpoint.
const SIZES = [
  [344, 882], [412, 460], [599, 800], [600, 800], [690, 829], [767, 800], [768, 800], [829, 690], [883, 852],
  [915, 412], [1023, 800], [1024, 768], [1180, 800], [1280, 800],
];
const VIEWS = ['home', 'news', 'gold', 'settings'];
const LANGS = ['en', 'te', 'ta'];
let failed = 0;
const check = (ok, msg) => { if (!ok) { failed++; console.log('FAIL', msg); } };

async function open(browser, [width, height], hash, uiLang = 'en') {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 2 : 1, serviceWorkers: 'block' });
  await ctx.addInitScript((s) => {
    localStorage.setItem('pnd.v1', JSON.stringify(s));
    sessionStorage.setItem('pnd.visit', '1');
  }, { schema: 3, city: 'hyderabad', uiLang, newsLang: 'auto', theme: 'light', active: 'top', installDismissed: Date.now(), install: { visits: 1, shown: 9, last: Date.now() } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => check(false, `${width}x${height} ${hash}: ${e.message}`));
  await p.goto(SITE + hash, { waitUntil: 'load' });
  await p.waitForSelector(hash === '#/gold' ? '.gold-page' : hash === '#/settings' ? '.settings' : '.view:not([hidden]) .story:not(.skeleton)');
  await p.waitForTimeout(250);
  return p;
}

// Nothing may stick out of the page or be cut off inside its card.
async function layout(browser, size, lang) {
  for (const v of VIEWS) {
    const p = await open(browser, size, `#/${v}`, lang);
    const name = `${size.join('x')} ${v} ${lang}`;
    const bad = await p.evaluate(() => {
      const out = [];
      const W = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth > W) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${W})`);
      for (const el of document.querySelectorAll('.view:not([hidden]) :is(.card, .story, .rate, .seg, table, .calc-in), .tabbar a')) {
        if (el.offsetWidth && (el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > W + 1)) out.push(`${el.className || el.tagName}: ${el.scrollWidth} > ${el.clientWidth}`);
      }
      const rail = document.querySelector('.tabbar').getBoundingClientRect();
      const main = document.querySelector('.view:not([hidden])').getBoundingClientRect();
      if (rail.height > rail.width && rail.right > main.left) out.push('rail covers the page');
      return [...new Set(out)].slice(0, 4);
    });
    check(!bad.length, `${name}: ${bad.join('; ')}`);
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name.replaceAll(' ', '-')}.png`) });
    await p.context().close();
  }
}

const COVER = [344, 882];
async function keepsPlace(browser, from, to) {
  const name = `${from.join('x')} -> ${to.join('x')}`;
  const resize = async (p, [width, height]) => { await p.setViewportSize({ width, height }); await p.waitForTimeout(600); };

  const p = await open(browser, from, '#/news');
  await p.evaluate(() => window.scrollTo(0, 2400));
  await p.waitForTimeout(200);
  // Stories whose headline starts on screen, below the bars.
  const onScreen = () => p.evaluate(() => {
    const top = innerWidth < 1180 ? document.querySelector('.topics').getBoundingClientRect().bottom : 0;
    return [...document.querySelectorAll('#news-feed .story')]
      .filter((x) => x.getBoundingClientRect().bottom > top + 24 && x.getBoundingClientRect().top < innerHeight)
      .map((x) => x.querySelector('a').href);
  });
  const reading = (await onScreen())[0];
  for (const size of [to, from]) {
    await resize(p, size);
    const at = (await onScreen()).indexOf(reading);
    check(at >= 0 && at < 2, `${name}: story being read (${reading}) is at position ${at} at ${size.join('x')}`);
  }
  await p.context().close();

  const g = await open(browser, from, '#/gold');
  const input = g.locator('.calc-in input').first();
  await input.fill('12.5');
  for (const size of [to, from]) {
    await resize(g, size);
    const s = await input.evaluate((el) => ({ focus: el === document.activeElement, value: el.value, y: el.getBoundingClientRect().top, h: innerHeight }));
    check(s.focus && s.value === '12.5' && s.y > 0 && s.y < s.h, `${name}: calculator lost its place at ${size.join('x')} ${JSON.stringify(s)}`);
  }
  // A refresh while typing must not close the keyboard either.
  await g.evaluate(() => document.querySelector('#btn-refresh').click());
  await g.waitForTimeout(600);
  check(await input.evaluate((el) => el === document.activeElement && el.value === '12.5'), `${name}: refresh interrupted typing`);
  check(await g.locator('.gold-col > .card').count() >= 8, `${name}: cards missing after refresh`);
  const fit = await g.evaluate(() => { const c = document.querySelector('.gold-page .chart'); return [c.clientWidth, c.querySelector('svg')?.viewBox.baseVal.width]; });
  check(fit[0] === fit[1], `${name}: chart drawn for the wrong width ${fit}`);
  await g.context().close();
}

(async () => {
  const browser = await chromium.launch();
  const jobs = [
    ...SIZES.flatMap((s) => LANGS.map((l) => () => layout(browser, s, l))),
    ...[[690, 829], [829, 690], [1180, 800]].flatMap((s) => [() => keepsPlace(browser, COVER, s), () => keepsPlace(browser, s, COVER)]),
  ];
  const total = jobs.length;
  await Promise.all(Array.from({ length: 4 }, async () => { while (jobs.length) await jobs.shift()(); }));
  await browser.close();
  console.log(failed ? `${failed} problem(s)` : `ok: ${total} checks`);
  process.exit(failed ? 1 : 0);
})();
