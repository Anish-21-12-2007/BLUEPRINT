const assert = require('node:assert/strict')
const http = require('node:http')
const { existsSync, readFileSync } = require('node:fs')
const path = require('node:path')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

module.exports = async function aiWorkflow(run, work, capture) {
  const recordedRequests = []
  let server
  await new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const auth = req.headers.authorization || ''
      if (req.url === '/v1/models' && req.method === 'GET') {
        recordedRequests.push({ path: req.url, auth, body: null })
        if (auth !== 'Bearer test-secret-key-9876') {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Bad key ' + auth } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'mock-mech-model' }] }))
        return
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let raw = ''
        req.on('data', (chunk) => {
          raw += chunk.toString('utf8')
        })
        req.on('end', () => {
          const parsed = JSON.parse(raw || '{}')
          recordedRequests.push({ path: req.url, auth, body: parsed })
          const prompt = parsed.messages?.[parsed.messages.length - 1]?.content || ''
          if (prompt.includes('FORCE_429')) {
            res.writeHead(429, { 'Content-Type': 'application/json' })
            res.end(
              JSON.stringify({
                error: { message: 'Rate limit exceeded for Bearer test-secret-key-9876' },
              }),
            )
            return
          }
          if (prompt.includes('FORCE_REDIRECT')) {
            res.writeHead(302, { Location: 'https://evil.example/steal' })
            res.end()
            return
          }
          if (prompt.includes('FORCE_OVERSIZE')) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            const chunk = Buffer.alloc(256 * 1024, 'a')
            for (let i = 0; i < 10; i++) res.write(chunk)
            res.end()
            return
          }
          if (prompt.includes('SLOW_CANCEL')) {
            const timer = setTimeout(() => {
              if (!res.writableEnded) {
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(
                  JSON.stringify({
                    model: 'mock-mech-model',
                    choices: [{ message: { content: 'Too late' }, finish_reason: 'stop' }],
                  }),
                )
              }
            }, 5000)
            req.on('close', () => clearTimeout(timer))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              model: 'mock-mech-model',
              choices: [
                {
                  message: { content: 'Mocked provider response: 20T to 40T is 2:1.' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 12, completion_tokens: 10, total_tokens: 22 },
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
    throw Error('AI workflow check timed out: ' + expr + (aiMsg ? ' | ai-msg: ' + aiMsg : ''))
  }

  const clickButton = async (label, scope = '.ai-panel') => {
    assert(
      await run(
        `!!Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')})).find(b=>b.textContent.trim()===${JSON.stringify(label)} && !b.disabled)`,
      ),
      'Enabled AI button missing: ' + label,
    )
    await run(
      `Array.from(document.querySelectorAll(${JSON.stringify(scope + ' button')})).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`,
    )
    await wait(50)
  }

  const setInput = async (ariaLabel, value) => {
    const sel = JSON.stringify(`.ai-panel [aria-label="${ariaLabel}"]`)
    await run(
      `(()=>{const e=document.querySelector(${sel});e.focus();Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    await wait(30)
  }

  try {
    // Open AI panel
    await run(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='AI Providers').click()",
    )
    await check(
      '!!document.querySelector(\'.ai-settings-window [aria-label="Enable AI features"]:enabled\')',
    )

    // Enable AI features and add custom OpenAI-compatible provider targeting mock local server
    await run(
      '(()=>{const c=document.querySelector(\'.ai-panel [aria-label="Enable AI features"]\');if(!c.checked)c.click()})()',
    )
    await clickButton('+ Add profile')
    await setInput('Provider display name', 'Agent Router (mock)')
    await setInput('Provider base URL', baseUrl)
    await setInput('Provider API key', 'test-secret-key-9876')
    await clickButton('Discover Models')
    await check("document.querySelector('.ai-msg')?.textContent.includes('Inference untested')")
    assert.equal(recordedRequests.length, 1)
    assert.equal(recordedRequests[0].path, '/v1/models')
    assert.equal(recordedRequests[0].body, null)
    recordedRequests.length = 0
    await clickButton('Set active provider')
    await clickButton('Save key')
    await check("document.querySelector('.ai-cred-status')?.textContent.includes('Configured')")

    // Verify plaintext secret is never stored in settings or encrypted credentials file
    const credPath = path.join(work, 'ai-credentials.enc.json')
    if (existsSync(credPath)) {
      assert(!readFileSync(credPath, 'utf8').includes('test-secret-key-9876'))
    }
    const settingsPath = path.join(work, 'ai-settings.json')
    if (existsSync(settingsPath)) {
      assert(!readFileSync(settingsPath, 'utf8').includes('test-secret-key-9876'))
    }

    // Test connection & model discovery (must NOT send project data)
    await clickButton('Test Connection')
    await check("document.querySelector('.ai-msg')?.textContent.includes('1 model(s) discovered')")
    assert.equal(recordedRequests.length, 1)
    assert.equal(recordedRequests[0].path, '/v1/models')
    assert.equal(recordedRequests[0].body, null)

    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"Discovered models\"]');s.value='mock-mech-model';s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await clickButton('Apply Changes')
    await check("document.querySelector('.ai-msg')?.textContent.includes('saved')")
    await capture('ai-settings')
    await run(`document.querySelector('.ai-cred-status').scrollIntoView({block:'center'})`)
    await capture('ai-agent-router-auth-mock')
    await clickButton('Duplicate profile')
    await check("document.querySelector('[aria-label=\"Provider display name\"]').value==='Agent Router (mock) copy' && document.querySelector('.ai-cred-status').textContent.includes('not configured')")
    await setInput('Provider API key','temporary-cancel-fixture')
    await clickButton('Cancel')
    await check("document.querySelector('[aria-label=\"Active request provider\"] option:checked').textContent.includes('Agent Router (mock)')")
    await clickButton('Settings')
    await check("!Array.from(document.querySelector('[aria-label=\"AI provider\"]').options).some(o=>o.textContent.includes(' copy')) && document.querySelector('[aria-label=\"Provider API key\"]').value==='' ")

    // Switch to Assistant tab
    await clickButton('Assistant')
    await check('!!document.querySelector(\'.ai-panel [aria-label="AI prompt"]\')')
    assert.equal(
      await run(
        'document.querySelector(\'.ai-panel [aria-label="Include engineering context"]\').checked',
      ),
      false,
    )

    // Send prompt WITHOUT context consent
    await setInput('AI prompt', 'Explain spur ratio')
    await clickButton('Send')
    await check("document.querySelector('.ai-response')?.textContent.includes('2:1')")
    assert(
      !JSON.stringify(recordedRequests.at(-1).body).includes(
        'Authorized Blueprint Engineering Context',
      ),
    )

    // Error handling & secret redaction (429, 302 redirect, >2 MiB oversize)
    await setInput('AI prompt', 'FORCE_429')
    await clickButton('Send')
    await check("document.querySelector('.ai-msg')?.textContent.includes('Rate limit')")
    assert(
      !(await run("document.querySelector('.ai-msg').textContent")).includes(
        'test-secret-key-9876',
      ),
      'Error UI must redact API key',
    )

    await setInput('AI prompt', 'FORCE_REDIRECT')
    await clickButton('Send')
    await check(
      "document.querySelector('.ai-msg')?.textContent.toLowerCase().includes('redirects are blocked')",
    )

    await setInput('AI prompt', 'FORCE_OVERSIZE')
    await clickButton('Send')
    await check("document.querySelector('.ai-msg')?.textContent.includes('2 MiB')")

    // Request cancellation
    await setInput('AI prompt', 'SLOW_CANCEL')
    await clickButton('Send')
    await check(
      "!Array.from(document.querySelectorAll('.ai-panel button')).find(b=>b.textContent.trim()==='Cancel').disabled",
    )
    await clickButton('Cancel')
    await check("document.querySelector('.ai-msg')?.textContent.includes('cancelled')")

    // Explicit context consent -> sends bounded context, no GLB/secrets; switching provider revokes consent
    await run(
      'document.querySelector(\'.ai-panel [aria-label="Include engineering context"]\').click()',
    )
    await check("!!document.querySelector('.ai-consent-box')")
    await setInput('AI prompt', 'Check compound gearbox')
    await clickButton('Send')
    await check(
      "document.querySelector('.ai-response')?.textContent.includes('22 tokens') || document.body.textContent.includes('22 tokens')",
    )
    const contextBody = JSON.stringify(recordedRequests.at(-1).body)
    assert(contextBody.includes('Authorized Blueprint Engineering Context'))
    assert(contextBody.includes('Two-stage compound gearbox'))
    assert(!contextBody.includes('test-secret-key-9876'))
    assert(!contextBody.includes('C:\\'))

    // Controlled proposal preview + approval + coherent single-step Undo
    await clickButton('Preview proposal')
    await check('!!document.querySelector(\'.ai-panel [aria-label="Proposal JSON"]\')')
    const rev = await run("document.querySelector('.ai-panel code').textContent")
    // Read current revision from the Proposal validation section's code element
    const currentRev = await run(
      "Array.from(document.querySelectorAll('.ai-panel section')).find(s=>s.textContent.includes('Current revision:')).querySelector('code').textContent",
    )
    const proposalJson = JSON.stringify({
      version: 1,
      proposalId: 'ui-prop-1',
      baseRevision: currentRev,
      explanation: 'Adjust default mesh efficiency to 95% via validated proposal.',
      operations: [
        {
          type: 'input',
          input: { version: 1, inputRpm: 1200, torqueNm: 1, efficiency: 0.95 },
        },
      ],
    })
    await setInput('Proposal JSON', proposalJson)
    await check(
      "document.querySelector('.ai-proposal-preview')?.textContent.includes('Deterministic preview: solved')",
    )
    await run("document.querySelector('.ai-proposal-preview')?.scrollIntoView({block:'end'})")
    await wait(50)
    await capture('ai-assistant')

    await clickButton('Approve & Apply')
    await check("document.querySelector('.tabs small')?.textContent.includes('90.25%')")
    await clickButton('Undo', '.toolbar')
    await check("document.querySelector('.tabs small')?.textContent.includes('100%')")

    // Switching active provider revokes context consent
    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"Active request provider\"]');s.value='gemini';s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await wait(60)
    assert.equal(
      await run(
        'document.querySelector(\'.ai-panel [aria-label="Include engineering context"]\').checked',
      ),
      false,
    )

    // Clean up custom provider and credential
    await clickButton('Settings')
    await run(
      "(()=>{const s=document.querySelector('.ai-panel [aria-label=\"AI provider\"]');s.value=Array.from(s.options).find(o=>o.value.startsWith('custom-')).value;s.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await wait(50)
    await clickButton('Clear key')
    await check("document.querySelector('.ai-cred-status')?.textContent.includes('not configured')")
    await clickButton('Remove')
    await check("document.querySelector('.ai-msg')?.textContent.includes('removed')")

    await run('document.querySelector(\'.ai-panel [aria-label="Close AI panel"]\').click()')
    await check("!document.querySelector('.ai-panel')")
    console.log(
      'PASS Electron AI provider settings, credentials, mocked OpenAI-compatible HTTP, cancellation, error redaction, consent, and proposal approval',
    )
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}
