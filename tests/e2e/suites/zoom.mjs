import assert from 'node:assert/strict';

const caption = 'Selectable fixture caption alpha beta gamma delta epsilon zeta eta theta iota kappa lambda';

function readZoom() {
  const root = document.querySelector('div.imagus')?.shadowRoot;
  const popup = root?.querySelector('#imagus-popup.show');
  if (!popup) return null;
  const caption = popup.querySelector('#imagus-caption');
  const span = caption?.querySelector('span');
  const range = document.createRange();
  if (span) range.selectNodeContents(span);
  return {
    box: popup.getBoundingClientRect().toJSON(),
    caption: caption?.getBoundingClientRect().toJSON(),
    text: range.getBoundingClientRect().toJSON(),
    selection: (root.getSelection?.() ?? window.getSelection()).toString(),
    fz: popup.classList.contains('fz'),
    dragging: popup.classList.contains('dragging'),
    rotated: popup.dataset.rotate,
    viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
  };
}

function settlePointer(page) {
  return page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

export async function registerZoomTests(t, {
  page, browser, optionsUrl, origin, testOptions, getPrefs, patchPrefs, openFixture, waitForImage,
  largeImage, waitForCondition, clearClipboard, waitForClipboard,
}) {
  async function withZoomPrefs(hz, test) {
    const previous = await getPrefs(browser, optionsUrl, ['hz']);
    await patchPrefs(browser, optionsUrl, { hz: {
      reduceMotion: 'on', resizeModeType: 'orig', fzPlacement: 'center', fzMode: 1,
      capText: true, capOver: true, capPos: 0, maxW: 0, maxH: 0, ...hz,
    } });
    try {
      await test();
    } finally {
      await patchPrefs(browser, optionsUrl, { hz: previous.hz });
    }
  }

  async function hoverFixture(corner) {
    await openFixture(page, `${origin}/index.html`);
    await page.$eval('#thumbnail', (thumb, title, edge) => {
      thumb.title = thumb.parentElement.title = title;
      if (edge) {
        Object.assign(thumb.parentElement.style, {
          position: 'fixed',
          [edge === 'start' ? 'top' : 'bottom']: '0',
          [edge === 'start' ? 'left' : 'right']: '0',
        });
      }
    }, caption, corner);
    if (corner) {
      const { x, y } = await page.$eval('#thumbnail', (thumb, edge) => {
        const rect = thumb.getBoundingClientRect();
        return edge === 'start' ? { x: rect.left + 8, y: rect.top + 8 } : { x: rect.right - 8, y: rect.bottom - 8 };
      }, corner);
      await page.mouse.move(x, y);
    } else await page.hover('#thumbnail');
    await waitForImage(page, origin, largeImage, `Captioned image should open on hover (${corner ?? 'default'})`);
  }

  async function beginCaptionDrag() {
    await hoverFixture();
    await page.keyboard.press('Enter');
    for (let i = 0; i < 3; i++) await page.keyboard.press('+');
    const point = ({ text }) => ({ x: Math.max(12, text.left + text.width * 0.65), y: text.top + text.height / 2 });
    const fullZoom = await page.evaluate(readZoom);
    assert(fullZoom.fz && fullZoom.box.width > fullZoom.viewport.width, 'The image must be large enough to pan');
    let start = point(fullZoom);
    await page.mouse.move(start.x, start.y);
    await settlePointer(page);
    start = point(await page.evaluate(readZoom));
    await page.mouse.move(start.x, start.y);
    await settlePointer(page);
    const before = await page.evaluate(readZoom);
    assert(start.x + 100 < before.text.right, 'The drag must end within the caption text');
    await page.mouse.down();
    await page.mouse.move(start.x + 100, start.y, { steps: 8 });
    await settlePointer(page);
    return { before, selecting: await page.evaluate(readZoom) };
  }

  await t.test('F97: selecting a caption in pointer-follow full zoom keeps the popup stationary', testOptions, async () => {
    await withZoomPrefs({ fzMode: 1 }, async () => {
      const { before, selecting } = await beginCaptionDrag();
      await page.mouse.up();
      assert(selecting.selection.length > 10, 'The native selection must include caption text');
      assert.equal(selecting.dragging, false);
      assert.deepEqual(selecting.box, before.box, 'Caption selection must leave the popup in place');
    });
  });

  await t.test('F98: releasing a caption drag preserves the selection and native copy', testOptions, async () => {
    for (const fzMode of [1, 2]) {
      await withZoomPrefs({ fzMode }, async () => {
        await clearClipboard(browser, optionsUrl);
        const { selecting } = await beginCaptionDrag();
        await page.mouse.up();
        await settlePointer(page);
        const released = await page.evaluate(readZoom);
        assert(released?.fz, `Caption release must leave full-zoom mode ${fzMode} open`);
        assert(selecting.selection.length > 10);
        assert.equal(released.selection, selecting.selection, 'Mouseup must preserve the selection');
        await page.keyboard.down('Control');
        await page.keyboard.press('c');
        await page.keyboard.up('Control');
        await waitForClipboard(browser, 'Ctrl+C must copy the selected caption', clip => clip.text === released.selection,
          undefined, optionsUrl);

        await page.bringToFront();
        await page.mouse.click(released.viewport.width / 2, released.viewport.height / 2);
        await waitForCondition(page, () =>
          !document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-popup.show'));
      });
    }
  });

  await t.test('F99: all five hover fit shortcuts respect configured popup limits', testOptions, async () => {
    await withZoomPrefs({ zoomInHover: true, maxW: 200, maxH: 100 }, async () => {
      await hoverFixture();
      for (const key of ['1', '2', '3', '4', '5']) {
        await page.keyboard.press(key);
        const { box, fz } = await page.evaluate(readZoom);
        assert(!fz && box.width <= 200 && box.height <= 100,
          `Key ${key} must keep the hover popup within 200×100, got ${box.width}×${box.height}`);
      }
      await page.keyboard.press('Enter');
      const { box, fz } = await page.evaluate(readZoom);
      assert(fz && box.width > 200 && box.height > 100, 'Full zoom must remain exempt from the hover limits');
    });
  });

  await t.test('F100: cursor full zoom keeps media and outside captions within the viewport', testOptions, async () => {
    for (const capPos of [0, 1]) {
      await withZoomPrefs({ fzPlacement: 'cursor', capOver: false, capPos }, async () => {
        for (const corner of ['start', 'end']) {
          await hoverFixture(corner);
          await page.keyboard.press('Enter');
          const { box, caption, fz, viewport } = await page.evaluate(readZoom);
          assert(fz && caption.height > 0 && box.height + caption.height < viewport.height,
            'The full-zoom image and caption must both fit in the viewport');
          assert(Math.min(box.top, caption.top) >= -1 && Math.max(box.bottom, caption.bottom) <= viewport.height + 1,
            `Caption position ${capPos}, corner ${corner} clips the popup: ${JSON.stringify({ box, caption, viewport })}`);
          assert(corner === 'start' ? box.left <= 2 : box.right >= viewport.width - 2,
            'Cursor placement must keep the fitting popup anchored to the corner');
        }
      });
    }
  });

  await t.test('F101: rotated hover fit uses the transformed border dimensions', testOptions, async () => {
    await withZoomPrefs({ zoomInHover: true, customCss: '#imagus-popup { border-width: 24px 4px; }' }, async () => {
      await hoverFixture();
      await page.keyboard.press('r');
      assert.equal((await page.evaluate(readZoom)).rotated, '90');
      for (const [key, axis] of [['4', 'width'], ['5', 'height']]) {
        await page.keyboard.press(key);
        const { box, fz, viewport } = await page.evaluate(readZoom);
        assert(!fz && box[axis] <= viewport[axis] && viewport[axis] - box[axis] <= 6,
          `Rotated key ${key} must fit the viewport ${axis}: got ${box[axis]}, viewport ${viewport[axis]}`);
      }
    });
  });
}
