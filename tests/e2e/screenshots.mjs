import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchFirefox, navigateOptions, readExtension } from './firefox.mjs';
import { serveFixtures } from './fixtures.mjs';
import { buildGallery } from './fixtures/landscapes.mjs';
import {
  closeOnboardingTabs, enterFullZoom, getPrefs, hoverToolbarExpanded, openFixture, openOptions,
  patchPrefs, waitForAnimationFrames, waitForCondition, waitForPopup,
} from './helpers.mjs';

const size = { width: 1280, height: 800 };
const output = resolve('tests/screenshots');

async function frame(page) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await waitForAnimationFrames(page, 5);
  const png = Buffer.from(await page.screenshot());
  assert.equal(png.readUInt32BE(16), size.width);
  assert.equal(png.readUInt32BE(20), size.height);
  return png;
}

async function capture(page, name) {
  await save(name, await frame(page));
}

async function save(name, png) {
  await writeFile(join(output, name + '.png'), png);
  console.log(name);
}

// Stack unscaled crops of two actual views where the second obscures the first.
async function pair(page, name, top, split) {
  const bottom = await frame(page);
  const data = await page.evaluate(async (images, split) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 800;
    const ctx = canvas.getContext('2d');
    for (const [i, src] of images.entries()) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + src;
      await img.decode();
      const y = i ? split : 0;
      const h = i ? 800 - split : split;
      ctx.drawImage(img, 0, 0, 1280, h, 0, y, 1280, h);
    }
    return canvas.toDataURL().split(',')[1];
  }, [top, bottom].map(png => png.toString('base64')), split);
  await save(name, Buffer.from(data, 'base64'));
}

async function settings(browser, url, ready = '#save_button') {
  const page = await browser.newPage();
  await page.setViewport(size);
  await navigateOptions(page, browser, url);
  await page.waitForSelector(ready, { visible: true });
  return page;
}

async function shoot(browser, fixtures, files, optionsUrl) {
  const { hz, md, ui } = await getPrefs(browser, optionsUrl, ['hz', 'md', 'ui']);
  await patchPrefs(browser, optionsUrl, {
    hz: { ...hz, backdrop: 55, capWH: true, videoRememberVolume: true, mediaVolume: 60 },
    ui: { ...ui, theme: 'dark' },
    md: { ...md, enabled: true, showProgressTab: false, delayMs: 0 },
  });
  const page = await browser.newPage();
  await page.setViewport(size);
  await buildGallery(page, files);
  async function hover(index) {
    await openFixture(page, fixtures.origin + '/gallery');
    await page.hover('#item' + index);
  }
  await hover(0);
  await waitForPopup(page, 'Print', s => s.visible && s.image?.width === 900 && s.dimensions);
  await capture(page, '01-hover');
  await enterFullZoom(page);
  await hoverToolbarExpanded(page);
  await page.click('div.imagus >>> #imagus-toolbar [data-action="infoToggle"]');
  await waitForPopup(page, 'Media info', s => s.infoVisible && /image\/png/.test(s.infoText));
  await capture(page, '02-zoom');

  await hover(4);
  await waitForPopup(page, 'Album', s => s.albumCount === '1 / 4');
  await page.keyboard.press('ArrowRight');
  await waitForPopup(page, 'Second print', s => s.albumCount === '2 / 4');
  await page.keyboard.press('a');
  await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot
    ?.querySelectorAll('#imagus-gallery input[type="checkbox"]').length === 4);
  await page.click('div.imagus >>> #imagus-gallery input[type="checkbox"]');
  await waitForCondition(page, () => Boolean(document.querySelector('div.imagus')?.shadowRoot
    ?.querySelector('#imagus-gallery input:checked')));
  await capture(page, '03-gallery');

  await hover(5);
  await waitForPopup(page, 'WebM', s => s.video?.time > 0);
  await enterFullZoom(page);
  await hoverToolbarExpanded(page);
  await page.keyboard.press(']');
  await waitForPopup(page, 'Playback speed', s => s.video?.playbackRate === 1.25);
  await capture(page, '04-video');
  await openFixture(page, fixtures.origin + '/gallery');

  const opt = await settings(browser, optionsUrl);
  const tab = section => opt.click(`nav#nav_menu a[href="#${section}"]`);
  await tab('settings');
  await opt.waitForSelector('#ui_theme', { visible: true });
  await opt.evaluate(() => document.querySelector('#ui_theme').scrollIntoView({ block: 'center', behavior: 'instant' }));
  await capture(opt, '05-settings');
  await tab('tools');
  await opt.click('#keys_hz-reset');
  await opt.keyboard.press('s');
  await waitForCondition(opt, () => document.body.innerText.includes('Conflicting shortcuts'));
  await opt.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await capture(opt, '06-shortcuts');
  await opt.close();

  const rule = dir => ({ link: '^prints\\.example/(.+)$', to: 'https://prints.example/' + dir + '/$1.png' });
  await patchPrefs(browser, optionsUrl, {
    sieve: { Landscapes: rule('originals') }, sieveBase: { Landscapes: rule('small') },
  });
  const sieve = await settings(browser, optionsUrl);
  await sieve.click('nav#nav_menu a[href="#sieve"]');
  await sieve.waitForSelector('#sieve_container > div', { visible: true });
  await sieve.type('#sieve_test_url', 'https://prints.example/moonrise');
  await sieve.click('#sieve_test_run');
  await waitForCondition(sieve, () => document.body.innerText.includes('originals'));
  const test = await frame(sieve);
  await sieve.click('#sieve_sec [data-action="import-rules"]');
  await sieve.waitForSelector('#importer textarea', { visible: true });
  await sieve.type('#importer textarea', JSON.stringify({ Landscapes: rule('full') }));
  await sieve.click('#imprt_text');
  await sieve.waitForSelector('#sieve_update_modal', { visible: true });
  await waitForCondition(sieve, () => document.querySelector('#sieve_preview_meta')?.innerText.includes('SHA-256') &&
    document.querySelector('#sieve_preview_changes')?.innerText.includes('Keep mine'));
  await pair(sieve, '07-sieve', test, 398);
  await sieve.close();

  const downloads = await settings(browser, optionsUrl);
  await downloads.click('nav#nav_menu a[href="#mass-download"]');
  await waitForCondition(downloads, () => document.body.innerText.includes('Album handling mode'));
  await downloads.evaluate(() => window.scrollTo({ top: 134, behavior: 'instant' }));
  const top = await frame(downloads);
  const progress = await settings(browser, new URL('mass-download-progress.html', optionsUrl).href, '#md-count-total');
  const result = await progress.evaluate(async url => {
    const tab = (await window.browser.tabs.query({})).find(t => t.url === url);
    return window.browser.runtime.sendMessage({ cmd: 'md:start', tabId: tab.id, picker: false });
  }, page.url());
  assert(result.ok, JSON.stringify(result));
  await waitForCondition(progress, () => Number(document.querySelector('#md-count-completed').textContent) === 6);
  await pair(progress, '08-downloads', top, 300);
}

const directory = resolve(process.env.BAIM_TEST_EXT ?? 'src');
const extension = await readExtension(directory);
extension.uuid = randomUUID();
const origin = 'moz-extension://' + extension.uuid;
const files = new Map();
const profile = await mkdtemp(join(tmpdir(), 'baim-screenshots-'));
let fixtures;
let browser;
try {
  await mkdir(output, { recursive: true });
  fixtures = await serveFixtures(files);
  browser = await launchFirefox(profile, extension, fixtures);
  await browser.installExtension(directory);
  const optionsUrl = new URL(extension.options, origin).href;
  await (await openOptions(browser, optionsUrl)).close();
  await closeOnboardingTabs(browser, origin);
  await shoot(browser, fixtures, files, optionsUrl);
} finally {
  try {
    await browser?.close();
  } finally {
    await Promise.all([fixtures?.close(), rm(profile, { recursive: true, force: true })]);
  }
}
