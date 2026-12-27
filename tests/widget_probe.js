'use strict';

// Included only in the temporary preview APK built by tests/widget_android.py.
// The driver sends real intents. All ledger changes are made via the page's controls.
(() => {
  const page = document.querySelector('#page')
  const sheet = document.querySelector('#sheet')
  const output = document.createElement('p')
  output.style.cssText = 'position:fixed;inset:16px 8px auto;z-index:999;background:white;color:black;font:16px sans-serif;overflow-wrap:anywhere'
  document.body.append(output)
  const drink = 'p-out-bowl-chopsticks-drink'
  let phase = 0, saved

  function check(ok, message) {
    if (!ok) throw new Error(message)
  }
  function tap(action) {
    const button = (sheet.open ? sheet : page).querySelector('[data-act="' + action + '"]')
    check(button && !button.disabled && button.getClientRects().length, '按钮不可用 ' + action)
    button.click()
  }
  function editor(kind, category, amount='0.00', note='') {
    check(!sheet.open && page.matches('.editing') &&
      page.querySelector('h1').textContent.includes('个人账'), '未进入个人记账页')
    check(page.querySelector('.switcher .chosen').dataset.act === 'type:' + kind &&
      page.querySelector('.category-field b').textContent === category, '收支方向或分类不符')
    check(page.querySelector('#amount').textContent === amount && page.querySelector('#note').value === note,
      '金额或备注不符')
  }
  function entries() {
    const raw = Android.load()
    check(window.validateLedger(raw), '本机账本无效')
    return JSON.parse(raw).entries
  }
  function verifyPayments() {
    const rows = entries()
    check(rows.length === 2 && rows.every(e => e.book === 'p'), '额外保存或写入公司账')
    check(rows.some(e => e.kind === 'out' && e.category === 'p-out-car' && e.subcategory === 'p-out-car-taxi' &&
      e.cents === 1680 && e.note === '草稿测试'), '支出保存错误')
    check(rows.some(e => e.kind === 'in' && e.category === 'p-in-moneybag' && e.subcategory === 'p-in-moneybag-base' &&
      e.cents === 3700 && e.note === ''), '收入保存错误')
  }
  function verifyPhase() {
    switch (phase) {
      case 1: {
        editor('out', '交通 · 打车')
        for (const key of '16.80') tap('key:' + key)
        const note = page.querySelector('#note')
        note.value = '草稿测试'
        note.dispatchEvent(new Event('input', {bubbles:true}))
        check(Android.load() === '', '草稿被自动保存')
        break
      }
      case 2:
        check(sheet.open && sheet.querySelector('[data-act="replaceDraft:p-in-moneybag-base"]'),
          '有草稿时未要求确认')
        sheet.querySelector('.confirm [data-act="close"]').click()
        editor('out', '交通 · 打车', '16.80', '草稿测试')
        check(Android.load() === '', '继续编辑时发生保存')
        tap('save')
        check(entries().length === 1 && entries()[0].cents === 1680, '支出未写入 SQLite')
        tap('books')
        tap('book:c')
        check(!sheet.open && page.querySelector('h1').textContent === '公司账', '未直接切换公司账')
        break
      case 3:
        editor('in', '职业收入 · 工资')
        check(entries().length === 1, '快捷入口自动记账')
        tap('key:3')
        tap('key:7')
        tap('save')
        verifyPayments()
        saved = Android.load()
        break
      case 4:
        editor('out', '餐饮 · 正餐')
        tap('key:9')
        check(Android.load() === saved, '通用入口改动了账本')
        break
      case 5:
        check(sheet.open, '替换草稿前未确认')
        tap('replaceDraft:p-out-shopping-cart')
        editor('out', '日用穿戴')
        tap('back')
        check(Android.load() === saved, '放弃草稿时发生写入')
        tap('settings')
        tap('manage')
        tap('children:p-out-bowl-chopsticks')
        tap('deleteCat:' + drink)
        tap('confirmDeleteCat')
        tap('close')
        tap('close')
        saved = Android.load()
        check(!JSON.parse(saved).categories.some(c => c.id === drink), '未删除测试分类')
        break
      case 6:
        check(sheet.open && sheet.dataset.modal === 'picker' &&
          !sheet.querySelector('[data-act="child:' + drink + '"]'), '旧入口未要求重新选择有效分类')
        tap('close')
        tap('back')
        check(Android.load() === saved, '旧入口修改了账本')
        break
      case 7:
        check(Android.load() === saved, '公司分类入口修改了账本')
        // Both the ignored intent and a later normal launch should stay on the home page.
        // fall through
      case 12:
        check(!sheet.open && page.matches('.home') && page.querySelector('h1').textContent === '个人账',
          '错误打开记账页或跳到公司账')
        verifyPayments()
        break
      case 8: case 9: case 10: case 11:
        editor('out', ['餐饮 · 正餐', '交通 · 停车', '娱乐', '交通 · 充电'][phase - 8])
        check(Android.load() === saved, '打开固定分类时发生保存')
        break
      default: throw new Error('重复响应快捷入口')
    }
  }
  function fail(error) {
    if (sheet.open) sheet.close()
    output.textContent = 'LedgerWidget:FAIL ' + error.message
  }
  function verify() {
    if (output.textContent.includes('FAIL')) return
    verifyPhase()
    if (!output.textContent.includes('FAIL')) output.textContent = 'LedgerWidget:PASS' + phase
  }
  window.addEventListener('error', fail)
  window.addEventListener('load', () => {
    try {
      check(!JSON.parse(Android.syncStatus()).paired, '预览包已有配对')
      phase = Android.load() === '' ? 1 : 12
      // The app already handled the initial intent. Observe subsequent native callbacks
      // only after their original handler has consumed the one-shot shortcut.
      const handle = window.onWidgetEntry
      window.onWidgetEntry = () => {
        try {
          const result = handle()
          phase++
          verify()
          return result
        } catch (error) { fail(error) }
      }
      verify()
    } catch (error) { fail(error) }
  }, {once:true})
})()
