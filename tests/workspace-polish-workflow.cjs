const assert = require('node:assert/strict')

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

module.exports = async function workspacePolishWorkflow({ run, viewport, capture, setSize }) {
  async function check(expr) {
    for (let i = 0; i < 60; i++) {
      if (await run(expr)) return
      await wait(75)
    }
    throw Error(
      'Workspace polish check timed out: ' +
        expr +
        ' | footer: ' +
        (await run("document.querySelector('footer')?.textContent || ''")),
    )
  }

  async function button(label, scope = 'body') {
    const ok = await run(
      `(() => {
        const b = Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')}))
          .find(el => el.textContent.trim() === ${JSON.stringify(label)} && !el.disabled);
        if (!b) return false;
        b.click();
        return true;
      })()`,
    )
    assert(ok, `Enabled button missing (${scope}): ${label}`)
    await wait(60)
  }

  async function setInput(selector, value, blur = true) {
    await run(
      `(() => {
        const e = document.querySelector(${JSON.stringify(selector)});
        e.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(value)});
        e.dispatchEvent(new Event('input', { bubbles: true }));
      })()`,
    )
    await wait(35)
    if (blur) {
      await run(
        `(() => {
          const e = document.querySelector(${JSON.stringify(selector)});
          let done = false;
          e.addEventListener('focusout', () => { done = true }, { once: true });
          e.blur();
          if (!done) e.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        })()`,
      )
      await wait(40)
    }
  }

  async function choosePort(label, option) {
    const sel = JSON.stringify(`select[aria-label="${label}"]`)
    await run(
      `(() => {
        const el = document.querySelector(${sel});
        el.value = Array.from(el.options).find(o => o.textContent === ${JSON.stringify(option)}).value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`,
    )
    await wait(40)
  }

  await setSize(1280, 800)
  await wait(150)

  // 1. Empty assembly onboarding card + empty hierarchy/analysis
  await button('New project')
  await run(
    "Array.from(document.querySelectorAll('.modal button')).find(b => b.textContent.trim() === 'Discard')?.click()",
  )
  await check(
    "document.querySelectorAll('.node').length === 0 && !!document.querySelector('.onboarding-card') && document.querySelector('.status-pill')?.textContent.trim() === 'Empty'",
  )
  assert.equal(await run("document.querySelector('.primary').disabled"), true)
  assert(
    await run("document.querySelector('.tree')?.textContent.includes('No components yet')"),
    'Empty assembly tree must show empty-state guidance',
  )
  await wait(150)
  await capture('empty-assembly')

  // Onboarding AI Designer quick-start opens AI panel in Design mode
  await button('AI Designer', '.onboarding-card')
  await check(
    "!!document.querySelector('.ai-panel') && document.querySelector('.ai-panel [aria-label=\"Assistant mode\"]')?.value === 'design' && !!document.querySelector('.ai-panel [aria-label=\"Design input RPM\"]')",
  )
  await run("document.querySelector('.ai-panel [aria-label=\"Close AI panel\"]').click()")
  await check("!document.querySelector('.ai-panel')")

  // Onboarding Add Spur gear + Connections diagnostic hint + Library empty-search feedback
  await button('Add Spur gear', '.onboarding-card')
  await check("document.querySelectorAll('.node').length === 1 && !document.querySelector('.onboarding-card')")
  await run("document.querySelector('[aria-label=\"Add Spur gear\"]').click()")
  await check("document.querySelectorAll('.node').length === 2")

  await run(
    "Array.from(document.querySelectorAll('.tabs button')).find(b => b.textContent.startsWith('Connections')).click()",
  )
  await check("!!document.querySelector('.connections')")
  assert(
    await run(
      "Array.from(document.querySelectorAll('.connections select option')).some(o => o.textContent.includes('Choose port'))",
    ),
    'Connections form must display Choose port prompt',
  )
  await choosePort('From / driver', 'Spur gear 1 / mesh')
  await choosePort('To / driven', 'Spur gear 2 / mesh')
  await check(
    "document.querySelector('.connections')?.textContent.includes('Required center distance: 40 mm') && document.querySelector('.connections .warning')?.textContent.includes('Set center distance to 40 mm')",
  )
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.connections button')).find(b => b.textContent.trim() === 'Create connection').disabled",
    ),
    true,
  )
  await button('Analysis', '.tabs')

  // Library empty-search feedback and reset
  await setInput('[aria-label="Search library"]', 'nonexistent-xyz', false)
  await check(
    "document.querySelectorAll('.lib-item').length === 0 && document.querySelector('.lib-empty')?.textContent.includes('No components match \"nonexistent-xyz\"')",
  )
  await button('Reset filter', '.lib-empty')
  await check(
    "!document.querySelector('.lib-empty') && document.querySelectorAll('.lib-item').length > 0 && document.querySelector('[aria-label=\"Search library\"]').value === ''",
  )

  // 2. Native compound gearbox via onboarding quick-start: proportional stage bars & metrics
  await button('New project')
  await run(
    "Array.from(document.querySelectorAll('.modal button')).find(b => b.textContent.trim() === 'Discard')?.click()",
  )
  await check("!!document.querySelector('.onboarding-card')")
  await button('Compound gearbox', '.onboarding-card')
  await check(
    "document.querySelectorAll('.node').length === 9 && document.querySelector('.status-pill')?.textContent.trim() === 'Solved' && document.querySelectorAll('.stage-item').length === 2",
  )
  assert.equal(await run("document.querySelector('.dir-pill')?.textContent.trim()"), 'CCW (+)')
  const barWidths = await run(`({
    speed: Array.from(document.querySelectorAll('.stage-bar-speed'), el => parseFloat(el.style.width)),
    torque: Array.from(document.querySelectorAll('.stage-bar-torque'), el => parseFloat(el.style.width)),
  })`)
  assert.equal(barWidths.speed[0], 100)
  assert(barWidths.speed[1] > 30 && barWidths.speed[1] < 35, 'Stage 2 speed bar must be proportional (~33.3%)')
  assert(barWidths.torque[0] > 30 && barWidths.torque[0] < 35, 'Stage 1 torque bar must be proportional (~33.3%)')
  assert.equal(barWidths.torque[1], 100)
  await run("document.querySelector('.viewbar button').click()")
  await wait(200)
  await capture('compound-gearbox')

  // 3. Running simulation screenshot (Pause button + Playback running footer)
  await run("document.querySelector('.primary').click()")
  await check(
    "document.querySelector('.primary').textContent.includes('Pause') && document.querySelector('footer').textContent.includes('Playback running')",
  )
  await wait(140)
  await capture('running-simulation')
  await run("document.querySelector('.primary').click()")
  await button('Reset', '.transport')
  await check("document.querySelector('footer').textContent.includes('Transmission ready')")

  // 4. Viewport presets (Iso, Top, Front, Right), Persp/Ortho toggle, and Grid toggle
  await button('Iso', '.viewbar')
  await check(
    "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Iso')?.getAttribute('aria-pressed') === 'true'",
  )
  await wait(150)
  const isoView = await viewport()

  await button('Top', '.viewbar')
  await check(
    "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Top')?.getAttribute('aria-pressed') === 'true'",
  )
  await wait(150)
  const topView = await viewport()
  assert(!isoView.equals(topView), 'Top preset must change rendered viewport')

  await button('Front', '.viewbar')
  await check(
    "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Front')?.getAttribute('aria-pressed') === 'true'",
  )
  await wait(150)
  const frontView = await viewport()
  assert(!topView.equals(frontView), 'Front preset must change rendered viewport')

  await button('Right', '.viewbar')
  await check(
    "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Right')?.getAttribute('aria-pressed') === 'true'",
  )
  await wait(150)
  const rightView = await viewport()
  assert(!frontView.equals(rightView), 'Right preset must change rendered viewport')

  await button('Iso', '.viewbar')
  await check(
    "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Iso')?.getAttribute('aria-pressed') === 'true'",
  )
  await wait(150)
  const isoRestored = await viewport()
  assert(!rightView.equals(isoRestored), 'Iso preset must restore isometric angle')

  // Persp / Ortho projection toggle
  assert.equal(await run("document.querySelector('.viewbar span').textContent.trim()"), 'Perspective')
  await button('Persp', '.viewbar')
  await check("document.querySelector('.viewbar span').textContent.trim() === 'Orthographic'")
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Ortho')?.getAttribute('aria-pressed')",
    ),
    'true',
  )
  await wait(150)
  const orthoView = await viewport()
  assert(!isoRestored.equals(orthoView), 'Orthographic projection must change rendered viewport')

  await button('Ortho', '.viewbar')
  await check("document.querySelector('.viewbar span').textContent.trim() === 'Perspective'")
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Persp')?.getAttribute('aria-pressed')",
    ),
    'false',
  )
  await wait(150)
  const perspRestored = await viewport()
  assert(!orthoView.equals(perspRestored), 'Perspective toggle must restore perspective projection')

  // Grid toggle
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Grid')?.getAttribute('aria-pressed')",
    ),
    'true',
  )
  await button('Grid', '.viewbar')
  await check(
    "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Grid')?.getAttribute('aria-pressed') === 'false'",
  )
  await wait(150)
  const noGridView = await viewport()
  assert(!perspRestored.equals(noGridView), 'Grid toggle off must change rendered viewport')

  await button('Grid', '.viewbar')
  await check(
    "Array.from(document.querySelectorAll('.viewbar button')).find(b => b.textContent.trim() === 'Grid')?.getAttribute('aria-pressed') === 'true'",
  )
  await wait(150)
  const gridRestored = await viewport()
  assert(!noGridView.equals(gridRestored), 'Grid toggle on must restore reference grid')

  // 5. Collapsible Library and Inspector panels
  const wOpen = await run("document.querySelector('.canvas').clientWidth")
  await button('Library', '.toolbar')
  await check("!document.querySelector('.tree')")
  const wLeftCollapsed = await run("document.querySelector('.canvas').clientWidth")
  assert(wLeftCollapsed > wOpen, 'Collapsing Library must widen viewport canvas')

  await button('Inspector', '.toolbar')
  await check("!document.querySelector('.inspector')")
  const wBothCollapsed = await run("document.querySelector('.canvas').clientWidth")
  assert(wBothCollapsed > wLeftCollapsed, 'Collapsing Inspector must widen viewport canvas further')
  assert.equal(
    await run("document.querySelector('canvas').clientWidth === document.querySelector('.canvas').clientWidth"),
    true,
  )

  await button('Library', '.toolbar')
  await button('Inspector', '.toolbar')
  await check("!!document.querySelector('.tree') && !!document.querySelector('.inspector')")
  const wRestored = await run("document.querySelector('.canvas').clientWidth")
  assert.equal(wRestored, wOpen, 'Expanding both panels must restore viewport canvas width')

  // 6. About / Shortcuts modal (button and '?' shortcut)
  await run("document.querySelector('[aria-label=\"About Blueprint and shortcuts\"]').click()")
  await check(
    "document.querySelector('.about-modal #about-title')?.textContent === 'Blueprint' && document.querySelector('.about-version')?.textContent === 'v0.1.0' && !!document.querySelector('.about-shortcuts')",
  )
  await button('Close', '.about-modal')
  await check("!document.querySelector('.about-modal')")

  await run(
    "document.activeElement?.blur?.(); window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))",
  )
  await check("!!document.querySelector('.about-modal')")
  await run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))")
  await check("!document.querySelector('.about-modal')")

  // 7. Unsaved changes dialog screenshot over dirty project
  await setInput('[aria-label="Workspace project name"]', 'Compound dirty check')
  await check("!!document.querySelector('.file-status.dirty')")
  await button('New project')
  await check(
    "document.querySelector('.modal h3')?.textContent === 'Unsaved changes' && ['Save', 'Discard', 'Cancel'].every(l => Array.from(document.querySelectorAll('.modal button')).some(b => b.textContent.trim() === l))",
  )
  await wait(100)
  await capture('unsaved-dialog')
  await button('Cancel', '.modal')
  await check("!document.querySelector('.modal') && document.querySelectorAll('.node').length === 9")

  // 8. Responsive layouts at 1280x720 and 970x680 with zero clipped canvas
  await setSize(1280, 720)
  await wait(200)
  await run("document.querySelector('.viewbar button').click()")
  await wait(150)
  assert.equal(
    await run(
      "document.querySelector('canvas').clientWidth === document.querySelector('.canvas').clientWidth && document.querySelector('.canvas').clientWidth > 0 && document.querySelector('.canvas').clientHeight > 0 && document.documentElement.scrollWidth <= window.innerWidth",
    ),
    true,
    'Layout at 1280x720 must fit without horizontal overflow or clipped canvas',
  )
  await capture('layout-1280x720')

  await setSize(970, 680)
  await wait(200)
  await run("document.querySelector('.viewbar button').click()")
  await wait(150)
  assert.equal(
    await run(
      "document.querySelector('canvas').clientWidth === document.querySelector('.canvas').clientWidth && document.querySelector('.canvas').clientWidth > 0 && document.querySelector('.canvas').clientHeight > 0 && document.documentElement.scrollWidth <= window.innerWidth",
    ),
    true,
    'Layout at 970x680 must fit without horizontal overflow or clipped canvas',
  )
  await check(`['.ai-toggle', '.about-btn'].every(selector => {
    const rect = document.querySelector(selector).getBoundingClientRect()
    return rect.left >= 0 && rect.right <= window.innerWidth
  })`)
  await capture('small-window-970x680')
  await button('AI Providers')
  await check(`(() => {
    const rect = document.querySelector('.ai-settings-window')?.getBoundingClientRect()
    return rect && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
  })()`)
  await capture('ai-providers-small-window')
  await button('Assistant', '.ai-panel')
  await button('Expand', '.ai-panel')
  await check(`!!document.querySelector('.ai-expanded [aria-label="AI prompt"]')`)
  await run("document.querySelector('[aria-label=\"Close AI panel\"]').click()")
  await check("!document.querySelector('.ai-panel')")

  console.log(
    'PASS Electron Task 08 workspace polish workflow (onboarding, stage bars, playback, view presets, projection, grid, collapsible panels, library search, connections hint, About modal, unsaved dialog, responsive layouts)',
  )
}
