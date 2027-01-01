import assert from 'node:assert/strict';

/**
 * Moves the pointer between every pair of neighbouring controls that open a
 * popup, both ways, and up into each popup. Never may two popups show.
 */
export async function assertOnePopup(tab, names) {
  // Watch every change to the page, so an overlap shorter than a frame counts.
  await tab.evaluate((popups) => {
    window.mostPopups = 0;
    new MutationObserver(() => {
      window.mostPopups = Math.max(
        window.mostPopups,
        document.querySelectorAll(popups).length,
      );
    }).observe(document.body, { childList: true, subtree: true });
  }, POPUPS);
  const triggers = await tab
    .locator('button[data-rr-panel]:visible, .rr-time-pill')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        name: element.dataset.rrPanel ?? 'time',
        left: element.getBoundingClientRect().left,
      })),
    );
  assert.deepEqual(
    triggers
      .sort((one, other) => one.left - other.left)
      .map(({ name }) => name),
    names,
  );
  const center = async (name) => {
    const box = await popupTrigger(tab, name).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const travel = async (from, to) => {
    const [start, end] = [await center(from), await center(to)];
    await tab.mouse.move(start.x, start.y);
    assert.deepEqual(await shownPopups(tab), [from], `hovering ${from}`);
    for (let step = 1; step <= 10; step++) {
      await tab.mouse.move(
        start.x + ((end.x - start.x) * step) / 10,
        start.y + ((end.y - start.y) * step) / 10,
      );
      const popups = await shownPopups(tab);
      assert.ok(
        popups.length <= 1,
        `${from} to ${to}, step ${step}: ${popups}`,
      );
    }
    assert.deepEqual(await shownPopups(tab), [to], `${from} to ${to}`);
  };
  for (const [i, name] of names.slice(1).entries()) {
    await travel(names[i], name);
    await travel(name, names[i]);
  }
  for (const name of names) {
    const at = await center(name);
    await tab.mouse.move(at.x, at.y);
    await shownPopups(tab);
    const popup = await tab.locator(POPUPS).boundingBox();
    await tab.mouse.move(at.x, popup.y + popup.height - 6, { steps: 8 });
    assert.deepEqual(await shownPopups(tab), [name], `into the ${name} popup`);
  }
  await tab.mouse.move(1, 1);
  await assertNeverTwo(tab);
}

/** No two popups have shown, even for a moment, since `assertOnePopup` began. */
export async function assertNeverTwo(tab) {
  assert.equal(
    await tab.evaluate(() => window.mostPopups),
    1,
    'two popups showed for a moment',
  );
}

const POPUPS = '.rr-control-panel, .rr-start-tooltip';

export const popupTrigger = (tab, name) =>
  tab.locator(
    name === 'time' ? '.rr-time-pill' : `button[data-rr-panel="${name}"]`,
  );

/** The popups on screen once the last input has been drawn. */
export async function shownPopups(tab) {
  await tab.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  return tab
    .locator(POPUPS)
    .evaluateAll((popups) =>
      popups.map((popup) => popup.dataset.rrPanel ?? 'time'),
    );
}
