'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const L=require('../web/ledger.js')

const trip='p-out-travel', car='p-out-car', food='p-out-bowl-chopsticks'
function fixture() {
  const db=L.initial()
  function entry(id,date,category,subcategory,cents,kind='out',book='p') {
    return {id,date,book,kind,category,subcategory,cents,created:1,updated:1,note:''}
  }
  db.entries=[
    entry('last','2025-12-30',trip,'p-out-home-lodging',65000),
    entry('taxi','2025-12-01',car,car+'-taxi',4000),
    L.addRefund(entry('hotel','2026-01-01',trip,'p-out-home-lodging',21000),
      {id:'refund',date:'2027-01-04',cents:5000,created:2}),
    L.addRefund(entry('tour','2026-01-01',trip,trip+'-tour',9000),
      {id:'full',date:'2026-02-28',cents:9000,created:3}),
    entry('tripmeal','2026-01-02',trip,trip+'-meals',3000),
    entry('other','2026-01-03',trip,'',1500),
    entry('meal','2026-01-03',food,food+'-meal',4200),
    entry('march','2026-03-01',car,car+'-parking',1000),
    entry('income','2026-01-03','p-in-moneybag','p-in-moneybag-base',600000,'in'),
    entry('office','2026-01-03','c-out-plane','',9000,'out','c')
  ]
  assert.ok(L.validate(db))
  return db
}

test('月度跨年对比保留上月独有分类，变化按绝对金额排序，已退金额归原消费月',()=>{
  const db=fixture(), raw=JSON.stringify(db)
  const report=L.comparePeriods(db,'p','2026-01','out')
  assert.equal(report.previous,'2025-12')
  assert.deepEqual(report.rows,[
    {id:trip,current:20500,prior:65000,change:-44500},
    {id:food,current:4200,prior:0,change:4200},
    {id:car,current:0,prior:4000,change:-4000}
  ])
  assert.deepEqual([report.current,report.prior,report.change],[24700,69000,-44300])
  assert.equal(JSON.stringify(db),raw)
})

test('按年和按二级对比保留未细分与仅上年存在的分类，收支、账本隔离',()=>{
  const db=fixture()
  const year=L.comparePeriods(db,'p','2026','out')
  assert.equal(year.previous,'2025')
  assert.equal(year.current,25700)
  assert.equal(year.change,year.rows.reduce((s,r)=>s+r.change,0))
  const byChild=L.comparePeriods(db,'p','2026','out',trip)
  assert.deepEqual(byChild.rows.map(r=>[r.id,r.change]),[['p-out-home-lodging',-49000],[trip+'-meals',3000],['',1500]])
  assert.equal(L.comparePeriods(db,'p','2026','in').current,600000)
  assert.equal(L.comparePeriods(db,'c','2026','out').current,9000)
  assert.equal(L.comparePeriods(db,'p','2026-02','out').prior,24700)
})

test('没有参考记录、全退、可选日期起点都不生成虚假比较',()=>{
  const db=fixture()
  assert.equal(L.comparePeriods(db,'p','1900','out'),null)
  assert.equal(L.comparePeriods(db,'p','1900-01','out'),null)
  assert.equal(L.comparePeriods(db,'p','2026-01','in').hasPrior,false)
  const empty=L.comparePeriods(db,'p','2026-02','out')
  assert.equal(empty.hasCurrent,false)
  assert.equal(empty.hasPrior,true)
  db.entries=db.entries.filter(e=>e.id==='tour')
  const returned=L.comparePeriods(db,'p','2026-01','out')
  assert.equal(returned.hasCurrent,true)
  assert.equal(returned.current,0)
  assert.deepEqual(returned.rows,[])
})
