'use strict'

// Run with Node + Playwright and a local Chrome. This tests the real UI against a fake
// Android bridge, never an installed ledger, real notification or sync endpoint.
const {chromium}=require('playwright')
const {pathToFileURL}=require('node:url')
const {resolve}=require('node:path')
const assert=require('node:assert/strict')
const L=require('../web/ledger.js')
async function run(browser) {
  const page=await browser.newPage({viewport:{width:384,height:854},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const db=L.initial()
  const time=Date.now()-2*86400000, date=L.day(new Date(time))
  const trip={id:'lunch',book:'p',kind:'out',date,created:time,updated:time,cents:3570,
    category:'p-out-travel',subcategory:'p-out-travel-meals',note:'午餐 <i>真实文本</i>'}
  db.entries=[trip,{...trip,id:'work',book:'c',category:'c-out-shopping-cart',subcategory:''}]
  assert(L.validate(db))
  await page.addInitScript(({db,time})=>{
    const items=['short','regular'].map(id=>({id,time,cents:3570,kind:'expense',channel:'alipay'}))
    const logs=['expense','refund','manual','chat'].map(id=>({id,time,cents:0,kind:'unknown',
      channel:'wechat',hasNotice:id!=='chat',summary:'关键词',state:'unknown'}))
    db.entries[0].channel='alipay'
    db.entries[0].cents+=500
    db.entries[0].refunds=[{id:'first',date:db.entries[0].date,cents:500,created:time+1,channel:'wechat'}]
    db.entries.push({...db.entries[0],id:'full',cents:500,refunds:[{...db.entries[0].refunds[0],id:'r2'}]})
    let raw=JSON.stringify(db), route='meal/short'
    const consume=id=>{
      const pos=items.findIndex(x=>x.id===id)
      if(pos===-1)return false
      items.splice(pos,1)
      return true
    }
    window.Android={
      load:()=>raw,save:json=>{raw=json;return true},syncStatus:()=>'{}',takePayment:()=>{const x=route;route=null;return x},
      paymentStatus:()=>JSON.stringify({allowed:true,connected:true,items}),
      paymentLogs:()=>JSON.stringify(logs),
      paymentNotice:id=>logs.find(x=>x.id===id)?.hasNotice ?
        JSON.stringify({title:'微信支付',text:'<img> 核对金额',currentCents:3570,currentKind:'expense'}) : null,
      reviewPayment:(id,kind,cents)=>{
        const row=logs.find(x=>x.id===id && x.hasNotice)
        if(!row)return false
        Object.assign(row,{kind,cents,state:'pending',hasNotice:false})
        items.push({...row})
        return true
      },
      markPaymentRecorded:consume,
      savePayment:(json,id)=>{if(!consume(id)) return false;raw=json;return true},
      clearPaymentLogs:()=>{logs.length=0;return true}
    }
  },{db,time})
  await page.goto(pathToFileURL(resolve(__dirname,'../web/index.html')).href)
  const initial=await page.evaluate(()=>Android.load())
  assert.deepEqual(JSON.parse(initial),JSON.parse(JSON.stringify(db)))
  await page.evaluate(()=>{
    const one=s=>{
      const root=document.querySelector('dialog').open ? document.querySelector('#sheet') : document
      const el=root.querySelector(s)
      if(!el || !el.getClientRects().length || el.disabled) throw Error('Missing '+s)
      return el
    }
    const tap=act=>one('[data-act="'+act+'"]').click()
    const fill=(s,text)=>{
      const el=one(s)
      el.value=text
      el.dispatchEvent(new Event('input',{bubbles:true}))
    }
    const check=(ok,msg)=>{if(!ok)throw Error(msg)}
    const count=()=>JSON.parse(Android.load()).entries.length
    const matches=()=>one('.pay-matches').textContent
    check(matches().includes('旅行 · 餐饮 · 午餐 <i>真实文本</i>') && matches().includes('1 笔'),'notification shortcut match')
    check(one('.pay-source').textContent.includes('支付宝'),'missing notification source')
    tap('markPay:short')
    check(count()===2,'mark created an entry')
    tap('payments')
    tap('review:regular')
    check(matches().includes('旅行 · 餐饮') && !/手动记录|支付宝|微信/.test(matches()),'incorrect candidate')
    tap('payCat:regular,p-out-bowl-chopsticks-meal')
    check(one('[data-act="save"]').textContent==='仍记新的一笔','distinct payment action')
    tap('save')
    check(count()===3,'new same amount payment')
    tap('settings')
    tap('payments')
    tap('logs')
    check(!document.querySelector('[data-act="noticeDetail:chat"]'),'chat may not be replayed')
    tap('noticeDetail:expense')
    check(!one('#review-value').value && !document.querySelector('.notice-card img'),'unsafe autofill or HTML')
    tap('reviewExpense:expense')
    check(!JSON.parse(Android.paymentStatus()).items.length,'empty amount accepted')
    fill('#review-value','18.28')
    tap('reviewExpense:expense')
    check(count()===3 && one('.pay-card').textContent.includes('18.28'),'premature save')
    tap('payCat:expense,p-out-bowl-chopsticks-meal')
    tap('save')
    tap('settings')
    tap('payments')
    tap('logs')
    check(!document.querySelector('[data-act="noticeDetail:expense"]'),'replayed item still available')
    tap('noticeDetail:refund')
    fill('#review-value','5')
    tap('reviewRefund:refund')
    check(!document.querySelector('#sheet .pay-matches'),'no refund history should be inferred')
    const option=one('[data-act="refundEntry:lunch"]').textContent
    check(option.includes('旅行 · 餐饮') && option.includes('¥35.70') && !option.includes('已退'),'current amount')
    tap('refundEntry:lunch')
    check(one('#refund-result').textContent==='¥30.70','partial preview')
    tap('saveRefund')
    check(count()===4 && JSON.parse(Android.load()).entries.find(e=>e.id==='lunch').cents===3070,'single expense after refund')
    tap('settings')
    tap('payments')
    tap('logs')
    tap('noticeDetail:manual')
    fill('#review-value','6.60')
    tap('reviewRefund:manual')
    window.handleBack()
    tap('logs')
    tap('clearLogs')
    tap('confirmClearLogs')
    window.handleBack()
    tap('review:manual')
    tap('refundEntry:lunch')
    tap('saveRefund')
    check(!JSON.parse(Android.paymentStatus()).items.length,'unprocessed payment')
  })
  const after=JSON.parse(await page.evaluate(()=>Android.load()))
  assert.deepEqual(errors,[])
  assert(L.validate(after))
  assert.equal(after.entries.length,JSON.parse(initial).entries.length+2)
  assert(!after.entries.some(e=>'channel' in e || 'refunds' in e))
  const paid=after.entries.find(e=>e.cents===1828)
  assert.equal(paid.date,date)
  assert.equal(paid.cents,1828)
  const adjusted=after.entries.find(e=>e.id==='lunch')
  assert.deepEqual(adjusted,{...trip,updated:adjusted.updated,cents:2410})
  assert.equal(L.list(after,'p','',{query:'24.10'})[0].id,'lunch')
  // A full refund from a notification must survive cancellation and a failed write.
  await page.evaluate(({time})=>{
    const tap=act=>document.querySelector('[data-act="'+act+'"]').click()
    const check=(ok,msg)=>{if(!ok)throw Error(msg)}
    const raw=Android.load()
    const source=Android.paymentStatus
    const save=Android.savePayment
    const items=[{id:'full',kind:'refund',channel:'wechat',cents:2410,time}]
    Android.paymentStatus=()=>JSON.stringify({...JSON.parse(source()),items})
    Android.savePayment=()=>false
    window.onPaymentsChanged()
    tap('payments')
    tap('review:full')
    tap('refundEntry:lunch')
    tap('saveRefund')
    check(document.querySelector('#sheet').dataset.modal==='refundDelete','no delete confirmation')
    window.handleBack()
    check(Android.load()===raw && document.querySelector('#sheet').dataset.modal==='refund','cancelled deletion')
    tap('saveRefund')
    tap('confirmFullRefund')
    check(Android.load()===raw && items.length===1,'changed state on failed deletion')
    Android.savePayment=(json,id)=>{
      if(id!=='full' || !items.length) return false
      const data=JSON.parse(json)
      check(!data.entries.some(e=>e.id==='lunch'),'full refund retained')
      check(data.entries.length===3,'unrelated entries removed')
      items.pop()
      return Android.save(json)
    }
    tap('confirmFullRefund')
    check(items.length===0 && !document.querySelector('#sheet').open,'full refund not consumed')
    Android.savePayment=save
  },{time})
  assert.deepEqual(errors,[])
  console.log('支付提醒、同额支出核对、原文补记、清理日志、退款核对均通过')
}

;(async()=>{
  const browser=await chromium.launch({channel:'chrome'})
  try {await run(browser)} finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
