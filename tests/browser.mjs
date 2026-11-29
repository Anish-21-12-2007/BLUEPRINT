// Windows fallback for verifying the built renderer when Electron launch is unavailable.
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { preview } from 'vite'
import fixture from './model-fixture.cjs'
import assetsWorkflow from './assets-workflow.cjs'
import manualAssembly from './manual-assembly.cjs'
import networkWorkflow from './network-workflow.cjs'
const work = path.resolve('.cache/browser-test')
await mkdir(work, { recursive: true })
const profile = await mkdtemp(path.join(work, 'profile-'))
const server = await preview({
  preview: { host: '127.0.0.1', port: 0 },
  build: { outDir: 'dist/renderer' },
})
const port = server.httpServer.address().port
const browser = spawn(
  process.env.BLUEPRINT_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  [
    '--headless',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    '--window-size=1380,900',
    'http://127.0.0.1:' + port,
  ],
  { stdio: 'ignore', windowsHide: true },
)
let failed
browser.on('error', (err) => {
  failed = err
})
let socket
try {
  let target
  for (let i = 0; i < 150 && !target; i++) {
    if (failed) throw failed
    try {
      const debugPort = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(
        /\r?\n/,
      )[0]
      const tabs = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json()
      target = tabs.find((t) => t.type === 'page' && t.url.includes('127.0.0.1:' + port))
    } catch {}
    if (!target) await wait(200)
  }
  if (!target) throw Error('Test browser did not open the local renderer.')
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  let seq = 0
  const pending = new Map()
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data),
      cb = pending.get(msg.id)
    if (cb) {
      pending.delete(msg.id)
      msg.error ? cb.reject(Error(msg.error.message)) : cb.resolve(msg.result)
    }
  }
  function call(method, params = {}) {
    const id = ++seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error(method + ' timed out'))
      }, 10000)
      pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer)
          resolve(r)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  async function run(expression) {
    const response = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    })
    if (response.exceptionDetails)
      throw Error(
        response.exceptionDetails.exception?.description || response.exceptionDetails.text,
      )
    return response.result.value
  }
  for (let i = 0; i < 40 && !(await run('!!document.querySelector(".metrics")')); i++)
    await wait(200)
  await wait(250)
  const clip = await run("document.querySelector('.canvas').getBoundingClientRect().toJSON()")
  const pixels = async () =>
    (
      await call('Page.captureScreenshot', {
        clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
      })
    ).data
  const initial = await pixels()
  await run("document.querySelector('.primary').click()")
  await wait(137)
  assert.notEqual(await pixels(), initial, 'Playback must change viewport pixels')
  await run("document.querySelector('.primary').click()")
  await wait(90)
  const paused = await pixels()
  await wait(100)
  assert.equal(await pixels(), paused, 'Pause must hold the displayed pose')
  await run("document.querySelector('.transport button:last-child').click()")
  await wait(100)
  assert.equal(await pixels(), initial, 'Reset must recover the initial pose')
  const extendTransmission = await manualAssembly(run)
  const image = await call('Page.captureScreenshot', { format: 'png' })
  await writeFile(path.join(work, 'editor.png'), Buffer.from(image.data, 'base64'))
  // Locate the positive X handle in the rendered viewport and drag it with real pointer events.
  const arrow = await run(`(async()=>{
    const img=new Image();img.src='data:image/png;base64,${image.data}';await img.decode()
    const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height
    const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0)
    const pixels=ctx.getImageData(0,0,img.width,img.height).data
    const b=document.querySelector('.canvas').getBoundingClientRect()
    let best=null
    for(let y=Math.ceil(b.top);y<b.bottom;y++)for(let x=Math.ceil(b.left);x<b.right;x++){
      const i=4*(y*img.width+x)
      if(pixels[i]>235 && pixels[i+1]<60 && pixels[i+2]<60 && (!best||x>best.x))best={x,y}
    }
    return best
  })()`)
  assert(arrow, 'X translation gizmo must be visible')
  const mouse = (type, x, y, buttons = 0) =>
    call('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: type === 'mouseMoved' ? 'none' : 'left',
      buttons,
      clickCount: 1,
    })
  const x = arrow.x - 3,
    y = arrow.y
  await mouse('mouseMoved', x, y)
  await mouse('mousePressed', x, y, 1)
  for (let i = 1; i <= 5; i++) await mouse('mouseMoved', x + 8 * i, y - 2 * i, 1)
  await mouse('mouseReleased', x + 40, y - 10)
  await wait(120)
  assert.notEqual(await run(`document.querySelector('[aria-label="position X"]').value`), '60')
  assert(
    await run("document.querySelector('.primary').disabled"),
    'Moved pair must invalidate playback',
  )
  await run("document.querySelector('button[title^=Undo]').click()")
  await wait(80)
  assert.equal(await run(`document.querySelector('[aria-label="position X"]').value`), '60')
  assert(
    !(await run("document.querySelector('.primary').disabled")),
    'One undo must restore the entire drag',
  )
  console.log('PASS manual assembly workflow in production Chromium renderer')
  await extendTransmission()
  await networkWorkflow(run)
  await wait(200)
  const compoundImage = await call('Page.captureScreenshot', { format: 'png' })
  await writeFile(path.join(work, 'compound.png'), Buffer.from(compoundImage.data, 'base64'))
  const glbPath = path.join(work, 'Clevis.glb')
  await writeFile(glbPath, fixture(undefined, true))
  await call('Page.enable')
  await call('Page.setInterceptFileChooserDialog', { enabled: true })
  await assetsWorkflow(
    run,
    async () => {
      const input = await call('Runtime.evaluate', {
        expression: "document.querySelector('input[type=file]')",
      })
      assert(
        input.result.objectId,
        'File input missing: ' + (await run("document.querySelector('footer').textContent")),
      )
      await call('DOM.setFileInputFiles', { objectId: input.result.objectId, files: [glbPath] })
    },
    async (name) => {
      const shot = await call('Page.captureScreenshot', { format: 'png' })
      await writeFile(path.join(work, name + '.png'), Buffer.from(shot.data, 'base64'))
      const point = await run(`(async()=>{
      const img=new Image();img.src='data:image/png;base64,${shot.data}';await img.decode()
      const c=document.createElement('canvas');c.width=img.width;c.height=img.height
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0)
      const pixels=ctx.getImageData(0,0,c.width,c.height).data,box=document.querySelector('.canvas').getBoundingClientRect()
      for(let y=Math.ceil(box.top);y<box.bottom;y+=3)for(let x=Math.ceil(box.left);x<box.right;x+=3){
        const i=4*(y*c.width+x)
        if(pixels[i]>190 && pixels[i+1]>100 && pixels[i+1]<180 && pixels[i+2]<100)return {x,y}
      }
    })()`)
      assert(point, 'The imported bronze fixture must be visible')
      await run(
        "Array.from(document.querySelectorAll('.node')).find(e=>e.textContent.includes('Bearing')).click()",
      )
      await mouse('mousePressed', point.x, point.y, 1)
      await mouse('mouseReleased', point.x, point.y)
      await wait(80)
      assert.equal(
        await run("document.querySelector('.inspector h3').textContent"),
        'Bronze clevis',
      )
    },
  )
  // Verify browser dirty-state indicator, Undo clearing dirty, unsaved modal Cancel, and Save.
  await run(`(() => {
    const e = document.querySelector('[aria-label="Workspace project name"]');
    e.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, 'Browser persisted');
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.blur();
    e.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  })()`)
  await wait(80)
  assert(
    await run("!!document.querySelector('.file-status.dirty')"),
    'Editing project name must mark workspace dirty',
  )
  await run(
    "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Undo').click()",
  )
  await wait(60)
  assert(
    await run("!document.querySelector('.file-status.dirty')"),
    'Undoing back to saved state must clear dirty indicator',
  )
  await run(
    "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Redo').click()",
  )
  await wait(60)
  assert(
    await run("!!document.querySelector('.file-status.dirty')"),
    'Redoing edit must mark workspace dirty again',
  )
  await run(
    "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='New project').click()",
  )
  await wait(80)
  assert(
    await run("document.querySelector('.modal h3')?.textContent==='Unsaved changes'"),
    'Unsaved modal must appear on New project when dirty',
  )
  await run(
    "Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Cancel').click()",
  )
  await wait(50)
  assert(
    !(await run("!!document.querySelector('.modal')")) &&
      (await run("document.querySelectorAll('.node').length")) > 0,
    'Cancelling modal must preserve active assembly',
  )
  await run(
    "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Save').click()",
  )
  await wait(120)
  assert(
    await run(
      "!document.querySelector('.file-status.dirty') && document.querySelector('.file-status')?.textContent.includes('Browser persisted.blueprint · Saved')",
    ),
    'Save must clear dirty indicator in browser mode',
  )
  console.log('PASS Chromium project dirty-state protection and save workflow')
  await run(
    "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='AI Providers').click()",
  )
  assert(
    await run(
      "!!document.querySelector('[role=dialog].ai-settings-window') && new URL(location.href).protocol === 'http:'",
    ),
  )
  await run(
    "Array.from(document.querySelectorAll('.ai-config button')).find(b=>b.textContent.trim()==='Cancel').click()",
  )
  // Verify AI panel opens cleanly in browser mode, exposes offline deterministic tools & 3D preview guard without desktop runtime.
  await run("document.querySelector('.ai-toggle').click()")
  await wait(80)
  assert(
    await run(
      "!!document.querySelector('.ai-panel') && document.querySelector('.ai-panel').textContent.includes('Electron desktop runtime')",
    ),
    'Browser mode must explain desktop runtime requirement for AI providers',
  )
  await run(
    "Array.from(document.querySelectorAll('.ai-panel button')).find(b=>b.textContent.trim()==='Assistant').click()",
  )
  await wait(60)
  assert(
    await run('!!document.querySelector(\'.ai-panel [aria-label="Assistant mode"]\')'),
    'Assistant mode selector must render offline',
  )
  assert(
    await run(
      "Array.from(document.querySelectorAll('.ai-panel button')).find(b=>b.textContent.trim()==='Send').disabled",
    ),
    'Send button must remain disabled offline without desktop runtime',
  )
  const nodesBeforeOfflinePreview = await run("document.querySelectorAll('.node').length")
  await run(
    "Array.from(document.querySelectorAll('.ai-designer-section button')).find(b=>b.textContent.trim()==='Open').click()",
  )
  await wait(50)
  await run(
    "Array.from(document.querySelectorAll('.ai-designer-section button')).find(b=>b.textContent.trim()==='Generate candidate').click()",
  )
  await wait(80)
  assert(
    await run(
      "document.querySelector('.ai-designer-section')?.textContent.includes('Deterministic design candidate') && document.querySelector('.ai-proposal-preview')?.textContent.includes('Deterministic preview: solved')",
    ),
    'Offline Transmission designer must preview deterministic candidate in browser mode',
  )
  await run(
    "Array.from(document.querySelectorAll('.ai-panel button')).find(b=>b.textContent.trim()==='Preview in 3D').click()",
  )
  await wait(80)
  assert(
    await run(
      "document.querySelector('.preview-banner')?.textContent.includes('PROPOSAL PREVIEW (NOT APPLIED)') && document.querySelectorAll('.node').length===" +
        nodesBeforeOfflinePreview,
    ),
    'Offline 3D proposal preview must show banner without mutating authoritative assembly',
  )
  await run(
    "Array.from(document.querySelectorAll('.ai-panel button')).find(b=>b.textContent.trim()==='Reject').click()",
  )
  await wait(60)
  assert(
    await run(
      "!document.querySelector('.preview-banner') && !document.querySelector('.ai-proposal-preview') && document.querySelectorAll('.node').length===" +
        nodesBeforeOfflinePreview,
    ),
    'Rejecting offline preview must restore state cleanly',
  )
  await run('document.querySelector(\'.ai-panel [aria-label="Close AI panel"]\').click()')
  await wait(50)
  assert(await run("!document.querySelector('.ai-panel')"))
  console.log(
    'PASS Chromium AI panel offline guard, assistant mode, deterministic designer, and 3D preview',
  )

  // Task 08: Empty-assembly quick-start, viewport presets, Persp/Ortho, Grid toggle, collapsible panels, library search, About modal.
  const clickButton = async (label, scope = 'body') => {
    const clicked = await run(
      `(() => {
        const b = Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')}))
          .find(el => el.textContent.trim() === ${JSON.stringify(label)} && !el.disabled);
        if (!b) return false;
        b.click();
        return true;
      })()`,
    )
    assert(clicked, `Expected enabled button ${label} in ${scope}`)
    await wait(60)
  }

  await clickButton('New project')
  await run(
    "Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Discard')?.click()",
  )
  await wait(80)
  assert(
    await run(
      "document.querySelectorAll('.node').length===0 && !!document.querySelector('.onboarding-card') && document.querySelector('.status-pill')?.textContent.trim()==='Empty'",
    ),
    'New project must render empty-assembly onboarding card',
  )
  await clickButton('AI Designer', '.onboarding-card')
  await wait(60)
  assert(
    await run(
      "document.querySelector('.ai-panel [aria-label=\"Assistant mode\"]')?.value === 'design' && document.activeElement?.getAttribute('aria-label') === 'Design input RPM'",
    ),
    'Onboarding AI Designer button must open Design mode and focus the offline input',
  )
  await run('document.querySelector(\'.ai-panel [aria-label="Close AI panel"]\').click()')
  await wait(50)

  await clickButton('Add Spur gear', '.onboarding-card')
  await wait(60)
  assert.equal(await run("document.querySelectorAll('.node').length"), 1)
  await clickButton('New project')
  await run(
    "Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Discard')?.click()",
  )
  await wait(60)
  await clickButton('Compound gearbox', '.onboarding-card')
  await wait(120)
  assert(
    await run(
      "document.querySelectorAll('.node').length===9 && document.querySelector('.status-pill')?.textContent.trim()==='Solved' && document.querySelectorAll('.stage-item').length===2",
    ),
    'Onboarding Compound gearbox button must load solved two-stage gearbox',
  )

  const canvasPixels = async () => {
    const r = await run("document.querySelector('.canvas').getBoundingClientRect().toJSON()")
    return (
      await call('Page.captureScreenshot', {
        clip: { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 },
      })
    ).data
  }

  await clickButton('Iso', '.viewbar')
  await wait(120)
  const isoData = await canvasPixels()

  await clickButton('Top', '.viewbar')
  await wait(120)
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b=>b.textContent.trim()==='Top')?.getAttribute('aria-pressed')",
    ),
    'true',
  )
  const topData = await canvasPixels()
  assert.notEqual(topData, isoData, 'Top view preset must change rendered pixels')

  await clickButton('Front', '.viewbar')
  await wait(120)
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b=>b.textContent.trim()==='Front')?.getAttribute('aria-pressed')",
    ),
    'true',
  )
  const frontData = await canvasPixels()
  assert.notEqual(frontData, topData, 'Front view preset must change rendered pixels')

  await clickButton('Right', '.viewbar')
  await wait(120)
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b=>b.textContent.trim()==='Right')?.getAttribute('aria-pressed')",
    ),
    'true',
  )
  const rightData = await canvasPixels()
  assert.notEqual(rightData, frontData, 'Right view preset must change rendered pixels')

  await clickButton('Iso', '.viewbar')
  await wait(120)
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b=>b.textContent.trim()==='Iso')?.getAttribute('aria-pressed')",
    ),
    'true',
  )
  const isoRestoredData = await canvasPixels()
  assert.notEqual(isoRestoredData, rightData, 'Iso view preset must restore isometric angle')

  await clickButton('Persp', '.viewbar')
  await wait(120)
  assert.equal(
    await run("document.querySelector('.viewbar span').textContent.trim()"),
    'Orthographic',
  )
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b=>b.textContent.trim()==='Ortho')?.getAttribute('aria-pressed')",
    ),
    'true',
  )
  const orthoData = await canvasPixels()
  assert.notEqual(orthoData, isoRestoredData, 'Orthographic toggle must change viewport pixels')

  await clickButton('Ortho', '.viewbar')
  await wait(120)
  assert.equal(
    await run("document.querySelector('.viewbar span').textContent.trim()"),
    'Perspective',
  )
  const perspRestoredData = await canvasPixels()
  assert.notEqual(perspRestoredData, orthoData, 'Perspective toggle must restore perspective')

  await clickButton('Grid', '.viewbar')
  await wait(120)
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b=>b.textContent.trim()==='Grid')?.getAttribute('aria-pressed')",
    ),
    'false',
  )
  const noGridData = await canvasPixels()
  assert.notEqual(noGridData, perspRestoredData, 'Grid toggle off must change viewport pixels')
  await clickButton('Grid', '.viewbar')
  await wait(120)
  assert.equal(
    await run(
      "Array.from(document.querySelectorAll('.viewbar button')).find(b=>b.textContent.trim()==='Grid')?.getAttribute('aria-pressed')",
    ),
    'true',
  )

  const wOpen = await run("document.querySelector('.canvas').clientWidth")
  await clickButton('Library', '.toolbar')
  await wait(60)
  assert(await run("!document.querySelector('.tree')"))
  const wLeftCollapsed = await run("document.querySelector('.canvas').clientWidth")
  assert(wLeftCollapsed > wOpen, 'Collapsing Library must widen viewport')

  await clickButton('Inspector', '.toolbar')
  await wait(60)
  assert(await run("!document.querySelector('.inspector')"))
  const wBothCollapsed = await run("document.querySelector('.canvas').clientWidth")
  assert(wBothCollapsed > wLeftCollapsed, 'Collapsing Inspector must widen viewport further')
  assert.equal(
    await run(
      "document.querySelector('canvas').clientWidth===document.querySelector('.canvas').clientWidth",
    ),
    true,
  )

  await clickButton('Library', '.toolbar')
  await clickButton('Inspector', '.toolbar')
  await wait(60)
  assert.equal(await run("document.querySelector('.canvas').clientWidth"), wOpen)

  await run(`(() => {
    const e = document.querySelector('[aria-label="Search library"]');
    e.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, 'nonexistent-xyz');
    e.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await wait(50)
  assert(
    await run(
      "document.querySelectorAll('.lib-item').length===0 && document.querySelector('.lib-empty')?.textContent.includes('nonexistent-xyz')",
    ),
  )
  await clickButton('Reset filter', '.lib-empty')
  await wait(50)
  assert(
    await run(
      "!document.querySelector('.lib-empty') && document.querySelectorAll('.lib-item').length>0",
    ),
  )

  await run('document.querySelector(\'[aria-label="About Blueprint and shortcuts"]\').click()')
  await wait(60)
  assert(
    await run(
      "document.querySelector('.about-modal #about-title')?.textContent==='Blueprint' && document.querySelector('.about-version')?.textContent==='v0.1.0' && !!document.querySelector('.about-shortcuts')",
    ),
  )
  await clickButton('Close', '.about-modal')
  await wait(50)
  assert(await run("!document.querySelector('.about-modal')"))
  console.log(
    'PASS Chromium Task 08 viewport presets, projection, grid, collapsible panels, library search, empty-assembly quick-start, and About modal',
  )
} finally {
  socket?.close()
  browser.kill()
  await server.close()
}
