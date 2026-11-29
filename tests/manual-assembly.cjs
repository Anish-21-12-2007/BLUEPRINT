const assert = require('node:assert/strict')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
module.exports = async function manualAssembly(run) {
  const check = async (code) => {
    for (let i = 0; i < 60; i++) {
      if (await run(code)) return
      await wait(100)
    }
    throw new Error('Condition timed out: ' + code)
  }
  const click = (selector) =>
    run('document.querySelector(' + JSON.stringify(selector) + ').click()')
  async function change(name, value) {
    await run(`(() => {
      const el=document.querySelector('input[aria-label="${name}"]')
      el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    await wait(35)
    await run(`(() => {
      const el=document.querySelector('input[aria-label="${name}"]')
      // An offscreen BrowserWindow can track an active element without OS focus.
      // Supply the focus transition React observes when native blur is suppressed.
      let committed=false
      el.addEventListener('focusout',()=>{committed=true},{once:true})
      el.blur()
      if(!committed) el.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))
    })()`)
    await wait(35)
  }
  const button = async (label) => {
    const value = JSON.stringify(label)
    assert(
      await run(
        "!!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===" +
          value +
          ' && !b.disabled)',
      ),
      'Enabled button: ' + label,
    )
    await run(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===" +
        value +
        ').click()',
    )
    await wait(50)
  }
  const has = (text) => check('document.body.textContent.includes(' + JSON.stringify(text) + ')')
  await button('New project')
  await change('Project name', 'Bench transmission')
  await check(
    "document.querySelectorAll('.node').length===0 && document.querySelector('.primary').disabled",
  )
  await click('[aria-label="Add Spur gear"]')
  await check("document.querySelector('.inspector h3')?.textContent==='Spur gear 1'")
  await change('Name', 'Input pinion')
  await check("document.querySelector('.inspector h3').textContent==='Input pinion'")
  await change('Tooth count', '20')
  await click('[aria-label="Add Spur gear"]')
  await check(
    "document.querySelectorAll('.node').length===2 && document.querySelector('.inspector h3').textContent!=='Input pinion'",
  )
  await change('Name', 'Output wheel')
  await check("document.querySelector('.inspector h3').textContent==='Output wheel'")
  await change('Tooth count', '40')
  await change('position X', '60')
  await change('rotation Z', '4.5')
  await button('Connect')
  async function choosePort(label, option) {
    await run(
      "(()=>{const el=document.querySelector('select[aria-label=" +
        JSON.stringify(label) +
        "]');el.value=Array.from(el.options).find(o=>o.textContent===" +
        JSON.stringify(option) +
        ").value;el.dispatchEvent(new Event('change',{bubbles:true}))})()",
    )
    await wait(40)
  }
  await choosePort('From / driver', 'Input pinion / mesh')
  await choosePort('To / driven', 'Output wheel / mesh')
  await button('Create connection')
  await check("document.querySelectorAll('.linkrow').length===1")
  await button('Analysis')
  await change('Motor speed', '600')
  await has('-300')
  await change('Motor speed', '1200')
  await click('.primary')
  await check(
    "document.querySelector('.primary').textContent.includes('Pause') && document.querySelector('.metrics').textContent.includes('-600')",
  )
  await click('.primary')
  await button('Reset')
  await change('Efficiency', '120')
  await check(
    "document.querySelector('footer .bad') && document.querySelector('[aria-label=Efficiency]').value==='100'",
  )
  await change('Efficiency', '80')
  await has('1.6')
  await button('Undo')
  await check("document.querySelector('[aria-label=Efficiency]').value==='100'")
  await button('Redo')
  await check("document.querySelector('[aria-label=Efficiency]').value==='80'")
  await button('Remove')
  await check(
    "document.querySelectorAll('.node').length===1 && document.querySelector('.primary').disabled",
  )
  await button('Connect')
  await has('No connections in this assembly.')
  await button('Undo')
  await check("document.querySelectorAll('.linkrow').length===1")
  await click('[aria-label="Remove connection"]')
  await has('No connections in this assembly.')
  await button('Undo')
  await button('Analysis')
  await button('Move')
  await click('.viewbar button')
  await wait(200)

  return async function extendTransmission() {
    // Extend the hand-built reduction into a driven, two-stage idler train.
    await click('[aria-label="Add Rotational drive"]')
    await change('Name', 'Bench drive')
    await change('position Z', '-15')
    await button('Connect')
    await choosePort('Connection type', 'Shaft / bore fit')
    await choosePort('From / driver', 'Bench drive / output')
    await choosePort('To / driven', 'Input pinion / bore')
    await button('Create connection')
    await click('[aria-label="Add Spur gear"]')
    await change('Name', 'Return pinion')
    await change('position X', '120')
    await choosePort('Connection type', 'External gear mesh')
    await choosePort('From / driver', 'Output wheel / mesh')
    await choosePort('To / driven', 'Return pinion / mesh')
    await button('Create connection')
    await button('Analysis')
    await check(
      "document.querySelector('.stage-list')?.textContent.includes('1200 rpm') && document.querySelector('.stage-list')?.children.length===2",
    )
    await click('.primary')
    await check("document.querySelector('.primary').textContent.includes('Pause')")
    await click('.primary')
    await button('Reset')
    console.log('PASS hand-built two-stage train with explicit drive and three connected gears')
  }
}
