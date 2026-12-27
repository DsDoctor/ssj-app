'use strict';

// Dates are local calendar days. All monetary amounts are integer cents.
const Ledger = (() => {
  const icons = ['bowl-chopsticks','car','shopping-cart','bolt','home','ticket','calendar','book','first-aid-kit','gift','dots',
    'moneybag','star','briefcase','chart-line','receipt-refund','device-desktop','plane','coffee','tag','wallet','building-store','coin','building-bank','paw','sparkles','device-mobile']
  const colors = ['red','blue','gold','green','purple','teal']
  const books = {p:'个人账', c:'公司账'}
  const kinds = {out:'支出', in:'收入'}

  // Stable IDs survive renames and changes to the order of the defaults.
  const children = {
    'p-out-bowl-chopsticks': [
      ['meal','正餐','bowl-chopsticks'],['coffee','咖啡','coffee','gold'],['dessert','甜点饮料','ice-cream'],
      ['groceries','食品购物','basket'],['delivery','外卖','moped'],['gathering','聚餐','users-group']
    ],
    'p-out-car': [
      ['transit','公共交通','bus'],['taxi','打车','car'],['fuel','加油','gas-station'],
      ['parking','停车','parking'],['tickets','火车机票','plane']
    ],
    'p-out-shopping-cart': [
      ['daily','日用品','spray'],['clothes','服饰鞋包','shirt'],['electronics','数码电器','device-desktop'],
      ['household','家居用品','armchair'],['other','其他购物','shopping-bag']
    ],
    'p-out-bolt': [
      ['home','家充','home-bolt'],['public','公共充电','charging-pile'],['service','充电服务费','receipt']
    ],
    'p-out-home': [
      ['rent','房租','key'],['mortgage','房贷','building-bank'],['property','物业','building'],
      ['utilities','水电燃气','droplet'],['repairs','维修','tool']
    ],
    'p-out-ticket': [
      ['shows','电影演出','movie'],['games','游戏','device-gamepad-2'],['travel','旅行','luggage'],
      ['sports','运动健身','barbell'],['membership','订阅会员','crown']
    ],
    'p-out-calendar': [
      ['music','音乐','music'],['video','视频','player-play'],
      ['software','软件','apps'],['other','其他订阅','calendar']
    ],
    'p-out-book': [
      ['books','书籍','book'],['courses','课程','school'],['exams','考试','clipboard-check'],
      ['stationery','文具','pencil'],['content','知识付费','bulb']
    ],
    'p-out-first-aid-kit': [
      ['medicine','药品','pill'],['clinic','门诊','stethoscope'],['checkup','体检','report-medical'],
      ['insurance','保险','shield-check'],['care','护理','heart-handshake']
    ],
    'p-out-gift': [
      ['gifts','礼物','gift'],['envelope','红包','mail'],['treat','请客','tools-kitchen-2'],
      ['family','家庭支出','home-heart'],['charity','捐赠','heart']
    ],
    'p-out-dots': [
      ['fees','手续费','receipt-tax'],['fines','罚款','gavel'],
      ['unknown','未知支出','help-circle'],['other','其他','dots']
    ],
    'p-in-moneybag': [
      ['base','基本工资','moneybag'],['performance','绩效奖金','target'],
      ['allowance','补贴','coin'],['overtime','加班费','clock']
    ],
    'p-in-star': [
      ['annual','年终奖','trophy'],['project','项目奖金','briefcase'],
      ['holiday','节日奖金','confetti'],['other','其他奖金','star']
    ],
    'p-in-briefcase': [
      ['consulting','咨询','messages'],['parttime','兼职','clock-hour-4'],
      ['content','内容收入','writing'],['services','服务收入','tools']
    ],
    'p-in-chart-line': [
      ['funds','股票基金','chart-line'],['interest','利息','percentage'],
      ['dividend','分红','coins'],['wealth','理财收益','pig-money']
    ],
    'p-in-receipt-refund': [
      ['company','公司报销','building'],['travel','差旅报销','plane'],
      ['medical','医保报销','first-aid-kit'],['refund','退款','receipt-refund']
    ],
    'p-in-dots': [
      ['envelope','红包','mail'],['gifts','礼金','gift'],
      ['resale','二手出售','building-store'],['other','其他收入','wallet']
    ]
  }

  for (const items of Object.values(children)) {
    for (const [,,icon] of items) if (!icons.includes(icon)) icons.push(icon)
  }

  // Old entries stay unclassified at the second level. Never infer it from a note.
  function withChildren(db) {
    const categories = db.categories.slice()
    const ids = new Map(categories.map(c=>[c.id,c]))
    for (const [parent,items] of Object.entries(children)) {
      const group = ids.get(parent)
      if (!group || group.parent !== undefined || group.book !== 'p' || group.kind !== parent.split('-')[1]) continue
      for (const [suffix,name,icon=group.icon,color=group.color] of items) {
        const id = parent+'-'+suffix
        // An older custom category may already own this ID.
        if (ids.has(id)) continue
        const child = {id,parent,book:group.book,kind:group.kind,name,icon,color,pinned:false,hidden:false}
        categories.push(child)
        ids.set(id,child)
      }
    }
    return categories
  }

  const primaryGroups = [
    ['p','out', [
      ['餐饮','bowl-chopsticks','red'],['交通','car','blue'],['购物','shopping-cart','red'],['充电','bolt','gold'],
      ['住房','home','teal'],['娱乐','ticket','purple'],['订阅','calendar','blue'],['学习','book','gold'],
      ['医疗','first-aid-kit','green'],['人情','gift','red'],['其他','dots','teal']
    ]],
    ['p','in', [
      ['工资','moneybag','green'],['奖金','star','gold'],['副业','briefcase','green'],
      ['投资','chart-line','blue'],['报销','receipt-refund','teal'],['其他','dots','purple']
    ]],
    ['c','out', [['采购','shopping-cart','red'],['办公','device-desktop','blue'],['差旅','plane','gold'],['其他','dots','teal']]],
    ['c','in', [['客户收款','briefcase','green'],['其他','dots','teal']]]
  ]

  // Keep the 1.12 definitions above for exact stock comparisons, old icon validation
  // and the 1.0 flat format. IDs are opaque even when their parent changes.
  const legacyRoots = primaryGroups.flatMap(([book,kind,items])=>items.map(([name,icon,color])=>
    ({id:book+'-'+kind+'-'+icon,book,kind,name,icon,color,pinned:false,hidden:false})))
  const legacyDefaults = new Map(withChildren({categories:legacyRoots}).map(c=>[c.id,c]))

  // Each row describes one group in picker order. A full ID reuses an item
  // from another group. Only brand new items need to specify an icon.
  const revisionOneGroups = [
    ['p-out-bowl-chopsticks','餐饮',[
      ['meal','正餐'],['dessert','零食饮料'],['groceries','食品购物']
    ]],
    ['p-out-car','交通',[
      ['parking','停车'],['p-out-bolt','充电'],['transit','公共交通'],['taxi','打车'],['toll','高速通行','receipt']
    ]],
    ['p-out-ticket','娱乐',[
      ['shows','电影演出'],['travel','旅行'],['games','游戏'],['sports','运动健身']
    ]],
    ['p-out-gift','人情',[
      ['gifts','送礼请客'],['envelope','红包'],['elders','孝敬长辈','home-heart']
    ]],
    ['p-out-book','数码学习',[
      ['p-out-shopping-cart-electronics','数码装备'],['content','知识付费'],['books','书籍']
    ]],
    ['p-out-calendar','通讯订阅',[
      ['subscription','订阅费','calendar'],['mobile','手机费','device-mobile'],
      ['internet','上网费','device-desktop'],['cloud','云服务','apps']
    ]],
    ['p-out-shopping-cart','购物',[
      ['daily','日用品'],['clothes','服饰鞋包'],['beauty','化妆品','sparkles'],['jewelry','首饰','star']
    ]],
    ['p-out-home','居家',[
      ['utilities','水电燃气'],['rent','房租'],['property','物业']
    ]],
    ['p-out-first-aid-kit','医疗',[
      ['medicine','药品'],['clinic','门诊'],['checkup','体检']
    ]],
    ['p-out-dots','其他',[
      ['other','其他支出'],['p-out-first-aid-kit-insurance','保险'],['fees','手续费']
    ]],
    ['p-in-moneybag','职业收入',[
      ['base','工资'],['performance','奖金'],['p-in-briefcase-parttime','兼职'],['business','经营所得','briefcase']
    ]],
    ['p-in-dots','其他收入',[
      ['gifts','礼金'],['p-in-chart-line-wealth','投资收益'],['p-in-chart-line-interest','利息'],['resale','二手出售']
    ]]
  ]
  const revisionOneDefaults = revisionOneGroups.flatMap(([parent,name,items])=>{
    const group={...legacyDefaults.get(parent),name}
    return [group,...items.map(([key,label,icon])=>{
      const id=key.startsWith('p-') ? key : parent+'-'+key
      const old=legacyDefaults.get(id)
      return {...group,id,parent,name:label,icon:icon || old.icon,color:old?.color || group.color}
    })]
  })
  const revisionOneById = new Map(revisionOneDefaults.map(c=>[c.id,c]))

  // A one-time preset revision is independent of the snapshot format. Never
  // reconstruct a deleted ID, infer a transaction's category or rewrite entries.
  function upgradeToRevisionOne(categories,entries) {
    const existing=new Map(categories.map(c=>[c.id,c]))
    const used=new Set()
    for(const e of entries) {
      used.add(e.category)
      if(e.subcategory) used.add(e.subcategory)
    }
    const stock=new Set(categories.filter(c=>{
      const old=legacyDefaults.get(c.id)
      return old && c.book==='p' && !c.pinned && c.kind===old.kind && c.parent===old.parent &&
        c.name===old.name && c.icon===old.icon && c.color===old.color
    }).map(c=>c.id))
    // Keep an old group intact if it is customized, or a retired group still
    // contains history, pinned items or user-created subcategories.
    const keepGroup=new Set()
    for(const c of categories) {
      const root=c.parent || c.id
      const target=revisionOneById.get(root)
      if(!stock.has(root) || ((!target || target.parent) && (used.has(c.id) || !stock.has(c.id)))) {
        keepGroup.add(root)
      }
    }
    for(const kind of ['out','in']) {
      const roots=categories.filter(c=>c.book==='p' && c.kind===kind && !c.parent)
      if(!roots.some(c=>revisionOneById.has(c.id) && !revisionOneById.get(c.id).parent)) {
        for(const c of roots) keepGroup.add(c.id)
      }
    }
    const result=new Map(existing)
    const conflict=c=>categories.some(x=>x.id!==c.id && x.book===c.book && x.kind===c.kind &&
      x.parent===c.parent && x.name.trim()===c.name)
    for(const preset of revisionOneDefaults) {
      const old=existing.get(preset.id)
      if(old) {
        if(!stock.has(old.id) || keepGroup.has(old.parent || old.id)) continue
        if(old.parent!==preset.parent && used.has(old.id)) continue
      } else if(legacyDefaults.has(preset.id)) continue
      if(preset.parent && (!stock.has(preset.parent) || keepGroup.has(preset.parent))) continue
      if(!conflict(preset)) result.set(preset.id,{...preset})
    }
    // If the destination was deleted, renamed or has a conflicting subcategory,
    // charging remains a group and keeps its own children.
    const charge=result.get('p-out-bolt')
    if(charge && !charge.parent) keepGroup.add(charge.id)
    // Drop only unused, untouched old presets, children first. A parent is
    // retained whenever a remaining child still needs it.
    const obsolete=c=>stock.has(c.id) && !used.has(c.id) && !revisionOneById.has(c.id) &&
      !keepGroup.has(c.parent || c.id)
    for(const c of categories) if(c.parent && obsolete(c)) result.delete(c.id)
    const parents=new Set([...result.values()].map(c=>c.parent))
    for(const c of categories) if(!c.parent && obsolete(c) && !parents.has(c.id)) result.delete(c.id)
    const order=new Map(revisionOneDefaults.map((c,i)=>[c.id,i]))
    const rank=c=>{
      if(c.book!=='p') return order.size+1
      if(c.pinned) return -1
      if(order.has(c.id)) return order.get(c.id)
      const equivalent=revisionOneDefaults.find(x=>c.parent===x.parent && c.kind===x.kind && c.name===x.name)
      return equivalent ? order.get(equivalent.id) : order.size
    }
    return [...result.values()].sort((a,b)=>rank(a)-rank(b))
  }

  const travel='p-out-travel'
  const travelRoot={id:travel,book:'p',kind:'out',name:'旅行',icon:'luggage',color:'gold',pinned:false,hidden:false}
  // A trip is one reporting group. Keep existing leaf IDs when changing
  // parents. Hints are for the picker, never for guessing a trip from a note.
  const purposes = [
    ['p-out-bowl-chopsticks','餐饮',[
      ['meal','正餐','早餐、午晚餐、请客吃饭','主食 套餐 餐费 聚餐 夜宵'],
      ['drink','饮品','咖啡、奶茶、瓶装饮料','果茶 茶饮 酒水 牛奶 矿泉水 果汁 啤酒','coffee'],
      ['snack','零食','小吃、甜点、坚果、薯片','蛋糕 饼干 冰淇淋 巧克力 松子','ice-cream'],
      ['ingredient','食材','蔬果、肉蛋、米面、调料','买菜 生鲜 水果 蔬菜 海鲜 粮油 鸡蛋 牛肉','basket']
    ]],
    ['p-out-car','交通',[
      ['parking','停车','临停、车位月租','停车费 车位费'],
      ['p-out-bolt','充电','车辆充电及服务费','充电费 家充 公共充电'],
      ['transit','公共交通','市内公交、地铁','公交卡'],
      ['taxi','打车','出租车、网约车'],
      ['toll','高速通行','高速费、过路过桥费','过路费 ETC'],
      ['intercity','长途交通','日常往返的火车、飞机、大巴','高铁 机票 船票','plane']
    ]],
    ['p-out-ticket','娱乐',[
      ['shows','电影演出','影院、音乐会、现场演出','电影票 演唱会'],
      ['media','影音会员','音乐、视频平台会员','视频会员 音乐会员','player-play'],
      ['games','游戏','购买游戏、道具、月卡','充值'],
      ['sports','运动健身','健身房、球场、运动课程','健身卡']
    ]],
    [travel,travelRoot.name,[
      ['p-out-home-lodging','酒店民宿','酒店、民宿、短租住宿','宾馆 旅馆 房费 旅行住宿 旅游住宿','home'],
      ['transport','交通','往返机票、高铁、当地用车','旅行交通 旅游交通 火车 飞机 大巴 船票 租车 自驾','plane'],
      ['meals','餐饮','旅途中的正餐、饮品、小吃','旅行餐饮 旅游餐饮 旅途用餐 餐费','bowl-chopsticks'],
      ['p-out-ticket-sights','景点门票','景区、展览、游乐园','游玩','ticket'],
      ['shopping','购物','特产、纪念品、免税购物','旅行购物 旅游购物 伴手礼','shopping-bag'],
      ['tour','跟团游','团费、包价行程，只记整单','旅行团 旅行社 旅游团 一日游','luggage']
    ]],
    ['p-out-gift','人情',[
      ['present','实物礼品','专门买来送人的物品','礼物 送礼','gift'],
      ['envelope','礼金红包','随礼、节日红包','份子钱'],
      ['support','赡养费','固定给长辈的生活费','赡养','home-heart']
    ]],
    ['p-out-calendar','数码通信',[
      ['p-out-shopping-cart-electronics','数码装备','电脑、手机、硬盘及配件','数码电器 相机 耳机 固态硬盘'],
      ['tools','软件工具','应用买断或订阅、开发工具','软件会员 AI工具','apps'],
      ['cloud','云服务','服务器、网盘、域名','云存储'],
      ['mobile','手机费','话费、手机流量','流量包'],
      ['internet','宽带费','家庭宽带','上网费']
    ]],
    ['p-out-shopping-cart','日用穿戴',[
      ['daily','日用品','纸巾、清洁用品、家居杂物','日常用品 洗衣液'],
      ['clothes','服饰鞋包','衣服、鞋、箱包','新衣'],
      ['beauty','个护美妆','洗护、护肤品、化妆品','洗发水'],
      ['jewelry','首饰','自用首饰、配饰','戒指 对戒 饰品']
    ]],
    ['p-out-home','居住',[
      ['utilities','水电燃气','水费、家用电费、燃气费','水电煤气'],
      ['rent','房租','长租住房'],
      ['property','物业','物业管理费']
    ]],
    ['p-out-book','学习',[
      ['books','图书报刊','纸质书、电子书、杂志','书籍'],
      ['training','课程培训','网课、培训、考试报名','知识付费 学费','school']
    ]],
    ['p-out-first-aid-kit','医疗',[
      ['medicine','药品','单独购药、药店配药','药品费 买药'],
      ['clinic','诊疗','看病、治疗、门诊检查','治疗费 挂号'],
      ['checkup','体检','常规体检、健康筛查']
    ]],
    ['p-out-dots','其他',[
      ['mixed','混合采购','多类商品只知道总价','混合小票 合并采购','shopping-cart'],
      ['p-out-first-aid-kit-insurance','保险','个人、车辆等保费'],
      ['fees','手续费','银行、支付平台手续费']
    ]],
    ['p-in-moneybag','职业收入',[
      ['base','工资','固定薪资、津贴','基本工资 工资收入'],
      ['performance','奖金','绩效奖金、年终奖'],
      ['p-in-briefcase-parttime','兼职','个人接单、兼职劳务','副业'],
      ['business','经营所得','个人经营收入']
    ]],
    ['p-in-dots','其他收入',[
      ['gifts','礼金','收到的红包、礼金','礼金收入'],
      ['p-in-chart-line-wealth','投资收益','股票、基金收益及分红','理财收益 投资收入'],
      ['p-in-chart-line-interest','利息','存款利息'],
      ['resale','二手出售','出售自用闲置物品']
    ]]
  ]
  const hints=new Map()
  const defaults=purposes.flatMap(([parent,name,items])=>{
    const group=parent===travel ? travelRoot : {...revisionOneById.get(parent),name}
    return [group,...items.map(([key,label,hint,extra='',icon])=>{
      const id=key.startsWith('p-') ? key : parent+'-'+key
      const old=revisionOneById.get(id)
      hints.set(id,{label,hint,terms:(hint+' '+extra).toLowerCase().split(/[、 ]+/)})
      return {...group,id,parent,name:label,icon:icon || old.icon,color:old?.color || group.color}
    })]
  })
  const byPurpose=new Map(defaults.map(c=>[c.id,c]))
  const order=new Map(defaults.map((c,i)=>[c.id,i]))
  const dining='p-out-bowl-chopsticks'
  function upgradeToRevisionTwo(categories,entries) {
    const existing=new Map(categories.map(c=>[c.id,c]))
    const used=new Set(entries.map(e=>e.subcategory).filter(Boolean))
    const result=new Map(existing)
    const conflict=c=>categories.some(x=>x.id!==c.id && x.book===c.book && x.kind===c.kind &&
      x.parent===c.parent && x.name.trim()===c.name)
    const stock=c=>{
      const old=c && revisionOneById.get(c.id)
      return old && old.book===c.book && old.kind===c.kind && old.parent===c.parent &&
        old.name===c.name && old.icon===c.icon && old.color===c.color
    }
    for(const c of defaults) {
      if(c.id===travel || c.parent===travel) continue // handled together in revision 4
      const old=existing.get(c.id)
      if(old) {
        if(!stock(old) || old.pinned || (old.parent!==c.parent && used.has(old.id))) continue
      } else if(revisionOneById.has(c.id)) continue // never recreate deleted defaults
      if(c.parent) {
        const root=existing.get(c.parent)
        if(!root || root.parent || root.book!=='p' || root.kind!==c.kind) continue
        if(!stock(root) && root.id!==dining && root.name!==byPurpose.get(root.id).name) continue
        if(old?.parent && old.parent!==c.parent && !stock(existing.get(old.parent))) continue
      }
      if(!conflict(c)) result.set(c.id,{...c})
    }
    // A previously used or customized electronics category stays under its
    // original heading. Never move its history into a different report group.
    if(result.get('p-out-shopping-cart-electronics')?.parent==='p-out-book' &&
       existing.get('p-out-book')?.name==='数码学习') result.set('p-out-book',existing.get('p-out-book'))
    const rank=c=>c.book!=='p' ? order.size+1 :
      c.pinned ? -1 : order.get(c.id) ?? order.size
    return [...result.values()].sort((a,b)=>rank(a)-rank(b))
  }

  const previousParents=new Map([['p-out-home-lodging','p-out-home'],['p-out-ticket-sights','p-out-ticket']])
  function isTravelRoot(c) {
    return !c.parent && c.book==='p' && c.kind==='out' && ['旅行','旅游'].includes(c.name.trim())
  }
  function oldTravelLeaf(c) {
    return previousParents.has(c.id) && c.parent===previousParents.get(c.id) &&
      c.book==='p' && c.kind==='out' && c.name===byPurpose.get(c.id).name
  }

  function upgradeTravel(db) {
    const current=new Map(db.categories.map(c=>[c.id,c]))
    const root=db.categories.find(isTravelRoot) || travelRoot
    if(root===travelRoot && current.has(travel)) return db // ID belongs to a custom item
    const added=current.has(root.id) ? [] : [{...root}]
    const moved=new Set()
    for(const item of defaults) {
      if(item.parent!==travel) continue
      const old=current.get(item.id)
      if(old && !oldTravelLeaf(old)) continue
      // These two leaves were introduced in revision 2. Respect later deletions.
      if(!old && previousParents.has(item.id) && db.catalogRevision>=2) continue
      if(db.categories.some(c=>c.parent===root.id && c.name.trim()===item.name)) continue
      if(old) moved.add(old.id)
      added.push({...(old || item),parent:root.id})
    }
    const categories=db.categories.filter(c=>!moved.has(c.id))
    const at=categories.findIndex(c=>c.id==='p-out-gift' || c.kind==='in' || c.book==='c')
    categories.splice(at<0 ? categories.length : at,0,...added)
    const entries=moved.size ? db.entries.map(e=>moved.has(e.subcategory) ?
      {...e,category:root.id} : e) : db.entries
    return {...db,categories,entries}
  }

  function retiredPreset(c) {
    const old=revisionOneById.get(c.id)
    return c.book==='p' && c.kind==='out' && c.parent && !byPurpose.has(c.id) &&
      old && old.name===c.name && old.parent===c.parent && old.kind===c.kind && old.book===c.book
  }

  // Remove obsolete leaves once. A user-created category with the same
  // name is independent. Never add back a destination the user deleted.
  function normalizeCatalog(db) {
    const removed=new Map(), categories=[]
    for(const c of db.categories) {
      const flagged=c.historical===true && c.book==='p' && c.kind==='out' && c.parent && !byPurpose.has(c.id)
      if(flagged || (db.catalogRevision<3 && retiredPreset(c))) {
        removed.set(c.id,c)
      } else if(c.historical!==undefined) {
        const {historical,...clean}=c
        categories.push(clean)
      } else categories.push(c)
    }
    const available=new Map(categories.map(c=>[c.id,c]))
    const trip=categories.find(isTravelRoot)
    const entries=removed.size ? db.entries.map(e=>{
      const old=removed.get(e.subcategory)
      if(!old || e.category!==old.parent || e.book!=='p' || e.kind!=='out') return e
      const note=e.note
      let target
      if(old.parent===dining && ['零食饮料','甜点饮料'].includes(old.name) &&
          /星巴克|雪王|果茶|奶茶|咖啡|拿铁|茶饮|果汁|矿泉水|可乐|汽水/.test(note)) {
        target=dining+'-drink'
      } else if(old.parent===dining && old.name==='食品购物' && /山姆/.test(note)) {
        const items=note.match(/酒|松子|坚果|小龙虾|烤肉|可颂|面包|牛奶|饮料|咖啡|水果|蔬菜|鸡蛋|牛肉|猪肉|蛋糕|零食|饼干|薯片/g)
        if(new Set(items).size>1) target='p-out-dots-mixed'
      } else if(trip && old.id==='p-out-ticket-travel' && old.name==='旅行') {
        const hotel=available.get('p-out-home-lodging')
        const lodging=hotel?.parent===trip.id && hotel.name==='酒店民宿' && /IHG|酒店|民宿|宾馆/i.test(note)
        return {...e,category:trip.id,subcategory:lodging ? hotel.id : ''}
      }
      const dest=available.get(target)
      const preset=byPurpose.get(target)
      if(dest && dest.book==='p' && dest.kind==='out' && dest.parent===preset.parent && dest.name===preset.name)
        return {...e,category:dest.parent,subcategory:dest.id}
      return {...e,subcategory:''}
    }) : db.entries
    return {...db,catalogRevision:Math.max(4,db.catalogRevision || 0),categories,entries}
  }

  function upgrade(db) {
    if (![undefined,1,2,3].includes(db.categoryVersion)) return db
    // Ignore the old opt-in flag without mutating the original snapshot.
    if (db.companyEnabled!==undefined) {
      db={...db}
      delete db.companyEnabled
    }
    if (db.categoryVersion===3 && db.catalogRevision>=4 && !db.categories.some(c=>c.hidden || c.historical!==undefined)) return db
    const categories=db.categoryVersion>=2 ? db.categories : withChildren(db)
    let visible=categories.map(c=>c.hidden ? {...c,hidden:false} : c)
    if(!db.catalogRevision) visible=upgradeToRevisionOne(visible,db.entries)
    if(!db.catalogRevision || db.catalogRevision===1) visible=upgradeToRevisionTwo(visible,db.entries)
    const current={...db,categoryVersion:3,catalogRevision:db.catalogRevision || 0,categories:visible}
    return normalizeCatalog(current.catalogRevision<4 ? upgradeTravel(current) : current)
  }

  function initial() {
    const categories=[...defaults,...legacyRoots.filter(c=>c.book==='c')].map(c=>({...c}))
    return {schema:1,categoryVersion:3,catalogRevision:4,entries:[],categories}
  }

  function pickerHint(c) {
    const h=hints.get(c.id)
    return h && h.label===c.name ? h.hint : ''
  }
  function matchesPicker(c,query) {
    const q=query.trim().toLowerCase()
    if(isTravelRoot(c) && (q==='旅游' || q==='旅行')) return true
    if(c.name.toLowerCase().includes(q)) return true
    return !!pickerHint(c) && hints.get(c.id).terms.some(word=>word.includes(q))
  }

  const suggestions = new Map([
    ['p-out',['宠物','美容','养车']],
    ['p-in',['租金','稿费']],
    ['p-out-bowl-chopsticks',['配送费','餐位费']],
    ['p-out-car',['汽车维保','洗车']],
    ['p-out-shopping-cart',['家居用品','母婴用品']],
    ['p-out-bolt',['高速充电','单位充电']],
    ['p-out-home',['取暖费','保洁']],
    ['p-out-ticket',['桌游','展览']],
    [travel,['签证费','旅行保险']],
    ['p-out-calendar',['设备维修','设备租赁']],
    ['p-out-book',['文具','资料打印']],
    ['p-out-first-aid-kit',['牙科','配镜']],
    ['p-out-gift',['捐赠','慰问金']],
    ['p-out-dots',['快递费','证件费']],
    ['p-in-moneybag',['补贴','加班费']],
    ['p-in-star',['全勤奖','季度奖']],
    ['p-in-briefcase',['稿费','家教']],
    ['p-in-chart-line',['债券收益','基金分红']],
    ['p-in-receipt-refund',['交通报销','招待费报销']],
    ['p-in-dots',['中奖','现金返还']]
  ])

  function suggestName(db,book,kind,parent='') {
    const used = new Set(db.categories.filter(c=>c.book===book && c.kind===kind &&
      (c.parent||'')===parent).map(c=>c.name.trim()))
    const options = book==='p' && suggestions.get(parent || book+'-'+kind)
    if (options) {
      const next = options.find(name=>!used.has(name))
      if (next) return next
    }
    let n=1
    while (used.has('新分类'+n)) n++
    return '新分类'+n
  }

  const appearanceRules = [
    [/宠物|养猫|养狗/,'paw','gold'],
    [/美容|美发|护肤|美甲/,'sparkles','purple'],
    [/通讯|话费|宽带|数码/,'device-mobile','blue'],
    [/租金|房租|房贷|物业/,'home','teal'],
    [/稿费|书籍|培训|教育/,'book','gold'],
    [/咖啡|奶茶|茶饮/,'coffee','gold'],
    [/早餐|午餐|晚餐|夜宵|外卖|伙食/,'bowl-chopsticks','red'],
    [/打车|加油|停车|洗车|养车|高速费|公交|地铁/,'car','blue'],
    [/旅行|旅游|机票/,'plane','gold'],
    [/储蓄|存款|利息/,'building-bank','blue'],
    [/红包|礼金|礼物/,'gift','red']
  ]

  function appearance(name,kind,parent) {
    if (parent) return {icon:parent.icon,color:parent.color}
    const label = name.trim()
    const group=defaults.find(c=>!c.parent && c.kind===kind && c.name===label)
    if (group) return {icon:group.icon,color:group.color}
    for (const [,type,items] of primaryGroups) {
      if (type!==kind) continue
      const preset = items.find(([title])=>title===label)
      if (preset) return {icon:preset[1],color:preset[2]}
    }
    const rule = appearanceRules.find(([pattern])=>pattern.test(label))
    if (rule) return {icon:rule[1],color:rule[2]}
    return {icon:kind==='in'?'wallet':'tag',color:'teal'}
  }

  const two = n => String(n).padStart(2,'0')
  const day = d => [d.getFullYear(),two(d.getMonth()+1),two(d.getDate())].join('-')
  function asDate(s) {
    const [y,m,d] = s.split('-').map(Number)
    return new Date(y,m-1,d,12)
  }
  const validDay = s => typeof s === 'string' && /^(19|20|21)\d\d-\d\d-\d\d$/.test(s) && day(asDate(s)) === s
  function moveMonth(period,delta) {
    const first=asDate(period+'-01')
    first.setMonth(first.getMonth()+delta)
    const moved=day(first)
    return validDay(moved)?moved.slice(0,7):period
  }
  const cents = s => {
    if (typeof s!=='string' || !/^\d{1,11}(\.\d{0,2})?$/.test(s)) return null
    const [whole,part=''] = s.split('.')
    return Number(whole)*100 + Number(part.padEnd(2,'0')) || null
  }
  const decimal = n => Math.floor(Math.abs(n)/100)+'.'+two(Math.abs(n)%100)
  // Only unsigned yuan amounts separated by + or -. Never evaluate a user expression as code.
  function calculate(input) {
    if(typeof input!=='string' || input.length>32 || !/^\d{1,11}(\.\d{0,2})?([+-]\d{1,11}(\.\d{0,2})?)*$/.test(input)) return null
    let total=0
    for(const term of input.match(/[+-]?[^+-]+/g)) {
      const value=cents(term.replace(/^[+-]/,'')) || 0
      total+=term.startsWith('-')?-value:value
    }
    return total>0 && total<=9999999999999 ? total : null
  }
  const cash = n => (n < 0 ? '−' : '')+'¥'+decimal(n).replace(/\B(?=(\d{3})+\.)/g,',')
  const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('')
  const validID = id => typeof id==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id)
  const validCents = value => Number.isSafeInteger(value) && value>0 && value<=9999999999999

  // Keep the original price and refund dates. Reports attribute the net spend to the purchase.
  const refunded = entry => entry.refunds?.reduce((total,r)=>total+r.cents,0) || 0
  const net = entry => entry.cents-refunded(entry)
  function refundProblem(entry,seen) {
    if (!entry || entry.book!=='p' || entry.kind!=='out') return '只支持个人账的支出退款'
    if (!validCents(entry.cents) || !validDay(entry.date)) return '原支出金额或日期无效'
    if (!Array.isArray(entry.refunds)) return '退款记录格式无效'
    let remaining=entry.cents
    for (const r of entry.refunds) {
      if (!r || !validID(r.id) || !Number.isSafeInteger(r.created) || r.created<0) return '退款记录无效'
      if (seen.has(r.id)) return '这笔退款已记录'
      if (!validCents(r.cents)) return '请输入有效的退款金额'
      if (r.cents>remaining) return '退款金额不能超过剩余可退金额'
      if (!validDay(r.date)) return '请选择有效的退款日期'
      if (r.date<entry.date) return '退款日期不能早于原支出日期'
      if (r.channel!==undefined && r.channel!=='alipay' && r.channel!=='wechat') return '退款渠道无效'
      remaining-=r.cents
      seen.add(r.id)
    }
    return ''
  }
  function addRefund(entry,refund) {
    const previous=entry?.refunds===undefined ? [] : entry.refunds
    if (!Array.isArray(previous)) throw new Error('退款记录格式无效')
    // Project just ledger fields, even when the source was a notification.
    const {id,cents,date,created,channel}=refund || {}
    const item={id,cents,date,created}
    if (channel!==undefined) item.channel=channel
    const next={...entry,refunds:[...previous,item]}
    const issue=refundProblem(next,new Set([next.id]))
    if (issue) throw new Error(issue)
    return next
  }
  function removeRefund(entry,refundId) {
    if (entry?.refunds===undefined) throw new Error('找不到这笔退款')
    const issue=refundProblem(entry,new Set([entry.id]))
    if (issue) throw new Error(issue)
    const refunds=entry.refunds.filter(r=>r.id!==refundId)
    if (refunds.length===entry.refunds.length) throw new Error('找不到这笔退款')
    const next={...entry,refunds}
    if (!refunds.length) delete next.refunds
    return next
  }
  function validate(db) {
    if (!db || db.schema !== 1 || !Array.isArray(db.entries) || !Array.isArray(db.categories)) return false
    if (db.companyEnabled !== undefined && typeof db.companyEnabled !== 'boolean') return false
    if (![undefined,1,2,3].includes(db.categoryVersion)) return false
    if (db.catalogRevision!==undefined && (!Number.isSafeInteger(db.catalogRevision) || db.catalogRevision<1)) return false
    const validBase = x => x && validID(x.id)
      && (x.book==='p' || x.book==='c') && (x.kind==='out' || x.kind==='in')
    const cats = new Map()
    for (const c of db.categories) {
      if (!validBase(c) || cats.has(c.id) || typeof c.name!=='string' || !c.name.trim() || c.name.length>24 ||
        !icons.includes(c.icon) || !colors.includes(c.color) || typeof c.hidden!=='boolean' || typeof c.pinned!=='boolean') return false
      if (c.historical!==undefined && (typeof c.historical!=='boolean' || !c.parent || c.book!=='p')) return false
      cats.set(c.id,c)
    }
    for (const c of db.categories) {
      if (c.parent === undefined) continue
      const parent = cats.get(c.parent)
      if (!parent || parent.parent !== undefined || parent.kind !== c.kind || parent.book !== c.book) return false
    }
    for (const b of Object.keys(books)) for (const k of Object.keys(kinds)) {
      if (!db.categories.some(c=>c.parent===undefined && c.book===b && c.kind===k)) return false
    }
    const seen = new Set()
    const totals = {p:0,c:0}
    for (const e of db.entries) {
      if (!validBase(e) || seen.has(e.id) || !validDay(e.date) ||
          !validCents(e.cents) ||
          typeof e.note!=='string' || e.note.length>256 || !Number.isSafeInteger(e.created) || !Number.isSafeInteger(e.updated)) return false
      const group = cats.get(e.category)
      if (!group || group.parent!==undefined || group.book!==e.book || group.kind!==e.kind) return false
      if (e.subcategory !== undefined && e.subcategory !== '') {
        const child = cats.get(e.subcategory)
        if (!child || child.parent !== e.category) return false
      }
      totals[e.book] += e.cents
      if (!Number.isSafeInteger(totals[e.book])) return false
      seen.add(e.id)
      if (e.refunds!==undefined && refundProblem(e,seen)) return false
    }
    return true
  }
  function deletionPlan(db,id) {
    db=upgrade(db)
    const source=db.categories.find(c=>c.id===id)
    if (!source) return {ids:[],count:0,targets:[],blocked:'找不到要删除的分类'}
    const ids=[id,...db.categories.filter(c=>c.parent===id).map(c=>c.id)]
    const count=db.entries.filter(e=>e.category===id || e.subcategory===id).length
    const targets=db.categories.filter(c=>c.id!==id && c.parent===source.parent &&
      c.book===source.book && c.kind===source.kind)
    const blocked=!source.parent && !targets.length
      ? books[source.book]+'至少要保留一个'+kinds[source.kind]+'一级分类' : ''
    return {ids,count,targets,blocked}
  }

  function removeCategory(db,id,target) {
    if (!validate(db)) throw new Error('账本校验失败，未删除分类')
    const current=upgrade(db)
    const {ids,count,targets,blocked}=deletionPlan(current,id)
    if (blocked) throw new Error(blocked)
    const source=current.categories.find(c=>c.id===id)
    if (count && target===undefined) throw new Error('请选择已有流水的转入分类')
    if (target!==undefined && !(source.parent && target==='') && !targets.some(c=>c.id===target))
      throw new Error('请选择同一账本、收支类型和层级下的其他分类')
    const removed=new Set(ids)
    const categories=current.categories.filter(c=>!removed.has(c.id))
    const entries=current.entries.map(e=>{
      if (e.category===id) return {...e,category:target,subcategory:''}
      if (e.subcategory===id) return {...e,subcategory:target}
      return e
    })
    const result={...current,categories,entries}
    if (!validate(result)) throw new Error('分类调整后账本校验失败，未保存')
    return result
  }

  // Restore the two books together. Do not run an old catalog migration on
  // server data: its category IDs, names and removals are authoritative.
  function restoreDelta(response) {
    function requireValid(ok) {
      if(!ok) throw new Error('服务器账本校验失败')
    }
    function fields(row,allowed) {
      requireValid(row && typeof row==='object' && !Array.isArray(row) &&
        Object.keys(row).every(key=>allowed.includes(key)))
    }
    const bookIds=Object.keys(books)
    fields(response,['heads','books','syncedAt'])
    fields(response.heads,bookIds)
    const {heads,syncedAt}=response
    requireValid(Array.isArray(response.books) && response.books.length===bookIds.length &&
      Number.isSafeInteger(syncedAt) && syncedAt>0 && syncedAt<=8640000000000000 &&
      bookIds.some(book=>heads[book]!==null))

    const db=initial(), presets=db.categories
    db.categories=[]
    for(const book of bookIds) {
      const data=response.books.find(row=>row?.book===book)
      fields(data,['book','categories','entries','refunds'])
      const {categories,entries,refunds}=data
      requireValid([categories,entries,refunds].every(Array.isArray))
      const local=presets.filter(c=>c.book===book)
      if(heads[book]===null) {
        // First sync can be interrupted after committing only one book.
        requireValid(!categories.length && !entries.length && !refunds.length)
        db.categories.push(...local)
        continue
      }
      requireValid(typeof heads[book]==='string' && /^[0-9a-f]{64}$/.test(heads[book]))

      // Classify parents first, even if rows came back in ID order. Keep
      // built-in icons on renamed presets and infer custom styles locally.
      const roots=new Map(), restored=[]
      for(const child of [false,true]) for(const row of categories) {
        if((row?.parent!==undefined)!==child) continue
        fields(row,['id','kind','name','parent'])
        const {id,name,kind,parent}=row
        requireValid(typeof name==='string' && (!child || roots.has(parent)))
        const preset=byPurpose.get(id) || revisionOneById.get(id) || legacyDefaults.get(id)
        const {icon,color}=preset && preset.book===book && preset.kind===kind && preset.parent===parent
          ? preset : appearance(name,kind,roots.get(parent))
        const category={...row,book,icon,color,hidden:false,pinned:false}
        if(!child) roots.set(id,category)
        restored.push(category)
      }
      const ranks=new Map(local.map((c,i)=>[c.id,i]))
      const rank=c=>ranks.get(c.id) ?? ranks.size
      restored.sort((a,b)=>rank(a)-rank(b))
      for(const c of restored) db.categories.push(c)

      const originals=new Map()
      for(const row of entries) {
        fields(row,['id','kind','category','subcategory','date','cents','note','created','updated','channel'])
        requireValid((row.channel===undefined || row.channel==='wechat' || row.channel==='alipay') &&
          (row.subcategory===undefined || validID(row.subcategory)))
        const entry={...row,book}
        originals.set(entry.id,entry)
        db.entries.push(entry)
      }
      for(const row of refunds) {
        fields(row,['id','entry','date','cents','created','channel'])
        const {entry,...refund}=row
        const original=originals.get(entry)
        requireValid(original)
        if(!original.refunds) original.refunds=[]
        original.refunds.push(refund)
      }
    }
    // Check IDs, relationships, money limits and combined refund totals
    // against exactly the same rules as a normal local read.
    requireValid(validate(db))
    // If an older phone last wrote these records, preserve its exact baseline
    // until the first read can queue the migration as a real local change.
    if(db.categories.some(retiredPreset)) db.catalogRevision=2
    else if(db.categories.some(oldTravelLeaf) && !db.categories.some(c=>c.id===travel)) db.catalogRevision=3
    if(db.catalogRevision<4) requireValid(validate(upgrade(db)))
    return db
  }

  // Match the original transaction amount on a payment receipt. Reports still
  // use the net spend, even when a refund came in after the purchase month.
  const searchCents = text => cents(text.trim().replace(/^[¥￥]\s*|\s*元$/g,''))
  function amountRange(lower='',upper='') {
    const min=lower.trim(), max=upper.trim()
    const minCents=!min ? undefined : /^0{1,11}(\.0{0,2})?$/.test(min) ? 0 : searchCents(min)
    const maxCents=max ? searchCents(max) : undefined
    if(minCents===null || maxCents===null) throw new Error('请填写有效金额，最多两位小数')
    if(minCents>maxCents) throw new Error('最低金额不能高于最高金额')
    return {minCents,maxCents}
  }
  function matchingCategories(db,q) {
    const byId=new Map(db.categories.map(c=>[c.id,c]))
    const compact=s=>s.toLowerCase().replace(/[\s·/／]+/g,'')
    const path=compact(q)
    return new Set(db.categories.filter(c=>{
      if(c.name.toLowerCase().includes(q)) return true
      if(!c.parent) return isTravelRoot(c) && (q==='旅游' || q==='旅行')
      const root=byId.get(c.parent)
      return compact(root.name+c.name)===path ||
        (isTravelRoot(root) && /^(旅行|旅游)/.test(path) && path.slice(2)===compact(c.name))
    }).map(c=>c.id))
  }
  function list(db, book, period, {kind='',category='',subcategory,query='',minCents,maxCents}={}) {
    const q=query.trim().toLowerCase()
    const exact=q && searchCents(q)
    const channelMatches = channel => (channel==='alipay' && '支付宝'.includes(q)) ||
      (channel==='wechat' && '微信支付'.includes(q))
    const matches=q && !exact && matchingCategories(db,q)
    return db.entries.filter(e=>e.book===book && e.date.startsWith(period)
      && (!kind || e.kind===kind) && (!category || e.category===category)
      && (subcategory===undefined || (e.subcategory || '')===subcategory)
      && (minCents===undefined || e.cents>=minCents) && (maxCents===undefined || e.cents<=maxCents)
      && (exact ? e.cents===exact : !q || e.note.toLowerCase().includes(q) || matches.has(e.category) || matches.has(e.subcategory)
        || channelMatches(e.channel) || (e.refunds?.length &&
          ('退款'.includes(q) || e.refunds.some(r=>channelMatches(r.channel))))))
      .sort((a,b)=>b.date.localeCompare(a.date) || b.created-a.created)
  }
  function sum(entries) {
    let income=0, expense=0
    for (const e of entries) {
      if (e.kind==='in') income+=e.cents
      else expense+=net(e)
    }
    return {income,expense,balance:income-expense}
  }
  function ranking(entries,kind,byChild=false) {
    const groups=new Map()
    for(const e of entries) if(e.kind===kind) {
      const amount=net(e)
      if (!amount) continue
      const id=byChild ? e.subcategory || '' : e.category
      groups.set(id,(groups.get(id)||0)+amount)
    }
    return [...groups].sort((a,b)=>b[1]-a[1])
  }
  // Compare the same book and direction, even when a category appears in
  // just one period. Refunds reduce spend on the purchase date in both.
  function comparePeriods(db,book,period,kind,parent='') {
    const annual=period.length===4
    const previous=annual ? String(Number(period)-1) : moveMonth(period,-1)
    if(previous===period || previous<'1900') return null
    const now=new Map(), then=new Map()
    let current=0, prior=0, hasCurrent=false, hasPrior=false
    for(const e of db.entries) {
      if(e.book!==book || e.kind!==kind || (parent && e.category!==parent)) continue
      const value=net(e)
      let group
      if(e.date.startsWith(period)) { current+=value; hasCurrent=true; group=now }
      else if(e.date.startsWith(previous)) { prior+=value; hasPrior=true; group=then }
      else continue
      if(!value) continue
      const id=parent ? e.subcategory || '' : e.category
      group.set(id,(group.get(id)||0)+value)
    }
    const ids=new Set([...now.keys(),...then.keys()])
    const rows=[...ids].map(id=>{
      const a=now.get(id)||0, b=then.get(id)||0
      return {id,current:a,prior:b,change:a-b}
    }).sort((a,b)=>Math.abs(b.change)-Math.abs(a.change) || b.current-a.current)
    return {period,previous,current,prior,change:current-prior,hasCurrent,hasPrior,rows}
  }
  return {initial,upgrade,validate,restoreDelta,deletionPlan,removeCategory,suggestName,appearance,pickerHint,matchesPicker,isTravelRoot,books,kinds,colors,icons,two,day,asDate,validDay,moveMonth,cents,searchCents,amountRange,calculate,decimal,cash,uid,refunded,net,addRefund,removeRefund,list,sum,ranking,comparePeriods}
})()
if (typeof window !== 'undefined') window.restoreDelta = response => {
  try { return JSON.stringify(Ledger.restoreDelta(response)) } catch { return null }
}
if (typeof module !== 'undefined') module.exports = Ledger
