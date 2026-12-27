'use strict';

// Only included by tests/ui_android.py. All mutations are made through the actual UI.
// The native bridge is read-only from this test, including across process restarts.
(() => {
  let lastAction = '启动', appError = ''
  window.addEventListener('error', e => { appError = e.message || '页面异常' })
  function check(ok, message) {
    if (!ok || appError) throw new Error(lastAction + ' / ' + (appError || message))
  }
  // Hold the actual containers across synchronous renders, ignoring transition copies.
  const page = document.getElementById('page')
  const nav = document.getElementById('nav')
  const dialog = document.getElementById('sheet')
  const find = selector => {
    const scope = dialog.open ? dialog : page
    const el = selector === '#sheet' ? dialog : selector === '#page' ? page : scope.querySelector(selector)
    check(el, '找不到 ' + selector)
    return el
  }
  function tap(action) {
    lastAction = action
    const selector = '[data-act="' + action + '"]'
    const el = dialog.open ? dialog.querySelector(selector) : page.querySelector(selector) || nav.querySelector(selector)
    check(el && !el.disabled && el.getClientRects().length, '按钮不存在或不可用')
    el.click()
    check(true)
  }
  function fill(id, value) {
    lastAction = id
    const field = find('#' + id)
    field.value = value
    field.dispatchEvent(new Event('input', {bubbles:true}))
    check(field.value === value, '输入失败')
  }
  function snapshot() {
    const raw = Android.load()
    check(window.validateLedger(raw), 'SQLite 内容无效')
    const saved = JSON.parse(raw)
    check(!('companyEnabled' in saved), '保存的账本仍包含公司账启用开关')
    return saved
  }
  function count(n) {
    check(page.querySelectorAll('.entry').length === n, '流水条数应为 ' + n)
  }
  function summary(balance, n) {
    check(find('.balance').textContent === balance, '结余不符，预期 ' + balance)
    count(n)
  }
  function digits(text) {
    for (const ch of text) tap('key:' + ch)
  }
  function choose(category, child='') {
    if (category === companyCategory) {
      tap('choose:' + category)
      return
    }
    tap('pickCategory')
    check(find('#sheet').open, '分类选择器未打开')
    check(!dialog.querySelector('.badge, [data-act^="quick:"]') &&
      find('#cat-query').value === '', '选择器重复显示最近分类、图标或上次搜索词')
    tap('choose:' + category)
    tap('child:' + child)
    check(!find('#sheet').open, '二级选择完成后未返回编辑页')
  }
  function add(kind, category, value, note, date, child) {
    tap('add')
    tap('type:' + kind)
    choose(category, child)
    digits(value)
    fill('date', date)
    fill('note', note)
    tap('save')
    check(find('#page').classList.contains('home'), '未返回流水页')
  }
  function book(id) {
    const before = Android.load()
    const tab = page.className
    tap('books')
    const option = find('[data-act="book:' + id + '"]')
    check(option.textContent.trim() === Ledger.books[id] &&
      !(option.getAttribute('aria-label') || '').includes('启用'), '账本切换仍提示启用')
    tap('book:' + id)
    check(!dialog.open && page.className === tab &&
      find('[data-act="books"] h1').textContent === Ledger.books[id], '未在当前页面直接切换账本')
    check(Android.load() === before, '切换账本不应写入 SQLite')
  }
  function checkMenus(bookId) {
    const before = Android.load()
    const showing = name => dialog.open && dialog.dataset.modal === name
    tap('books')
    const actions = [...dialog.querySelectorAll('[data-act]')].map(el => el.dataset.act)
    check(showing('books') && actions.sort().join() === 'book:c,book:p,close', '切换账本混入其他选项')
    tap('close')
    check(!dialog.open, '切换账本未直接关闭')
    tap('settings')
    check(showing('settings') && !dialog.querySelector('[data-act^="book:"]'), '设置中出现账本切换')
    const sections = ['manage','payments','sync']
    const menu = [...dialog.querySelectorAll('.menu-list [data-act]')].map(el => el.dataset.act)
    check(menu.join() === sections.join(), '设置只应包含分类管理、自动记账和家庭同步')
    for (const section of sections) {
      tap(section)
      check(showing(section), '未打开设置子页')
      if (section === 'manage') {
        const roots = [...dialog.querySelectorAll('[data-act^="changeCat:"]')]
        check(roots.length && roots.every(el => el.dataset.act.startsWith('changeCat:' + bookId + '-out-')),
          '设置打开了其他账本的分类')
      }
      if (section === 'payments') {
        tap('paymentRules')
        check(showing('paymentRules') && dialog.textContent.includes('26.80') &&
          dialog.textContent.includes('微信支付') && dialog.textContent.includes('退款到账'), '规则示例缺失')
        tap('back')
        check(showing('payments'), '规则返回失败')
        tap('logs')
        check(showing('logs') && dialog.textContent.includes('暂无相关通知'), '空日志未正常显示')
        window.handleBack()
        check(showing('payments'), '日志返回失败')
      }
      if (section === 'payments') tap('back')
      else window.handleBack()
      check(showing('settings'), '子页返回未回到设置')
    }
    if (bookId === 'c') tap('close')
    else window.handleBack()
    check(!dialog.open && Android.load() === before, '退出设置失败或改动了账本')
  }

  const now = new Date()
  const month = Ledger.day(now).slice(0,7)
  const other = month.slice(0,5) + (month.endsWith('01') ? '02' : '01')
  const date = month + '-01'
  const meal = 'p-out-bowl-chopsticks'
  const drinks = meal + '-drink'
  const housing = 'p-out-home'
  const salary = 'p-in-moneybag'
  const note = '早饭 <em>豆浆</em> & 燕麦'
  const companyCategory = 'c-in-briefcase'
  const shopping = 'p-out-shopping-cart', transport = 'p-out-car'

  // Use the sole 18.70 expense, then undo both refunds before the later scenarios.
  function checkRefunds(original) {
    function open() {
      tap('edit:' + original.id)
      tap('refund')
      check(dialog.open && dialog.dataset.modal === 'refund', '未打开原单退款')
    }
    function verifyRefunds(balance, expense, n) {
      check(!dialog.open && page.matches('.home'), '退款操作未返回流水')
      summary(balance, 1)
      const totals = page.querySelectorAll('.totals .cash')
      check(totals[0].textContent === '¥0.00' && totals[1].textContent === expense,
        '退款未冲减支出或误计为收入')
      const row = snapshot().entries[0]
      check(row.id === original.id && row.cents === original.cents && row.note === original.note &&
        row.date === original.date && (row.refunds || []).length === n, '退款误改原单或记录条数异常')
      return row.refunds
    }
    open()
    fill('refund-day', date)
    fill('refund-value', '2.70')
    tap('saveRefund')
    const [partial] = verifyRefunds('−¥16.00', '¥16.00', 1)
    check(partial.cents === 270 && partial.date === date, '部分退款金额或日期错误')
    open()
    const before = Android.load()
    fill('refund-value', '16.01')
    if (!find('[data-act="saveRefund"]').disabled) tap('saveRefund')
    check(dialog.open && dialog.dataset.modal === 'refund' && Android.load() === before, '超额退款未拦截')
    tap('refundAll')
    check(Number(find('#refund-value').value) === 16, '全退未扣除已退金额')
    tap('saveRefund')
    const full = verifyRefunds('¥0.00', '¥0.00', 2)
    const rest = full.find(r => r.id !== partial.id)
    check(rest && rest.cents === 1600, '全退记录错误')
    tap('stats')
    check(!page.querySelector('.rank') && find('.balance').textContent === '¥0.00',
      '全退后支出排行或结余错误')
    tap('home')
    for (const item of [rest, partial]) {
      open()
      tap('undoRefund:' + item.id)
      tap('confirmUndoRefund')
      if (item === rest) verifyRefunds('−¥16.00', '¥16.00', 1)
      else verifyRefunds('−¥18.70', '¥18.70', 0)
    }
  }

  function quickEntry() {
    const before = Android.load()
    const child = salary + '-performance'
    const day = month + (now.getDate() === 2 ? '-03' : '-02')
    const memo = '临时绩效加减测试'
    const label = () => find('#page [data-act="pickCategory"]').textContent
    const correctCategory = () => !find('#sheet').open && label().includes('职业收入 · 奖金')
    const payments = () => snapshot().entries.filter(e => e.subcategory === child)

    tap('add')
    tap('type:in')
    tap('pickCategory')
    fill('cat-query', '奖金')
    check(!dialog.querySelector('.badge'), '分类搜索结果仍显示彩色图标')
    tap('quick:' + child)
    check(correctCategory(), '按名称快选未带回一级与二级')
    digits('10+2.5-1=')
    check(find('#amount').textContent === '11.50', '多步加减金额错误')
    fill('date', day)
    fill('note', memo)
    tap('again')
    const first = payments()
    check(first.length === 1 && first[0].cents === 1150 && first[0].note === memo,
      '再记一笔未保存第一笔金额和备注')
    check(find('#page').classList.contains('editing') && correctCategory() &&
      find('#date').value === day && find('#note').value === '' && find('#amount').textContent === '0.00',
      '再记一笔未保留日期和分类，或未清空金额和备注')
    digits('0.1+0.2=')
    check(find('#amount').textContent === '0.30', '小数加法错误')
    tap('save')
    const pair = payments()
    check(pair.length === 2 && pair[0].id !== pair[1].id &&
      pair.every(e => e.book === 'p' && e.kind === 'in' && e.date === day && e.category === salary) &&
      pair.some(e => e.id === first[0].id && e.cents === 1150 && e.note === memo) &&
      pair.some(e => e.cents === 30 && e.note === ''), '连续记账覆盖旧流水或丢失收支、分类和日期')
    summary('−¥6.90', 3)

    tap('add')
    tap('type:in')
    check(!find('#sheet').open && find('#page [data-act="quick:' + child + '"]').textContent.includes('奖金'),
      '编辑页缺少最近使用的二级分类')
    tap('quick:' + child)
    check(correctCategory(), '最近分类未正确快选')
    digits('1')
    check(window.handleBack() === true, '未处理快选后的返回')
    tap('discard')
    for (const entry of pair) {
      tap('edit:' + entry.id)
      tap('delete')
      tap('remove')
    }
    summary('−¥18.70', 1)
    check(Android.load() === before, '加减和连续记账测试清理后原始快照不一致')
  }

  // Round-trip two indistinguishable personal expenses through separate months.
  // Their IDs must remain independent even when all user-entered fields match.
  function personalDuplicates() {
    const before = Android.load()
    const category = housing, memo = '水费'
    const charges = () => snapshot().entries.filter(e => e.category === category)
    function monthly(income, expense, balance, n, position, total, ids) {
      summary(balance, n)
      tap('stats')
      const totals = page.querySelectorAll('.totals .cash')
      check(totals[0].textContent === income && totals[1].textContent === expense &&
        find('.balance').textContent === balance, '个人月度收支不符')
      const rank = page.querySelectorAll('.ranking .rank')[position - 1]
      check(rank && rank.dataset.act === 'drill:' + category &&
        rank.querySelector('.cash').textContent === total, '居住排行或汇总金额不符')
      tap('drill:' + category)
      count(ids.length)
      check(find('.result-count').textContent.includes('支出 ' + total), '分类明细总额不符')
      for (const id of ids) {
        const row = find('.entry[data-act="edit:' + id + '"]')
        check(row.querySelector('small').textContent === memo &&
          row.querySelector('.cash').textContent === '−¥24.50', '分类明细串账')
      }
      tap('back')
      tap('home')
    }
    add('out', category, '24.50', memo, date)
    add('out', category, '24.50', memo, date)
    const pair = charges()
    check(pair.length === 2 && pair[0].id !== pair[1].id &&
      pair.every(e => e.book === 'p' && e.kind === 'out' && e.cents === 2450 &&
        e.date === date && e.note === memo), '同日同分类同额同备注的两笔支出未独立保存')
    const [moved, kept] = pair.map(e => e.id)
    monthly('¥100.20', '¥99.80', '¥0.40', 5, 1, '¥49.00', [moved, kept])
    tap('edit:' + moved)
    fill('date', other + '-01')
    tap('save')
    const split = charges()
    check(split.length === 2 && split.some(e => e.id === moved && e.date === other + '-01') &&
      split.some(e => e.id === kept && e.date === date), '改日期时影响了另一笔同额记录')
    monthly('¥100.20', '¥75.30', '¥24.90', 4, 2, '¥24.50', [kept])
    tap('period')
    tap('month:' + other)
    monthly('¥0.00', '¥30.00', '−¥30.00', 2, 1, '¥24.50', [moved])
    tap('edit:' + moved)
    tap('delete')
    tap('remove')
    summary('−¥5.50', 1)
    check(charges().length === 1 && charges()[0].id === kept, '删除跨月记录误删了原月记录')
    tap('period')
    tap('month:' + month)
    tap('edit:' + kept)
    tap('delete')
    tap('remove')
    summary('¥49.40', 3)
    check(Android.load() === before, '清理两笔测试支出后原始快照发生变化')
  }

  function travelStats() {
    const before = Android.load(), trip = 'p-out-travel', meals = trip+'-meals'
    add('out', trip, '300', '住宿', other+'-01', 'p-out-home-lodging')
    add('out', trip, '25', '旅途晚餐', date, meals)
    const [hotel, dinner] = ['住宿','旅途晚餐'].map(note=>snapshot().entries.find(e=>e.note===note))
    tap('add')
    check(find('[data-act="quick:'+meals+'"]').textContent==='旅行 · 餐饮','最近用过的旅行餐饮与日常餐饮混淆')
    tap('pickCategory')
    fill('cat-query','旅游')
    check(dialog.querySelectorAll('.category-results .choice').length===7,'旅游应列出旅行一级和六个二级')
    tap('quick:'+meals)
    check(find('.category-field b').textContent==='旅行 · 餐饮','旅行餐饮选错一级')
    window.handleBack()
    tap('discard')
    tap('search')
    fill('query','旅行餐饮')
    count(1)
    tap('period')
    tap('chooseYear')
    fill('query','旅行')
    count(2)
    tap('amountFilter')
    fill('min-amount','100')
    tap('applyAmounts')
    count(1)
    check(find('.entry').dataset.act==='edit:'+hotel.id,'按年和金额范围查找住宿失败')
    tap('period')
    tap('searchAll')
    tap('amountFilter')
    tap('clearAmounts')
    count(2)
    fill('query','25.00')
    count(1)
    check(find('.entry').dataset.act==='edit:'+dinner.id,'全部时间精确金额查询失败')
    tap('back')
    check(page.matches('.home') && page.querySelector('[data-act="edit:'+dinner.id+'"]') &&
      !page.querySelector('[data-act="edit:'+hotel.id+'"]'),'跨月搜索污染了首页月份')
    tap('stats')
    const amount = () => find('[data-act="drill:'+trip+'"] .cash').textContent
    check(amount()==='¥25.00','旅行月报混入其他月份或日常消费')
    tap('compare')
    tap('compareChild:'+trip)
    check(find('.compare-total .cash').textContent==='25.00' && dialog.textContent.includes('餐饮'),'旅行月度对比错误')
    tap('back')
    check(dialog.dataset.modal==='compare','二级对比未返回一级')
    tap('close')
    tap('range:y')
    check(amount()==='¥325.00','旅行年报跨月合计错误')
    tap('compare')
    tap('compareChild:'+trip)
    check(find('.compare-total .cash').textContent==='325.00' && dialog.textContent.includes('酒店民宿'),'旅行年度对比错误')
    tap('close')
    check(!dialog.open,'关闭二级对比后未回到统计页')
    tap('drill:'+trip)
    count(2)
    check(find('.result-count .cash').textContent==='¥325.00' &&
      find('[data-act="drillChild:'+meals+'"] .cash').textContent==='¥25.00','旅行年度明细金额错误')
    tap('drillChild:'+meals)
    count(1)
    check(find('.entry').dataset.act==='edit:'+dinner.id,'旅行餐饮混入日常餐饮')
    tap('back')
    tap('back')
    tap('range:m')
    tap('home')
    for(const entry of [dinner, hotel]) {
      if(entry===hotel) { tap('period'); tap('month:'+other) }
      tap('edit:'+entry.id)
      tap('delete')
      tap('remove')
    }
    tap('period')
    tap('month:'+month)
    check(Android.load()===before,'清理旅行测试后原有记录发生变化')
  }

  function fullCatalog() {
    const before = Android.load()
    const personal = snapshot().categories.filter(c => c.book === 'p')
    const roots = kind => personal.filter(c => c.kind === kind && !c.parent)
    const children = id => personal.filter(c => c.parent === id)
    check(roots('out').length === 11 && roots('in').length === 2 &&
      personal.filter(c => c.parent).length === 51, '个人预设数量不完整')
    function available(prefix, items) {
      for (const c of items) {
        const button = find('[data-act="' + prefix + ':' + c.id + '"]')
        check(!button.disabled && button.getClientRects().length, c.name + ' 未直接显示')
      }
    }
    tap('add')
    tap('pickCategory')
    const foodOptions = [...dialog.querySelectorAll('[data-act^="child:' + meal + '-"]')]
    check(foodOptions.map(button => button.getAttribute('aria-label').replace(/，已选$/, '')).join() ===
      '正餐,饮品,零食,食材', '餐饮分类名称或顺序不符')
    check(foodOptions[1].textContent.includes('咖啡') && foodOptions[2].textContent.includes('薯片'),
      '餐饮二级分类缺少饮品或零食示例')
    for (const [query, name] of [
      ['外卖'], ['山姆'], ['硬盘','数码装备'], ['酒店','酒店民宿'],
      ['薯片','零食'], ['买菜','食材'], ['奶茶','饮品'], ['咖啡','饮品']
    ]) {
      fill('cat-query', query)
      const results = dialog.querySelectorAll('[data-act^="quick:"]')
      if (!name) {
        check(results.length > 1 && Array.from(results).some(el=>el.textContent.includes('饮品')) &&
          Array.from(results).some(el=>el.textContent.includes('零食')), query + ' 应按不同商品提供多个选项')
        continue
      }
      const target = personal.find(c => c.parent && c.kind === 'out' && c.name === name)
      check(target && results.length === 1 && results[0].dataset.act === 'quick:' + target.id &&
        results[0].textContent.includes(name), '搜索' + query + '应只返回' + name)
    }
    tap('quick:' + drinks)
    check(!dialog.open && find('[data-act="pickCategory"]').textContent.includes('餐饮 · 饮品'),
      '按别名快选没有带回正确分类')
    for (const kind of ['out', 'in']) {
      tap('type:' + kind)
      tap('pickCategory')
      available('choose', roots(kind))
      for (const parent of roots(kind)) {
        tap('choose:' + parent.id)
        available('child', children(parent.id))
        if (parent.id === transport) {
          const [parking, charging] = dialog.querySelectorAll('[data-act^="child:"]')
          check(parking?.dataset.act === 'child:' + transport + '-parking' && charging?.dataset.act === 'child:p-out-bolt',
            '停车和充电应排在交通二级列表最前面')
        }
      }
      const item = kind === 'out' ? 'p-out-gift-present' : 'p-in-dots-gifts'
      const option = personal.find(c => c.id === item)
      check(option?.name === (kind === 'out' ? '实物礼品' : '礼金'), '送出礼品与收到礼金的分类不符')
      tap('choose:' + option.parent)
      tap('child:' + item)
      check(!dialog.open && find('[data-act="pickCategory"]').textContent.includes(option.name),
        '二级分类无法直接选用')
    }
    digits('1')
    window.handleBack()
    tap('discard')

    tap('settings')
    tap('manage')
    for (const kind of ['out', 'in']) {
      tap('catKind:' + kind)
      available('changeCat', roots(kind))
      for (const parent of roots(kind)) {
        tap('children:' + parent.id)
        available('changeCat', children(parent.id))
        tap('close')
      }
    }
    tap('close')
    tap('search')
    for (const [kind, parent] of [['out','p-out-gift'], ['in','p-in-dots']]) {
      tap('kind:' + kind)
      tap('filter')
      available('setFilter', roots(kind))
      tap('setFilter:' + parent)
      tap('subFilter')
      available('setSubFilter', children(parent))
      tap('close')
    }
    tap('back')
    check(Android.load() === before, '查看分类时意外修改了账本')
  }

  function openCategory(category) {
    check(!find('#sheet .group-list').querySelector('.badge'), '分类管理列表仍显示彩色图标')
    tap(category ? 'changeCat:' + category.id : 'changeCat')
    const sheet = find('#sheet')
    const name = find('#sheet #name')
    check(!sheet.querySelector('.colors, .symbols, input[type="color"], [data-act^="color:"], [data-act^="glyph:"]'),
      '分类不应提供图标或颜色选择')
    if (category) {
      check(name.value === category.name && find('#sheet #pinned').checked === category.pinned &&
        sheet.querySelectorAll('input').length === 2, '编辑分类应只提供名称和置顶')
    } else {
      check(name.value.trim() && sheet.querySelectorAll('input, select, textarea').length === 1 &&
        !sheet.querySelector('#pinned'), '新增分类应只预填建议名称')
    }
  }
  function manageChildren(kind, parent) {
    tap('settings')
    tap('manage')
    tap('catKind:' + kind)
    tap('children:' + parent)
  }
  function leaveChildren(parent) {
    tap('close')
    find('#sheet [data-act="children:' + parent + '"]')
    tap('close')
  }
  function newChild(kind, parent, name) {
    manageChildren(kind, parent)
    openCategory()
    fill('name', name)
    tap('saveCat')
    const categories = snapshot().categories
    const root = categories.find(c => c.id === parent)
    const child = categories.find(c => c.parent === parent && c.name === name)
    check(child && child.book === 'p' && child.kind === kind, '二级分类未正确归属')
    check(root && child.icon === root.icon && child.color === root.color &&
      !child.pinned && !child.hidden, '新增二级分类应继承一级图标和颜色，默认可见且不置顶')
    find('#sheet [data-act="changeCat:' + child.id + '"]')
    check(!dialog.querySelector('[data-act="children:' + child.id + '"]'), '允许创建第三级')
    leaveChildren(parent)
    return child.id
  }
  function secondaryCategories() {
    const dining = newChild('out', meal, '食堂试验')
    const performance = newChild('in', salary, '绩效试验')
    const base = snapshot()
    const breakfast = base.entries.find(e => e.category === meal)
    const pay = base.entries.find(e => e.category === salary)
    check(!breakfast.subcategory && !pay.subcategory, '仅选一级时应保持未细分')
    add('out', meal, '17.80', '午饭', date, dining)
    add('out', meal, '6.50', '下午茶', date, drinks)
    add('in', salary, '30', '季度发放', date, performance)
    summary('¥55.10', 6)
    const db = snapshot()
    const selected = (parent, child) => db.entries.find(e => e.category === parent && e.subcategory === child)
    const lunch = selected(meal, dining), drink = selected(meal, drinks), bonus = selected(salary, performance)
    check(lunch && lunch.cents === 1780 && drink && drink.cents === 650 &&
      bonus && bonus.cents === 3000, '收支二级选择写入错误')
    const subtitle = find('.entry[data-act="edit:' + lunch.id + '"] small').textContent
    check(subtitle.includes('食堂试验') && subtitle.includes('午饭'), '流水遗漏二级名称或备注')

    tap('search')
    fill('query', '食堂试验')
    count(1)
    check(find('.entry').dataset.act === 'edit:' + lunch.id, '按二级名称搜索错误')
    fill('query', '')
    for (const [kind,parent,child,entry,n] of [['out',meal,dining,lunch,3], ['in',salary,performance,bonus,2]]) {
      tap('kind:' + kind)
      tap('filter')
      tap('setFilter:' + parent)
      count(n)
      tap('subFilter')
      tap('setSubFilter:' + child)
      count(1)
      check(find('.entry').dataset.act === 'edit:' + entry.id, '一级与二级组合筛选错误')
    }
    tap('back')

    tap('stats')
    function ranking(kind, parent, total, expected, id, plainID) {
      tap('rank:' + kind)
      check(find('.rank[data-act="drill:' + parent + '"] .cash').textContent === total, '一级总额重复或遗漏')
      tap('drill:' + parent)
      count(expected.length)
      const breakdown = page.querySelectorAll('.sub-rank')
      check(breakdown.length === expected.length && expected.every(([child,name,value], i) =>
        breakdown[i].dataset.act === 'drillChild:' + child && breakdown[i].textContent.includes(name) &&
        breakdown[i].querySelector('.cash').textContent === value), '二级排行顺序、名称或金额错误')
      const [child,,value] = expected[1]
      tap('drillChild:' + child)
      count(1)
      check(find('.entry').dataset.act === 'edit:' + id &&
        find('.result-count').textContent.includes(value), '二级明细或金额错误')
      tap('back')
      count(expected.length)
      tap('drillChild:')
      count(1)
      check(find('.entry').dataset.act === 'edit:' + plainID, '未细分明细混入其他流水')
      tap('back')
      count(expected.length)
      tap('back')
    }
    ranking('out', meal, '¥43.00', [
      ['', '未细分', '¥18.70'], [dining, '食堂试验', '¥17.80'], [drinks, '饮品', '¥6.50']
    ], lunch.id, breakfast.id)
    ranking('in', salary, '¥130.20', [
      ['', '未细分', '¥100.20'], [performance, '绩效试验', '¥30.00']
    ], bonus.id, pay.id)
    tap('home')

    tap('edit:' + lunch.id)
    choose('p-out-car')
    tap('save')
    const moved = snapshot().entries.find(e => e.id === lunch.id)
    check(moved.category === 'p-out-car' && !moved.subcategory, '切换一级后残留旧的二级分类')
    for (const entry of [lunch, drink, bonus]) {
      tap('edit:' + entry.id)
      tap('delete')
      tap('remove')
    }
    check(JSON.stringify(snapshot()) === JSON.stringify(base), '清理二级测试流水误改原账')
    for (const [entry,child] of [[breakfast,dining],[pay,performance]]) {
      tap('edit:' + entry.id)
      choose(entry.category, child)
      tap('save')
      const updated = snapshot().entries.find(e => e.id === entry.id)
      check(updated.subcategory === child && updated.category === entry.category &&
        updated.cents === entry.cents && updated.note === entry.note, '补选二级改变了原流水')
    }
    summary('¥49.40', 3)
  }

  function create() {
    summary('¥0.00', 0)
    checkMenus('p')
    book('c')
    summary('¥0.00', 0)
    book('p')
    tap('stats')
    checkMenus('p')
    book('c')
    book('p')
    check(Android.load() === '' && !JSON.parse(Android.syncStatus()).pending, '首次切换账本产生了待同步数据')
    tap('home')
    tap('add')
    const picker = find('#page [data-act="pickCategory"]')
    check(picker.textContent.includes('餐饮') && picker.textContent.includes('正餐') &&
      !page.querySelector('[data-act^="choose:"], [data-act^="child:"]'),
      '首笔未在同一行默认显示餐饮和正餐')
    tap('save')
    check(Android.load() === '' && find('#amount').textContent === '0.00', '零金额被保存')
    digits('12.348')
    check(find('#amount').textContent === '12.34', '金额小数位限制')
    fill('date', date)
    fill('note', '早餐')
    tap('save')
    summary('−¥12.34', 1)
    const original = snapshot().entries[0]
    check(original.category === meal && original.subcategory === meal + '-meal', '首笔默认分类未保存')
    tap('edit:' + original.id)
    choose(meal)
    tap('key:del')
    check(find('#amount').textContent === '12.3', '退格无效')
    tap('clear')
    check(find('#amount').textContent === '0.00', '清空无效')
    digits('18.70')
    fill('note', note)
    tap('save')
    const edited = snapshot().entries[0]
    check(edited.cents === 1870 && edited.date === date && edited.note === note && !edited.subcategory &&
      edited.id === original.id && edited.created === original.created, '编辑原记录失败')
    check(find('.entry small').textContent === note && !page.querySelector('.entry em'), '备注转义失败')
    checkRefunds(edited)
    quickEntry()
    fullCatalog()
    travelStats()

    tap('settings')
    tap('manage')
    openCategory()
    fill('name', '书店试验')
    tap('saveCat')
    const cat = snapshot().categories.find(c => c.name === '书店试验')
    check(cat && !cat.parent && !cat.pinned && !cat.hidden, '新增一级分类应默认可见且不置顶')
    openCategory(cat)
    find('#pinned').click()
    tap('saveCat')
    check(snapshot().categories.some(c => c.id === cat.id && c.pinned && !c.hidden), '编辑置顶未保存')
    check(find('.group-list .edit-category').dataset.act === 'changeCat:' + cat.id, '置顶顺序')
    tap('close')
    add('out', cat.id, '32.10', '夜读', date)
    add('in', 'p-in-moneybag', '100.20', '测试工资', date)
    add('out', 'p-out-car', '5.50', '跨月', other + '-15')
    summary('−¥5.50', 1)
    tap('period')
    tap('month:' + month)
    summary('¥49.40', 3)
    personalDuplicates()

    tap('search')
    fill('query', '豆浆')
    count(1)
    check(find('.entry').dataset.act === 'edit:' + original.id, '备注搜索')
    fill('query', '书店试验')
    count(1)
    check(find('.entry small').textContent === '夜读', '分类名搜索')
    fill('query', '')
    tap('kind:in')
    count(1)
    check(find('.entry small').textContent === '测试工资', '收入筛选')
    tap('kind:out')
    count(2)
    tap('filter')
    tap('setFilter:' + cat.id)
    count(1)
    check(find('.entry small').textContent === '夜读', '分类筛选')
    tap('back')

    tap('stats')
    check(find('.rank').dataset.act === 'drill:' + cat.id, '支出排行')
    tap('drill:' + cat.id)
    count(1)
    check(find('.entry small').textContent === '夜读', '分类跳转')
    tap('back')
    tap('rank:in')
    check(find('.rank').textContent.includes('100.20'), '收入排行')
    tap('range:y')
    check(find('.balance').textContent === '¥43.90' &&
      page.querySelectorAll('.trend .month-bar').length === 12, '年度汇总')
    tap('drillMonth:' + other)
    count(1)
    check(find('.entry small').textContent === '跨月', '月份跳转')
    tap('back')
    tap('mask')
    check(!find('.balance').textContent.includes('43.90'), '金额隐藏')
    tap('mask')
    tap('range:m')
    tap('home')

    book('c')
    summary('¥0.00', 0)
    checkMenus('c')
    add('in', companyCategory, '999.99', '企业收款', date)
    summary('¥999.99', 1)
    book('p')
    summary('¥49.40', 3)
    const saved = snapshot()
    check(saved.entries.length === 5 &&
      saved.entries.filter(e => e.book === 'c').length === 1, '两本账未隔离')
    secondaryCategories()
    check(JSON.parse(Android.syncStatus()).pending, '待同步状态未保存')
  }

  // Use the isolated other-month record, keeping the original test counts and sums.
  function transferCategories() {
    // Remove an unused selection without losing an in-progress amount or note.
    const beforeDraft = Android.load()
    tap('add')
    digits('31')
    fill('note', '临时备注')
    tap('pickCategory')
    tap('newRoot')
    fill('name', '临时一级')
    tap('saveCat')
    const unused = snapshot().categories.find(c => c.name === '临时一级')
    tap('pickCategory')
    tap('manage')
    tap('deleteCat:' + unused.id)
    check(!dialog.querySelector('.targets'), '无流水时不应要求转移')
    tap('confirmDeleteCat')
    tap('close')
    tap('close')
    check(find('#amount').textContent === '31' && find('#note').value === '临时备注' &&
      !find('#page [data-act="pickCategory"]').textContent.includes('临时一级') &&
      Android.load() === beforeDraft, '删除无流水分类影响了草稿或原账本')
    window.handleBack()
    tap('discard')
    tap('period')
    tap('month:' + other)
    summary('−¥5.50', 1)
    const id = snapshot().entries.find(e => e.note === '跨月').id
    function assign(parent, child) {
      tap('edit:' + id)
      choose(parent, child)
      tap('save')
      const row = snapshot().entries.find(e => e.id === id)
      check(row.category === parent && row.subcategory === child, '待转移流水未归入指定分类')
    }
    function remove(sourceID, target, cancelFirst) {
      const before = Android.load()
      const old = snapshot()
      const source = old.categories.find(c => c.id === sourceID)
      if (source.parent) manageChildren('out', source.parent)
      else { tap('settings'); tap('manage') }
      tap('deleteCat:' + sourceID)
      const allowed = old.categories.filter(c => c.book === source.book && c.kind === source.kind &&
        c.parent === source.parent && c.id !== sourceID).map(c => c.id)
      if (source.parent) allowed.push('')
      const options = [...dialog.querySelectorAll('[data-act^="moveCat:"]')].map(b => b.dataset.act.slice('moveCat:'.length))
      check(options.includes(target) && options.length === allowed.length && allowed.every(option => options.includes(option)),
        '同层级转移目标缺失或混入其他分类')
      const confirm = dialog.querySelector('[data-act="confirmDeleteCat"]')
      if (confirm && !confirm.disabled && confirm.getClientRects().length) {
        tap('confirmDeleteCat')
        check(Android.load() === before && find('#sheet').open, '未选择转入分类时不应执行删除')
      }
      if (cancelFirst) {
        tap('moveCat:' + target)
        tap('close')
        check(find('#sheet .group-list') && Android.load() === before,
          '取消删除后未返回分类管理或账本发生变化')
        tap('deleteCat:' + sourceID)
      }
      tap('moveCat:' + target)
      tap('confirmDeleteCat')
      check(!find('#sheet .group-list').querySelector('[data-act="changeCat:' + sourceID + '"]'),
        '删除后列表仍显示原分类')
      if (source.parent) leaveChildren(source.parent)
      else tap('close')
      const next = snapshot()
      const expected = old.entries.map(e => e.id !== id ? e : source.parent ?
        {...e, subcategory:target} : {...e, category:target, subcategory:''})
      check(JSON.stringify(next.entries) === JSON.stringify(expected),
        '转移改变了流水的金额、日期、时间、备注、ID 或影响了其他账本')
      const surviving = old.categories.filter(c => c.id !== sourceID && c.parent !== sourceID)
      check(JSON.stringify(next.categories) === JSON.stringify(surviving), '删除残留子类或误删其他分类')
      summary('−¥5.50', 1)
      check(find('.entry small').textContent.includes('跨月') && find('.entry .cash').textContent === '−¥5.50',
        '分类删除后流水备注或金额异常')
    }
    assign(shopping, shopping+'-daily')
    remove(shopping+'-daily', shopping+'-clothes', true)
    remove(shopping+'-clothes', '', false)
    assign(transport, transport+'-parking')
    remove(transport, shopping, true)
    checkCategoryTransfers(snapshot())
    tap('period')
    tap('month:' + month)
    summary('¥68.10', 2)
  }

  function checkCategoryTransfers(db) {
    check(!db.categories.some(c => c.id === transport || c.parent === transport ||
      c.id === shopping+'-daily' || c.id === shopping+'-clothes'), '已删除分类或子类重新出现')
    check(db.entries.some(e => e.book === 'p' && e.kind === 'out' && e.category === shopping &&
      !e.subcategory && e.date === other+'-15' && e.cents === 550 && e.note === '跨月'),
      '一级删除后未保留原始流水或未归入目标一级的未细分项')
  }

  function editAndDelete(db) {
    summary('¥49.40', 3)
    const entry = db.entries.find(e => e.category === meal)
    check(entry && entry.note === note && entry.cents === 1870, '重启后编辑结果丢失')
    const dining = db.categories.find(c => c.parent === meal && c.name === '食堂试验')
    const performance = db.categories.find(c => c.parent === salary && c.name === '绩效试验')
    check(dining && performance && entry.subcategory === dining.id &&
      db.entries.some(e => e.category === salary && e.subcategory === performance.id), '重启后收支二级归属丢失')
    manageChildren('in', salary)
    openCategory(performance)
    fill('name', '月度绩效')
    tap('saveCat')
    leaveChildren(salary)
    manageChildren('out', meal)
    openCategory(dining)
    find('#pinned').click()
    tap('saveCat')
    check(find('.group-list .edit-category').dataset.act === 'changeCat:' + dining.id, '二级置顶顺序错误')
    leaveChildren(meal)
    tap('add')
    choose(meal, dining.id)
    check(find('[data-act="pickCategory"]').textContent.includes('食堂试验'), '二级置顶后无法选择')
    digits('1')
    window.handleBack()
    tap('discard')
    tap('search')
    fill('query','食堂试验')
    count(1)
    check(find('.entry').dataset.act === 'edit:' + entry.id, '二级置顶后历史流水丢失')
    tap('back')
    const cat = db.categories.find(c => c.name === '书店试验')
    tap('settings')
    tap('manage')
    openCategory(cat)
    fill('name', '二手书')
    tap('saveCat')
    tap('close')
    check(find('.ledger').textContent.includes('二手书'), '分类改名后历史记录丢失')
    tap('add')
    choose(cat.id)
    check(find('[data-act="pickCategory"]').textContent.includes('二手书'), '改名后的一级分类无法选择')
    digits('500')
    check(window.handleBack() === true, '未处理返回')
    tap('discard')
    summary('¥49.40', 3)
    tap('edit:' + entry.id)
    tap('delete')
    find('#sheet .confirm [data-act="close"]').click()
    check(snapshot().entries.length === 5, '取消删除后记录丢失')
    tap('delete')
    tap('remove')
    summary('¥68.10', 2)
    check(!snapshot().entries.some(e => e.id === entry.id), '删除未写入 SQLite')
    transferCategories()
  }

  function verify(db) {
    summary('¥68.10', 2)
    checkCategoryTransfers(db)
    const remaining = db.entries.map(e => [e.book,e.kind,e.date,e.cents,e.note].join('|')).sort()
    const expected = [
      ['p','out',date,3210,'夜读'],
      ['p','in',date,10020,'测试工资'],
      ['p','out',other + '-15',550,'跨月'],
      ['c','in',date,99999,'企业收款']
    ].map(row => row.join('|')).sort()
    check(JSON.stringify(remaining) === JSON.stringify(expected) &&
      !db.entries.some(e => e.category === housing), '重启后存在残留或串账')
    check(!db.entries.some(e => e.category === meal), '已删除记录重启后重现')
    check(db.categories.every(c => c.hidden === false) && db.categories.some(c => c.pinned && c.name === '二手书'),
      '重启后分类不可用或置顶顺序未保留')
    const pay = db.entries.find(e => e.category === salary)
    check(db.categories.some(c => c.id === pay.subcategory && c.parent === salary && c.name === '月度绩效') &&
      db.categories.some(c => c.parent === meal && c.pinned && c.name === '食堂试验'), '二级改名或置顶未持久化')
    tap('add')
    tap('pickCategory')
    check(!dialog.querySelector('[data-act="choose:' + transport + '"]'), '已删除一级重新出现')
    tap('choose:' + shopping)
    for (const suffix of ['daily', 'clothes']) {
      check(!dialog.querySelector('[data-act="child:' + shopping + '-' + suffix + '"]'), '已删除二级重新出现')
    }
    tap('child:' + shopping + '-beauty')
    check(find('[data-act="pickCategory"]').textContent.includes('日用穿戴 · 个护美妆'), '重启后无法选择保留的二级')
    digits('2')
    window.handleBack()
    tap('discard')
    check(Android.load() === JSON.stringify(db), '未保存的选择污染了重启后的账本')
    tap('search')
    fill('query', '月度绩效')
    count(1)
    check(find('.entry').dataset.act === 'edit:' + pay.id, '改名后的收入二级搜索错误')
    fill('query', '二手书')
    count(1)
    tap('back')
    book('c')
    summary('¥999.99', 1)
    check(find('.entry small').textContent === '企业收款', '公司账内容错误')
    book('p')
    summary('¥68.10', 2)
    tap('stats')
    book('c')
    check(find('.balance').textContent === '¥999.99', '重启后公司账统计错误')
    book('p')
    check(find('.balance').textContent === '¥68.10', '重启后个人账统计错误')
    tap('home')
  }

  async function checkMotion() {
    const before = Android.load()
    const animated = !matchMedia('(prefers-reduced-motion: reduce)').matches
    function checkTab(id) {
      const current=nav.querySelectorAll('[aria-current="page"]')
      check(current.length===1 && current[0].dataset.act===id && current[0].matches('.active'),
        '主导航选中状态与当前页面不一致')
      for(const [tab,glyph] of [['home','receipt'],['stats','chart-bar']]) {
        const mark=nav.querySelector('[data-act="'+tab+'"] .icon')
        const asset=glyph+(id===tab?'-filled':'')+'.svg'
        check(mark && mark.style.getPropertyValue('--image').includes('/'+asset),
          '主导航选中项应为实心图标，未选中项应为线框图标')
      }
      const pill=current[0].querySelector('.tab-icon')
      check((pill.getAnimations().length>0)===animated, '主导航动效未跟随系统偏好')
    }
    const moving = selector => {
      const el = find(selector)
      check(el.getAnimations().length > 0 === animated, '动效未跟随系统偏好 ' + selector)
    }
    tap('add')
    moving('#page')
    tap('type:in')
    moving('.switch-track')
    tap('type:out')
    tap('pickCategory')
    tap('choose:' + shopping)
    moving('.catalog-children')
    tap('manage')
    tap('close')
    check(find('.catalog-roots .current').dataset.act === 'choose:' + shopping, '返回选择器时跳回了其他分类')
    tap('close')
    digits('123')
    check(find('#amount').textContent === '123', '动效期间连续输入丢失')
    window.handleBack()
    tap('discard')
    for (let n = 0; n < 3; n++) {
      tap('stats')
      checkTab('stats')
      tap('home')
      checkTab('home')
    }
    check(document.querySelectorAll('.departing').length <= 1 &&
      !document.querySelector('.departing:not([inert])'), '连续切换后旧页仍可操作')
    await Promise.allSettled(document.getAnimations().map(animation => animation.finished))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    check(!document.querySelector('.departing') && !dialog.open && Android.load() === before,
      '快速返回时转场未清理或账本发生变化')
  }

  window.addEventListener('load', async () => {
    let result
    try {
      check(!JSON.parse(Android.syncStatus()).paired, '模拟器预览包已有配对')
      const db = Android.load() === '' ? null : snapshot()
      if (!db) { create(); result = 'PASS1' }
      else if (db.entries.length === 5) { editAndDelete(db); result = 'PASS2' }
      else if (db.entries.length === 4) { verify(db); await checkMotion(); result = 'PASS3' }
      else throw new Error('重启后流水条数异常')
    } catch (e) { result = 'FAIL ' + e.message }
    const sheet = document.getElementById('sheet')
    if (sheet && sheet.open) sheet.close()
    const output = document.createElement('p')
    output.textContent = 'LedgerUI:' + result
    output.style.cssText = 'position:fixed;inset:40px 8px auto;overflow-wrap:anywhere;font:16px sans-serif;color:#000'
    document.body.replaceChildren(output)
  }, {once:true})
})()
