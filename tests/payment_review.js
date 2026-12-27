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
    category:'p-out-travel',subcategory:'p-out-travel-meals',note:'午餐 <i>真实文本</i>',
    refunds:[{id:'first',date,cents:500,created:time+1}]}
  db.entries=[trip,{...trip,id:'work',book:'c',category:'c-out-shopping-cart',subcategory:'',refunds:undefined}]
  assert(L.validate(db))
  await page.addInitScript(({db,time})=>{
    const items=['short','regular'].map(id=>({id,time,cents:3570,kind:'expense',channel:'alipay'}))
    const logs=['expense','refund','manual','chat'].map(id=>({id,time,cents:0,kind:'unknown',
      channel:'wechat',hasNotice:id!=='chat',summary:'关键词',state:'unknown'}))
    let raw=JSON.stringify(db), route='meal/short'
    const consume=id=>{
      const pos=items.findIndex(x=>x.id===id)
      if(pos===-1)return false
      items.splice(pos,1)
      return true
    }
    window.Android={
      load:()=>raw,syncStatus:()=>'{}',takePayment:()=>{const x=route;route=null;return x},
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
    tap('markPay:short')
    check(count()===2,'mark created an entry')
    tap('payments')
    tap('review:regular')
    check(matches().includes('手动记录'),'missing candidate')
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
    check(matches().includes('退款'),'missing existing refund')
    const option=one('[data-act="refundEntry:lunch"]').textContent
    check(['旅行 · 餐饮','原支出 ¥35.70','已退 ¥5.00','可退¥30.70'].every(s=>option.includes(s)),'refund metadata')
    tap('refundEntry:lunch')
    check(one('[data-act="saveRefund"]').textContent==='仍记新的一笔','refund duplicate')
    tap('markPay:refund')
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
  const paid=after.entries.find(e=>e.channel==='wechat')
  assert.equal(paid.date,date)
  assert.equal(paid.cents,1828)
  const refunds=after.entries.find(e=>e.id==='lunch').refunds
  assert.deepEqual(refunds.map(r=>r.cents),[500,660])
  assert.equal(refunds[1].channel,'wechat')
  assert.equal(refunds[1].date,date)
  console.log('支付提醒、同额支出核对、原文补记、清理日志、退款核对均通过')
}

;(async()=>{
  const browser=await chromium.launch({channel:'chrome'})
  try {await run(browser)} finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
