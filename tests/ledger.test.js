'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const L = require('../web/ledger.js')
const sample = require('./sample.js')
const demo = () => sample(L)

test('新账本从零开始，个人支出和收入可直接选分类', () => {
  const db=L.initial()
  assert.deepEqual(db.entries,[])
  assert.equal('companyEnabled' in db,false)
  assert.ok(L.validate(db))
  assert.deepEqual(L.sum(db.entries),{income:0,expense:0,balance:0})
  for(const kind of ['out','in']) assert.ok(db.categories.some(c=>c.book==='p' && c.kind===kind && !c.hidden))
})

test('旧版两种公司账状态都能直接使用两本账，升级不改原文或既有流水', () => {
  const db=demo()
  const company={...db.entries[0],id:'office',book:'c',category:'c-out-shopping-cart',subcategory:''}
  for(const companyEnabled of [false,true]) {
    const old={...db,companyEnabled,entries:companyEnabled?[...db.entries,company]:db.entries}
    const original=JSON.stringify(old)
    assert.ok(L.validate(old))
    const current=L.upgrade(old)
    assert.equal('companyEnabled' in current,false)
    assert.deepEqual(current.entries,old.entries)
    assert.deepEqual(current.categories,old.categories)
    assert.ok(L.validate(current))
    assert.ok(L.validate({...current,entries:[...db.entries,company]}))
    assert.equal(JSON.stringify(old),original)
    assert.equal(L.upgrade(current),current)
  }
  assert.equal(L.validate({...db,companyEnabled:'false'}),false)
})

function restoreFixture() {
  const db=L.initial()
  const categories=book=>db.categories.filter(c=>c.book===book)
    .map(({book,icon,color,pinned,hidden,...row})=>row).reverse()
  const personal=categories('p').filter(c=>c.id!=='p-out-car-parking')
  personal.push({id:'cat-food',kind:'out',name:'猫粮',parent:'cat'},
    {id:'cat',kind:'out',name:'宠物'},
    {id:'old',kind:'out',name:'自选食物',parent:'p-out-bowl-chopsticks'})
  const entry={id:'bill',kind:'out',date:'2026-12-31',category:'p-out-bowl-chopsticks',
    subcategory:'old',cents:3000,note:'晚饭🍲',created:1000,updated:2000}
  const company={id:'work',kind:'in',date:'2026-12-31',category:'c-in-briefcase',
    cents:7000,note:'',created:900,updated:900}
  return {heads:{p:'a'.repeat(64),c:'b'.repeat(64)},syncedAt:5000,books:[
    {book:'p',categories:personal,entries:[entry]},
    {book:'c',categories:categories('c'),entries:[company]}
  ]}
}

test('增量服务换机恢复两本账，重建本地样式，保留自建分类、实际支出和删除结果', () => {
  const response=restoreFixture()
  response.books.reverse()
  const before=JSON.stringify(response)
  const db=L.restoreDelta(response)
  assert.equal(JSON.stringify(response),before)
  assert.ok(L.validate(db))
  assert.equal(L.upgrade(db),db)
  const cat=id=>db.categories.find(c=>c.id===id)
  assert.equal(db.categories[0].id,L.initial().categories[0].id)
  assert.equal(cat('p-out-car-parking'),undefined)
  assert.equal(cat('cat').icon,'paw')
  assert.equal(cat('cat-food').icon,'paw')
  assert.equal(cat('old').name,'自选食物')
  assert.ok(db.categories.every(c=>!('historical' in c)))
  assert.ok(db.categories.every(c=>!c.hidden && !c.pinned))
  const rows=L.list(db,'p','2026-12')
  assert.equal(rows.length,1)
  assert.equal(rows[0].note,'晚饭🍲')
  assert.ok(!('channel' in rows[0]))
  assert.ok(!('refunds' in rows[0]))
  assert.equal(rows[0].cents,3000)
  assert.equal(L.sum(rows).expense,3000)
  assert.deepEqual(L.list(db,'p','2027'),[])
  assert.equal(L.sum(L.list(db,'c','2026')).income,7000)
})

test('服务端仍有废弃预设时，先还原原始关联，再由手机首次读取迁移并登记变更', () => {
  const response=restoreFixture()
  const personal=response.books[0]
  const old=personal.categories.find(c=>c.id==='old')
  old.id=food+'-dessert'
  old.name='零食饮料'
  personal.entries[0].subcategory=old.id
  personal.entries[0].note='拿铁'
  const original=L.restoreDelta(response)
  assert.equal(original.entries[0].subcategory,old.id)
  assert.equal(original.catalogRevision,2)
  const next=L.upgrade(original)
  assert.equal(next.entries[0].subcategory,drink)
  assert.equal(next.catalogRevision,4)
  assert.equal(L.upgrade(next),next)
  assert.ok(next.categories.every(c=>c.id!==old.id))
})

test('首次同步只完成一本时，仅为空且从未同步的另一本补上预设', () => {
  for(const book of ['c','p']) {
    const response=restoreFixture()
    response.heads[book]=null
    const other=response.books.find(b=>b.book===book)
    other.categories=[];other.entries=[]
    const db=L.restoreDelta(response)
    assert.ok(L.validate(db))
    assert.deepEqual(db.categories.filter(c=>c.book===book),L.initial().categories.filter(c=>c.book===book))
    assert.equal(db.entries.length,1)
    assert.notEqual(db.entries[0].book,book)
    if(book==='c') assert.ok(!db.categories.some(c=>c.id==='p-out-car-parking'))
  }
})

test('换机恢复遇到缺失账本、错误批次、非法分类、跨账引用或损坏流水时整份拒绝', () => {
  for(const damage of [
    r=>{delete r.heads.p}, r=>{r.heads.c='bad'}, r=>{r.syncedAt=0},
    r=>{r.books.pop()}, r=>{r.books[1].book='p'}, r=>{r.heads.p=null},
    r=>{r.heads.c=null;r.books[1].entries=[]}, r=>{r.books[1].categories=[];r.books[1].entries=[]},
    r=>{r.books[0].categories.push(r.books[0].categories[0])},
    r=>{r.books[0].categories[0].historical=true}, r=>{r.books[0].categories[0].pinned=true}, r=>{r.books[0].categories[0].parent='cat-food'},
    r=>{r.books[0].entries[0].book='c'}, r=>{r.books[0].entries[0].category='c-out-dots'},
    r=>{r.books[0].entries[0].channel='wechat'}, r=>{r.books[0].entries[0].refunds=[]},
    r=>{r.books[0].entries[0].cents=0}, r=>{r.books[0].entries[0].id='work'},
    r=>{r.books[1].entries[0].note=null}
  ]) {
    const response=restoreFixture()
    damage(response)
    assert.throws(()=>L.restoreDelta(response),/校验失败/)
  }
})

test('换机拒绝含退款表的旧版服务，避免将原价当作实际支出', () => {
  for(const rows of [[],[{id:'back',entry:'bill',date:'2027-01-02',cents:570,created:3000}]]) {
    const response=restoreFixture()
    response.books[0].refunds=rows
    assert.throws(()=>L.restoreDelta(response),/升级家庭同步服务/)
  }
})

test('金额按分存储，两位小数、长金额、非法输入', () => {
  for (const [input,expected] of [['0.01',1],['0.10',10],['12.',1200],['12.5',1250],['99999999999.99',9999999999999]]) {
    assert.equal(L.cents(input),expected)
    assert.equal(L.cents(L.decimal(expected)),expected)
  }
  assert.equal(L.cash(-1234567),'−¥12,345.67')
  assert.equal(L.cash(0),'¥0.00')
  for(const bad of ['','0.00','0','-2','0.001','1..0','1e3','12元','100000000000',' 2',1,null]) {
    assert.equal(L.cents(bad),null)
  }
})

test('当地公历日、闰年和跨年翻月', () => {
  for(const date of ['2026-12-31','2000-02-29','2024-02-29','2027-01-01']) {
    assert.ok(L.validDay(date))
    assert.equal(L.day(L.asDate(date)),date)
  }
  for(const bad of ['1900-02-29','2026-02-29','2026-11-31','2026-00-10','2026-13-01',null,{},'']) {
    assert.equal(L.validDay(bad),false)
  }
  assert.equal(L.moveMonth('2026-12',1),'2027-01')
  assert.equal(L.moveMonth('2027-01',-1),'2026-12')
  assert.equal(L.moveMonth('1900-01',-1),'1900-01')
  assert.equal(L.moveMonth('2199-12',1),'2199-12')
})

test('流水与统计使用相同口径，一级改名后仍能查历史', () => {
  const db=demo()
  const list=filters=>L.list(db,'p','2026-12',filters)
  assert.ok(L.validate(db))
  assert.deepEqual(L.sum(list()),{income:1100000,expense:78020,balance:1021980})
  assert.deepEqual(list().slice(0,3).map(e=>e.note),['午餐','停车','咖啡'])
  assert.deepEqual(L.ranking(list(),'out').slice(0,2),[['p-out-car',29300],['p-out-bowl-chopsticks',23550]])
  assert.equal(list({query:'咨询',kind:'in'})[0].cents,240000)
  assert.equal(list({query:'咨询',kind:'out'}).length,0)
  const car=db.categories.find(c=>c.id==='p-out-car')
  car.name='用车'
  assert.ok(L.validate(db))
  assert.equal(L.sum(list({query:'用车'})).expense,29300)
  assert.equal(list({category:car.id,query:'停车'}).length,1)
  assert.deepEqual(L.sum(list()),L.sum(L.list(db,'p','2026')))
})

test('旧手机只清理流水的渠道时保留备注、金额、分类、ID 和日期，重复打开不再写入', () => {
  const db=demo()
  db.entries[2].note='微信里的订单'
  const old=JSON.parse(JSON.stringify(db))
  old.entries[0].channel='alipay'
  const before=JSON.stringify(old)
  assert.ok(L.validateLegacy(old))
  assert.equal(L.validate(old),false)
  const restored=L.upgrade(old)
  assert.ok(L.validate(restored))
  assert.equal(JSON.stringify(old),before)
  assert.deepEqual(restored,db)
  assert.equal(restored.categories,old.categories)
  assert.equal(L.upgrade(restored),restored)
  assert.deepEqual(L.list(restored,'p','2026-12',{query:'支付宝'}),[])
  assert.deepEqual(L.list(restored,'p','2026-12',{query:'微信'}),[db.entries[2]])
  assert.deepEqual(L.sum(restored.entries),L.sum(old.entries))
})

test('同额同日两笔按 ID 区分，改日期、删除和公司账都互不影响', () => {
  const db=demo(), lunch=db.entries[0]
  const same={...lunch,id:'second'}
  const business={...lunch,id:'company',book:'c',category:'c-out-shopping-cart',subcategory:''}
  db.entries.push(same,business)
  assert.ok(L.validate(db))
  const total=(month,book='p')=>L.sum(L.list(db,book,month)).expense
  assert.equal(total('2026-12'),81270)
  same.date='2027-01-01'
  assert.equal(total('2026-12'),78020)
  assert.equal(total('2027-01'),3250)
  db.entries=db.entries.filter(e=>e.id!=='second')
  assert.equal(total('2027'),0)
  assert.equal(total('2026-12','c'),3250)
  assert.equal(total('2026-12'),78020)
})

test('拒绝含悬空分类、串账、重复 ID、金额越界及损坏日期的快照', () => {
  for(const change of [
    {id:'sample1'}, {id:'<img>'}, {category:'missing'}, {category:'c-out-device-desktop'},
    {book:'c'}, {kind:'in'}, {date:'2026-04-31'}, {cents:0}, {cents:1.1}, {cents:1e13},
    {note:42}, {updated:null}
  ]) {
    const db=demo()
    Object.assign(db.entries[0],change)
    assert.equal(L.validate(db),false)
  }
  const db=demo()
  db.categories=db.categories.filter(c=>c.kind!=='in' || c.book!=='p')
  assert.equal(L.validate(db),false)
  assert.equal(L.validate(null),false)
  assert.equal(L.validate({...L.initial(),schema:2}),false)
  const large=demo()
  large.entries=Array.from({length:901},(_,i)=>({...large.entries[0],id:'id'+i,cents:9999999999999}))
  assert.equal(L.validate(large),false)
})

const food='p-out-bowl-chopsticks', drink=food+'-drink'
const refund = (id,cents,date='2026-12-18') => ({id,cents,date,created:Date.UTC(2027,0,1)})

function addLegacyReimbursement(db) {
  const group={id:'p-in-receipt-refund',book:'p',kind:'in',name:'报销',icon:'receipt-refund',
    color:'teal',pinned:false,hidden:false}
  db.categories.push(group,
    {...group,id:group.id+'-medical',parent:group.id,name:'医保报销',icon:'first-aid-kit'},
    {...group,id:group.id+'-refund',parent:group.id,name:'退款'})
}

test('部分退款只更新原支出的金额和修改时间，不记录退款、渠道或新增收入', () => {
  const db=demo(), lunch=db.entries[0], before=JSON.stringify(db)
  const now=Date.UTC(2027,0,1)
  const next=L.applyRefund({...lunch,channel:'wechat'},1250,now)
  assert.equal(JSON.stringify(db),before)
  assert.deepEqual(next,{...lunch,cents:2000,updated:now})
  db.entries[0]=next
  const restored=L.upgrade(JSON.parse(JSON.stringify(db)))
  assert.ok(L.validate(restored))
  for (const period of ['2026-12','2026']) {
    const rows=L.list(restored,'p',period)
    assert.deepEqual(L.sum(rows),{income:1100000,expense:76770,balance:1023230})
    assert.equal(new Map(L.ranking(rows,'out')).get(food),22300)
    assert.equal(new Map(L.ranking(rows,'out',true)).get(lunch.subcategory),2000)
    assert.deepEqual(L.list(restored,'p',period,{query:'退款'}),[])
    assert.deepEqual(L.list(restored,'p',period,{query:'微信'}),[])
    assert.deepEqual(L.list(restored,'p',period,{query:'20'}),[next])
    assert.deepEqual(L.list(restored,'p',period,{query:'32.50'}),[])
  }
  assert.deepEqual(L.list(restored,'p','2027-01'),[])
})

test('多次退款从当下金额扣除，全退删除原单，不保留零元流水', () => {
  const db=demo(), parking=db.entries[1]
  const partial=L.applyRefund(parking,400)
  assert.equal(parking.cents,800)
  assert.equal(partial.cents,400)
  assert.equal(partial.id,parking.id)
  assert.ok(Number.isSafeInteger(partial.updated))
  assert.throws(()=>L.applyRefund(partial,401),/超过/)
  const full=L.applyRefund(partial,400)
  assert.equal(full,null)
  assert.equal(L.applyRefund(parking,800),null)
  assert.equal(L.applyRefund({...parking,cents:1},1),null)
  assert.equal(L.applyRefund({...parking,cents:9999999999999},9999999999998).cents,1)
  db.entries=[full].filter(Boolean)
  assert.ok(L.validate(db))
  assert.deepEqual(L.list(db,'p','2026-12',{query:'停车'}),[])
  assert.deepEqual(L.sum(db.entries),{income:0,expense:0,balance:0})
  assert.deepEqual(L.ranking(db.entries,'out'),[])
})

test('拒绝非正整数分、超出当前支出的退款及无效原单或修改时间', () => {
  const original=demo().entries[0]
  for(const bad of [undefined,null,{},[],true,'1',0,-1,1.5,NaN,Infinity,1e13,Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>L.applyRefund(original,bad),/退款金额/)
    assert.throws(()=>L.applyRefund({...original,cents:bad},1),/原支出/)
  }
  for(const bad of [null,-1,1.5,'1',Infinity,Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>L.applyRefund(original,1,bad),/修改时间/)
  assert.throws(()=>L.applyRefund(original,3251),/超过/)
  assert.throws(()=>L.applyRefund({...original,refunds:[refund('old',200)]},100),/原支出/)
})

test('1.19 和 1.20 只迁移一次，多笔部分退款合并、全退删除，原单时间和未退款流水不变', () => {
  for(const withChannel of [false,true]) {
    const db=demo(), [lunch,parking,drink]=db.entries
    const expected=[{...lunch,cents:2000},...db.entries.slice(2)]
    const first=refund('r1',250)
    if(withChannel) first.channel='wechat'
    db.entries[0]={...lunch,refunds:[first,refund('r2',1000,'2027-01-01')]}
    db.entries[1]={...parking,refunds:[refund('r3',100),refund('r4',700)]}
    db.entries[2]={...drink,refunds:[]}
    if(withChannel) db.entries[0].channel='alipay'
    const raw=JSON.stringify(db)
    assert.ok(L.validateLegacy(db))
    assert.equal(L.validate(db),false)
    const next=L.upgrade(db)
    assert.equal(JSON.stringify(db),raw)
    assert.ok(L.validate(next))
    assert.equal(next.categories,db.categories)
    assert.deepEqual(next.entries,expected)
    assert.equal(L.upgrade(next),next)
    assert.deepEqual(L.upgrade(JSON.parse(JSON.stringify(next))),next)
    assert.equal(L.sum(L.list(next,'p','2026')).expense,78020-1250-800)
    assert.deepEqual(L.list(next,'p','2027'),[])
  }
})

test('旧账本先整体验证，拒绝重复、金额越界、日期倒置或损坏的旧退款，即使原单已全退', () => {
  const db=demo(), original=db.entries[0], good=refund('r1',500)
  const reject=()=>{
    assert.equal(L.validateLegacy(db),false)
    assert.equal(L.validate(db),false)
    assert.throws(()=>L.upgrade(db),/旧账本校验失败/)
  }
  for (const bad of [
    null,{}, ...[{id:''},{id:'<script>'},{id:original.id},{id:12},{id:'x'.repeat(81)},
      {date:'2026-12-17'},{date:'2026-13-01'},{date:42},{created:undefined},{created:-1},
      {created:1.1},{created:Infinity},{cents:0},{cents:-1},{cents:1.5},{cents:'1'},
      {cents:3251},{cents:Number.MAX_SAFE_INTEGER+1}]
      .map(fields=>({...good,...fields}))
  ]) {
    db.entries[0]={...original,refunds:[bad]}
    reject()
  }
  for (const invalid of [null,{},'invalid',[good,good],[good,refund('r2',2751)]]) {
    db.entries[0]={...original,refunds:invalid}
    reject()
  }
  db.entries[0]={...original,category:'missing',refunds:[refund('r1',3250)]}
  reject()
  db.entries[0]={...original,refunds:[refund('sample1',3250)]}
  reject()
  db.entries[0]={...original,refunds:[good]}
  db.entries[1]={...db.entries[1],refunds:[good]}
  reject()
  assert.equal(L.validate({...demo(),refunds:[]}),false)
})

test('只有个人支出可以退款，历史报销收入保留，转移分类保留调整后金额', () => {
  const db=demo(), original=db.entries[0]
  delete db.catalogRevision
  addLegacyReimbursement(db)
  const oldIncome={...db.entries[3],category:'p-in-receipt-refund',subcategory:'p-in-receipt-refund-refund'}
  const company={...original,book:'c',category:'c-out-shopping-cart',subcategory:''}
  for (const row of [oldIncome,company]) {
    assert.ok(L.validate({...db,entries:[row]}))
    assert.throws(()=>L.applyRefund(row,450),/个人账/)
    assert.equal(L.validateLegacy({...db,entries:[{...row,refunds:[refund('r1',450)]}]}),false)
  }
  const migrated=L.upgrade({...db,entries:[oldIncome]})
  assert.ok(L.validate(migrated))
  assert.deepEqual(migrated.entries,[oldIncome])
  assert.deepEqual(L.sum(migrated.entries),{income:oldIncome.cents,expense:0,balance:oldIncome.cents})
  db.entries=[L.applyRefund(original,450)]
  const second=L.removeCategory(db,original.subcategory,drink)
  const first=L.removeCategory(second,food,'p-out-car')
  for (const snapshot of [db,second,first]) {
    assert.ok(L.validate(snapshot))
    assert.equal(snapshot.entries[0].cents,2800)
    assert.equal(L.sum(snapshot.entries).expense,2800)
    assert.deepEqual(L.list(snapshot,'p','2026-12',{query:'退款'}),[])
  }
  assert.deepEqual(L.ranking(second.entries,'out',true),[[drink,2800]])
  assert.deepEqual(L.ranking(first.entries,'out'),[['p-out-car',2800]])
})

function legacy() {
  const db=demo()
  delete db.catalogRevision
  delete db.categoryVersion
  // Use the actual flat preset names. Starting with today's names would
  // simulate manual edits and prevent the old groups from being updated.
  const names={'p-out-shopping-cart':'购物','p-out-home':'住房','p-out-book':'学习','p-out-calendar':'订阅',
    'p-in-moneybag':'工资','p-in-dots':'其他'}
  db.categories=db.categories.filter(c=>!c.parent).map(c=>({...c,name:names[c.id] || c.name}))
  for (const [kind,icon,name,color] of [
    ['out','bolt','充电','gold'], ['in','star','奖金','gold'], ['in','briefcase','副业','green'],
    ['in','chart-line','投资','blue'], ['in','receipt-refund','报销','teal']
  ]) db.categories.push({id:'p-'+kind+'-'+icon,book:'p',kind,name,icon,color,pinned:false,hidden:false})
  for (const e of db.entries) delete e.subcategory
  return db
}

test('新版默认二级覆盖所有个人分类，原公司账不变', () => {
  const db=L.initial()
  assert.equal(db.schema,1)
  assert.equal(db.categoryVersion,3)
  assert.equal(db.catalogRevision,4)
  assert.ok(L.validate(db))
  const personal=db.categories.filter(c=>c.book==='p' && !c.parent)
  assert.equal(personal.length,13)
  for (const parent of personal) {
    const children=db.categories.filter(c=>c.parent===parent.id)
    assert.ok(children.length>0)
    assert.ok(children.every(c=>c.book===parent.book && c.kind===parent.kind))
  }
  const company=db.categories.filter(c=>c.book==='c')
  assert.equal(company.length,6)
  assert.ok(company.every(c=>!c.parent))
  const names=id=>db.categories.filter(c=>c.parent===id).map(c=>c.name)
  assert.deepEqual(names(food),['正餐','饮品','零食','食材'])
  assert.deepEqual(names('p-out-car'),['停车','充电','公共交通','打车','高速通行','长途交通'])
  assert.equal(names('p-out-shopping-cart')[0],'日用品')
  assert.equal(names('p-in-moneybag')[0],'工资')
  assert.ok(names('p-in-moneybag').includes('奖金'))
  assert.ok(names('p-in-moneybag').includes('经营所得'))
  assert.ok(names('p-out-calendar').includes('软件工具'))
  const charge=db.categories.find(c=>c.id==='p-out-bolt')
  assert.equal(charge.parent,'p-out-car')
  assert.equal(charge.icon,'bolt')
  assert.equal(charge.name,'充电')
})

test('1.0 单级账本补二级，保留自定义一级、原始备注和未细分归属', () => {
  const old=legacy()
  const dining=old.categories.find(c=>c.id===food)
  Object.assign(dining,{name:'吃喝',icon:'wallet',color:'teal',pinned:true,hidden:true})
  old.categories.push({...dining,id:'personal',name:'我的开销',hidden:false})
  const original=JSON.stringify(old)
  assert.ok(L.validate(old))
  const db=L.upgrade(old)
  assert.ok(L.validate(db))
  assert.equal(JSON.stringify(old),original)
  assert.deepEqual(db.entries,old.entries)
  assert.equal(db.catalogRevision,4)
  for (const c of old.categories.filter(c=>c.id===food || c.id==='personal' || c.book==='c'))
    assert.deepEqual(db.categories.find(item=>item.id===c.id),{...c,hidden:false})
  assert.equal(db.categories.filter(c=>!c.parent && c.book==='p').length,14)
  assert.equal(db.categories.find(c=>c.id==='p-out-bolt').parent,'p-out-car')
  assert.ok(db.categories.some(c=>c.parent===food && c.id===drink))
  assert.ok(!db.categories.some(c=>c.parent==='personal'))
  const unassigned=L.list(db,'p','2026-12',{subcategory:''})
  assert.equal(unassigned.length,old.entries.length)
  assert.deepEqual(L.ranking(unassigned,'out',true),[['',78020]])
  assert.equal(L.list(db,'p','2026-12',{subcategory:drink}).length,0)
  assert.equal(L.list(db,'p','2026-12',{query:'咖啡'})[0].note,'咖啡')
  db.categories=db.categories.filter(c=>c.id!==drink)
  const restored=JSON.parse(JSON.stringify(db))
  assert.ok(L.validate(restored))
  assert.deepEqual(L.upgrade(restored),restored)
  assert.ok(!L.upgrade(restored).categories.some(c=>c.id===drink))
})

test('备注、一级和二级可独立搜索，改名不影响明细及合计', () => {
  const db=demo()
  const cup=db.categories.find(c=>c.id===drink)
  cup.name='手冲'
  const list=opts=>L.list(db,'p','2026-12',opts)
  assert.ok(L.validate(db))
  assert.deepEqual(list({query:'手冲'}),list({query:'咖啡'}))
  assert.deepEqual(list({query:'手冲',category:food,kind:'out'}),list({subcategory:drink}))
  assert.equal(list({query:'手冲',category:'p-out-car'}).length,0)
  assert.equal(list({query:'餐饮',subcategory:drink}).length,1)
  assert.equal(list({query:'手冲',kind:'in'}).length,0)
  assert.equal(list({category:food}).length,3)
  assert.deepEqual(L.ranking(list({category:food}),'out',true),
    [[food+'-ingredient',18600],[food+'-meal',3250],[drink,1700]])
  assert.deepEqual(L.ranking(list(),'in',true),[['p-in-moneybag-base',860000],['p-in-moneybag-business',240000]])
  assert.deepEqual(L.sum(list()),{income:1100000,expense:78020,balance:1021980})
})

test('未细分兼容省略与空字符串，分类筛选、按月和按年排行一致', () => {
  const db=demo()
  delete db.entries[0].subcategory
  db.entries[5].subcategory=''
  db.entries.push({...db.entries[2],id:'other-drink',cents:1000})
  assert.ok(L.validate(db))
  for (const period of ['2026-12','2026']) {
    const rows=subcategory=>L.list(db,'p',period,{category:food,subcategory})
    assert.equal(rows().length,4)
    assert.equal(rows('').length,2)
    assert.equal(rows(drink).length,2)
    assert.equal(L.sum(rows('')).expense,21850)
    assert.deepEqual(L.ranking(rows(),'out',true),[['',21850],[drink,2700]])
    assert.deepEqual(L.ranking(rows(),'out'),[[food,24550]])
  }
})

test('拒绝悬空、循环、三级、跨账本、收支混用和错误父子关系', () => {
  for (const parent of ['missing',drink,food+'-meal','p-in-moneybag','c-out-shopping-cart',null,'']) {
    const db=demo()
    db.categories.find(c=>c.id===drink).parent=parent
    assert.equal(L.validate(db),false)
  }
  for (const subcategory of ['missing',food,'p-out-car-parking','p-in-moneybag-base',null,0,false]) {
    const db=demo()
    db.entries[0].subcategory=subcategory
    assert.equal(L.validate(db),false)
  }
  const nested=demo()
  nested.entries[0].category=drink
  delete nested.entries[0].subcategory
  assert.equal(L.validate(nested),false)
  const missing=L.initial()
  missing.categories=missing.categories.filter(c=>c.book!=='p' || c.kind!=='out')
  assert.equal(L.validate(missing),false)
  const reversed=demo()
  reversed.categories.reverse()
  assert.ok(L.validate(reversed))
  assert.equal(L.validate({...reversed,categoryVersion:4}),false)
})

test('个人一级按收支建议名称，跳过已占用的序号', () => {
  const db=L.initial()
  const add=(kind,name)=>db.categories.push({...db.categories[0],id:'suggestion'+db.categories.length,kind,name,hidden:false})
  for (const name of ['宠物','美容','养车']) {
    assert.equal(L.suggestName(db,'p','out'),name)
    add('out',name)
  }
  assert.equal(L.suggestName(db,'p','out'),'新分类1')
  add('out','新分类1')
  add('out','新分类3')
  assert.equal(L.suggestName(db,'p','out'),'新分类2')
  for (const name of ['租金','稿费']) {
    assert.equal(L.suggestName(db,'p','in'),name)
    add('in',name)
  }
  assert.equal(L.suggestName(db,'p','in'),'新分类1')
  assert.equal(L.suggestName(db,'c','out'),'新分类1')
  assert.ok(L.validate(db))
})

test('个人全部一级有二级建议，只检查同一父类下的名称', () => {
  const db=L.initial()
  const parents=db.categories.filter(c=>!c.parent && c.book==='p')
  const labelFor=parent=>L.suggestName(db,parent.book,parent.kind,parent.id)
  db.categories.push({...db.categories[0],id:'custom',name:'早餐'})
  for (const parent of parents) {
    const names=[]
    for(let i=0;i<2;i++) {
      const name=labelFor(parent)
      assert.ok(name && !name.startsWith('新分类'))
      assert.ok(!db.categories.some(c=>c.parent===parent.id && c.name===name))
      names.push(name)
      db.categories.push({...parent,id:'child'+db.categories.length,parent:parent.id,name})
    }
    if (parent.id===food) assert.deepEqual(names,['配送费','餐位费'])
    if (parent.id==='p-out-car') assert.deepEqual(names,['汽车维保','洗车'])
    assert.equal(labelFor(parent),'新分类1')
  }
  assert.equal(L.suggestName(db,'p','out','custom'),'新分类1')
  assert.ok(L.validate(db))
})

test('一级按名称使用已有图标与配色，二级直接继承父类', () => {
  const db=L.initial()
  for (const c of db.categories.filter(c=>!c.parent && c.book==='p')) {
    assert.deepEqual(L.appearance(c.name,c.kind),{icon:c.icon,color:c.color})
  }
  for (const [name,kind,icon] of [
    ['宠物','out','paw'], ['美容','out','sparkles'], ['通讯','out','device-mobile'],
    [' 租金 ','in','home'], ['稿费','in','book'], ['市区停车费','out','car']
  ]) {
    const look=L.appearance(name,kind)
    assert.equal(look.icon,icon)
    assert.ok(L.icons.includes(look.icon) && L.colors.includes(look.color))
  }
  const parent={icon:'coin',color:'purple'}
  assert.deepEqual(L.appearance('咖啡','out',parent),parent)
  assert.deepEqual(L.appearance('不常见的支出','out'),{icon:'tag',color:'teal'})
  assert.deepEqual(L.appearance('','in'),{icon:'wallet',color:'teal'})
})
test('加减在分上进行，拒绝不完整、超过上限和非正金额', () => {
  for(const [value,result] of [['12.34',1234],['0.1+0.2',30],['10+2.5-1',1150],['4-5+2',100],['5-0',500]]) {
    assert.equal(L.calculate(value),result)
  }
  for(const value of ['0','-0.01','2-2','2-3','2+','12++3','2e8','2*2','3.009','99999999999.99+0.01',null]) {
    assert.equal(L.calculate(value),null)
  }
})

test('所有个人和公司分类均可直接选择，个人 11 支出、2 收入、51 个二级', () => {
  const db=L.initial()
  assert.ok(db.categories.every(c=>c.hidden===false))
  assert.equal(db.categories.filter(c=>c.book==='p' && c.kind==='out' && !c.parent).length,11)
  assert.equal(db.categories.filter(c=>c.book==='p' && c.kind==='in' && !c.parent).length,2)
  assert.equal(db.categories.filter(c=>c.book==='p' && c.parent).length,51)
  assert.equal(db.categories.filter(c=>c.book==='c').length,6)
  for (const c of db.categories) {
    const e={id:'select',book:c.book,kind:c.kind,category:c.parent||c.id,subcategory:c.parent?c.id:'',
      date:'2026-12-01',cents:100,note:'',created:1,updated:1}
    assert.ok(L.validate({...db,entries:[e]}),c.name)
  }
})

test('1.1、1.2 升级时保留置顶、自定义、改名和所有流水，不重建删除项', () => {
  for (const categoryVersion of [2,3]) {
    const db=demo()
    delete db.catalogRevision
    db.categoryVersion=categoryVersion
    const cat=id=>db.categories.find(c=>c.id===id)
    addLegacyReimbursement(db)
    cat('p-in-receipt-refund-medical').name='个人医保'
    const coffee=food+'-coffee'
    db.categories.push({...cat('p-out-first-aid-kit'),id:'p-out-first-aid-kit-care',
      parent:'p-out-first-aid-kit',name:'护理',icon:'heart-handshake',pinned:true})
    db.categories.push({...cat(food),id:coffee,parent:food,name:'咖啡',icon:'coffee',color:'gold'})
    db.entries.find(e=>e.note==='咖啡').subcategory=coffee
    db.categories.push({...cat('p-in-chart-line-interest'),id:'custom-interest',name:'债券利息'})
    db.categories.push({...cat('p-out-gift'),id:'custom-root',name:'社团'})
    db.categories=db.categories.filter(c=>c.id!=='p-out-car-taxi' && c.id!=='p-out-home' && c.parent!=='p-out-home')
    for(const c of db.categories) c.hidden=c.id!=='p-out-dots' && c.id!=='p-in-dots' && c.id!=='c-out-dots' && c.id!=='c-in-dots'
    const before=JSON.stringify(db)
    assert.ok(L.validate(db))
    const migrated=L.upgrade(db)
    assert.ok(L.validate(migrated))
    assert.equal(JSON.stringify(db),before)
    assert.equal(migrated.categoryVersion,3)
    assert.equal(migrated.catalogRevision,4)
    assert.deepEqual(migrated.entries,db.entries)
    assert.ok(migrated.categories.every(c=>!c.hidden && c.id!=='p-out-car-taxi' &&
      c.id!=='p-out-home' && c.parent!=='p-out-home'))
    for (const id of ['p-out-first-aid-kit-care','p-in-receipt-refund-medical','custom-interest','custom-root',coffee])
      assert.deepEqual(migrated.categories.find(c=>c.id===id),{...cat(id),hidden:false})
    assert.deepEqual(L.upgrade(JSON.parse(JSON.stringify(migrated))),migrated)
    assert.ok(L.deletionPlan(db,food).targets.some(c=>c.id==='p-out-gift'))
    assert.ok(L.deletionPlan(db,coffee).targets.some(c=>c.id===drink))
    const next=L.removeCategory(db,coffee,drink)
    assert.ok(next.categories.every(c=>!c.hidden && c.id!==coffee))
    assert.equal(next.entries.find(e=>e.note==='咖啡').subcategory,drink)
    assert.deepEqual(L.upgrade(next),next)
  }
})

test('即使旧账所有分类都标为隐藏也能恢复，缺少收支一级或损坏标记依然拒绝', () => {
  for (const version of [undefined,1,2,3]) {
    const db=version===undefined || version===1 ? legacy() : demo()
    db.categoryVersion=version
    for(const c of db.categories) c.hidden=true
    assert.ok(L.validate(db))
    const migrated=L.upgrade(db)
    assert.ok(L.validate(migrated))
    assert.ok(migrated.categories.every(c=>c.hidden===false))
    assert.equal(migrated.categories.filter(c=>c.parent).length,51)
    db.categories[0].hidden='true'
    assert.equal(L.validate(db),false)
  }
})

test('删除一级连同全部二级，未细分和跨月记录只转移一次，保留 ID、日期、金额、时间和备注', () => {
  const db=demo(), other='p-out-car'
  db.entries.push({...db.entries[0],id:'unassigned',date:'2025-01-18',subcategory:''})
  db.entries.push({...db.entries[0],id:'business',book:'c',category:'c-out-shopping-cart',subcategory:''})
  const before=JSON.stringify(db)
  const plan=L.deletionPlan(db,food)
  assert.equal(plan.blocked,'')
  assert.equal(plan.count,4)
  assert.deepEqual(plan.ids,[food,...db.categories.filter(c=>c.parent===food).map(c=>c.id)])
  assert.equal(plan.ids.length,5)
  assert.deepEqual(plan.targets,db.categories.filter(c=>c.book==='p' && c.kind==='out' &&
    !c.parent && c.id!==food))
  for (const bad of [undefined,'',null,food,drink,'missing','c-out-shopping-cart','p-in-moneybag','p-out-car-taxi'])
    assert.throws(()=>L.removeCategory(db,food,bad),Error)
  const next=L.removeCategory(db,food,other)
  assert.ok(L.validate(next))
  assert.equal(JSON.stringify(db),before)
  assert.deepEqual(next.categories,db.categories.filter(c=>c.id!==food && c.parent!==food))
  assert.deepEqual(next.entries,db.entries.map(e=>e.category===food ? {...e,category:other,subcategory:''} : e))
  assert.deepEqual(L.sum(next.entries),L.sum(db.entries))
  assert.deepEqual(L.upgrade(JSON.parse(JSON.stringify(next))),next)
  assert.ok(!L.deletionPlan(next,other).targets.some(c=>c.id===food))
})

test('二级只转同父下的其他二级或显式未细分，最后一个二级可删除', () => {
  const db=demo(), target=food+'-meal'
  const before=JSON.stringify(db)
  const plan=L.deletionPlan(db,drink)
  assert.deepEqual(plan.ids,[drink])
  assert.equal(plan.count,1)
  assert.deepEqual(plan.targets,db.categories.filter(c=>c.parent===food && c.id!==drink))
  for (const bad of [undefined,drink,null,food,'p-out-car-parking','p-in-moneybag-base'])
    assert.throws(()=>L.removeCategory(db,drink,bad),Error)
  for (const subcategory of [target,'']) {
    const next=L.removeCategory(db,drink,subcategory)
    assert.ok(L.validate(next))
    assert.deepEqual(next.entries,db.entries.map(e=>e.subcategory===drink ? {...e,subcategory} : e))
    assert.ok(!L.upgrade(next).categories.some(c=>c.id===drink))
  }
  assert.equal(JSON.stringify(db),before)
  let only=db
  for (const c of plan.targets) only=L.removeCategory(only,c.id,'')
  assert.deepEqual(L.deletionPlan(only,drink).targets,[])
  assert.ok(L.validate(L.removeCategory(only,drink,'')))
})

test('禁止删最后一级，允许删无关联的分类，旧分类升级后不复活', () => {
  const db=demo()
  let only=db
  for (const c of L.deletionPlan(db,food).targets) only=L.removeCategory(only,c.id,food)
  assert.match(L.deletionPlan(only,food).blocked,/保留/)
  assert.throws(()=>L.removeCategory(only,food,'p-out-car'),/保留/)
  assert.equal(L.deletionPlan(db,'p-out-car').blocked,'')
  const next=L.removeCategory(db,'p-out-car',food)
  assert.equal(next.entries.filter(e=>e.category===food).length,5)
  const fewer=L.removeCategory(next,'p-out-home')
  const cleaned=L.removeCategory(fewer,'p-in-dots-gifts')
  assert.deepEqual(cleaned.entries,next.entries)
  const saved=L.upgrade(JSON.parse(JSON.stringify(cleaned)))
  assert.ok(saved.categories.every(c=>c.id!=='p-out-home' && c.parent!=='p-out-home' && c.id!=='p-in-dots-gifts'))
  assert.ok(L.deletionPlan(saved,'missing').blocked)
  assert.throws(()=>L.removeCategory(saved,'missing'))
  assert.throws(()=>L.removeCategory({...saved,entries:null},food))
  const legacyRemoved=L.removeCategory(legacy(),'p-out-car',food)
  assert.ok(L.validate(legacyRemoved))
  assert.ok(!L.upgrade(legacyRemoved).categories.some(c=>c.id==='p-out-car' || c.parent==='p-out-car'))
})

test('1.12 的原厂充电组转入交通，已有流水、定制子项或没有目标时保留原组', () => {
  const car='p-out-car', bolt='p-out-bolt'
  function old() {
    const db=L.initial()
    delete db.catalogRevision
    const charge=db.categories.find(c=>c.id===bolt)
    delete charge.parent
    db.categories.push({...charge,id:bolt+'-public',parent:bolt,name:'公共充电',icon:'charging-pile'})
    return db
  }
  const revised=L.upgrade(old())
  assert.equal(revised.categories.find(c=>c.id===bolt).parent,car)
  assert.ok(!revised.categories.some(c=>c.parent===bolt))
  for(const alter of [
    db=>db.entries.push({...demo().entries[0],category:bolt,subcategory:''}),
    db=>db.entries.push({...demo().entries[0],category:bolt,subcategory:bolt+'-public'}),
    db=>db.categories.at(-1).pinned=true,
    db=>db.categories.push({...db.categories.at(-1),id:'custom',name:'专用充电'}),
    db=>db.categories.push({...db.categories.at(-1),id:'custom',parent:car,name:'充电'}),
    db=>db.categories=db.categories.filter(c=>c.id!==car && c.parent!==car)
  ]) {
    const db=old()
    alter(db)
    const next=L.upgrade(db)
    assert.ok(L.validate(db) && L.validate(next))
    const group=c=>c.id===bolt || c.parent===bolt
    assert.deepEqual(next.categories.filter(group).sort(byID),db.categories.filter(group).sort(byID))
    assert.deepEqual(next.entries,db.entries)
    assert.deepEqual(L.upgrade(next),next)
  }
  function byID(a,b) {return a.id.localeCompare(b.id)}
})

test('预设更新只做一次，保留同名自建、手动精简的餐饮和部分退款后的旧支出', () => {
  const db=demo()
  delete db.catalogRevision
  const catalog=c=>db.categories.find(x=>x.id===c)
  const toll='p-out-car-toll'
  db.categories=db.categories.filter(c=>c.id!==toll)
  db.categories.push({...catalog('p-out-car-parking'),id:'custom',name:'高速通行'})
  db.categories.push({...catalog(food),id:food+'-delivery',parent:food,icon:'moped',name:'外卖'})
  db.categories.push({...catalog(food),id:food+'-gathering',parent:food,icon:'users-group',name:'聚餐'})
  const e={...db.entries[0],subcategory:food+'-delivery'}
  db.entries[0]={...e,refunds:[refund('partial',100)]}
  const frozen=JSON.stringify(db)
  const next=L.upgrade(db)
  assert.equal(JSON.stringify(db),frozen)
  assert.ok(L.validate(next))
  assert.deepEqual(next.entries,[{...e,cents:e.cents-100},...db.entries.slice(1)])
  assert.deepEqual(next.categories.filter(c=>c.parent===food).map(c=>c.name),['正餐','饮品','零食','食材','外卖'])
  assert.deepEqual(next.categories.filter(c=>c.name==='高速通行').map(c=>c.id),['custom'])
  const deleted=L.removeCategory(next,'custom')
  assert.ok(!L.upgrade(JSON.parse(JSON.stringify(deleted))).categories.some(c=>c.name==='高速通行'))
})

test('按用途搜索分类，改名后不再套用旧别名，流水搜索不扩大范围', () => {
  const db=demo()
  for(const [q,expected] of [['咖啡','饮品'],['奶茶','饮品'],['薯片','零食'],['水果','食材'],
    ['硬盘','数码装备'],['话费','手机费'],['视频会员','影音会员'],['充电费','充电']]) {
    assert.deepEqual(db.categories.filter(c=>L.matchesPicker(c,q)).map(c=>c.name),[expected])
  }
  assert.deepEqual(L.list(db,'p','2026-12',{query:'奶茶'}),[])
  const snack=db.categories.find(c=>c.id===drink)
  snack.name='甜食'
  assert.equal(L.matchesPicker(snack,'咖啡'),false)
  assert.equal(L.matchesPicker(snack,'甜食'),true)
})

test('旧版混合二级分类只迁移有明确用途的流水，无法判断的保留一级，实际支出不变', () => {
  for(const revision of [undefined,1,2,3]) {
    const db=demo()
    db.catalogRevision=revision
    const old=[
      [food,'dessert','零食饮料'],[food,'groceries','食品购物'],
      ['p-out-gift','gifts','送礼请客'],['p-out-ticket','travel','旅行']
    ].map(([parent,key,name])=>({...db.categories.find(c=>c.id===parent),
      id:parent+'-'+key,name,parent,...(revision>=2?{historical:true}:{})}))
    db.categories.push(...old)
    const cases=[
      [0,'星巴克',food,drink],[0,'果茶',food,drink],[0,'奶茶',food,drink],
      [0,'雪王',food,drink],[0,'咖啡',food,drink],[0,'下午茶',food,''],
      [1,'山姆 牛奶、面包','p-out-dots','p-out-dots-mixed'],[1,'山姆',food,''],
      [1,'山姆 牛奶',food,''],[1,'超市 牛奶和面包',food,''],
      [2,'朋友','p-out-gift',''],[3,'IHG','p-out-travel','p-out-home-lodging'],
      [3,'酒店','p-out-travel','p-out-home-lodging'],[3,'出行','p-out-travel','']
    ]
    db.entries=cases.map(([index,note],i)=>({...db.entries[0],id:'row'+i,note,
      category:old[index].parent,subcategory:old[index].id}))
    db.entries[0]=L.applyRefund(db.entries[0],50)
    const original=JSON.stringify(db)
    assert.ok(L.validate(db))
    const next=L.upgrade(db)
    assert.ok(L.validate(next))
    assert.equal(JSON.stringify(db),original)
    assert.equal(next.catalogRevision,4)
    assert.ok(next.categories.every(c=>!('historical' in c) && !old.some(x=>x.id===c.id)))
    assert.deepEqual(next.entries,cases.map(([, ,category,subcategory],i)=>({...db.entries[i],category,subcategory})))
    for(const period of ['2026-12','2026'])
      assert.deepEqual(L.sum(L.list(next,'p',period)),L.sum(L.list(db,'p',period)))
    assert.equal(L.upgrade(next),next)
  }
})

test('清除旧标记不误删当前分类或同名自建分类，不恢复用户删掉的目标分类', () => {
  const db=demo()
  db.catalogRevision=2
  const original=db.categories.find(c=>c.id===drink)
  const custom={...original,id:'custom',name:'零食饮料',historical:false}
  const marked={...original,id:'retired',name:'零食饮料',historical:true}
  db.categories.push(custom,marked)
  db.categories.find(c=>c.id===food+'-meal').historical=true
  db.categories=db.categories.filter(c=>c.id!==drink)
  db.entries[2].subcategory=marked.id
  db.entries[5].subcategory=custom.id
  const next=L.upgrade(db)
  assert.ok(L.validate(next))
  assert.ok(!next.categories.some(c=>c.id===drink || c.id===marked.id || 'historical' in c))
  assert.ok(next.categories.some(c=>c.id===custom.id))
  assert.deepEqual(next.entries[2],{...db.entries[2],subcategory:''})
  assert.deepEqual(next.entries[5],db.entries[5])
  assert.equal(L.upgrade(next),next)
})

test('分类用途独立于商家，已有同名分类不重复添加，不恢复已删除的父级', () => {
  const db=L.initial()
  db.catalogRevision=1
  const custom=db.categories.find(c=>c.id===drink)
  custom.id='my-drinks'
  custom.pinned=true
  db.categories=db.categories.filter(c=>c.id!==food+'-meal' && c.id!=='p-out-ticket' && c.parent!=='p-out-ticket')
  const next=L.upgrade(db)
  assert.ok(L.validate(next))
  assert.deepEqual(next.categories.filter(c=>c.name==='饮品'),[custom])
  assert.ok(!next.categories.some(c=>c.id===food+'-meal'||c.id==='p-out-ticket'||c.parent==='p-out-ticket'))
  for(const q of ['山姆','超市','外卖']) assert.equal(next.categories.some(c=>L.matchesPicker(c,q)),false)
  for(const marker of [0,NaN,'2',null]) assert.equal(L.validate({...db,catalogRevision:marker}),false)
  assert.equal(L.validate({...db,categories:db.categories.map(c=>c.id===food?{...c,historical:true}:c)}),false)
})

const trip='p-out-travel', hotel='p-out-home-lodging', sights='p-out-ticket-sights'
function beforeTravel(categories) {
  return categories.filter(c=>c.id!==trip && (c.parent!==trip || [hotel,sights].includes(c.id)))
    .map(c=>[hotel,sights].includes(c.id) ? {...c,parent:c.id===hotel?'p-out-home':'p-out-ticket'} : c)
}

test('1.17 升级时住宿和景点跟随旅行，跨年退款冲减原年，日常餐费、长途交通和房租不变', () => {
  const db=L.initial()
  db.catalogRevision=3
  db.categories=beforeTravel(db.categories)
  db.categories.find(c=>c.id===hotel).pinned=true
  db.entries=[hotel,sights,'p-out-home-rent','p-out-car-intercity',food+'-meal'].map((id,i)=>({
    ...demo().entries[0],id:'trip'+i,category:db.categories.find(c=>c.id===id).parent,subcategory:id,
    date:i===1?'2026-01-01':'2026-12-31',note:'旅途',cents:1000*(i+1)
  }))
  const hotelEntry=db.entries[0]
  db.entries[0]={...hotelEntry,refunds:[refund('after',250,'2027-01-01')]}
  const raw=JSON.stringify(db)
  assert.ok(L.validateLegacy(db))
  const next=L.upgrade(db)
  assert.ok(L.validate(next))
  assert.equal(JSON.stringify(db),raw)
  assert.equal(L.upgrade(next),next)
  assert.deepEqual(next.categories.filter(c=>c.parent===trip).map(c=>c.name),
    ['酒店民宿','交通','餐饮','景点门票','购物','跟团游'])
  assert.equal(next.categories.find(c=>c.id===hotel).pinned,true)
  assert.deepEqual(next.entries,[{...hotelEntry,category:trip,cents:750},{...db.entries[1],category:trip},...db.entries.slice(2)])
  const travelRows=period=>L.list(next,'p',period,{category:trip})
  assert.deepEqual(L.ranking(travelRows('2026'),'out',true),[[sights,2000],[hotel,750]])
  assert.deepEqual(L.ranking(travelRows('2026'),'out'),[[trip,2750]])
  assert.equal(L.sum(travelRows('2026-12')).expense,750)
  assert.equal(travelRows('2027').length,0)
  assert.deepEqual(L.sum(next.entries),{income:0,expense:14750,balance:-14750})
  assert.deepEqual(L.list(next,'p','2026',{query:'旅游'}),travelRows('2026'))
  assert.deepEqual(next.categories.filter(c=>L.matchesPicker(c,'旅行餐饮')).map(c=>c.parent),[trip])
})

test('旅行沿用自建一级和同名餐饮，保留改名和删除结果，不根据备注改分类', () => {
  const db=L.initial()
  db.catalogRevision=3
  db.categories=beforeTravel(db.categories).filter(c=>c.id!==sights)
  const custom={...db.categories[0],id:'holiday',name:'旅游'}
  const meals={...custom,id:'holiday-food',parent:custom.id,name:'餐饮'}
  db.categories.push(custom,meals)
  db.categories.find(c=>c.id===hotel).name='长租公寓'
  db.entries=[{...demo().entries[0],category:'p-out-home',subcategory:hotel,note:'酒店'}]
  const next=L.upgrade(db)
  assert.ok(L.validate(next))
  assert.deepEqual(next.categories.filter(L.isTravelRoot),[custom])
  assert.deepEqual(next.categories.filter(c=>c.parent===custom.id && c.name==='餐饮'),[meals])
  assert.ok(!next.categories.some(c=>c.id===sights))
  assert.deepEqual(next.entries,db.entries)
  assert.equal(L.upgrade(next),next)
})

test('旧手机恢复时先返回服务器原始父级，首次加载才迁移，已删除的旅行不会在换机时重建', () => {
  const response=restoreFixture(), personal=response.books[0]
  personal.categories=beforeTravel(personal.categories)
  Object.assign(personal.entries[0],{category:'p-out-home',subcategory:hotel})
  const before=L.restoreDelta(response)
  assert.equal(before.catalogRevision,3)
  assert.equal(before.entries[0].category,'p-out-home')
  const next=L.upgrade(before)
  assert.ok(L.validate(next))
  assert.deepEqual(next.entries[0],{...before.entries[0],category:trip})
  assert.equal(L.upgrade(next),next)
  const removed=L.removeCategory(next,trip,'p-out-dots')
  personal.categories=removed.categories.filter(c=>c.book==='p').map(({book,icon,color,hidden,pinned,...c})=>c)
  personal.entries[0].category='p-out-dots'
  delete personal.entries[0].subcategory
  const restored=L.restoreDelta(response)
  assert.equal(L.upgrade(restored),restored)
  assert.ok(!restored.categories.some(c=>c.id===trip || c.parent===trip))
})
