'use strict'

// Run node --test android/test/widget.test.js. Android Studio's layoutlib provides
// the executable Android org.json implementation. No emulator or network needed.
const {test, before, after} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {existsSync, mkdtempSync, rmSync} = require('node:fs')
const {homedir, tmpdir} = require('node:os')
const {join, delimiter} = require('node:path')
const Ledger = require('../../web/ledger.js')

const studio = '/Applications/Android Studio.app/Contents'
const jdk = join(process.env.JAVA_HOME || join(studio, 'jbr/Contents/Home'), 'bin')
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk')
const api = join(sdk, 'platforms', process.env.ANDROID_PLATFORM || 'android-37.0', 'android.jar')
const json = process.env.LAYOUTLIB_JAR || join(studio, 'plugins/design-tools/lib/layoutlib.jar')
const build = mkdtempSync(join(tmpdir(), 'ledger-widget-'))
after(() => rmSync(build, {recursive:true, force:true}))
before(() => execFileSync(join(jdk, 'javac'), ['--release','8','-Xlint:-options','-encoding','UTF-8',
  '-classpath', api, '-d', build, join(__dirname, '../src/com/dsdoctor/ledger/WidgetCategories.java'),
  join(__dirname, 'WidgetCategoriesProbe.java')]))

function run(...snapshots) {
  return JSON.parse(execFileSync(join(jdk, 'java'), ['-Dfile.encoding=UTF-8', '-cp',
    build + delimiter + json, 'com.dsdoctor.ledger.WidgetCategoriesProbe'],
  {input: JSON.stringify(snapshots), encoding:'utf8'}))
}
function top(db) {
  assert.ok(Ledger.validate(db))
  return run(JSON.stringify(db))[0]
}
const meal = 'p-out-bowl-chopsticks-meal', taxi = 'p-out-car-taxi', car = 'p-out-car'
const parking = 'p-out-car-parking', ticket = 'p-out-ticket', bolt = 'p-out-bolt'
const daily = 'p-out-shopping-cart-daily', drink = 'p-out-bowl-chopsticks-drink'
const transit = 'p-out-car-transit', snack = 'p-out-bowl-chopsticks-snack'
const fixed = [meal,parking,ticket,bolt]
const find = (db,id) => db.categories.find(c=>c.id===id)
const ids = buttons => buttons.map(c=>c.id)
function add(db,id,created) {
  const c = find(db,id)
  db.entries.push({id:'test'+db.entries.length, book:c.book, kind:c.kind, category:c.parent||id,
    subcategory:c.parent ? id : '', created, updated:created, note:'', date:'2026-12-19', cents:1})
}

test('新账固定正餐、停车、娱乐和充电，默认补打车和日用品，图标与应用一致', () => {
  const db = Ledger.initial()
  const buttons = top(db)
  assert.deepEqual(run('')[0], buttons)
  assert.deepEqual(ids(buttons), [...fixed,taxi,daily])
  assert.deepEqual(buttons.map(c=>c.name), ['正餐','停车','娱乐','充电','打车','日用品'])
  assert.deepEqual(buttons.map(c=>c.parent), ['餐饮','交通','','交通','交通','日用穿戴'])
  assert.deepEqual(buttons.map(c=>c.icon), ['bowl-chopsticks','parking','ticket','bolt','car','spray'])
  for (const item of buttons) {
    const c = find(db,item.id)
    assert.equal(c.kind,'out')
    assert.equal(item.parent,c.parent ? find(db,c.parent).name : '')
    assert.equal(item.name,c.name)
    assert.equal(item.icon,c.icon)
    assert.ok(existsSync(join(__dirname,'../../web/assets/icons',item.icon+'.svg')))
  }
})

test('首次启动前，旧版餐饮流水仍校验父子关系，待清理分类不参与常用排序或固定入口', () => {
  const db = {...Ledger.initial(),catalogRevision:2}
  for (const [id,name] of [['p-out-bowl-chopsticks-dessert','零食饮料'],['p-out-bowl-chopsticks-groceries','食品购物']]) {
    db.categories.push({...find(db,drink),id,name,historical:true})
    add(db,id,2)
    add(db,id,3)
  }
  add(db,snack,1)
  assert.deepEqual(ids(top(db)),[...fixed,snack,taxi])
  const legacy={...db,catalogRevision:1,categories:db.categories.map(({historical,...c})=>c)}
  assert.deepEqual(ids(top(legacy)),[...fixed,snack,taxi])
  find(db,meal).historical = true
  add(db,meal,4)
  assert.deepEqual(ids(run(JSON.stringify(db))[0]),[snack,parking,ticket,bolt,taxi,daily])
  db.entries[0].category = car
  assert.deepEqual(run(JSON.stringify(db))[0],[])
})

test('旧账充电已用或改名时，升级前后均保留第四项一级入口', () => {
  const db = Ledger.initial()
  delete db.catalogRevision
  const charge = find(db,bolt)
  delete charge.parent
  charge.name = '爱车充电'
  db.categories.push({...charge,id:'p-out-bolt-home',parent:bolt,name:'家充',icon:'home-bolt'})
  add(db,bolt,1)
  add(db,'p-out-bolt-home',2)
  for (const ledger of [db,Ledger.upgrade(db)]) {
    const buttons = top(ledger)
    assert.deepEqual(ids(buttons),[...fixed,'p-out-bolt-home',taxi])
    assert.deepEqual(buttons[3],{id:bolt,name:'爱车充电',parent:'',kind:'out',icon:'bolt'})
    assert.equal(buttons[4].parent,'爱车充电')
  }
})

test('前四项不随频次移动，余下两项按总笔数、最近创建时间、分类顺序选个人收支', () => {
  const db = Ledger.initial()
  const pay = 'p-in-moneybag-base', company = 'c-in-briefcase'
  for (let i=0; i<10; i++) add(db,company,i)
  for (const id of [pay, taxi, ...fixed, car, 'p-out-home', 'p-out-book']) add(db,id,1)
  for (let i=0; i<9; i++) add(db,bolt,i)
  add(db,pay,2)
  add(db,pay,3)
  add(db,taxi,1900000000000)
  add(db,car,1800000000000)
  db.entries.at(-1).updated = 2000000000000
  db.entries.reverse()
  const buttons = top(db)
  assert.deepEqual(ids(buttons),[...fixed,pay,taxi])
  assert.equal(buttons[4].kind,'in')
  assert.equal(buttons[4].icon,'moneybag')
  db.entries.find(e=>e.created===1800000000000).created=1900000000000
  assert.deepEqual(ids(top(db)),[...fixed,pay,car])
})

test('超过 2 MiB 的账本也按全部历史笔数排序，不受金额、月份和数组截断影响', () => {
  const db = Ledger.initial()
  for (let i=0; i<6001; i++) {
    add(db,i<3000 ? taxi : drink,1700000000000+i)
    Object.assign(db.entries.at(-1), {note:'合成记录'.repeat(25),
      date:i<3000 ? '2026-12-01' : '2022-05-01', cents:i<3000 ? 8000 : 1})
  }
  assert.ok(Buffer.byteLength(JSON.stringify(db))>2*1024*1024)
  assert.deepEqual(ids(top(db)),[...fixed,drink,taxi])
})

test('自建同名二级按 ID 分开，固定分类改名后沿用新名，保留一级未细分', () => {
  const db = Ledger.initial()
  db.categories.push({...find(db,taxi), id:'custom', name:'午餐', icon:'tag'})
  add(db,'custom',3)
  add(db,meal,2)
  add(db,car,1)
  find(db,car).name = '出行'
  find(db,meal).name = '午餐'
  find(db,ticket).name = '休闲'
  find(db,parking).name = '停放'
  const result = top(db)
  assert.deepEqual(ids(result),[...fixed,'custom',car])
  assert.deepEqual(result.map(c=>c.name),['午餐','停放','休闲','充电','午餐','出行'])
  assert.deepEqual(result.map(c=>c.parent),['餐饮','出行','','出行','出行',''])
  assert.equal(result[4].icon,'tag')
})

test('删除固定项时原位补入高频分类，其余固定项位置不变，补位不重复', () => {
  let db = Ledger.initial()
  add(db,drink,1)
  add(db,parking,2)
  add(db,parking,3)
  db = Ledger.removeCategory(db,parking,transit)
  assert.deepEqual(ids(top(db)),[meal,transit,ticket,bolt,drink,taxi])
  db = Ledger.removeCategory(db,bolt)
  assert.deepEqual(ids(top(db)),[meal,transit,ticket,drink,taxi,daily])
})

test('没有历史时按打车、日用品、饮品、公共交通、零食依次补位', () => {
  let db = Ledger.initial()
  for (const id of fixed) db = Ledger.removeCategory(db,id)
  const buttons = top(db)
  assert.deepEqual(ids(buttons).slice(0,5),[taxi,daily,drink,transit,snack])
  assert.equal(new Set(ids(buttons)).size,6)
  assert.ok(buttons.every(c=>find(db,c.id) && c.kind==='out'))
})

test('整组删除后跟随流水转移，补位不复活删除项，无可补支出时允许少于六项', () => {
  let db = Ledger.initial()
  add(db,taxi,1)
  db = Ledger.removeCategory(db,car,'p-out-home')
  db = Ledger.removeCategory(db,meal)
  const buttons = top(db)
  assert.equal(buttons[0].id,'p-out-home')
  assert.equal(buttons.length,6)
  assert.ok(buttons.every(c=>find(db,c.id) && c.kind==='out'))
  db.categories = db.categories.filter(c=>c.book!=='p' || c.kind==='in' || c.id==='p-out-home')
  assert.deepEqual(ids(top(db)),['p-out-home'])
})

test('兼容未标记版本的单级账、旧收起状态、无 subcategory 的记录', () => {
  const db = Ledger.initial()
  delete db.catalogRevision
  delete find(db,bolt).parent
  db.categories = db.categories.filter(c=>!c.parent)
  delete db.categoryVersion
  find(db,car).hidden = true
  add(db,car,1)
  delete db.entries[0].subcategory
  const buttons = top(db)
  assert.deepEqual(buttons[0],{id:car,name:'交通',parent:'',kind:'out',icon:'car'})
  assert.deepEqual(ids(buttons).slice(2,4),[ticket,bolt])
  assert.ok(buttons.every(c=>!c.parent && find(db,c.id)))
  db.categoryVersion = 1
  assert.deepEqual(top(db),buttons)
})

test('图标为空或不是资源名时用对应收支通用图标', () => {
  const db = Ledger.initial()
  const pay = 'p-in-moneybag-base'
  add(db,pay,1)
  find(db,meal).icon = '../invalid'
  find(db,pay).icon = null
  const result = run(JSON.stringify(db))[0]
  assert.equal(result[0].icon,'tag')
  assert.equal(result[4].icon,'wallet')
})

test('读取失败、结构损坏、跨层或跨账本引用等情况不给出错误快捷入口', () => {
  const invalid = [null,' ','{','[]','{}','['.repeat(16000)]
  for (const edit of [
    db=>db.schema=2, db=>db.categoryVersion=4, db=>db.categories=null,
    db=>{db.catalogRevision=2; find(db,car).historical=true}, db=>{db.catalogRevision=2; find(db,drink).historical='true'},
    db=>db.categories.push(find(db,meal)), db=>find(db,taxi).parent=meal,
    db=>db.entries[0].category='c-out-plane', db=>db.entries[0].subcategory='deleted',
    db=>db.entries[0].subcategory='p-out-car-parking', db=>db.entries[0].created=null
  ]) {
    const db = Ledger.initial()
    add(db,meal,1)
    edit(db)
    invalid.push(JSON.stringify(db))
  }
  assert.ok(run(...invalid).every(buttons=>buttons.length===0))
})
