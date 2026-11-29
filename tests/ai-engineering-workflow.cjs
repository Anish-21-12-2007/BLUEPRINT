const assert = require('node:assert/strict')
const http = require('node:http')
const { existsSync, mkdirSync, mkdtempSync } = require('node:fs')
const path = require('node:path')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function extractContextFromUserContent(userContent) {
  const marker = 'Authorized Blueprint Engineering Context (JSON):\n'
  const idx = userContent.indexOf(marker)
  if (idx < 0) return null
  return JSON.parse(userContent.slice(idx + marker.length))
}

// Test-only proposal fixture returned by the local 127.0.0.1 mock provider.
function buildTwoStage1200To200Proposal(baseRevision) {
  const m = 2
  const fw = 8
  const d = 10
  const cd1 = ((20 + 40) * m) / 2 // 60 mm
  const cd2 = ((20 + 60) * m) / 2 // 80 mm
  const zStage2 = fw + 12 // 20 mm
  return {
    version: 1,
    proposalId: 'ai-design-2stage-1200-200',
    baseRevision,
    explanation:
      'Two-stage spur gearbox (20T->40T at 2:1 then 20T->60T at 3:1) reducing 1200 rpm to +200 rpm with 6 N·m output torque, including drive, coupling, shafts, and bearings.',
    operations: [
      {
        type: 'add',
        definitionId: 'drive.v1',
        ref: 'motor',
        name: 'Drive',
        pose: { position: [0, 0, -46], rotation: [0, 0, 0] },
        properties: { diameterMm: d, speedRpm: 1200, torqueNm: 1 },
      },
      {
        type: 'add',
        definitionId: 'coupling.v1',
        ref: 'coupling',
        name: 'Input coupling',
        pose: { position: [0, 0, -26], rotation: [0, 0, 0] },
        properties: { diameterMm: 22, boreMm: d, lengthMm: 20 },
      },
      {
        type: 'add',
        definitionId: 'shaft.v1',
        ref: 'input-shaft',
        name: 'Input shaft',
        pose: { position: [0, 0, -9.5], rotation: [0, 0, 0] },
        properties: { diameterMm: d, lengthMm: 31 },
      },
      {
        type: 'add',
        definitionId: 'bearing.v1',
        ref: 'input-bearing',
        name: 'Input bearing',
        pose: { position: [0, 0, -10], rotation: [0, 0, 0] },
        properties: { diameterMm: 26, boreMm: d, lengthMm: 8 },
      },
      {
        type: 'add',
        definitionId: 'spur.v1',
        ref: 'pinion-1',
        name: 'Input pinion',
        pose: { position: [0, 0, 0], rotation: [0, 0, 0] },
        properties: {
          teeth: 20,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        type: 'add',
        definitionId: 'spur.v1',
        ref: 'wheel-1',
        name: 'Intermediate wheel',
        pose: { position: [cd1, 0, 0], rotation: [0, 0, 4.5] },
        properties: {
          teeth: 40,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        type: 'add',
        definitionId: 'shaft.v1',
        ref: 'countershaft',
        name: 'Countershaft',
        pose: { position: [cd1, 0, zStage2 / 2], rotation: [0, 0, 0] },
        properties: { diameterMm: d, lengthMm: zStage2 + fw + 8 },
      },
      {
        type: 'add',
        definitionId: 'bearing.v1',
        ref: 'countershaft-bearing',
        name: 'Countershaft bearing',
        pose: { position: [cd1, 0, zStage2 / 2], rotation: [0, 0, 0] },
        properties: { diameterMm: 26, boreMm: d, lengthMm: 6 },
      },
      {
        type: 'add',
        definitionId: 'spur.v1',
        ref: 'pinion-2',
        name: 'Second pinion',
        pose: { position: [cd1, 0, zStage2], rotation: [0, 0, 0] },
        properties: {
          teeth: 20,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        type: 'add',
        definitionId: 'spur.v1',
        ref: 'output-wheel',
        name: 'Output wheel',
        pose: { position: [cd1 + cd2, 0, zStage2], rotation: [0, 0, 3] },
        properties: {
          teeth: 60,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-motor-coupling',
          kind: 'shaft-bore',
          driver: { instanceId: 'motor', portId: 'output' },
          driven: { instanceId: 'coupling', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-inshaft-coupling',
          kind: 'shaft-bore',
          driver: { instanceId: 'input-shaft', portId: 'journal' },
          driven: { instanceId: 'coupling', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-inshaft-bearing',
          kind: 'shaft-bore',
          driver: { instanceId: 'input-shaft', portId: 'journal' },
          driven: { instanceId: 'input-bearing', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-inshaft-pinion1',
          kind: 'shaft-bore',
          driver: { instanceId: 'input-shaft', portId: 'journal' },
          driven: { instanceId: 'pinion-1', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-mesh-1',
          kind: 'external-mesh',
          driver: { instanceId: 'pinion-1', portId: 'mesh' },
          driven: { instanceId: 'wheel-1', portId: 'mesh' },
          efficiency: 1,
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-counter-wheel1',
          kind: 'shaft-bore',
          driver: { instanceId: 'countershaft', portId: 'journal' },
          driven: { instanceId: 'wheel-1', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-counter-pinion2',
          kind: 'shaft-bore',
          driver: { instanceId: 'countershaft', portId: 'journal' },
          driven: { instanceId: 'pinion-2', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-counter-bearing',
          kind: 'shaft-bore',
          driver: { instanceId: 'countershaft', portId: 'journal' },
          driven: { instanceId: 'countershaft-bearing', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-mesh-2',
          kind: 'external-mesh',
          driver: { instanceId: 'pinion-2', portId: 'mesh' },
          driven: { instanceId: 'output-wheel', portId: 'mesh' },
          efficiency: 1,
        },
      },
      {
        type: 'input',
        input: { version: 1, inputRpm: 1200, torqueNm: 1, efficiency: 1 },
      },
    ],
  }
}

function buildOneStage1To3Proposal(baseRevision) {
  const m = 2
  const fw = 8
  const d = 10
  const cd1 = ((20 + 60) * m) / 2 // 80 mm
  return {
    version: 1,
    proposalId: 'ai-design-1stage-900-neg300',
    baseRevision,
    explanation:
      'Single-stage 3:1 spur reduction (20T->60T) converting 900 rpm @ 2 N·m to -300 rpm @ 6 N·m.',
    operations: [
      {
        type: 'add',
        definitionId: 'drive.v1',
        ref: 'motor',
        name: 'Drive',
        pose: { position: [0, 0, -46], rotation: [0, 0, 0] },
        properties: { diameterMm: d, speedRpm: 900, torqueNm: 2 },
      },
      {
        type: 'add',
        definitionId: 'coupling.v1',
        ref: 'coupling',
        name: 'Input coupling',
        pose: { position: [0, 0, -26], rotation: [0, 0, 0] },
        properties: { diameterMm: 22, boreMm: d, lengthMm: 20 },
      },
      {
        type: 'add',
        definitionId: 'shaft.v1',
        ref: 'input-shaft',
        name: 'Input shaft',
        pose: { position: [0, 0, -9.5], rotation: [0, 0, 0] },
        properties: { diameterMm: d, lengthMm: 31 },
      },
      {
        type: 'add',
        definitionId: 'bearing.v1',
        ref: 'input-bearing',
        name: 'Input bearing',
        pose: { position: [0, 0, -10], rotation: [0, 0, 0] },
        properties: { diameterMm: 26, boreMm: d, lengthMm: 8 },
      },
      {
        type: 'add',
        definitionId: 'spur.v1',
        ref: 'pinion-1',
        name: 'Input pinion',
        pose: { position: [0, 0, 0], rotation: [0, 0, 0] },
        properties: {
          teeth: 20,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        type: 'add',
        definitionId: 'spur.v1',
        ref: 'output-wheel',
        name: 'Output gear',
        pose: { position: [cd1, 0, 0], rotation: [0, 0, 3] },
        properties: {
          teeth: 60,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-motor-coupling',
          kind: 'shaft-bore',
          driver: { instanceId: 'motor', portId: 'output' },
          driven: { instanceId: 'coupling', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-inshaft-coupling',
          kind: 'shaft-bore',
          driver: { instanceId: 'input-shaft', portId: 'journal' },
          driven: { instanceId: 'coupling', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-inshaft-bearing',
          kind: 'shaft-bore',
          driver: { instanceId: 'input-shaft', portId: 'journal' },
          driven: { instanceId: 'input-bearing', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-inshaft-pinion1',
          kind: 'shaft-bore',
          driver: { instanceId: 'input-shaft', portId: 'journal' },
          driven: { instanceId: 'pinion-1', portId: 'bore' },
        },
      },
      {
        type: 'connect',
        connection: {
          id: 'conn-mesh-1',
          kind: 'external-mesh',
          driver: { instanceId: 'pinion-1', portId: 'mesh' },
          driven: { instanceId: 'output-wheel', portId: 'mesh' },
          efficiency: 1,
        },
      },
      {
        type: 'input',
        input: { version: 1, inputRpm: 900, torqueNm: 2, efficiency: 1 },
      },
    ],
  }
}

module.exports = async function aiEngineeringWorkflow({
  run,
  work,
  capture,
  viewport,
  setSavePath,
  setOpenPath,
}) {
  // Local test-only 127.0.0.1 OpenAI-compatible mock HTTP server (never used in production builds).
  const recordedRequests = []
  let releaseIntent
  let server
  await new Promise((resolve) => {
    server = http.createServer((req, res) => {
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'mock-eng-model' }] }))
        return
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let raw = ''
        req.on('data', (chunk) => {
          raw += chunk.toString('utf8')
        })
        req.on('end', () => {
          const parsed = JSON.parse(raw || '{}')
          recordedRequests.push(parsed)
          const systemMsg = parsed.messages?.find((m) => m.role === 'system')?.content || ''
          const userMsg = parsed.messages?.[parsed.messages.length - 1]?.content || ''
          const ctx = extractContextFromUserContent(userMsg)
          const rev = ctx?.projectRevision || 'missing-rev'

          if (userMsg.includes('Make a 2:1 gear transmission.')) {
            releaseIntent = () => {
              releaseIntent = undefined
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({
                model: 'mock-eng-model',
                choices: [{
                  finish_reason: 'stop',
                  message: { content: JSON.stringify({
                    intentVersion: 1, kind: 'spur-transmission', ratio: 2,
                  }) },
                }],
              }))
            }
            return
          }

          if (systemMsg.includes('MODE: MODIFY.') && ctx) {
            const outputGear = ctx.components.find((c) => c.name === 'Output gear')
            const drive = ctx.components.find((c) => c.definitionId === 'drive.v1')
            const repairProposal = {
              version: 1,
              proposalId: 'ai-modify-repair-1',
              baseRevision: rev,
              explanation:
                'Restore Output gear center distance to 80 mm and increase drive torque to 3 N·m.',
              operations: [
                {
                  type: 'pose',
                  id: outputGear.id,
                  pose: { position: [80, 0, 0], rotation: [0, 0, 3] },
                },
                {
                  type: 'properties',
                  id: drive.id,
                  properties: { torqueNm: 3 },
                },
                {
                  type: 'input',
                  input: { version: 1, inputRpm: 900, torqueNm: 3, efficiency: 1 },
                },
              ],
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(
              JSON.stringify({
                model: 'mock-eng-model',
                choices: [
                  {
                    message: {
                      content: `Here is the targeted repair:\n\`\`\`json\n${JSON.stringify(repairProposal)}\n\`\`\``,
                    },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 },
              }),
            )
            return
          }

          if (userMsg.includes('900 RPM to -300 RPM')) {
            const singleStageProposal = buildOneStage1To3Proposal(rev)
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(
              JSON.stringify({
                model: 'mock-eng-model',
                choices: [
                  {
                    message: {
                      content: `Proposed 1-stage reduction:\n\`\`\`json\n${JSON.stringify(singleStageProposal)}\n\`\`\``,
                    },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 45, completion_tokens: 80, total_tokens: 125 },
              }),
            )
            return
          }

          const twoStageProposal = buildTwoStage1200To200Proposal(rev)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              model: 'mock-eng-model',
              choices: [
                {
                  message: { content: JSON.stringify(twoStageProposal) },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 55, completion_tokens: 140, total_tokens: 195 },
            }),
          )
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    server.listen(0, '127.0.0.1', resolve)
  })

  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}/v1`

  const check = async (expr) => {
    for (let i = 0; i < 60; i++) {
      if (await run(expr)) return
      await wait(75)
    }
    const aiMsg = await run("document.querySelector('.ai-msg')?.textContent || ''")
    throw Error('AI engineering check timed out: ' + expr + (aiMsg ? ' | ai-msg: ' + aiMsg : ''))
  }

  const clickButton = async (label, scope = 'body') => {
    await check(
      `!!Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')})).find(b=>b.textContent.trim()===${JSON.stringify(label)} && !b.disabled)`,
    )
    await run(
      `Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')})).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`,
    )
    await wait(50)
  }

  const setInput = async (ariaLabel, value, scope = '.ai-panel') => {
    const sel = JSON.stringify(`${scope} [aria-label="${ariaLabel}"]`)
    await run(
      `(()=>{const e=document.querySelector(${sel});e.focus();Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    await wait(30)
  }

  const setFieldBlur = async (ariaLabel, value) => {
    const sel = JSON.stringify(`[aria-label="${ariaLabel}"]`)
    await run(
      `(()=>{const e=document.querySelector(${sel});e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    await wait(30)
    await run(
      `(()=>{const e=document.querySelector(${sel});let done=false;e.addEventListener('focusout',()=>{done=true},{once:true});e.blur();if(!done)e.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})()`,
    )
    await wait(40)
  }

  try {
    // 1. Start from an empty project.
    await clickButton('New project')
    await check("document.querySelectorAll('.node').length===0")
    await wait(120)
    const emptyCanvas = await viewport()

    // 2. Open AI panel and configure mock OpenAI-compatible provider with strict JSON schema enabled.
    await run(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='AI Providers').click()",
    )
    await check(
      '!!document.querySelector(\'.ai-settings-window [aria-label="Enable AI features"]:enabled\')',
    )
    await run(
      '(()=>{const c=document.querySelector(\'.ai-panel [aria-label="Enable AI features"]\');if(!c.checked)c.click()})()',
    )
    await clickButton('+ Add profile', '.ai-panel')
    await setInput('Provider display name', 'Local Engineering Mock')
    await setInput('Provider base URL', baseUrl)
    await setInput('Provider API key', 'eng-mock-key-1234')
    await run(
      "(()=>{const cb=Array.from(document.querySelectorAll('.ai-panel label')).find(l=>l.textContent.includes('Supports strict JSON schema output')).querySelector('input');if(!cb.checked)cb.click()})()",
    )
    await clickButton('Set active provider')
    await clickButton('Save key', '.ai-panel')
    await check("document.querySelector('.ai-cred-status')?.textContent.includes('Configured')")
    await clickButton('Test Connection', '.ai-panel')
    await check("document.querySelector('.ai-msg')?.textContent.includes('1 model(s) discovered')")
    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"Discovered models\"]');s.value='mock-eng-model';s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await clickButton('Apply Changes', '.ai-panel')
    await check("document.querySelector('.ai-msg')?.textContent.includes('saved')")

    // 3. Switch to Assistant tab, Design mode, enable explicit context consent, and submit 2-stage prompt.
    await clickButton('Assistant', '.ai-panel')
    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"Assistant mode\"]');s.value='design';s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await run(
      '(()=>{const c=document.querySelector(\'.ai-panel [aria-label="Include engineering context"]\');if(!c.checked)c.click()})()',
    )
    await check("!!document.querySelector('.ai-consent-box')")

    await setInput('AI prompt', 'Make a 2:1 gear transmission.')
    await clickButton('Send', '.ai-panel')
    for (let attempt = 0; attempt < 60 && !releaseIntent; attempt++) await wait(50)
    assert(releaseIntent, 'The held mock intent request must reach the provider')
    await run('document.querySelector(\'[aria-label="Add Spur gear"]\').click()')
    await check("document.querySelectorAll('.node').length === 1")
    await clickButton('Undo', '.toolbar')
    await check("document.querySelectorAll('.node').length === 0")
    releaseIntent()
    await check("document.querySelector('.ai-panel')?.textContent.includes('changed while this request was running')")
    assert.equal(await run("!!document.querySelector('.preview-banner')"), false)

    await clickButton('Send', '.ai-panel')
    for (let attempt = 0; attempt < 60 && !releaseIntent; attempt++) await wait(50)
    assert(releaseIntent, 'The retried compact intent must reach the provider')
    releaseIntent()
    await check("!!document.querySelector('.preview-banner') && document.querySelectorAll('.node').length === 0")
    await check("document.querySelector('.ai-proposal-preview')?.textContent.includes('Ideal transmission efficiency')")
    await clickButton('Reject', '.ai-panel')
    await check("!document.querySelector('.preview-banner') && document.querySelectorAll('.node').length === 0")

    const designPrompt =
      'Create a two-stage gearbox that reduces 1200 RPM to 200 RPM with 1 N·m input torque, including shafts, bearings and an appropriate rotational drive.'
    await setInput('AI prompt', designPrompt)
    await clickButton('Send', '.ai-panel')
    await check("!!document.querySelector('.ai-proposal-preview')")

    // Verify system prompt and strict structured JSON schema were transmitted.
    const req1 = recordedRequests.at(-1)
    assert.equal(req1.response_format?.type, 'json_schema')
    assert(req1.messages.some((m) => m.role === 'system' && m.content.includes('MODE: DESIGN.')))
    assert(req1.response_format.json_schema.schema.properties.intentVersion)

    // 4. Verify deterministic preview metrics and that authoritative project still has 0 nodes.
    await check(
      "document.querySelector('.ai-proposal-preview')?.textContent.includes('Deterministic preview: solved')",
    )
    const previewText = await run("document.querySelector('.ai-proposal-preview').textContent")
    assert(previewText.includes('6:1'), 'Preview must display 6:1 ratio')
    assert(previewText.includes('-600 rpm'), 'Preview must display stage 1 -600 rpm')
    assert(previewText.includes('200 rpm'), 'Preview must display 200 rpm')
    assert(previewText.includes('6 N·m'), 'Preview must display 6 N·m')
    assert(previewText.includes('125.663706 W'), 'Preview must display 125.663706 W')
    assert(previewText.includes('10 /'), 'Preview change summary must show 10 added parts')
    assert.equal(
      await run("document.querySelectorAll('.node').length"),
      0,
      'Authoritative project must remain empty before approval',
    )

    // 5. Non-destructive 3D preview before approval + screenshot.
    await check(
      "document.querySelector('.preview-banner')?.textContent.includes('PROPOSAL PREVIEW (NOT APPLIED)')",
    )
    await check("!document.querySelector('.ai-response')")
    await wait(220)
    const previewCanvas = await viewport()
    assert(!emptyCanvas.equals(previewCanvas), '3D preview must render the proposed gearbox')
    assert.equal(
      await run("document.querySelectorAll('.node').length"),
      0,
      '3D preview must not mutate authoritative project nodes',
    )
    assert.equal(
      await run("!!document.querySelector('.file-status.dirty')"),
      false,
      '3D preview must not mark authoritative project dirty',
    )
    await run("document.querySelector('.ai-proposal-preview')?.scrollIntoView({block:'end'})")
    await wait(80)
    await capture('ai-design-preview')

    // 6. Approve & Apply -> verify 3D viewport, metrics, playback animation, Undo/Redo, Save & Reopen.
    await clickButton('Approve & Apply', '.ai-panel')
    await check(
      "!document.querySelector('.preview-banner') && document.querySelectorAll('.node').length===10",
    )
    await wait(220)
    const approvedCanvas = await viewport()
    assert(!emptyCanvas.equals(approvedCanvas), 'Approved gearbox must render in 3D viewport')
    const metricsText = await run("document.querySelector('.metrics').textContent")
    const stagesText = await run("document.querySelector('.stage-list').textContent")
    assert(
      metricsText.includes('6') &&
        metricsText.includes('200') &&
        metricsText.includes('125.663706'),
    )
    assert(stagesText.includes('-600 rpm') && stagesText.includes('200 rpm'))
    await capture('ai-generated-gearbox')

    // Verify playback animates the AI-generated gearbox.
    await run("document.querySelector('.transport .primary').click()")
    await check("document.querySelector('.transport .primary').textContent.includes('Pause')")
    await wait(140)
    assert(!approvedCanvas.equals(await viewport()), 'Approved AI gearbox must animate')
    await run("document.querySelector('.transport .primary').click()")
    await clickButton('Reset', '.transport')
    await wait(80)

    // Undo -> 0 nodes, Redo -> 10 nodes restored.
    await clickButton('Undo', '.toolbar')
    await check("document.querySelectorAll('.node').length===0")
    await clickButton('Redo', '.toolbar')
    await check(
      "document.querySelectorAll('.node').length===10 && document.querySelector('.metrics')?.textContent.includes('125.663706')",
    )

    // Save .blueprint -> New project -> Reopen .blueprint without AI.
    const runDir = mkdtempSync(path.join(work, 'ai-eng-'))
    mkdirSync(runDir, { recursive: true })
    const savedPath = path.join(runDir, 'ai-generated.blueprint')
    setSavePath(savedPath)
    await clickButton('Save')
    await check(
      "document.querySelector('.file-status')?.textContent.includes('ai-generated.blueprint · Saved')",
    )
    assert(existsSync(savedPath), 'Saved AI gearbox .blueprint must exist on disk')

    await clickButton('New project')
    await check("document.querySelectorAll('.node').length===0")

    setOpenPath(savedPath)
    await clickButton('Open…')
    await check(
      "document.querySelectorAll('.node').length===10 && document.querySelector('.metrics')?.textContent.includes('125.663706')",
    )
    const reopenedMetrics = await run("document.querySelector('.metrics').textContent")
    const reopenedStages = await run("document.querySelector('.stage-list').textContent")
    assert(
      reopenedMetrics.includes('6') &&
        reopenedMetrics.includes('200') &&
        reopenedMetrics.includes('125.663706'),
    )
    assert(reopenedStages.includes('-600 rpm') && reopenedStages.includes('200 rpm'))

    // 7. Test local deterministic Transmission designer helper offline + Reject.
    await clickButton('New project')
    await check("document.querySelectorAll('.node').length===0")
    await clickButton('Open', '.ai-designer-section')
    await check('!!document.querySelector(\'.ai-panel [aria-label="Design input RPM"]\')')
    await setInput('Design output RPM', '-600')
    await clickButton('Generate candidate', '.ai-designer-section')
    await check(
      "document.querySelector('.ai-designer-section')?.textContent.includes('Deterministic design candidate') && document.querySelector('.ai-proposal-preview')?.textContent.includes('Deterministic preview: solved')",
    )
    await clickButton('Reject', '.ai-panel')
    await check(
      "!document.querySelector('.ai-proposal-preview') && document.querySelectorAll('.node').length===0",
    )

    // 8. Test second design objective (1-stage 1:3) using unstructured fenced JSON fallback.
    await clickButton('Settings', '.ai-panel')
    await run(
      "(()=>{const cb=Array.from(document.querySelectorAll('.ai-panel label')).find(l=>l.textContent.includes('Supports strict JSON schema output')).querySelector('input');if(cb.checked)cb.click()})()",
    )
    await clickButton('Apply Changes', '.ai-panel')
    await check("document.querySelector('.ai-msg')?.textContent.includes('saved')")
    await clickButton('Assistant', '.ai-panel')
    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"Assistant mode\"]');s.value='design';s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await run(
      '(()=>{const c=document.querySelector(\'.ai-panel [aria-label="Include engineering context"]\');if(!c.checked)c.click()})()',
    )
    await setInput(
      'AI prompt',
      'Design a 1-stage 1:3 spur reduction from 900 RPM to -300 RPM with 2 N·m input torque.',
    )
    await clickButton('Send', '.ai-panel')
    await check(
      "document.querySelector('.ai-proposal-preview')?.textContent.includes('Deterministic preview: solved')",
    )
    assert.equal(recordedRequests.at(-1).response_format, undefined)
    const singleStageText = await run("document.querySelector('.ai-proposal-preview').textContent")
    assert(
      singleStageText.includes('3:1') &&
        singleStageText.includes('-300 rpm') &&
        singleStageText.includes('188.495559 W'),
    )
    await clickButton('Approve & Apply', '.ai-panel')
    await check(
      "document.querySelectorAll('.node').length===6 && document.querySelector('.metrics')?.textContent.includes('188.495559')",
    )

    // 9. Break mesh center distance -> Modify / Repair -> Reject preserves original -> Approve repairs.
    await run(
      "Array.from(document.querySelectorAll('.node')).find(e=>e.textContent.includes('Output gear')).click()",
    )
    await check("document.querySelector('.inspector h3')?.textContent==='Output gear'")
    await setFieldBlur('position X', '95')
    await check("document.querySelector('.transport .primary').disabled")

    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"Assistant mode\"]');s.value='modify';s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await setInput(
      'AI prompt',
      'Repair the mesh center distance on Output gear and update torque to 3 N·m.',
    )
    await clickButton('Send', '.ai-panel')
    await check(
      "document.querySelector('.ai-proposal-preview')?.textContent.includes('Deterministic preview: solved') && document.querySelector('.ai-delta-summary')?.textContent.includes('Output gear [pose]')",
    )
    await check("!!document.querySelector('.preview-banner')")
    await wait(150)
    await capture('ai-modify-repair')

    // Reject preserves the broken assembly untouched.
    await clickButton('Reject', '.ai-panel')
    await check(
      "!document.querySelector('.ai-proposal-preview') && !document.querySelector('.preview-banner')",
    )
    assert.equal(await run('document.querySelector(\'[aria-label="position X"]\').value'), '95')
    assert.equal(await run("document.querySelector('.transport .primary').disabled"), true)

    // Re-send Modify / Repair and Approve & Apply -> assembly is repaired and solved.
    await clickButton('Send', '.ai-panel')
    await check(
      "document.querySelector('.ai-proposal-preview')?.textContent.includes('Deterministic preview: solved')",
    )
    await clickButton('Approve & Apply', '.ai-panel')
    await check(
      "!document.querySelector('.transport .primary').disabled && document.querySelector('.metrics')?.textContent.includes('9')",
    )
    await run(
      "Array.from(document.querySelectorAll('.node')).find(e=>e.textContent.includes('Output gear')).click()",
    )
    await check("document.querySelector('.inspector h3')?.textContent==='Output gear'")
    assert.equal(await run('document.querySelector(\'[aria-label="position X"]\').value'), '80')

    // Verify bounded in-memory history and Clear history.
    await check("document.querySelectorAll('.ai-history-list li').length>=3")
    await clickButton('Clear history', '.ai-panel')
    await check("!document.querySelector('.ai-history-list')")

    // Clean up custom provider and credentials.
    await clickButton('Settings', '.ai-panel')
    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"AI provider\"]');s.value=Array.from(s.options).find(o=>o.value.startsWith('custom-')).value;s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await wait(50)
    await clickButton('Clear key', '.ai-panel')
    await check("document.querySelector('.ai-cred-status')?.textContent.includes('not configured')")
    await clickButton('Remove', '.ai-panel')
    await check("document.querySelector('.ai-msg')?.textContent.includes('removed')")
    await run('document.querySelector(\'.ai-panel [aria-label="Close AI panel"]\').click()')
    await check("!document.querySelector('.ai-panel')")

    console.log(
      'PASS Electron AI engineering assistant workflow (design, 3D preview, undo/redo, save/reopen, deterministic designer, modify/repair, reject)',
    )
  } finally {
    setSavePath(null)
    setOpenPath(null)
    await new Promise((resolve) => server.close(resolve))
  }
}
