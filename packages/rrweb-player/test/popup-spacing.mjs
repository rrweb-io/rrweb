import assert from 'node:assert/strict';

/**
 * Checks that an open popup uses the spacing every popup shares: rows 30px
 * high and 2px apart, 4px from each edge, and 4px on both sides of a divider.
 * Text starts 8px into a row, in line with the heading; nested rows start later.
 * A row with a description under its label is taller.
 */
export async function assertPopupSpacing(panel, name, { rows, dividers = 0 }) {
  const found = await panel.evaluate((element) => {
    const edge = element.getBoundingClientRect();
    const heading = element
      .querySelector('.rr-control-panel__header')
      .getBoundingClientRect();
    const slider = element.querySelector('.rr-control-range');
    const scale = (value) => Math.round(value * 10) / 10;
    const boxes = [...element.querySelectorAll('.rr-row')].map((row) => ({
      ...row.getBoundingClientRect().toJSON(),
      described: row.querySelector('small') !== null,
      inset: parseFloat(getComputedStyle(row).paddingLeft),
    }));
    const value = element.querySelector('.rr-control-value');
    const lines = [...element.querySelectorAll('.rr-rows')].filter((group) => {
      const { borderTopWidth, borderTopStyle, borderTopColor } =
        getComputedStyle(group);
      return (
        borderTopWidth === '1px' &&
        borderTopStyle === 'solid' &&
        !/^(transparent|rgba\(.*, 0\))$/.test(borderTopColor)
      );
    });
    return {
      top: scale(
        (value ? value.getBoundingClientRect().top : boxes[0].top) -
          heading.bottom,
      ),
      underSlider:
        slider && scale(boxes[0].top - slider.getBoundingClientRect().bottom),
      left: boxes.map((box) => scale(box.left - edge.left - 1)),
      right: boxes.map((box) => scale(edge.right - 1 - box.right)),
      heights: boxes
        .filter((box) => !box.described)
        .map((box) => scale(box.height)),
      gaps: boxes.slice(1).map((box, i) => scale(box.top - boxes[i].bottom)),
      bottom: scale(edge.bottom - 1 - boxes.at(-1).bottom),
      count: boxes.length,
      insets: boxes.map((box) => box.inset),
      described: boxes
        .filter((box) => box.described)
        .map((box) => scale(box.height)),
      lines: lines.map((group) => {
        const line = group.getBoundingClientRect().top;
        const above = group.previousElementSibling.getBoundingClientRect();
        const below = group.querySelector('.rr-row').getBoundingClientRect();
        return [scale(line - above.bottom), scale(below.top - line - 1)];
      }),
      actions: element.querySelectorAll(
        '.rr-control-panel__body :is(li > *, label)',
      ).length,
    };
  });
  const report = `${name} spacing: ${JSON.stringify(found)}`;
  const near = (actual, expected) => Math.abs(actual - expected) <= 0.5;
  assert.equal(found.count, rows, report);
  assert.equal(
    found.actions,
    rows,
    `${name} has a row without the shared style`,
  );
  assert.ok(near(found.top, 4) && near(found.bottom, 4), report);
  assert.ok(
    [...found.left, ...found.right].every((inset) => near(inset, 4)),
    report,
  );
  assert.ok(
    found.heights.every((height) => near(height, 30)),
    report,
  );
  assert.ok(
    found.insets.every((inset) => inset >= 8),
    report,
  );
  assert.ok(
    found.described.every((height) => height > 40),
    report,
  );
  assert.equal(
    found.lines.length,
    dividers + (found.underSlider === null ? 0 : 1),
    report,
  );
  assert.ok(
    found.lines.flat().every((space) => near(space, 4)),
    report,
  );
  if (found.underSlider !== null) assert.ok(near(found.underSlider, 9), report);
  assert.equal(
    found.gaps.filter((gap) => near(gap, 9)).length,
    dividers,
    report,
  );
  assert.equal(
    found.gaps.filter((gap) => near(gap, 2)).length,
    rows - 1 - dividers,
    report,
  );
}
