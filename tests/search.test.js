'use strict'

const {test}=require('node:test')
const assert=require('node:assert/strict')
const L=require('../web/ledger.js')

const trip='p-out-travel', meals=trip+'-meals', daily='p-out-bowl-chopsticks'
function sample() {
  const db=L.initial()
  const make=(id,date,cents,subcategory,extra={})=>({
    id,date,cents,category:trip,subcategory,book:'p',kind:'out',note:'',created:1,updated:1,...extra
  })
  db.entries=[
    make('recent','2026-12-15',3570,meals,{channel:'alipay',note:'当地小馆',
      refunds:[{id:'partial',date:'2027-01-02',created:2,cents:570,channel:'wechat'}]}),
    make('ordinary','2026-12-14',13570,daily+'-meal',{category:daily,note:'35.70'}),
    make('income','2026-12-10',3570,'p-in-moneybag-base',{kind:'in',category:'p-in-moneybag'}),
    make('other','2026-01-08',4500,'',{channel:'alipay'}),
    make('older','2025-11-01',3570,meals,{channel:'wechat',
      refunds:[{id:'full',date:'2025-11-02',created:2,cents:3570}]}),
    make('company','2026-12-15',3570,'',{book:'c',category:'c-out-plane'})
  ]
  assert.ok(L.validate(db))
  return db
}
const ids=rows=>rows.map(e=>e.id)

test('流水搜索支持当前月、全年和全部年份，按账本和收支方向隔离',()=>{
  const db=sample(), before=JSON.stringify(db)
  const lookup=period=>ids(L.list(db,'p',period,{category:trip,kind:'out'}))
  assert.deepEqual(lookup('2026-12'),['recent'])
  assert.deepEqual(lookup('2026'),['recent','other'])
  assert.deepEqual(lookup(''),['recent','other','older'])
  assert.deepEqual(ids(L.list(db,'c','',{query:'35.70'})),['company'])
  assert.deepEqual(ids(L.list(db,'p','',{kind:'in'})),['income'])
  assert.equal(JSON.stringify(db),before)
})

test('纯金额按原交易额精确匹配，不匹配金额片段和同名备注，支出汇总扣除退款',()=>{
  const db=sample()
  for(const query of ['35.7','35.70','￥35.70','¥ 35.70 元']) {
    const rows=L.list(db,'p','',{query})
    assert.deepEqual(ids(rows),['recent','income','older'])
    assert.deepEqual(L.sum(rows),{income:3570,expense:3000,balance:570})
  }
  assert.deepEqual(L.list(db,'p','',{query:'30'}),[])
  assert.deepEqual(ids(L.list(db,'p','',{query:'退款'})),['recent','older'])
  assert.deepEqual(ids(L.list(db,'p','',{query:'微信'})),['recent','older'])
})

test('金额范围支持单边、双边、相等上下限，叠加备注、渠道和二级分类筛选',()=>{
  const db=sample()
  const lookup=(min,max,options)=>ids(L.list(db,'p','',{...options,...L.amountRange(min,max)}))
  assert.deepEqual(lookup('35.70','45',{query:'支付宝'}),['recent','other'])
  assert.deepEqual(lookup('35.70','35.70',{category:trip,subcategory:meals}),['recent','older'])
  assert.deepEqual(lookup('','35.7',{query:'小馆'}),['recent'])
  assert.deepEqual(lookup('35.71',''),['ordinary','other'])
  assert.deepEqual(lookup('','35.69'),[])
  assert.deepEqual(lookup('0','',{kind:'out',category:trip,subcategory:''}),['other'])
  assert.deepEqual(lookup('','',{query:'35.70'}),['recent','income','older'])
  assert.deepEqual(lookup('35.71','',{query:'35.70'}),[])
  assert.throws(()=>L.amountRange('36','35.99'),/最低金额/)
  for(const bad of ['1.001','-10','1e2','错误','100000000000']) {
    assert.throws(()=>L.amountRange(bad,''),/有效金额/)
    assert.throws(()=>L.amountRange('',bad),/有效金额/)
  }
})

test('完整分类路径限定二级，兼容旅行别名和自定义名称',()=>{
  const db=sample()
  const lookup=query=>ids(L.list(db,'p','',{query}))
  assert.deepEqual(lookup('餐饮'),['recent','ordinary','older'])
  for(const q of ['旅行餐饮','旅行 · 餐饮','旅行/餐饮','旅游餐饮'])
    assert.deepEqual(lookup(q),['recent','older'])
  db.categories.find(c=>c.id===meals).name='吃喝'
  assert.deepEqual(lookup('旅行餐饮'),[])
  assert.deepEqual(lookup('旅行 · 吃喝'),['recent','older'])
  assert.deepEqual(lookup('餐饮正餐'),['ordinary'])
})
