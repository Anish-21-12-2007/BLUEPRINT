const assert = require('node:assert/strict')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
module.exports = async function networkWorkflow(run) {
  async function check(expression) {
    for (let i = 0; i < 60; i++) {
      if (await run(expression)) return
      await sleep(75)
    }
    throw Error('Network UI condition timed out: ' + expression)
  }
  async function demo(value) {
    await run(
      `(()=>{const e=document.querySelector('[aria-label="Open demonstration"]');e.value='${value}';e.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    )
    await sleep(40)
    await run(
      "Array.from(document.querySelectorAll('.modal button')).find(b=>b.textContent.trim()==='Discard')?.click()",
    )
  }
  async function select(name) {
    await run(
      `Array.from(document.querySelectorAll('.node')).find(e=>e.textContent.includes(${JSON.stringify(name)})).click()`,
    )
    await check(`document.querySelector('.inspector h3').textContent===${JSON.stringify(name)}`)
  }
  await demo('idler')
  await check(
    "document.querySelector('.metrics')?.textContent.includes('600') && document.querySelector('.stage-list')?.textContent.includes('-800 rpm')",
  )
  await select('Idler gear')
  await check("document.querySelector('.motion')?.textContent.includes('-800 rpm')")
  await demo('compound')
  await check(
    "document.querySelector('.metrics')?.textContent.includes('200') && document.querySelector('.stage-list')?.children.length===2",
  )
  await select('Countershaft bearing')
  await check(
    "document.querySelector('.inspector').textContent.includes('Structural support · stationary')",
  )
  await select('Output wheel')
  await check("document.querySelector('.motion').textContent.includes('200 rpm')")
  const pose = `Array.from(document.querySelectorAll('.axes input'),e=>e.value)`
  const original = await run(pose)
  await run("document.querySelector('.primary').click()")
  await check("document.querySelector('.primary').textContent.includes('Pause')")
  await sleep(175)
  assert.deepEqual(await run(pose), original, 'Playback preserves the authored component pose')
  await run("document.querySelector('.primary').click()")
  await run("document.querySelector('.transport button:last-child').click()")
  assert.deepEqual(await run(pose), original, 'Reset preserves the authored component pose')
  await select('Drive')
  await check("document.querySelector('.motion').textContent.includes('1200 rpm')")
  await run(
    `(()=>{const e=document.querySelector('[aria-label="Prescribed speed"]');e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'-600');e.dispatchEvent(new Event('input',{bubbles:true}))})()`,
  )
  await sleep(50)
  await run(
    `(()=>{const e=document.querySelector('[aria-label="Prescribed speed"]');e.blur();e.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})()`,
  )
  await check("document.querySelector('.stage-list')?.textContent.includes('-100 rpm')")
  await demo('compound')
  await check("document.querySelector('.stage-list')?.textContent.includes('200 rpm')")
  console.log(
    'PASS idler and compound network playback, component results, pose preservation and drive editing',
  )
}
