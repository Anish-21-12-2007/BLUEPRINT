// Run with Electron after building. All test state lives under the project.
const { app, BrowserWindow, dialog } = require('electron')
const { strict: assert } = require('node:assert')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const work = path.resolve('.cache/desktop-test')
mkdirSync(work, { recursive: true })
app.setPath('userData', work)
app.setPath('sessionData', work)
app.setPath('crashDumps', path.join(work, 'crashes'))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      show: true,
      autoHideMenuBar: true,
      webPreferences: {
        offscreen: true,
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.resolve('dist/preload/bridge.cjs'),
      },
    })
    const run = (code) => win.webContents.executeJavaScript(code)
    win.webContents.on('console-message', (details) => {
      console.log(details.message)
    })
    const check = async (code) => {
      for (let i = 0; i < 60; i++) {
        if (await run(code)) return
        await wait(100)
      }
      throw new Error('Condition timed out: ' + code)
    }
    const click = (selector) =>
      run('document.querySelector(' + JSON.stringify(selector) + ').click()')
    const button = async (label) => {
      await run(
        "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===" +
          JSON.stringify(label) +
          ').click()',
      )
      await wait(50)
    }
    const field = async (label, value) => {
      const sel = JSON.stringify('input[aria-label="' + label + '"]')
      await run(
        `(()=>{const e=document.querySelector(${sel});e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
      )
      await wait(40)
      await run(
        `(()=>{const e=document.querySelector(${sel});let done=false;e.addEventListener('focusout',()=>{done=true},{once:true});e.blur();if(!done)e.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})()`,
      )
      await wait(40)
    }
    const page = path.resolve('dist/renderer/index.html')
    const modelPath = path.join(work, 'Clevis.glb')
    writeFileSync(modelPath, require('./model-fixture.cjs')(undefined, true))
    const aiWork = mkdtempSync(path.join(work, 'ai-'))
    require('../dist/main/import-glb.cjs').registerGlbImport(win, page)
    require('../dist/main/project-files.cjs').registerProjects(win, page)
    require('../dist/main/ai-service.cjs').registerAiService(win, page, { userDataDir: aiWork })
    // Only the platform picker response is supplied. IPC, file reads/writes, validation and rendering are real.
    let pickerResult = { canceled: false, filePaths: [modelPath] }
    let openProjectResult = { canceled: true, filePaths: [] }
    let saveProjectResult = { canceled: true }
    dialog.showOpenDialog = async (_win, options) =>
      options?.filters?.[0]?.extensions?.includes('blueprint') ? openProjectResult : pickerResult
    dialog.showSaveDialog = async () => saveProjectResult

    await win.loadFile(page)
    await check(
      "document.querySelector('canvas')?.width > 0 && document.body.textContent.includes('-600')",
    )
    assert.equal(await run('window.blueprint.platform'), 'win32')
    await wait(1800)
    writeFileSync(path.join(work, 'workspace.png'), (await win.webContents.capturePage()).toPNG())
    const box = await run("document.querySelector('.canvas').getBoundingClientRect().toJSON()")
    const viewport = async () =>
      (
        await win.webContents.capturePage(
          Object.fromEntries(['x', 'y', 'width', 'height'].map((k) => [k, Math.floor(box[k])])),
        )
      ).toBitmap()
    const initial = await viewport()
    await click('.primary')
    await check("document.querySelector('.primary').textContent.includes('Pause')")
    await wait(137)
    assert(!initial.equals(await viewport()), 'Playback must change rendered pixels')
    await click('.primary')
    await wait(150)
    const paused = await viewport()
    await wait(150)
    assert(paused.equals(await viewport()), 'Paused viewport must be stationary')
    await click('.transport button:last-child')
    await wait(150)
    assert(initial.equals(await viewport()), 'Reset must restore initial phase')
    // Device-independent viewport coordinates for this fixed reference camera.
    const x = Math.round(box.x + box.width * 0.63)
    const y = Math.round(box.y + box.height * 0.52)
    const mouse = (type, extra = {}) => win.webContents.sendInputEvent({ type, x, y, ...extra })
    mouse('mouseDown', { button: 'left', clickCount: 1 })
    mouse('mouseUp', { button: 'left', clickCount: 1 })
    await check("document.querySelector('.inspector h3').textContent==='Driven gear'")
    const selected = await viewport()
    for (const buttonKind of ['left', 'right']) {
      mouse('mouseDown', { button: buttonKind })
      mouse('mouseMove', { x: x + 45, y: y + 20, modifiers: [buttonKind + 'ButtonDown'] })
      mouse('mouseUp', { button: buttonKind, x: x + 45, y: y + 20 })
      await wait(150)
      assert(!selected.equals(await viewport()), buttonKind + ' drag must change view')
      await click('.viewbar button')
      await wait(150)
      assert(selected.equals(await viewport()), 'Fit must restore camera')
    }
    mouse('mouseWheel', { deltaX: 0, deltaY: 100 })
    await wait(200)
    assert(!selected.equals(await viewport()), 'Wheel must zoom')
    await click('.viewbar button')
    await click('.node')
    await check("document.querySelector('.inspector h3').textContent==='Driving gear'")
    const extendTransmission = await require('./manual-assembly.cjs')(run)
    writeFileSync(path.join(work, 'editor.png'), (await win.webContents.capturePage()).toPNG())
    await extendTransmission()
    await require('./network-workflow.cjs')(run)
    await require('./assets-workflow.cjs')(
      run,
      async () => {},
      async (name) =>
        writeFileSync(
          path.join(work, name + '.png'),
          (await win.webContents.capturePage()).toPNG(),
        ),
    )
    pickerResult = { canceled: true, filePaths: [] }
    await click('.import-model')
    await check(
      "!document.querySelector('.import-model').disabled && document.querySelectorAll('.node').length===2",
    )
    const invalid = path.join(work, 'Truncated.glb')
    writeFileSync(invalid, Buffer.alloc(15))
    pickerResult = { canceled: false, filePaths: [invalid] }
    await click('.import-model')
    await check(
      "document.querySelector('footer').textContent.includes('16 MiB') && document.querySelectorAll('.node').length===2",
    )
    console.log('PASS native import cancellation and malformed-file recovery')

    // Task 05: real Electron project persistence & compound gearbox acceptance test.
    await run(
      `(()=>{const e=document.querySelector('[aria-label="Open demonstration"]');e.value='compound';e.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    )
    await check(
      "document.querySelector('.metrics')?.textContent.includes('200') && document.querySelector('.stage-list')?.children.length===2",
    )
    await run(
      "Array.from(document.querySelectorAll('.node')).find(e=>e.textContent.includes('Intermediate wheel')).click()",
    )
    await check("document.querySelector('.inspector h3').textContent==='Intermediate wheel'")
    pickerResult = { canceled: false, filePaths: [modelPath] }
    await button('Import GLB appearance…')
    await check("document.querySelector('.asset-info')?.textContent.includes('36 triangles')")
    await field('Visual scale', '0.75')
    await field('Visual offsetMm X', '2')
    await check("document.querySelector('.file-status.dirty') && document.title.startsWith('* ')")

    // Dirty protection: Cancel preserves active assembly.
    await button('New project')
    await check("document.querySelector('.modal h3')?.textContent==='Unsaved changes'")
    await run(
      "Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Cancel').click()",
    )
    await check(
      "!document.querySelector('.modal') && document.querySelectorAll('.node').length===9",
    )

    // Cancelled save dialog keeps project dirty.
    saveProjectResult = { canceled: true }
    await button('Save')
    await check("!!document.querySelector('.file-status.dirty')")

    // Save to compoundA.blueprint in an isolated per-run folder under .cache/desktop-test.
    const runWork = mkdtempSync(path.join(work, 'run-'))
    const compoundA = path.join(runWork, 'compoundA.blueprint')
    const compoundB = path.join(runWork, 'compoundB.blueprint')
    const movedDir = path.join(runWork, 'moved')
    const compoundC = path.join(movedDir, 'compoundC.blueprint')
    saveProjectResult = { canceled: false, filePath: compoundA }
    await button('Save')
    await check(
      "document.querySelector('.file-status')?.textContent.includes('compoundA.blueprint · Saved') && !document.title.startsWith('* ')",
    )
    assert(existsSync(compoundA), 'Saved .blueprint file must exist on disk')
    const savedSnapshotA = readFileSync(compoundA)

    // Edit then Undo back to saved state clears dirty indicator.
    await field('Workspace project name', 'Edited gearbox')
    await check("document.querySelector('.file-status.dirty')?.textContent.includes('Unsaved')")
    await button('Undo')
    await check(
      "!document.querySelector('.file-status.dirty') && document.querySelector('[aria-label=\"Workspace project name\"]').value==='Two-stage compound gearbox'",
    )

    // Failed save when disk file changed preserves previous file & keeps project dirty.
    await field('Workspace project name', 'Modified locally')
    writeFileSync(compoundA, Buffer.concat([savedSnapshotA, Buffer.from([1])]))
    await button('Save')
    await check(
      "document.querySelector('footer .bad') && document.querySelector('footer').textContent.includes('File changed on disk') && !!document.querySelector('.file-status.dirty')",
    )
    await button('Undo')
    await check("document.querySelector('[aria-label=\"Workspace project name\"]').value==='Two-stage compound gearbox'")

    // Save As to compoundB.blueprint, move to moved/compoundC.blueprint, delete external GLB fixture.
    saveProjectResult = { canceled: false, filePath: compoundB }
    await button('Save As…')
    await check(
      "document.querySelector('.file-status')?.textContent.includes('compoundB.blueprint · Saved')",
    )
    mkdirSync(movedDir, { recursive: true })
    renameSync(compoundB, compoundC)
    rmSync(modelPath, { force: true })

    // Switch to clean New project, then reopen moved portable .blueprint file.
    await button('New project')
    await check("document.querySelectorAll('.node').length===0")
    openProjectResult = { canceled: false, filePaths: [compoundC] }
    await button('Open…')
    await check(
      "document.querySelector('.file-status')?.textContent.includes('compoundC.blueprint · Saved') && document.querySelector('.metrics')?.textContent.includes('200')",
    )
    const reopenedMetrics = await run("document.querySelector('.metrics').textContent")
    const reopenedStages = await run("document.querySelector('.stage-list').textContent")
    assert(reopenedMetrics.includes('6') && reopenedMetrics.includes('125.663706'))
    assert(reopenedStages.includes('-600 rpm') && reopenedStages.includes('200 rpm'))
    await run(
      "Array.from(document.querySelectorAll('.node')).find(e=>e.textContent.includes('Intermediate wheel')).click()",
    )
    await check(
      "document.querySelector('.asset-info')?.textContent.includes('36 triangles') && document.querySelector('[aria-label=\"Visual scale\"]').value==='0.75' && document.querySelector('[aria-label=\"Visual offsetMm X\"]').value==='2'",
    )
    await wait(250)
    writeFileSync(
      path.join(work, 'reopened-compound.png'),
      (await win.webContents.capturePage()).toPNG(),
    )

    // Verify reopened compound gearbox animates cleanly.
    const beforePlay = await viewport()
    await click('.primary')
    await check("document.querySelector('.primary').textContent.includes('Pause')")
    await wait(140)
    assert(!beforePlay.equals(await viewport()), 'Reopened compound gearbox must animate')
    await click('.primary')
    await button('Reset')

    // Failed open preserves currently active project and its assets.
    const corrupt = path.join(runWork, 'corrupt.blueprint')
    writeFileSync(corrupt, Buffer.from('not a valid blueprint file'))
    openProjectResult = { canceled: false, filePaths: [corrupt] }
    await button('Open…')
    await check(
      "document.querySelector('footer .bad') && document.querySelectorAll('.node').length===9 && document.querySelector('.file-status')?.textContent.includes('compoundC.blueprint')",
    )

    // Task 06: AI provider settings, credentials, mocked provider HTTP, consent, and proposal approval.
    await require('./ai-workflow.cjs')(run, aiWork, async (name) =>
      writeFileSync(path.join(work, name + '.png'), (await win.webContents.capturePage()).toPNG()),
    )

    // Task 07: AI engineering assistant workflow (design, 3D preview, undo/redo, save/reopen, modify/repair, reject).
    await require('./ai-engineering-workflow.cjs')({
      run,
      work,
      viewport,
      capture: async (name) =>
        writeFileSync(path.join(work, name + '.png'), (await win.webContents.capturePage()).toPNG()),
      setSavePath: (filePath) => {
        saveProjectResult = filePath ? { canceled: false, filePath } : { canceled: true }
      },
      setOpenPath: (filePath) => {
        openProjectResult = filePath
          ? { canceled: false, filePaths: [filePath] }
          : { canceled: true, filePaths: [] }
      },
    })

    // Task 08: Workspace polish, onboarding, view presets, projection, grid, collapsible panels, and responsive layouts.
    await require('./workspace-polish-workflow.cjs')({
      run,
      viewport,
      capture: async (name) =>
        writeFileSync(path.join(work, name + '.png'), (await win.webContents.capturePage()).toPNG()),
      setSize: async (width, height) => {
        win.setSize(width, height)
        await wait(160)
      },
    })

    win.setSize(970, 680)
    await wait(160)
    assert(
      await run(
        "document.querySelector('canvas').clientWidth===document.querySelector('.canvas').clientWidth",
      ),
    )

    // Window close protection: Cancel keeps window open, Discard closes cleanly.
    await field('Workspace project name', 'Dirty before close')
    await check("!!document.querySelector('.file-status.dirty')")
    win.close()
    await check("document.querySelector('.modal h3')?.textContent==='Unsaved changes'")
    await run(
      "Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Cancel').click()",
    )
    await check("!document.querySelector('.modal') && !document.title.includes('undefined')")
    assert(!win.isDestroyed(), 'Cancelling close prompt must keep window open')

    const closed = new Promise((resolve) => win.once('closed', resolve))
    win.close()
    await check("document.querySelector('.modal h3')?.textContent==='Unsaved changes'")
    await run(
      "setTimeout(()=>Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Discard').click(), 10)",
    )
    await closed
    console.log('PASS Electron project persistence, portability, dirty protection and close flow')
    console.log(
      'PASS reference playback, camera, picking, manual assembly, mesh creation, input conditions, analysis, undo/redo, deletion, recovery and resize',
    )
    app.exit(0)
  })
  .catch((err) => {
    console.error(err)
    app.exit(1)
  })
