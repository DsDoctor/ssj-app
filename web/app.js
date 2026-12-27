'use strict';

(() => {
  const L = Ledger
  const motion = LedgerMotion
  const $ = s => document.querySelector(s)
  const page = $('#page'), nav = $('#nav'), sheet = $('#sheet'), notice = $('#toast'), native = window.Android
  const pageSize=80
  let rowLimit=pageSize
  const today = () => L.day(new Date())
  const month = () => today().slice(0,7)
  const title = s => (s.slice(0,4)===today().slice(0,4) ? '' : s.slice(0,4)+'年') + Number(s.slice(5,7))+'月'
  const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
  const icon = (id,size=22) => '<i aria-hidden="true" class="icon" style="--size:'+size+'px;--image:url(assets/icons/'+id+'.svg)"></i>'
  const btn = (act,body,cls='',label='') => '<button type="button" data-act="'+act+'" class="'+cls+'"'+(label?' aria-label="'+esc(label)+'"':'')+'>'+body+'</button>'
  const tool = (act,glyph,label) => btn(act,icon(glyph,25),'tool',label)
  const storageKey = 'ledger.v1'
  const bookName = () => L.books[book]
  const cat = id => db.categories.find(c=>c.id===id)
  const amount = (n,signed=false) => concealed ? '¥••••' : (signed && n>0 ? '+' : '')+L.cash(n)
  const byID = id => db.entries.find(e=>e.id===id)
  const sync = () => native ? JSON.parse(native.syncStatus()) : {}
  let db, book='p', period=month(), tab='home', concealed=false, query='', filter='', kind='', annual=false, rankKind='out'
  let inbox={items:[]}, logFilter='all', refund, refundQuery='', refundLimit=pageSize
  const channelName=channel=>channel==='wechat'?'微信':channel==='alipay'?'支付宝':''
  let draft, original, categoryDraft, categoryKind, modal='', drill=null, scrollBeforeEdit=0, scrollBeforeDrill=0, timer
  let categoryParent='', subFilter, scrollBeforeChild=0
  let searchPeriod='', searchAmounts={}
  const cats = (type,parent='') => db.categories.filter(c=>c.book===book && (c.parent||'')===parent && (!type||type===c.kind))
    .sort((a,b)=>Number(b.pinned)-Number(a.pinned))
  function toast(text) {
    clearTimeout(timer)
    const parent=sheet.open ? sheet : document.body
    parent.append(notice)
    notice.textContent=text
    notice.classList.add('show')
    motion.reveal(notice,0,9)
    timer=setTimeout(()=>notice.classList.remove('show'),2600)
  }
  window.validateLedger = raw => {
    try { return L.validate(JSON.parse(raw)) } catch { return false }
  }
  function read() {
    try {
      const raw = native ? native.load() : (localStorage.getItem(storageKey) || '')
      if (raw===null || (raw!=='' && !window.validateLedger(raw))) throw new Error('invalid')
      // Validate both snapshots before committing the catalog and its sync queue together.
      const source=raw==='' ? null : JSON.parse(raw)
      db = source ? L.upgrade(source) : L.initial()
      if(!L.validate(db)) throw new Error('incompatible')
      if(source && source.categories!==db.categories && !save({})) throw new Error('migration')
      return true
    } catch {
      window.onWidgetEntry=null
      window.onPaymentsChanged=null
      page.innerHTML='<section class="panel error">'+icon('alert-circle',36)+'<h2>账本读取失败</h2><p>已暂停写入以保护原有数据。请重试，或检查保存的账本版本。</p>'+btn('reload','重新读取','primary')+'</section>'
      nav.hidden=true
      return false
    }
  }
  function save(changes,paymentId) {
    const next = {...db,...changes}
    if (!L.validate(next)) { toast('数据格式或金额有误，请检查后重试'); return false }
    try {
      const raw=JSON.stringify(next)
      if (native) {
        if (sync().needsRestore) { toast('请先在家庭同步中恢复已有账本'); return false }
        if (new TextEncoder().encode(raw).length>8*1024*1024) {
          toast('未保存，账本已超过 8 MiB 容量限制')
          return false
        }
        if(paymentId) {
          if(!native.savePayment(raw,paymentId)) {
            toast('未能入账，请检查待确认记录或稍后重试')
            return false
          }
          inbox.items=inbox.items.filter(item=>item.id!==paymentId)
        } else if (!native.save(raw)) throw new Error('write')
      } else localStorage.setItem(storageKey,raw)
      db=next
      return true
    } catch {
      toast('没有保存，请检查设备剩余空间后重试')
      return false
    }
  }
  function badge(c) {
    return '<span class="badge">'+icon(c.icon,22)+'</span>'
  }
  function menuHeader(text,close='back',right='') {
    return '<header class="subhead">'+tool(close,'chevron-left','返回')+'<h1>'+esc(text)+'</h1><span>'+right+'</span></header>'
  }
  function groupTitle(s,balance) {
    const d=L.asDate(s), previous=new Date()
    previous.setDate(previous.getDate()-1)
    const relative=s===today()?'今天':(s===L.day(previous)?'昨天':'')
    const net=balance!==undefined && !concealed?'<small>日结 '+amount(balance,true)+'</small>':''
    const year=tab==='search' && searchPeriod.length!==7 ? s.slice(0,4)+'年' : ''
    return '<h3 class="date">'+(relative?'<b>'+relative+'</b>':'')+year+(d.getMonth()+1)+'月'+d.getDate()+'日（周'+'日一二三四五六'[d.getDay()]+'）'+net+'</h3>'
  }
  function row(e) {
    const c=cat(e.category), child=e.subcategory && cat(e.subcategory)
    const originalAmount=tab==='search' && L.refunded(e) ? '原额 '+amount(e.cents) : ''
    const subtitle=[child?.name,originalAmount,e.note!==child?.name && e.note,channelName(e.channel)].filter(Boolean).join(' · ')
    return btn('edit:'+e.id,badge(c)+'<span class="row-copy"><b>'+esc(c.name)+
      (L.refunded(e)?'<em class="refunded">'+(L.net(e)?'已退 '+amount(L.refunded(e)):'已全退')+'</em>':'')+'</b>'+
      (subtitle?'<small>'+esc(subtitle)+'</small>':'')+'</span><strong class="cash '+e.kind+'">'+amount(e.kind==='in'?e.cents:-L.net(e),true)+'</strong>','entry')
  }
  function empty(message,action=false) {
    return '<div class="empty">'+icon('receipt',39)+'<b>'+message+'</b>'+(action?'<span>点下方「记一笔」记录收支</span>':'')+'</div>'
  }
  function entries(rows,action=false) {
    let last='', html=''
    const net=new Map()
    if(action) for(const row of rows) net.set(row.date,(net.get(row.date)||0)+(row.kind==='out'?-L.net(row):row.cents))
    for(const e of rows.slice(0,rowLimit)) {
      if(e.date!==last) { html+=groupTitle(e.date,net.get(e.date)); last=e.date }
      html+=row(e)
    }
    if(rows.length>rowLimit) html+=btn('more','查看更多流水','plain-wide')
    return html || empty(action?'这个月还没有流水':'没有符合条件的流水',action)
  }
  function summary(rows,year=false) {
    const t=L.sum(rows)
    const label=year?period.slice(0,4)+'年':title(period)
    const col=(name,value)=>'<div><span>'+(year?'年':'月')+name+'</span><b class="cash">'+amount(value)+'</b></div>'
    return '<section class="summary"><div class="balance-label">'+btn('period',esc(label)+'结余','period','切换日期')+
      btn('mask',icon(concealed?'eye-off':'eye',20),'mask',concealed?'显示金额':'隐藏金额')+'</div>'+
      btn('period',amount(t.balance),'cash balance',label+'结余 '+amount(t.balance)+'，切换日期')+
      '<div class="totals">'+col('收入',t.income)+col('支出',t.expense)+'</div></section>'
  }
  function bookHeader(actions) {
    const name=bookName()
    return '<header class="top">'+btn('books',icon(book==='p'?'wallet':'building',27)+
      '<h1>'+name+'</h1>'+icon('chevron-down',20),'book-pick',name+'，切换账本')+
      '<div class="top-actions">'+actions+tool('settings','settings','设置')+'</div></header>'
  }
  function syncIndicator() {
    const settings=page.querySelector('[data-act="settings"]')
    if(!settings || !native) return
    const warn=!!sync().attention
    settings.classList.toggle('sync-attention',warn)
    settings.setAttribute('aria-label',warn?'设置，家庭同步需要检查':'设置')
  }
  function home() {
    const rows=L.list(db,book,period)
    return bookHeader(tool('search','search','搜索流水'))+summary(rows)+
      (book==='p' && inbox.items.length?btn('payments',icon('receipt',21)+'自动记账 · '+inbox.items.length+' 笔待确认'+
        icon('chevron-right',18),'payment-link'):'')+'<section class="ledger">'+entries(rows,true)+'</section>'
  }
  function switcher(options,value,action) {
    const keys=Object.keys(options)
    return '<div class="switcher" data-group="'+action+'" style="--count:'+keys.length+';--index:'+keys.indexOf(value)+'">'+
      '<i class="switch-track" aria-hidden="true"></i>'+
      keys.map(key=>btn(action+':'+key,esc(options[key]),key===value?'chosen':'')).join('')+'</div>'
  }
  function searchResults() {
    const rows=L.list(db,book,searchPeriod,{query,category:filter,subcategory:subFilter,kind,...searchAmounts})
    const t=L.sum(rows)
    const hint=L.searchCents(query) || searchAmounts.minCents!==undefined || searchAmounts.maxCents!==undefined
      ? '<small class="amount-hint">按原金额匹配，支出已扣除退款</small>' : ''
    return '<div class="result-count"><span>'+rows.length+' 笔</span><span>收入 '+amount(t.income)+'　支出 '+amount(t.expense)+'</span>'+hint+'</div>'+entries(rows)
  }
  function amountLabel() {
    const {minCents:min,maxCents:max}=searchAmounts
    if(min===undefined && max===undefined) return '金额'
    if(concealed) return '已筛金额'
    const yuan=n=>L.decimal(n).replace(/\.00$/,'')
    return '¥'+(min===undefined ? yuan(max)+'以下' : max===undefined ? yuan(min)+'以上' :
      min===max ? yuan(min) : yuan(min)+'–'+yuan(max))
  }
  function amountFilter() {
    const field=(id,label,value,key)=>'<label class="row-field">'+label+
      '<input id="'+id+'" inputmode="decimal" enterkeyhint="'+key+'" placeholder="不限" value="'+
      (value===undefined?'':L.decimal(value))+'"></label>'
    show('amountFilter','原金额范围（元）','<div class="amount-range">'+
      field('min-amount','最低金额',searchAmounts.minCents,'next')+
      field('max-amount','最高金额',searchAmounts.maxCents,'done')+'</div>'+
      '<p class="fine">可只填一项，包含上下限。退款前的原金额用于筛选。</p>'+
      '<div class="confirm">'+btn('clearAmounts','清除范围','secondary')+btn('applyAmounts','确定','primary')+'</div>')
    $('#min-amount').focus()
  }
  function refreshSearch() {
    rowLimit=pageSize
    render()
    motion.reveal($('#matches'))
  }
  function searchView() {
    const date=searchPeriod===''?'全部时间':searchPeriod.length===4?searchPeriod+'全年':
      searchPeriod===month()?'本月':title(searchPeriod)
    return menuHeader('搜索流水')+'<div class="controls"><label class="field">'+icon('search')+
      '<input id="query" maxlength="128" placeholder="搜索金额、分类、备注或渠道" type="search" value="'+esc(query)+'"></label>'+
      switcher({'':'全部',...L.kinds},kind,'kind')+
      '<div class="inline">'+btn('period',date+icon('chevron-down',16),'subtle',date+'，按月、全年或全部时间筛选')+
      btn('filter',(filter?esc(cat(filter).name):'全部分类')+icon('chevron-down',16),'subtle')+
      (filter && book==='p'?btn('subFilter',(subFilter===undefined?'全部二级':subFilter?esc(cat(subFilter).name):'未细分')+icon('chevron-down',16),'subtle'):'')+
      btn('amountFilter',amountLabel()+icon('chevron-down',16),'subtle')+'</div></div>'+
      '<section class="ledger" id="matches">'+searchResults()+'</section>'
  }
  function trend(year,rows) {
    const months=Array.from({length:12},(_,i)=>year+'-'+L.two(i+1))
    const buckets=months.map(()=>[])
    for(const row of rows) buckets[Number(row.date.slice(5,7))-1].push(row)
    const totals=buckets.map(L.sum)
    const max=Math.max(1,...totals.flatMap(t=>[t.income,t.expense]))
    return '<section class="panel"><div class="split"><h2>每月收支</h2><small class="legend">收入　<span>支出</span></small></div>'+
      '<div class="trend">'+totals.map((t,i)=>btn('drillMonth:'+months[i],
        '<div class="bars"><div style="height:'+(100*t.income/max)+'%"></div><div style="height:'+(100*t.expense/max)+'%"></div></div><small>'+(i+1)+'</small>',
        'month-bar',(i+1)+'月，收入'+amount(t.income)+' 支出'+amount(t.expense))).join('')+'</div></section>'
  }
  const statsPeriod=()=>annual ? period.slice(0,4) : period
  function compareLink() {
    const report=L.comparePeriods(db,book,statsPeriod(),rankKind)
    if(!report || (!report.hasCurrent && !report.hasPrior)) return ''
    const previous=annual?'上年':'上月'
    let label='对比'+previous
    if(report.hasCurrent && report.hasPrior) {
      const diff=report.change
      label=diff ? '比'+previous+(diff>0?'多 ':'少 ')+amount(Math.abs(diff)) : '与'+previous+'持平'
    }
    return btn('compare','<span>'+label+'</span>'+icon('chevron-right',15),'compare-link',L.kinds[rankKind]+'对比，'+label)
  }
  function compareSheet(parent='') {
    if(concealed) return
    const data=L.comparePeriods(db,book,statsPeriod(),rankKind,parent)
    if(!data) return
    const kind=L.kinds[rankKind]
    const periodName=p=>annual?p+'年':title(p)
    const cell=n=>'<span class="cash">'+L.cash(n).slice(1)+'</span>'
    const line=(label,values,cls='',target='')=>{
      const d=values.change
      const delta=d ? (d>0?'+':'−')+L.cash(Math.abs(d)).slice(1) : '持平'
      const body='<span>'+esc(label)+(target?icon('chevron-right',14):'')+'</span>'+
        cell(values.current)+cell(values.prior)+'<span class="cash '+(d>0?'higher':d<0?'lower':'same')+'">'+delta+'</span>'
      return target?btn('compareChild:'+target,body,'compare-row'):'<div class="compare-row '+cls+'">'+body+'</div>'
    }
    const groups=new Set(db.categories.map(c=>c.parent))
    const table='<div class="compare-table"><div class="compare-row compare-columns"><span>分类</span><span>'+
      periodName(data.period)+'</span><span>'+periodName(data.previous)+'</span><span>变化</span></div>'+
      line('合计',data,'compare-total')+data.rows.map(row=>line(row.id?cat(row.id).name:'未细分',row,'',
        !parent && groups.has(row.id)?row.id:'')).join('')+'</div>'
    const missing=!data.hasPrior || !data.hasCurrent ?
      periodName(!data.hasPrior?data.previous:data.period)+'没有'+kind+'记录，按 0 元显示。' : ''
    const caption=(annual?'按自然年':'按自然月')+'汇总已记'+kind+'，单位为元。'+
      (rankKind==='out'?'退款冲减原消费期。':'')+missing
    show(parent?'compareChild':'compare',(parent?cat(parent).name+' · ':'')+kind+'对比',
      table+'<p class="fine">'+caption+'</p>')
    const cells=sheet.querySelectorAll('.compare-row .cash')
    fitCash(cells)
    // Keep columns aligned and scroll the whole table if an amount is still
    // wider than its column at the minimum readable font size.
    let extra=0
    for(const el of cells) extra=Math.max(extra,el.scrollWidth-el.clientWidth)
    const grid=sheet.querySelector('.compare-table')
    if(extra>0) grid.style.setProperty('--row-width',grid.clientWidth+Math.ceil((extra+1)*4.1)+'px')
  }
  function rankList(rows,kind,parent=null) {
    const rank=L.ranking(rows,kind,!!parent), total=rank.reduce((a,x)=>a+x[1],0)
    const counts=new Map()
    for(const e of rows) if(e.kind===kind && L.net(e)) {
      const id=parent?e.subcategory||'':e.category
      counts.set(id,(counts.get(id)||0)+1)
    }
    const palette=['#073d42','#c89d55','#39817e','#acc9bd','#527174','#e5c996','#739c93','#9b845f']
    let chart=''
    if(!parent && total && !concealed) {
      let cursor=0
      const stops=rank.map(([,value],i)=>{
        const start=cursor
        cursor+=100*value/total
        return palette[i%palette.length]+' '+start+'% '+cursor+'%'
      })
      const count=[...counts.values()].reduce((a,b)=>a+b,0)
      chart='<div class="distribution"><div class="donut" aria-hidden="true" style="background:conic-gradient('+stops.join(',')+')"></div>'+
        '<div><small>'+L.kinds[kind]+'合计 · '+count+' 笔</small><b class="cash">'+amount(total)+'</b>'+compareLink()+'</div></div>'
    } else if(!parent && !concealed) {
      chart=compareLink()
    }
    const allReturned=kind==='out' && !total && rows.some(e=>e.kind===kind)
    return chart+(rank.map(([id,value],i)=>{
      const c=id?cat(id):parent, percent=value/total*100
      return btn((parent?'drillChild:':'drill:')+id,(parent?'':badge(c))+'<span class="rank-data"><span class="split"><b>'+esc(id?c.name:'未细分')+
        ' <small>'+counts.get(id)+' 笔'+(concealed?'':' · '+percent.toFixed(1)+'%')+'</small></b><strong class="cash">'+amount(value)+'</strong></span>'+
        (concealed?'':'<progress style="--series:'+palette[i%palette.length]+'" max="100" value="'+percent+'"></progress>')+'</span>'+icon('chevron-right',16),parent?'rank sub-rank':'rank')
    }).join('')||empty(allReturned?'本期支出已全部退款':'暂无'+L.kinds[kind]+'记录'))
  }
  function stats() {
    const prefix=statsPeriod()
    const rows=L.list(db,book,prefix)
    return bookHeader(switcher({m:'月度',y:'年度'},annual?'y':'m','range'))+
      summary(rows,annual)+(annual&&!concealed?trend(prefix,rows):'')+
      '<section class="panel ranking"><div class="split"><h2>分类排行</h2>'+switcher(L.kinds,rankKind,'rank')+'</div>'+
      rankList(rows,rankKind)+'</section>'
  }
  function detail() {
    const rows=L.list(db,book,drill.period,{category:drill.category,subcategory:drill.subcategory})
    const parent=cat(drill.category)
    const sub=drill.subcategory
    const name=sub!==undefined?(sub?cat(sub).name:'未细分'):parent?.name||'收支'
    const date=drill.period.length===4?drill.period+'年':title(drill.period)
    const t=L.sum(rows)
    const total=parent ? L.kinds[parent.kind]+' <strong class="cash">'+amount(parent.kind==='in'?t.income:t.expense)+'</strong>' :
      '收入 '+amount(t.income)+'　支出 '+amount(t.expense)
    const full=rows.filter(e=>!L.net(e)).length
    const tally=full ? (parent?'实付 ':'收支 ')+(rows.length-full)+' 笔 · 全退 '+full+' 笔' : rows.length+' 笔'
    const count='<div class="result-count"><span>'+tally+'</span><span>'+total+'</span></div>'
    const breakdown=parent && book==='p' && sub===undefined && rows.some(e=>e.subcategory)
    const header=breakdown ? '<section class="panel ranking">'+count+rankList(rows,parent.kind,parent)+'</section>' : ''
    return menuHeader(date+' · '+name)+header+'<section class="ledger">'+(breakdown?'':count)+entries(rows)+'</section>'
  }
  function firstChoice(kind) {
    const category=cats(kind)[0].id
    const subcategory=book==='p'?cats(kind,category)[0]?.id||'':''
    return {category,subcategory}
  }
  function openDraft(id,preset,payment) {
    scrollBeforeEdit=page.scrollTop
    const e=byID(id)
    const initial=preset?{kind:preset.kind,category:preset.parent||preset.id,subcategory:preset.parent?preset.id:''}:null
    draft=e?{...e,input:L.decimal(e.cents)}:{book,...(initial||{kind:'out',...firstChoice('out')}),date:today(),input:'',note:''}
    if(payment) Object.assign(draft,{paymentId:payment.id,channel:payment.channel,date:L.day(new Date(payment.time)),
      input:L.decimal(payment.cents),created:payment.time})
    original=JSON.stringify(draft)
    render()
  }
  function startPersonalEntry(id,payment) {
    const preset=id ? cat(id) : null
    if(preset && preset.book!=='p') return
    if(sheet.open) close()
    book='p';tab='home';period=month();rowLimit=pageSize;drill=null
    fromPicker=quickCreate=false
    openDraft(undefined,preset,payment)
    scrollBeforeEdit=0
    if(id && !preset) {
      categoryPicker(draft.category)
      toast('原分类已停用，请重新选择')
    } else motion.reveal($('.category-field b'))
  }
  // Read a single native shortcut, never an amount or an instruction to save.
  function takeWidgetEntry() {
    const id=native?.takeWidgetEntry?.()
    if(typeof id!=='string' || !/^[a-zA-Z0-9_-]{0,80}$/.test(id) || cat(id)?.book==='c') return false
    if(sync().needsRestore) {
      if(!sheet.open) syncMenu()
      return true
    }
    if(sheet.open && !['books','settings','picker','manage','period','filter','subFilter'].includes(modal)) {
      toast('已保留当前操作，请先完成或取消')
      return true
    }
    if(draft && JSON.stringify(draft)!==original) {
      fromPicker=false
      show('confirm','还有一笔没保存','<p>要放弃当前修改，重新记一笔个人账吗？</p><div class="confirm">'+
        btn('close','继续编辑','secondary')+btn('replaceDraft:'+id,'放弃并新记','primary danger')+'</div>')
      return true
    }
    startPersonalEntry(id)
    return true
  }
  function keypad() {
    const labels={del:'退格','+':'加','-':'减','=':'计算结果'}
    const keys=['7','8','9','-','4','5','6','+','1','2','3','=','.', '0','del']
    return '<div class="pad">'+keys.map(k=>btn('key:'+k,k==='del'?icon('backspace',24):k==='-'?'−':k,
      'key'+(labels[k]?' operator':''),labels[k]||k)).join('')+'</div>'
  }
  function dateLabel(value) {
    return L.validDay(value) ? title(value)+' '+Number(value.slice(8))+'日'+(value===today()?' · 今天':'') : '请选择日期'
  }
  let pickerRoot, fromPicker=false, quickCreate=false
  const categoryScroll=new Map()
  function recentCategories(kind) {
    const list=[], seen=new Set()
    const rows=db.entries.filter(e=>e.book===book && e.kind===kind).sort((a,b)=>b.updated-a.updated)
    for(const e of rows) {
      const id=e.subcategory||e.category
      if(seen.has(id)) continue
      list.push(cat(id))
      seen.add(id)
      if(list.length===3) break
    }
    return list
  }
  function recentStrip(kind) {
    const recent=recentCategories(kind)
    if(!recent.length) return ''
    return '<div class="recents"><small>最近使用</small><div>'+recent.map(c=>{
      const parent=c.parent && cat(c.parent)
      const label=parent ? parent.name+' · '+c.name : c.name
      return btn('quick:'+c.id,esc(parent && L.isTravelRoot(parent) ? label : c.name),'recent',label)
    }).join('')+'</div></div>'
  }
  function categoryOptions(query='') {
    const parents=cats(draft.kind)
    const q=query.trim().toLowerCase()
    if(q) {
      const results=parents.map(parent=>{
        const all=L.matchesPicker(parent,q)
        const items=cats(draft.kind,parent.id).filter(c=>all||L.matchesPicker(c,q))
        if(all) items.unshift(parent)
        return items.map(c=>choice('quick:'+c.id,null,c.parent?c.name:parent.name,false,c.parent?parent.name:'未细分')).join('')
      }).join('')
      // A shop or delivery method can point to several purposes. Offer
      // alternatives without assigning a category based on the merchant.
      let suggestions=''
      if(!results && draft.kind==='out') {
        const names=/^(山姆|超市|便利店|食品购物)$/.test(q)?['食材','饮品','零食','日用品','混合采购']:
          q==='外卖'?['正餐','饮品','零食']:['奶茶店','零食饮料','甜点饮料'].includes(q)?['饮品','零食']:[]
        const options=names.map(name=>db.categories.find(c=>c.book==='p' && c.kind==='out' &&
          c.parent && c.name===name)).filter(Boolean)
        if(options.length) suggestions='<p class="fine">按买的东西选，店名可写在备注里。</p>'+
          options.map(c=>choice('quick:'+c.id,null,c.name,false,cat(c.parent).name)).join('')
      }
      return '<div class="category-results">'+(results||suggestions||empty('没有找到相关分类'))+'</div>'
    }
    return '<div class="catalog" style="--rows:'+Math.max(7,parents.length)+'">'+
      '<div class="catalog-roots">'+parents.map(c=>btn('choose:'+c.id,esc(c.name),c.id===pickerRoot?'current':'')).join('')+'</div>'+
      '<div class="catalog-children">'+childOptions()+'</div>'+
      btn('newRoot',icon('plus',16)+'一级分类','new-category')+
      btn('newChild',icon('plus',16)+'二级分类','new-category')+'</div>'
  }
  function childOptions() {
    const children=cats(draft.kind,pickerRoot)
    const option=(id,name,hint='')=>{
      const selected=draft.category===pickerRoot && (draft.subcategory||'')===id
      return btn('child:'+id,'<span>'+esc(name)+(hint?'<small>'+esc(hint)+'</small>':'')+'</span>'+
        (selected?icon('check',19):''),selected?'selected':'',name+(selected?'，已选':''))
    }
    return children.map(c=>option(c.id,c.name,L.pickerHint(c))).join('')+
      option('','未细分',children.length?'只记这一大类':'')
  }
  function categoryPicker(root) {
    const current=cat(root)
    pickerRoot=current && current.kind===draft.kind ? root : cats(draft.kind)[0].id
    show('picker',L.kinds[draft.kind]+'分类',
      '<label class="field">'+icon('search',20)+
      '<input id="cat-query" type="search" placeholder="'+(draft.kind==='out'?'搜分类或物品，如咖啡、硬盘':'搜索收入分类')+'" maxlength="24"></label>'+
      '<div id="cat-options">'+categoryOptions()+'</div>','close',btn('manage','管理','sheet-action'))
    centerSelection()
  }
  function centerSelection() {
    for(const el of sheet.querySelectorAll('.catalog-roots .current,.catalog-children .selected')) {
      el.parentNode.scrollTop=Math.max(0,el.offsetTop-(el.parentNode.clientHeight-el.offsetHeight)/2)
    }
  }
  function chooseRoot(id) {
    if(id===pickerRoot) return
    const old=$('.catalog-roots .current')
    const current=sheet.querySelector('[data-act="choose:'+id+'"]')
    pickerRoot=id
    old.classList.remove('current')
    current.classList.add('current')
    const right=$('.catalog-children')
    right.innerHTML=childOptions()
    right.scrollTop=0
    const selected=right.querySelector('.selected')
    if(selected) right.scrollTop=Math.max(0,selected.offsetTop-(right.clientHeight-selected.offsetHeight)/2)
    const direction=Math.sign(current.offsetTop-old.offsetTop)
    motion.play(old,[{color:'white',backgroundColor:'#073d42'},{color:'#4a6262',backgroundColor:'transparent'}],155)
    motion.play(current,[{color:'#4a6262',backgroundColor:'transparent'},{color:'white',backgroundColor:'#073d42'}],155)
    motion.reveal(right,0,12*direction,185)
  }
  function chooseCategory(id) {
    const c=cat(id)
    draft.category=c.parent||c.id
    draft.subcategory=c.parent?c.id:''
    if(sheet.open) close()
    render()
    motion.reveal($('.category-field b, .grid .selected'),0,5)
  }
  function editor() {
    const d=draft, personal=book==='p'
    const c=cat(d.category), sub=d.subcategory && cat(d.subcategory)
    const categoryButton=btn('pickCategory','<span>分类</span>'+icon('tag',20)+'<b>'+esc(c.name)+(sub?' · '+esc(sub.name):'')+'</b>'+icon('chevron-right',18),'category-field')
    const companyCats=personal?'':'<div class="split"><h2>分类</h2>'+btn('manage','管理'+icon('chevron-right',16),'subtle')+'</div>'+
      '<div class="grid">'+cats(d.kind).map(item=>btn('choose:'+item.id,esc(item.name),item.id===d.category?'selected':'')).join('')+'</div>'
    return menuHeader((d.id?'编辑':d.paymentId?'确认支出':'记一笔')+' · '+bookName(),'back',d.id?tool('delete','trash','删除这笔账'):'')+
      '<div class="editor'+(personal?' personal':'')+'">'+(d.paymentId?
        '<div class="pay-source">'+icon('receipt',21)+channelName(d.channel)+' · 支出提醒<span>'+paymentTime(d.created)+'</span></div>'+
        '<div id="payment-matches"></div>':
        switcher(L.kinds,d.kind,'type'))+
      '<div class="edit-money"><div class="split"><span>'+(L.refunded(d)?'原支出':L.kinds[d.kind])+'金额</span>'+btn('clear','清空','clear','清空金额')+'</div>'+
      '<div class="amount"><span class="cash">¥</span><strong class="cash" id="amount"></strong></div></div>'+
      (personal?'':companyCats)+'<div class="fields">'+(personal?categoryButton:'')+
      '<label class="date-field"><span>日期</span>'+icon('calendar',20)+'<span id="day-label">'+dateLabel(d.date)+'</span>'+icon('chevron-right',18)+
      '<input aria-label="记账日期" id="date" type="date" min="1900-01-01" max="2199-12-31" value="'+d.date+'"></label>'+
      '<label><span>备注</span>'+icon('notes',20)+'<input id="note" placeholder="写点备注（选填）" maxlength="128" value="'+esc(d.note)+'"></label></div>'+
      (personal && d.id && d.kind==='out' && byID(d.id).kind==='out' ?
        btn('refund',icon('receipt-refund',21)+(L.refunded(d)?'已退 '+amount(L.refunded(d))+' · 实付 '+amount(L.net(d)):'登记退款')+
          icon('chevron-right',17),'refund-link'):personal?recentStrip(d.kind):'')+'</div>'+
      '<div class="dock">'+keypad()+'<div class="actions">'+(d.paymentId?btn('back','稍后再记','secondary'):
        !d.id?btn('again','再记一笔','secondary'):'')+
      btn('save',d.id?'保存修改':d.paymentId?'确认入账':'完成','primary','保存到'+bookName())+'</div></div>'
  }
  function key(k) {
    let s=draft.input
    const term=s.split(/[+-]/).pop()
    if(k==='del') s=s.slice(0,-1)
    else if(k==='=') {
      const n=L.calculate(s)
      if(!n) return toast('请检查算式，金额应大于零')
      s=L.decimal(n)
    } else if(k==='+' || k==='-') {
      if(!s) return
      s=s.replace(/[+-]$/,'')+k
    } else if(k==='.') {
      if(!term.includes('.')) s+=term?'.':'0.'
    } else if (/^(\d|00)$/.test(k)) {
      const [major,minor]=term.split('.')
      const width=minor===undefined?11-major.length:2-minor.length
      if(width===0) return
      const digits=k.slice(0,width)
      if(term==='0') s=s.slice(0,-1)
      s+=(!term || term==='0') && digits==='00'?'0':digits
    }
    if(s.length>32) return toast('请先按等号计算')
    draft.input=s
    const display=$('#amount')
    display.textContent=s||'0.00'
    display.style.fontSize=''
    fitCash([display])
    display.scrollLeft=display.scrollWidth
    $('.clear').style.visibility=s?'visible':'hidden'
    if(draft.paymentId) refreshExpenseMatches()
    if(k==='=') motion.reveal(display,0,5)
  }
  function submit(again=false) {
    const {input,paymentId,...e}=draft
    const now=Date.now(), cents=L.calculate(input)
    if(!cents) return toast(/[+-]/.test(input)?'请检查算式，金额应大于零':'请输入大于零的金额')
    if(!L.validDay(e.date)) return toast('请选择有效日期')
    if(cents<L.refunded(e)) return toast('原支出不能小于已退款金额')
    if(e.refunds?.some(r=>r.date<e.date)) return toast('支出日期不能晚于退款日期')
    const entry={...e,id:e.id||L.uid(),created:e.created||now,updated:now,cents,note:e.note.trim()}
    const moved=e.id && byID(e.id).date.slice(0,7)!==e.date.slice(0,7)
    const rows=e.id?db.entries.map(x=>x.id===e.id?entry:x):[entry,...db.entries]
    if(save({entries:rows},paymentId)) {
      if (!e.id) {period=e.date.slice(0,7);tab='home';scrollBeforeEdit=0}
      if(again && !e.id && !paymentId) {
        draft={...e,input:'',note:''}
        original=JSON.stringify(draft)
      } else draft=null
      render(scrollBeforeEdit)
      if(draft) motion.reveal($('.amount'),0,8)
      else motion.highlight(page.querySelector('[data-act="edit:'+entry.id+'"]'))
      toast((moved?'已移至'+title(e.date):e.id?'已更新':'已记入')+' · '+bookName())
    }
  }
  let clearSheet, inSettings=false
  // These sheets can also open from the editor, a notification, or the restore prompt.
  const settingsChild=()=>inSettings && (['payments','sync'].includes(modal) ||
    (modal==='manage' && !categoryParent))
  function show(name,heading,html,backTo='close',action='') {
    clearTimeout(clearSheet)
    modal=name
    const up=settingsChild()?tool('back','chevron-left','返回设置'):
      ['logs','noticeDetail','paymentRules','refundPicker','payment','compareChild'].includes(name) || (name==='refund' && refund?.payment) ? tool('back','chevron-left','返回'):''
    const level={manage:categoryParent?3:2,category:4,deleteCategory:4,sync:2,payments:2,payment:3,logs:3,noticeDetail:4,paymentRules:3,clearLogs:4,refundPicker:3,refund:4,undoRefund:5,pairForm:3,confirm:2,compareChild:2}[name]||1
    motion.sheetChange(sheet,level,()=>{
      sheet.dataset.modal=name
      sheet.innerHTML='<div class="sheet-top">'+up+'<h2 id="sheet-title">'+esc(heading)+'</h2>'+action+tool(backTo,'x','关闭')+'</div><div class="sheet-body">'+html+'</div>'
      if(!sheet.open) sheet.showModal()
      sheet.scrollTop=0
    })
  }
  function close() {
    modal=''
    inSettings=false
    const code=$('#code')
    if(code) code.value=''
    sheet.close()
    // Keep the contents visible during the native dialog's exit transition.
    clearSheet=setTimeout(()=>{if(!sheet.open) sheet.replaceChildren()},230)
  }
  function choice(act,glyph,name,selected=false,hint='') {
    return btn(act,(glyph?icon(glyph,23):'')+'<span>'+esc(name)+(hint?'<small>'+esc(hint)+'</small>':'')+'</span>'+
      icon(selected?'check':'chevron-right',19),'choice'+(selected?' current':''))
  }
  function bookMenu() {
    const option=(id,glyph)=>{
      const current=id===book
      return btn('book:'+id,icon(glyph,23)+'<span>'+L.books[id]+'</span>'+
        (current?icon('check',22):''),
        'choice'+(current?' current':''),L.books[id]+(current?'，当前账本':''))
    }
    show('books','切换账本','<div class="menu-list">'+option('p','wallet')+option('c','building')+'</div>')
  }
  function settingsMenu() {
    inSettings=true
    const s=sync()
    const recognition=inbox.error?'读取失败':!inbox.allowed?'未开启':!inbox.connected?'等待连接':
      book==='p' && inbox.items.length?inbox.items.length+' 笔待确认':'已开启'
    const paymentHint=(book==='p'?'微信、支付宝':'个人账')+' · '+recognition
    const local=choice('manage','tag','分类管理',false,bookName())+
      (native?.paymentStatus?choice('payments','receipt','自动记账',false,paymentHint):'')
    const device=native?choice('sync','cloud','家庭同步',false,
      s.busy?s.message:s.needsRestore?'请恢复账本':s.attention?'需要检查':!s.paired?'仅保存在手机':s.pending?'有变更待同步':s.lastSync?'已同步':'已配对'):''
    show('settings','设置','<div class="menu-list">'+local+'</div>'+
      (device?'<div class="menu-list">'+device+'</div>':''))
  }
  // Android keeps pending items outside the synced ledger. There is no raw notification
  // or externally supplied amount here, only a lookup in the private pending list.
  const payShortcuts=['p-out-bowl-chopsticks-meal','p-out-car-parking','p-out-ticket','p-out-bolt']
  const paymentDay=d=>L.day(d)===today()?'今天':title(L.day(d)) + d.getDate()+'日'
  const paymentTime=time=>{
    const d=new Date(time)
    return paymentDay(d)+' '+L.two(d.getHours())+':'+L.two(d.getMinutes())
  }
  function loadPayments() {
    if(!native?.paymentStatus) return
    try { inbox=JSON.parse(native.paymentStatus()) }
    catch { inbox={items:[],error:true} }
  }
  const payKind=item=>item.kind==='refund'?'退款':item.kind==='expense'?'支出':'通知线索'
  function paymentsMenu() {
    const {items,allowed,connected,alerts,error,monitor,running}=inbox
    const resident=allowed && native?.setPaymentMonitor?
      '<div class="monitor"><button type="button" data-act="monitor" role="switch" aria-checked="'+!!monitor+'">'+
      '后台常驻<small>'+(monitor?(running?'运行中':'尚未运行'):'已关闭')+'</small><span aria-hidden="true"></span></button>'+
      '<p>'+(monitor&&!running?'系统尚未启动常驻服务。可关闭后重新开启。':
      '用一条静音通知保持后台接收，可能略增耗电。点通知可补记一笔。')+'</p></div>':''
    const list=items.map(item=>btn('review:'+item.id,
      icon(item.kind==='refund'?'receipt-refund':'receipt',23)+'<span>'+channelName(item.channel)+' · '+payKind(item)+
      '<small>'+paymentTime(item.time)+'</small></span><b class="cash">'+amount(item.cents)+'</b>'+
      icon('chevron-right',17),'payment-row')).join('')
    show('payments','自动记账',
      '<div class="menu-list">'+choice('logs','clock','监听日志',false,'近 7 天')+
      choice('paymentRules','book','识别规则',false,'查看示例')+'</div>'+
      (items.length?'<h3 class="inbox-title">待确认 · '+items.length+' 笔</h3><div class="payment-list">'+list+'</div>':'')+
      (error?'<p>无法读取待确认记录，请稍后重试。</p>':
      '<section class="pay-info"><h3>'+icon('receipt',22)+'微信、支付宝'+
      '<small>'+(allowed?connected?'已连接':'等待系统连接':'未开启')+'</small></h3>'+
      '<p>支付后选分类，退款时选原支出。确认后才会记入个人账。</p>'+resident+
      (allowed?btn('access','管理通知使用权','secondary'):btn('access','开启通知使用权','primary'))+
      (allowed&&!alerts?'<p>允许「记账」发送通知，支付后可直接点提醒选分类。</p>'+btn('alerts','允许发送提醒','primary'):'')+
      (allowed&&alerts?btn('alerts','管理记账提醒','plain-wide'):'')+'</section>')+
      '<p class="fine">系统授权涵盖其他应用的通知。「记账」只处理微信和支付宝的支付、退款提醒。重连或打开应用时会补查通知栏中近 24 小时的提醒。待确认保留到你处理为止，清空日志不会删除。</p>')
    fitCash(sheet.querySelectorAll('.cash'))
  }
  function paymentRules() {
    const rule=(glyph,title,example,detail)=>'<section><h3>'+icon(glyph,20)+title+'</h3>'+
      (example?'<div class="rule-example">'+example+'</div>':'')+'<p>'+detail+'</p></section>'
    show('paymentRules','识别规则',
      '<div class="payment-rules">'+
      rule('receipt','支付宝 · 交易提醒','你有一笔<b>26.80元</b>的支出，点击领5元红包。',
        '只提取支出金额 26.80 元，忽略后面的红包。也支持「您有一笔」和「点击领取」。')+
      rule('bolt','支付宝 · 碰一下','碰一下支付成功，实付 <b>18.60 元</b>',
        '需要支付宝发出明确付款成功、金额唯一的系统通知。只有碰一碰结果页时，可点常驻通知补记。')+
      rule('messages','微信 · 微信支付','已支付<b>¥18.60</b>',
        '短通知只写「你收到了一条消息」时，会核对展开内容或单条消息。需要明确金额和支付成功提示或凭证，内容冲突时不提醒。')+
      rule('receipt-refund','退款 · 选择原支出','退款到账，退款金额<b>¥6.00</b>',
        '退款成功或到账且金额明确，才提示选择原支出。申请中或处理中只留日志。')+
      rule('shield-check','什么时候不提醒','',
        '交易失败、取消或金额有歧义时，不生成待确认。未识别的支付提醒可在监听日志查看原文。验证码、支付密码等敏感通知直接跳过。')+'</div>'+
      '<p class="fine">示例均为虚构。只处理微信和支付宝的系统通知，确认后才会改动个人账。</p>')
  }
  const logClock=time=>{
    const d=new Date(time)
    return [d.getHours(),d.getMinutes(),d.getSeconds()].map(L.two).join(':')
  }
  function logTiming(item) {
    const {postedAt,receivedAt,alertedAt,alert,replayed}=item
    if(!receivedAt || !postedAt) return {label:paymentDay(new Date(item.time))+' '+logClock(item.time),html:'<small>旧版记录 · 未记录接收时间</small>'}
    const posted=new Date(postedAt)
    const stamp=time=>(L.day(new Date(time))===L.day(posted)?'':paymentDay(new Date(time))+' ')+logClock(time)
    const step=(label,value)=>'<div><small>'+label+'</small><span>'+value+'</span></div>'
    const delay=receivedAt-postedAt
    const seconds=Math.floor(delay/1000)
    const elapsed=delay<0?'时间有偏差':delay<1000?'不到 1 秒':
      seconds<60?(delay/1000).toFixed(1).replace(/\.0$/,'')+' 秒':
      Math.floor(seconds/60)+' 分'+(seconds%60?' '+seconds%60+' 秒':'')
    const status={disabled:'提醒已关闭',failed:'提交失败',quiet:'仅待确认'}[alert] || (item.cents?'无发送记录':'未发送')
    const label=paymentDay(posted)+' · '+(replayed?'补查间隔 ':'接收用时 ')+elapsed
    const html='<div class="log-timing">'+step('系统发布',stamp(postedAt))+step('记账收到',stamp(receivedAt))+
      step('提交提醒',alert==='sent' && alertedAt?stamp(alertedAt):status)+'</div>'
    return {label,html}
  }
  let logScroll=0
  function noticeDetail(id) {
    let item, original
    try {
      item=JSON.parse(native.paymentLogs()).find(row=>row.id===id && row.hasNotice)
      if(item) original=JSON.parse(native.paymentNotice(id))
    } catch {}
    if(!original) {
      paymentLogs()
      return toast('这条通知已清理或无法读取')
    }
    logScroll=sheet.scrollTop
    const fields=[['title','标题'],['text','正文'],['expanded','展开正文'],['message','单条消息'],['line','附加行'],['ticker','滚动提示']]
    const rows=fields.filter(([key])=>key==='title' || key==='text' ||
      (original[key] && original[key]!==original.text))
    const content=rows.map(([key,label])=>'<div><dt>'+label+'</dt><dd dir="auto" data-field="'+key+'"></dd></div>').join('')
    const now=original.currentCents?'<p class="notice-match">按当前规则可识别为'+
      payKind({kind:original.currentKind})+' '+amount(original.currentCents)+'，仅供核对，未入账。</p>':''
    const date=new Date(item.postedAt||item.time)
    show('noticeDetail','通知原文','<section class="notice-card"><div class="split"><h3>'+
      channelName(item.channel)+'</h3><small>'+paymentDay(date)+' · '+logClock(date)+'</small></div>'+
      '<dl>'+content+'</dl><div class="notice-reason"><b>当时未识别的原因</b><p>'+esc(item.reason||'未匹配交易格式')+
      '</p></div>'+now+'</section>'+
      '<div class="refund-fields"><label class="field">核对金额<input id="review-value" inputmode="decimal" maxlength="14" placeholder="填写实际金额"></label></div>'+
      '<p class="fine">请先确认交易已完成。下一步会转为待确认并清除原文，核对后才会入账。</p>'+
      '<div class="confirm">'+btn('reviewRefund:'+id,'登记退款','secondary')+btn('reviewExpense:'+id,'补记支出','primary')+'</div>')
    // Keep arbitrary text out of HTML and preserve the original line breaks.
    for(const el of sheet.querySelectorAll('[data-field]'))
      el.textContent=original[el.dataset.field]||'（空）'
  }
  function reviewNotice(id,kind) {
    if(modal!=='noticeDetail' || !sheet.open) return
    if(sync().needsRestore) return toast('请先在家庭同步中恢复已有账本')
    const cents=L.cents($('#review-value').value.trim())
    if(!cents) return toast('请核对并填写实际金额')
    if(!native.reviewPayment(id,kind,cents)) return toast('未能转为待确认，请检查通知是否已处理或清理')
    loadPayments()
    if(book==='p' && tab==='home' && !draft) render(page.scrollTop)
    paymentsMenu()
    openPayment(id)
  }
  function paymentLogs() {
    let logs
    try { logs=JSON.parse(native.paymentLogs()) } catch {}
    const labels={pending:'待确认',saved:'已登记',matched:'已有流水',ignored:'已忽略',unknown:'未识别'}
    const items=logs?.filter(item=>logFilter==='all' || item.channel===logFilter)
    const html=items?.map(item=>{
      const timing=logTiming(item)
      return '<article class="log-item"><div class="split"><b>'+channelName(item.channel)+' · '+payKind(item)+'</b>'+
        (item.cents?'<strong class="cash">'+amount(item.cents)+'</strong>':
          item.hasNotice?btn('noticeDetail:'+item.id,'查看原文'+icon('chevron-right',16),'notice-link'):
          '<small>仅有摘要</small>')+'</div>'+
        '<p>'+esc(item.summary)+'</p>'+(item.reason?'<div class="log-reason">'+esc(item.reason)+'</div>':'')+
        '<div class="split"><small>'+timing.label+
        '</small><small class="log-state '+item.state+'">'+labels[item.state]+'</small></div>'+
        timing.html+'</article>'
    }).join('')
    const scroll=modal==='logs'?sheet.scrollTop:modal==='noticeDetail'?logScroll:0
    show('logs','监听日志',switcher({all:'全部',wechat:'微信',alipay:'支付宝'},logFilter,'logFilter')+
      '<p class="fine">本机保留近 7 天最新的 100 条记录。未识别的支付通知可查看原文，旧记录和仅命中关键词的消息只留摘要。</p>'+
      (html?'<div class="log-list">'+html+'</div>':empty(logs?'暂无相关通知':'暂时无法读取日志'))+
      (logs?.length?btn('clearLogs','清空日志','plain-wide'):''))
    sheet.scrollTop=scroll
    fitCash(sheet.querySelectorAll('.cash'))
  }
  const entryTitle=e=>[cat(e.category).name,cat(e.subcategory)?.name,e.note].filter(Boolean).join(' · ')
  const entryInfo=e=>[e.date,channelName(e.channel)||'手动记录'].join(' · ')
  function refundOptions(item) {
    const day=L.day(new Date(item.time))
    const score=e=>(e.channel===item.channel?2:0)+(L.net(e)===item.cents?1:0)
    const rows=L.list(db,'p','',{kind:'out',query:refundQuery})
      .filter(e=>e.date<=day && L.net(e)>=item.cents)
      .sort((a,b)=>score(b)-score(a))
    if(!rows.length) return '<p class="fine">'+(refundQuery?'没找到匹配的支出，换个关键词试试。':
      '暂无可匹配的个人支出。可先补记原支出，再回来处理退款。')+'</p>'
    return rows.slice(0,refundLimit).map(e=>btn('refundEntry:'+e.id,
      '<span><b>'+esc(entryTitle(e))+'</b><small>'+entryInfo(e)+'</small>'+
      '<small>原支出 '+amount(e.cents)+' · 已退 '+amount(L.refunded(e))+'</small></span>'+
      '<strong class="cash"><small>可退</small>'+amount(L.net(e))+'</strong>'+icon('chevron-right',17),'payment-row refund-option')).join('')+
      (rows.length>refundLimit?btn('refundMore','查看更多','plain-wide'):'')
  }
  function refundPicker(payment) {
    refund={payment}
    show('refundPicker','选择原支出',
      '<section class="pay-card"><div>'+channelName(payment.channel)+' · 退款<span>'+paymentTime(payment.time)+
      '</span></div><strong class="cash">'+amount(payment.cents)+'</strong></section>'+
      duplicateHint(payment)+
      '<p class="fine">仅列出退款当天及之前、剩余可退金额足够的个人支出。请核对原单。</p>'+
      '<label class="field">'+icon('search',19)+'<input id="refund-query" type="search" placeholder="搜索分类、备注或渠道" value="'+esc(refundQuery)+'"></label>'+
      '<div class="payment-list" id="refund-results">'+refundOptions(payment)+'</div>'+
      '<div class="confirm">'+btn('ignorePay:'+payment.id,'忽略','secondary')+btn('back','稍后处理','primary')+'</div>')
    fitCash(sheet.querySelectorAll('.cash'))
  }
  function refundForm(entry,payment) {
    refund={entry,payment}
    const left=L.net(entry)
    const date=payment?L.day(new Date(payment.time)):entry.date>today()?entry.date:today()
    const previous=(entry.refunds||[]).slice().reverse().map(r=>
      '<div class="refund-record"><span>'+r.date+(channelName(r.channel)?' · '+channelName(r.channel):'')+
      '</span><b class="cash">'+amount(r.cents)+'</b>'+btn('undoRefund:'+r.id,'撤销','subtle')+'</div>').join('')
    const duplicate=payment && duplicateHint(payment,date)
    show('refund',payment?channelName(payment.channel)+'退款确认':left?'登记退款':'退款明细',
      '<div class="refund-summary"><b>'+esc(entryTitle(entry))+'</b><small>'+entryInfo(entry)+'</small>'+
      '<div class="split"><span>原支出 '+amount(entry.cents)+'</span><span>已退 '+amount(L.refunded(entry))+'</span><span>可退 '+amount(left)+'</span></div></div>'+
      (left?'<div class="refund-fields"><div class="field"><label for="refund-value">退款金额</label><input id="refund-value" inputmode="decimal" maxlength="14" placeholder="0.00" value="'+
        (payment?L.decimal(payment.cents):'')+'"'+(payment?' readonly':'')+'>'+
        (payment?'':btn('refundAll','全退','subtle'))+'</div>'+
        '<label class="field"><span>退款日期</span><input id="refund-day" type="date" min="'+entry.date+'" max="2199-12-31" value="'+date+'"></label></div>':'')+
      (payment?'<div id="refund-matches">'+duplicate+'</div>':'')+
      '<p class="fine">退款从原支出月份扣减，不计入收入。这里只记账，不会发起实际退款。</p>'+
      (left?btn('saveRefund',duplicate?'仍记新的一笔':'确认登记','primary'):'')+
      (!payment && previous?'<h3 class="inbox-title">已退 '+amount(L.refunded(entry))+'</h3><div class="menu-list">'+previous+'</div>':''))
    fitCash(sheet.querySelectorAll('.cash'))
  }
  function updateRefund(remove=false) {
    const {entry,payment,undo}=refund
    let next
    try {
      next=remove?L.removeRefund(entry,undo):L.addRefund(entry,{
        id:L.uid(),cents:payment?.cents||L.cents($('#refund-value').value.trim()),
        date:$('#refund-day').value,created:Date.now(),channel:payment?.channel
      })
    } catch(error) {toast(error.message);return}
    next.updated=Date.now()
    if(!save({entries:db.entries.map(e=>e.id===next.id?next:e)},payment?.id)) return
    close();draft=null
    if(payment) {
      book='p';tab='home';period=entry.date.slice(0,7);rowLimit=pageSize
      const index=L.list(db,book,period).findIndex(e=>e.id===entry.id)
      rowLimit=Math.max(pageSize,index+1)
    }
    render(payment?0:scrollBeforeEdit)
    const row=page.querySelector('[data-act="edit:'+entry.id+'"]')
    if(payment) row?.scrollIntoView({block:'nearest'})
    motion.highlight(row)
    toast(remove?'已撤销退款记录':'已登记退款 · 实付 '+amount(L.net(next)))
  }
  function duplicateHint(item,date=L.day(new Date(item.time)),cents=item.cents) {
    if(!date || !cents) return ''
    const rows=[], isRefund=item.kind==='refund'
    for(const e of db.entries) {
      if(e.book!=='p' || e.kind!=='out') continue
      for(const record of isRefund ? e.refunds||[] : [e]) {
        if(record.cents!==cents || record.date!==date) continue
        const details=entryInfo(record)+(isRefund?' · 原单 '+e.date+' '+amount(e.cents):'')
        rows.push('<div><b>'+esc(entryTitle(e))+'</b><small>'+details+'</small></div>')
      }
    }
    if(!rows.length) return ''
    return '<section class="pay-matches"><div class="split"><b>同日同额'+payKind(item)+' · '+rows.length+' 笔</b>'+
      '<strong>'+amount(cents)+'</strong></div><div class="matched-rows">'+rows.join('')+'</div>'+
      btn('markPay:'+item.id,'这笔已记','secondary')+'</section>'
  }
  function refreshExpenseMatches() {
    const item=inbox.items.find(p=>p.id===draft.paymentId)
    if(!item) return
    const matches=duplicateHint(item,draft.date,L.calculate(draft.input))
    $('#payment-matches').innerHTML=matches
    const button=page.querySelector('[data-act="save"]')
    button.textContent=matches?'仍记新的一笔':'确认入账'
    button.setAttribute('aria-label',button.textContent)
  }
  function finishPayment(id,recorded) {
    if(!(recorded?native.markPaymentRecorded(id):native.dismissPayment(id)))
      return toast('未能处理这条提醒，请稍后重试')
    loadPayments()
    const editing=draft?.paymentId===id
    if(editing) draft=null
    if(book==='p' && tab==='home' && !draft) render(editing?0:page.scrollTop)
    if(inbox.items.length && !editing) paymentsMenu()
    else if(sheet.open) close()
    toast(recorded?'已处理提醒，原流水保持不变':'已忽略，未记入账本')
  }
  function paymentReview(item) {
    const choices=payShortcuts.map(cat).filter(c=>c?.book==='p' && c.kind==='out')
    show('payment','支出待确认',
      '<section class="pay-card"><div>'+channelName(item.channel)+'<span>'+paymentTime(item.time)+'</span></div>'+
      '<strong class="cash">'+amount(item.cents)+'</strong></section>'+
      duplicateHint(item)+
      '<div class="pay-options">'+choices.map(c=>btn('payCat:'+item.id+','+c.id,
        icon(c.icon,27)+'<span>'+esc(c.name)+'</span>','',c.name)).join('')+'</div>'+
      '<div class="confirm">'+btn('ignorePay:'+item.id,'忽略','secondary')+
      btn('payCat:'+item.id,'其他分类','primary')+'</div>')
    fitCash(sheet.querySelectorAll('.cash'))
  }
  function openPayment(id,category) {
    const item=inbox.items.find(p=>p.id===id)
    if(!item) { toast('这条提醒已处理或已过期'); return }
    if(sync().needsRestore) { syncMenu(); return }
    if(draft?.paymentId===id) return
    if((draft && JSON.stringify(draft)!==original) ||
       (sheet.open && !['payments','payment','books','settings'].includes(modal))) {
      toast('已保留当前编辑，稍后可在「自动记账」中确认')
      return
    }
    if(item.kind==='refund') {
      refundQuery='';refundLimit=pageSize
      return refundPicker(item)
    }
    if(category===undefined) return paymentReview(item)
    const preset=cat(category)
    if(category && (!preset || preset.book!=='p' || preset.kind!=='out')) {
      paymentReview(item)
      toast('原分类不可用，请重新选择')
      return
    }
    startPersonalEntry(category,item)
    if(!category) categoryPicker(draft.category)
  }
  function paymentsChanged(initial=false) {
    const previous=inbox
    if(!initial) loadPayments()
    const route=native?.takePayment?.()
    if(!initial && !draft && book==='p' && tab==='home' && previous.items.length!==inbox.items.length)
      render(page.scrollTop)
    if(route) {
      const [mode,id]=route.split('/')
      openPayment(id,mode==='meal'?payShortcuts[0]:undefined)
    } else if(modal==='logs') paymentLogs()
    else if(modal==='payments' && JSON.stringify(inbox)!==JSON.stringify(previous)) paymentsMenu()
    else if(modal==='settings' && JSON.stringify(inbox)!==JSON.stringify(previous)) settingsMenu()
  }
  function syncMenu() {
    const s=sync()
    const heading=s.busy?s.message:s.needsRestore?'服务器已有账本':s.attention?'同步需要检查':!s.paired?'仅保存在手机':
      s.pending?'已存手机 · 待同步':s.lastSync?'已同步':'已配对'
    const stamp=s.lastSync?new Date(s.lastSync).toLocaleString('zh-CN',{hour12:false}):''
    let detail=s.message
    if(s.busy) detail='请保持家庭 Wi-Fi 连接。'
    else if(s.message==='尚未配对') detail='连上家里的 Wi-Fi，输入服务器地址和一次性配对码。'
    else if(s.message==='服务器有账本，等待恢复') detail='请先恢复已有账本，再用这台手机记账。'
    else if(s.message==='已同步' || s.message==='已在本机保存，等待同步') detail='出门离线记账，连上家里的 Wi-Fi 后自动同步。'
    if(s.overdue && !s.busy) detail='有变更已在手机等待超过 24 小时。'+detail
    show('sync','家庭同步','<section id="sync-info" role="status"><h3>'+icon(heading==='已同步'?'check':s.attention?'alert-circle':'cloud',23)+
      esc(heading)+'</h3><p>'+esc(detail)+'</p>'+
      (s.paired && s.server?'<small>家庭服务器<b>'+esc(s.server)+'</b></small>':'')+
      (stamp?'<small>上次同步<b>'+esc(stamp)+'</b></small>':'')+'</section>'+
      (s.busy?'':s.needsRestore?
        btn('restore','从服务器恢复账本','primary')+btn('pairForm','重新配对','plain-wide'):s.paired?
          btn('syncNow','立即同步','primary')+btn('pairForm','重新配对','plain-wide'):
          pairFields())+
      '<p class="fine">首次同步个人账和公司账，以后只传分类、流水和退款的变更，包括删除。待确认的支付和监听日志只留在手机。</p>'+
      '<p class="fine">卸载或清除数据后，未同步的记录无法找回。</p>')
  }
  function pairFields() {
    return '<label class="row-field">服务器地址<input id="host" placeholder="例如 192.168.1.20:9443" autocomplete="off" maxlength="40"></label>'+
      '<label class="row-field">一次性配对码<input id="code" type="password" placeholder="粘贴服务器生成的配对码" autocomplete="off" maxlength="100"></label>'+
      btn('pair','配对','primary')
  }
  window.onSyncChanged = () => {
    syncIndicator()
    if(modal==='sync' && (!$('#host') || sync().paired || sync().busy)) syncMenu()
    else if(modal==='settings') settingsMenu()
    else if(modal==='sync' && $('#sync-info p')) $('#sync-info p').textContent=sync().message
  }
  window.onLedgerRestored = () => {
    close()
    if (!read()) return
    draft=null;book='p';period=month();tab='home';render()
    toast('已从服务器恢复账本')
  }
  let yearToShow
  function picker(year) {
    const searching=tab==='search'
    const selected=searching?searchPeriod:period
    if(year===undefined) year=Number((selected || period).slice(0,4))
    yearToShow=Math.max(1900,Math.min(2199,year))
    const annualMode=annual && tab==='stats'
    const head='<div class="year-select">'+tool('prev','chevron-left','上一年')+'<b>'+yearToShow+'年</b>'+tool('next','chevron-right','下一年')+'</div>'
    const scopes=searching?'<div class="search-scopes">'+
      btn('chooseYear',yearToShow+' 全年',selected===String(yearToShow)?'primary':'secondary')+
      btn('searchAll','全部时间',selected===''?'primary':'secondary')+'</div>':''
    show('period',searching?'搜索时间':annualMode?'选择年份':'选择月份',head+scopes+(annualMode?btn('chooseYear','查看全年','primary'):
      '<div class="months">'+Array.from({length:12},(_,i)=>{
        const m=yearToShow+'-'+L.two(i+1)
        return btn('month:'+m,(i+1)+'月',m===selected?'chosen':'')
      }).join('')+'</div>')+btn('month:'+month(),annualMode?'回到今年':'回到本月','plain-wide'))
  }
  function manage() {
    const parent=cat(categoryParent)
    const group=cats(categoryKind,categoryParent)
    const header=parent?parent.name+' · 二级分类':'分类管理'
    const row=c=>{
      const sub=!parent && book==='p'
      const label='<span>'+esc(c.name)+'</span>'+(c.pinned?'<small>置顶</small>':'')
      const name=sub?btn('children:'+c.id,label+icon('chevron-right',15),'category-name',c.name+'的二级分类'):
        '<div class="category-name">'+label+'</div>'
      const edit=btn('changeCat:'+c.id,'编辑','edit-category','编辑'+c.name)
      return '<div class="category-row">'+name+edit+btn('deleteCat:'+c.id,'删除','delete-category','删除'+c.name)+'</div>'
    }
    show('manage',header,(parent?'':switcher(L.kinds,categoryKind,'catKind'))+
      '<div class="group-list">'+(group.map(row).join('')||'<p>还没有二级分类</p>')+
      '</div>'+btn('changeCat',icon('plus',18)+(parent?'新增二级分类':book==='p'?'新增一级分类':'新增分类'),'primary'))
    $('.group-list').scrollTop=categoryScroll.get(categoryKind+':'+categoryParent)||0
  }
  let removingID, moveTarget
  function deletionDialog() {
    const c=cat(removingID)
    const {ids,count,targets,blocked}=L.deletionPlan(db,c.id)
    if(blocked) return toast(blocked)
    moveTarget=undefined
    const impact=ids.length>1?'同时删除 '+(ids.length-1)+' 个二级分类。<br>':''
    const hint=!c.parent && book==='p'?count+' 笔流水将转入所选分类的「未细分」。':'请为 '+count+' 笔流水选择去向。'
    let detail='<p>'+impact+(count?hint:'没有关联流水。')+'</p>'
    if(count) {
      const option=(id,name)=>btn('moveCat:'+id,'<span>'+esc(name)+'</span>','transfer')
      detail+='<div class="targets">'+(c.parent?option('','未细分'):'')+targets.map(item=>option(item.id,item.name)).join('')+'</div>'
    }
    const confirm=btn('confirmDeleteCat',count?'转移并删除':'确认删除','primary danger')
    show('deleteCategory','删除「'+c.name+'」？',detail+'<div class="confirm">'+btn('close','取消','secondary')+confirm+'</div>')
    const button=sheet.querySelector('[data-act="confirmDeleteCat"]')
    button.disabled=!!count
  }
  function selectTarget(id) {
    moveTarget=id
    const current=sheet.querySelector('.transfer.current')
    if(current) {
      current.classList.remove('current')
      current.querySelector('i').remove()
    }
    const chosen=sheet.querySelector('[data-act="moveCat:'+id+'"]')
    chosen.classList.add('current')
    chosen.insertAdjacentHTML('beforeend',icon('check',19))
    motion.reveal(chosen.querySelector('i'),-5,0)
    sheet.querySelector('[data-act="confirmDeleteCat"]').disabled=false
  }
  function deleteCategory() {
    const id=removingID
    const {count}=L.deletionPlan(db,id)
    let next
    try { next=L.removeCategory(db,id,moveTarget) }
    catch(error) { return toast(error.message) }
    if(!save(next)) return
    // Repair references held by the editor, including its discard baseline.
    function adjust(item) {
      if(item.category===id) {
        item.category=moveTarget || cats(item.kind)[0].id
        item.subcategory=''
      } else if(item.subcategory===id) item.subcategory=moveTarget || ''
      return item
    }
    if(draft) {
      adjust(draft)
      original=JSON.stringify(adjust(JSON.parse(original)))
    }
    if(filter===id){filter='';subFilter=undefined}
    if(subFilter===id) subFilter=undefined
    if(drill?.category===id){drill=null;if(tab==='detail') tab='stats'}
    if(drill?.subcategory===id) delete drill.subcategory
    removingID=undefined
    render(page.scrollTop)
    manage()
    toast(count?'分类已删除，已转移 '+count+' 笔流水':'分类已删除')
  }
  function changeCategory(id) {
    const parent=cat(categoryParent)
    categoryDraft=id?{...cat(id)}:{book,kind:categoryKind,pinned:false,hidden:false,name:L.suggestName(db,book,categoryKind,categoryParent)}
    if(parent) categoryDraft.parent=parent.id
    showCategory()
  }
  function showCategory() {
    const c=categoryDraft
    const header=(c.id?'编辑':'新增')+(c.parent?'二级分类 · '+cat(c.parent).name:'分类')
    show('category',header,'<label class="row-field">名称<input id="name" placeholder="输入分类名称" maxlength="12" autocomplete="off" enterkeyhint="done" value="'+esc(c.name)+'"></label>'+
      (c.id?'<label class="toggle">置顶<input id="pinned" type="checkbox" '+(c.pinned?'checked':'')+'></label>':'')+
      btn('saveCat','保存分类','primary'),'close')
    if(!c.id) {
      $('#name').focus()
      $('#name').select()
    }
  }
  function saveCategory() {
    const c={...categoryDraft, name:categoryDraft.name.trim(), id:categoryDraft.id||L.uid()}
    if(!c.name) return toast('请填写分类名称')
    if(!categoryDraft.id || (c.name!==cat(c.id).name && /^[a-f0-9]{32}$/.test(c.id))) {
      Object.assign(c,L.appearance(c.name,c.kind,cat(c.parent)))
    }
    if(c.parent && c.name==='未细分') return toast('请换一个二级分类名称')
    if(cats(c.kind,c.parent).some(x=>x.name===c.name && x.id!==c.id)) return toast('这个分类已存在')
    const categories=categoryDraft.id?db.categories.map(x=>{
      if(x.id===c.id) return c
      if(x.parent===c.id && x.icon===cat(c.id).icon && x.color===cat(c.id).color) return {...x,icon:c.icon,color:c.color}
      return x
    }):[...db.categories,c]
    if(save({categories})) {
      if (draft && draft.kind===c.kind && !categoryDraft.id) {
        draft.category=c.parent||c.id
        draft.subcategory=c.parent?c.id:''
        pickerRoot=draft.category
      }
      render(page.scrollTop)
      if(quickCreate) {
        quickCreate=false
        fromPicker=false
        close()
        motion.reveal($('.category-field b'),0,5)
      } else {
        manage()
        const row=sheet.querySelector('[data-act="changeCat:'+c.id+'"]').parentElement
        const list=$('.group-list')
        list.scrollTop=Math.max(0,row.offsetTop-(list.clientHeight-row.offsetHeight)/2)
        motion.highlight(row)
      }
    }
  }
  function confirmDialog(act,heading,caption,button) {
    show('confirm',heading,'<p>'+esc(caption)+'</p><div class="confirm">'+
      btn('close','取消','secondary')+btn(act,button,'primary '+(act==='remove'?'danger':''))+'</div>')
  }
  function fitCash(elements=page.querySelectorAll('.cash')) {
    const updates=[]
    for (const el of elements) {
      const width=el.clientWidth, required=el.scrollWidth
      if (width && required>width+1) updates.push([el,parseFloat(getComputedStyle(el).fontSize)*width/required])
    }
    for (const [el,size] of updates) el.style.fontSize=Math.max(11,Math.floor(size))+'px'
  }
  function render(scroll=0) {
    const view=draft?'editing':tab==='detail' && drill.subcategory!==undefined?'child':tab
    motion.paint(page,nav,view,()=>draw(scroll))
  }
  function navTab(id,glyph,label) {
    const active=tab===id
    const mark=icon(active?glyph+'-filled':glyph,25)
    return btn(id,'<span class="tab-icon">'+mark+'</span>'+label,active?'active':'')
  }
  function draw(scroll) {
    page.className=draft?'editing':tab
    nav.hidden=!!draft || !['home','stats'].includes(tab)
    page.innerHTML=draft?editor():({home,stats,detail,search:searchView}[tab])()
    syncIndicator()
    nav.innerHTML=navTab('home','receipt','流水')+btn('add',icon('plus',29)+'记一笔','add')+navTab('stats','chart-bar','统计')
    nav.querySelector('.active')?.setAttribute('aria-current','page')
    page.scrollTop=scroll
    if(draft) key('')
    else fitCash()
  }
  function back() {
    if(sheet.open) {
      if(modal==='deleteCategory') manage()
      else if(modal==='compareChild') compareSheet()
      else if(settingsChild()) settingsMenu()
      else if(modal==='pairForm') syncMenu()
      else if(['payment','logs','paymentRules','refundPicker'].includes(modal)) paymentsMenu()
      else if(modal==='clearLogs' || modal==='noticeDetail') paymentLogs()
      else if(modal==='refund' && refund.payment) refundPicker(refund.payment)
      else if(modal==='undoRefund') refundForm(refund.entry)
      else if(modal==='category' && quickCreate) {quickCreate=false;categoryPicker(pickerRoot)}
      else if(modal==='category') manage()
      else if(modal==='manage' && categoryParent) {categoryParent='';manage()}
      else if(modal==='manage' && fromPicker) {fromPicker=false;categoryPicker(cat(pickerRoot)?pickerRoot:draft.category)}
      else close()
      return true
    }
    if(draft) {
      if(JSON.stringify(draft)!==original) confirmDialog('discard','放弃本次编辑？','尚未保存的改动会丢失。','放弃')
      else {draft=null;render(scrollBeforeEdit)}
      return true
    }
    if(tab==='home') return false
    if(tab==='detail' && drill.subcategory!==undefined){delete drill.subcategory;render(scrollBeforeChild)}
    else if(tab==='detail'){tab='stats';render(scrollBeforeDrill)}
    else {tab='home';render()}
    return true
  }
  window.handleBack=back
  function changePeriod(value) {
    const direction=value>period?1:-1
    period=value
    rowLimit=pageSize
    render()
    motion.reveal(page.querySelector('.summary'),direction*40,0,220)
    motion.reveal(page.querySelector('.ledger, .panel'),direction*22,0,220)
    if(tab==='stats') motion.chart(page)
  }
  // Horizontal swipes change the period. Keep vertical scrolling and system back gestures available.
  let swipe
  page.addEventListener('touchstart',ev=>{
    swipe=ev.touches.length===1 && ev.target.closest('.summary') ? ev.touches[0] : null
  },{passive:true})
  page.addEventListener('touchmove',ev=>{
    if(!swipe || !motion.enabled()) return
    const dx=ev.touches[0].clientX-swipe.clientX
    if(Math.abs(dx)>2*Math.abs(ev.touches[0].clientY-swipe.clientY))
      ev.target.closest('.summary').style.translate=Math.max(-52,Math.min(52,dx*.38))+'px'
  },{passive:true})
  function resetSwipe() {
    swipe=null
    const card=page.querySelector('.summary')
    if(!card?.style.translate) return
    const from=card.style.translate
    card.style.translate=''
    motion.play(card,[{translate:from},{translate:'0px'}])
  }
  page.addEventListener('touchcancel',resetSwipe,{passive:true})
  page.addEventListener('touchend',ev=>{
    if(!swipe) return
    const dx=ev.changedTouches[0].clientX-swipe.clientX
    const dy=ev.changedTouches[0].clientY-swipe.clientY
    if(Math.abs(dx)<55 || Math.abs(dx)<2*Math.abs(dy)) return resetSwipe()
    swipe=null
    const step=tab==='stats' && annual?12:1
    changePeriod(L.moveMonth(period,dx<0?step:-step))
  },{passive:true})
  function action(act,arg) {
    switch(act) {
      case 'reload': location.reload(); break
      case 'back': back();break
      case 'close': if(settingsChild() || modal==='compareChild') close();else back();break
      case 'home': case 'stats': rowLimit=pageSize;tab=act;render();break
      case 'more':
        rowLimit+=pageSize;render(page.scrollTop)
        motion.reveal(page.querySelectorAll('.entry')[rowLimit-pageSize])
        break
      case 'books': bookMenu();break
      case 'settings': loadPayments();settingsMenu();break
      case 'book':
        if(arg===book) { close();break }
        rowLimit=pageSize;book=arg;close();period=month();render();motion.reveal(page,0,12,210);break
      case 'mask': concealed=!concealed;render(page.scrollTop);motion.reveal($('.mask i'),0,3);break
      case 'period': picker();break
      case 'prev': case 'next':
        picker(yearToShow+(act==='prev'?-1:1))
        motion.reveal($('.year-select b'),act==='prev'?-12:12,0)
        break
      case 'month': case 'chooseYear': case 'searchAll':
        close()
        if(tab==='search') {
          searchPeriod=act==='searchAll'?'':act==='chooseYear'?String(yearToShow):arg
          refreshSearch()
        } else changePeriod(arg || yearToShow+period.slice(4))
        break
      case 'search':
        searchPeriod=period;searchAmounts={}
        rowLimit=pageSize;tab='search'; query=kind=filter='';subFilter=undefined;render();$('#query').focus();break
      case 'amountFilter': amountFilter();break
      case 'applyAmounts':
        try { searchAmounts=L.amountRange($('#min-amount').value,$('#max-amount').value) }
        catch(error) { toast(error.message);break }
        close();refreshSearch();break
      case 'clearAmounts': searchAmounts={};close();refreshSearch();break
      case 'kind': kind=arg;filter='';subFilter=undefined;refreshSearch();break
      case 'filter': show('filter','选择分类',choice('setFilter:',null,'全部分类',!filter)+
        cats(kind).map(c=>choice('setFilter:'+c.id,null,c.name,filter===c.id,L.kinds[c.kind])).join(''));break
      case 'setFilter': filter=arg;subFilter=undefined;close();refreshSearch();break
      case 'subFilter':
        show('subFilter',cat(filter).name+' · 二级分类',choice('setSubFilter',null,'全部二级',subFilter===undefined)+
          choice('setSubFilter:',null,'未细分',subFilter==='')+
          cats(kind,filter).map(c=>choice('setSubFilter:'+c.id,null,c.name,subFilter===c.id)).join(''));break
      case 'setSubFilter': subFilter=arg;close();refreshSearch();break
      case 'range':
        annual=arg==='y';render()
        motion.reveal($('.summary'),annual?18:-18,0)
        motion.reveal($('.ranking'),0,annual?20:-20,220)
        motion.chart(page)
        break
      case 'rank':
        rankKind=arg;render(page.scrollTop)
        motion.reveal(page.querySelector('.ranking .distribution, .ranking .empty'),arg==='in'?18:-18,0)
        motion.chart(page.querySelector('.ranking'))
        break
      case 'compare': compareSheet();break
      case 'compareChild': compareSheet(arg);break
      case 'drill': case 'drillMonth':
        scrollBeforeDrill=page.scrollTop
        drill=act==='drill'?{period:annual?period.slice(0,4):period,category:arg}:{period:arg,category:''}
        rowLimit=pageSize;tab='detail';render();break
      case 'drillChild':
        scrollBeforeChild=page.scrollTop
        drill.subcategory=arg
        render();break
      case 'edit': case 'add': openDraft(arg);break
      case 'key': key(arg);break
      case 'clear': draft.input='';key('');motion.reveal($('#amount'));break
      case 'pickCategory': categoryPicker(draft.category);break
      case 'choose': if(book==='p') chooseRoot(arg);else chooseCategory(arg);break
      case 'child': chooseCategory(arg||pickerRoot);break
      case 'quick': chooseCategory(arg);break
      case 'type':
        if(draft.kind!==arg){
          if(L.refunded(draft)) return toast('请先撤销这笔支出的退款')
          Object.assign(draft,{kind:arg},firstChoice(arg))
          render()
          const dx=arg==='in'?12:-12
          for(const el of page.querySelectorAll('.edit-money .split span,.category-field b,.recents,.grid'))
            motion.reveal(el,dx,0)
        }
        break
      case 'save': submit();break
      case 'again': submit(true);break
      case 'delete': confirmDialog('remove','删除这笔账？',L.refunded(draft)?'这笔账及其退款记录会一起删除。':'删除后将同步更新流水和统计。','删除');break
      case 'remove':
        if(!save({entries:db.entries.filter(x=>x.id!==draft.id)}))break
        close();draft=null;render(scrollBeforeEdit);toast('已删除');break
      case 'discard': close();draft=null;render(scrollBeforeEdit);break
      case 'replaceDraft': startPersonalEntry(arg);break
      case 'payments': loadPayments();paymentsMenu();break
      case 'paymentRules': paymentRules();break
      case 'logs': logFilter='all';paymentLogs();break
      case 'noticeDetail': noticeDetail(arg);break
      case 'reviewExpense': reviewNotice(arg,'expense');break
      case 'reviewRefund': reviewNotice(arg,'refund');break
      case 'logFilter': logFilter=arg;sheet.scrollTop=0;paymentLogs();break
      case 'clearLogs':
        show('clearLogs','清空监听日志？','<p>所有渠道的日志和通知原文都将删除。待确认提醒和账本不受影响。</p><div class="confirm">'+
          btn('back','取消','secondary')+btn('confirmClearLogs','清空','primary danger')+'</div>')
        break
      case 'confirmClearLogs':
        if(!native.clearPaymentLogs()) {toast('清空失败，请稍后重试');break}
        logFilter='all';paymentLogs();toast('已清空日志');break
      case 'refund':
        if(JSON.stringify(draft)!==original) return toast('请先保存对原支出的修改')
        refundForm(byID(draft.id));break
      case 'refundEntry': refundForm(byID(arg),refund.payment);break
      case 'refundMore':
        refundLimit+=pageSize
        $('#refund-results').innerHTML=refundOptions(refund.payment)
        fitCash(sheet.querySelectorAll('.cash'))
        break
      case 'refundAll': $('#refund-value').value=L.decimal(L.net(refund.entry));break
      case 'saveRefund': updateRefund();break
      case 'undoRefund': {
        const r=refund.entry.refunds.find(r=>r.id===arg)
        refund.undo=arg
        show('undoRefund','撤销退款记录？','<p>将从这笔账中移除 '+r.date+' 的 '+amount(r.cents)+' 退款，原月份支出会相应增加。</p>'+
          '<div class="confirm">'+btn('back','取消','secondary')+btn('confirmUndoRefund','撤销记录','primary')+'</div>')
        break
      }
      case 'confirmUndoRefund': updateRefund(true);break
      case 'access': case 'alerts': native.paymentSettings(act==='alerts');break
      case 'monitor': native.setPaymentMonitor(!inbox.monitor);break
      case 'review': openPayment(arg);break
      case 'payCat': {
        const [id,category='']=arg.split(',')
        openPayment(id,category)
        break
      }
      case 'ignorePay': finishPayment(arg,false);break
      case 'markPay': finishPayment(arg,true);break
      case 'manage':
        fromPicker=modal==='picker'
        categoryScroll.clear()
        categoryKind=draft?.kind || 'out';categoryParent=''
        manage();break
      case 'catKind': categoryKind=arg;manage();motion.reveal($('.group-list'),arg==='in'?18:-18,0);break
      case 'children': categoryParent=arg;categoryKind=cat(arg).kind;manage();break
      case 'deleteCat': removingID=arg;deletionDialog();break
      case 'moveCat': selectTarget(arg);break
      case 'confirmDeleteCat': deleteCategory();break
      case 'newRoot': case 'newChild':
        quickCreate=true;categoryParent=act==='newChild'?pickerRoot:'';categoryKind=draft.kind;changeCategory();break
      case 'changeCat': changeCategory(arg);break
      case 'saveCat': saveCategory();break
      case 'sync': syncMenu();break
      case 'pairForm': show('pairForm','重新配对',pairFields());break
      case 'pair': {
        const host=$('#host').value.trim(), code=$('#code').value.replace(/[\s-]/g,'')
        if(!host || !/^[0-9a-f]{48}$/i.test(code)) return toast('请填写服务器地址和 48 位配对码')
        native.pair(host,code);syncMenu();break
      }
      case 'syncNow': native.syncNow();syncMenu();break
      case 'restore': confirmDialog('doRestore','恢复服务器账本？','将在这台空设备上恢复全部已同步的数据。','恢复');break
      case 'doRestore': native.restore();syncMenu();break
    }
  }
  document.addEventListener('click',ev=>{
    if(ev.target===sheet) {
      const r=sheet.getBoundingClientRect()
      if(ev.clientX<r.left || ev.clientX>r.right || ev.clientY<r.top || ev.clientY>r.bottom) back()
      return
    }
    const button=ev.target.closest('[data-act]')
    if(!button) return
    const [act,arg]=button.dataset.act.split(':')
    if(modal==='manage') categoryScroll.set(categoryKind+':'+categoryParent,$('.group-list').scrollTop)
    if(button.parentElement.matches('.switcher')) {
      if(!button.classList.contains('chosen')) motion.segment(button,()=>action(act,arg))
    } else {
      if(button.matches('.key')) motion.play(button,[{transform:'scale(.94)',backgroundColor:'#d7e8e4'},{transform:'none'}],145)
      action(act,arg)
    }
  })
  document.addEventListener('input',ev=>{
    const el=ev.target
    if(el.id==='refund-query') {
      refundQuery=el.value;refundLimit=pageSize
      $('#refund-results').innerHTML=refundOptions(refund.payment)
      fitCash(sheet.querySelectorAll('.cash'))
    }
    if(el.id==='refund-day' && refund?.payment) {
      const matches=duplicateHint(refund.payment,el.value)
      $('#refund-matches').innerHTML=matches
      sheet.querySelector('[data-act="saveRefund"]').textContent=matches?'仍记新的一笔':'确认登记'
    }
    if(el.id==='query'){rowLimit=pageSize;query=el.value;$('#matches').innerHTML=searchResults();fitCash()}
    if(el.id==='cat-query') {
      const options=$('#cat-options')
      const changed=!!options.querySelector('.catalog')===!!el.value.trim()
      options.innerHTML=categoryOptions(el.value)
      if(!el.value.trim()) centerSelection()
      if(changed) motion.reveal(options)
    }
    if(['note','date'].includes(el.id)) draft[el.id]=el.value
    if(el.id==='date') {
      $('#day-label').textContent=dateLabel(el.value);motion.reveal($('#day-label'))
      if(draft.paymentId) refreshExpenseMatches()
    }
    if(el.id==='name') categoryDraft.name=el.value
    if(el.id==='pinned') categoryDraft.pinned=el.checked
  })
  document.addEventListener('keydown',ev=>{
    if(modal==='amountFilter' && ev.key==='Enter' && !ev.isComposing && ev.target.matches('input')) {
      ev.preventDefault()
      if(ev.target.id==='min-amount') $('#max-amount').focus()
      else action('applyAmounts')
      return
    }
    if(modal==='category' && ev.target.id==='name' && !ev.isComposing && ev.key==='Enter') {ev.preventDefault();saveCategory();return}
    if(sheet.open) return
    if(ev.key==='Escape') {back();return}
    if(!draft || ev.target.matches('input')) return
    if(/^[.0-9+=-]$/.test(ev.key))key(ev.key)
    if(ev.key==='Backspace')key('del')
  })
  sheet.addEventListener('cancel',ev=>{ev.preventDefault();back()})
  if(read()) {
    window.onWidgetEntry=takeWidgetEntry
    window.onPaymentsChanged=paymentsChanged
    loadPayments()
    if(native && sync().needsRestore) {
      native.takeWidgetEntry?.()
      native.takePayment?.()
      render()
      syncMenu()
    } else if(!takeWidgetEntry()) {
      render()
      if(native?.takePayment) paymentsChanged(true)
    }
    const resizeMoney=()=>{
      for (const el of page.querySelectorAll('.cash')) el.style.fontSize=''
      fitCash()
    }
    document.fonts.ready.then(resizeMoney)
    window.addEventListener('resize',resizeMoney)
    let lastDay=today()
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden || lastDay===today()) return
      if(!draft && !sheet.open && (tab==='home'||tab==='stats')) {
        if(period===lastDay.slice(0,7)) period=month()
        render()
      }
      lastDay=today()
    })
  }
})()
