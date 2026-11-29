const assert = require('node:assert/strict')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
module.exports = async function assetsWorkflow(run, provideFile, capture) {
  async function check(expression) {
    for (let i = 0; i < 80; i++) {
      if (await run(expression)) return
      await wait(75)
    }
    throw Error(
      'Asset check timed out: ' +
        expression +
        '; ' +
        (await run("document.querySelector('footer').textContent")),
    )
  }
  async function button(label) {
    await run(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===" +
        JSON.stringify(label) +
        ').click()',
    )
    await wait(40)
  }
  const add = (name) =>
    run("document.querySelector('[aria-label=" + JSON.stringify('Add ' + name) + "]').click()")
  async function field(name, value) {
    const selector = JSON.stringify('[aria-label="' + name + '"]')
    await run(
      `(()=>{const e=document.querySelector(${selector});e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    )
    await wait(50)
    await run(
      `(()=>{const e=document.querySelector(${selector});e.blur();e.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})()`,
    )
    await wait(50)
  }
  async function choose(label) {
    await button(label)
    await provideFile()
    await check("document.querySelector('.asset-info')?.textContent.includes('36 triangles')")
  }
  await button('New project')
  await choose('Import GLB…')
  await check("document.querySelector('.inspector h3')?.textContent==='Clevis.glb'")
  await run("document.querySelector('.viewbar button').click()")
  await field('Name', 'Bronze clevis')
  await button('Duplicate')
  await field('position X', '65')
  await check("document.querySelectorAll('.node').length===2")
  await run('document.querySelector(\'[aria-label="Hide Bronze clevis copy"]\').click()')
  await button('Remove')
  await button('Undo')
  await check("document.querySelectorAll('.node').length===2")
  await button('Redo')
  await button('Focus')
  await add('Angle bracket')
  await field('position X', '65')
  await add('Bearing')
  await field('position X', '-45')
  await add('Hex bolt')
  await field('position Y', '-44')
  await add('Open housing')
  await field('position Y', '60')
  await run(
    "Array.from(document.querySelectorAll('.node')).find(b=>b.textContent.includes('Bronze clevis')).click()",
  )
  await run("document.querySelector('.viewbar button').click()")
  await wait(250)
  await capture('asset-library')
  await run(
    "(()=>{const e=document.querySelector('[aria-label=\"Open demonstration\"]');e.value='pair';e.dispatchEvent(new Event('change',{bubbles:true}))})()",
  )
  await wait(40)
  await run(
    "Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Discard')?.click()",
  )
  await choose('Import GLB appearance…')
  assert(await run("document.querySelector('.metrics')?.textContent.includes('-600')"))
  await field('Visual scale', '0.75')
  await check("document.querySelector('[aria-label=\"Visual scale\"]').value==='0.75'")
  await button('Restore native appearance')
  await check(
    "!document.querySelector('.asset-info') && document.querySelector('.metrics').textContent.includes('-600')",
  )
  console.log(
    'PASS textured GLB import, library geometry, instance edits, undo/redo and native engineering appearance',
  )
}
