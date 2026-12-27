// For isolated emulator tests and browser previews only. Never packaged with the app.
function sample(L) {
  const db=L.initial()
  const date=new Date(2026,11,18,12)
  const rows=[
    ['out','bowl-chopsticks','meal',3250,'午餐',0],['out','car','parking',800,'停车',0],
    ['out','bowl-chopsticks','drink',1700,'咖啡',1],['in','moneybag','business',240000,'设计咨询',1],
    ['out','shopping-cart','daily',15680,'日用品',2],['out','bowl-chopsticks','ingredient',18600,'生鲜食材',3],
    ['out','car','transit',28500,'交通卡充值',4],['out','book','books',6990,'书籍',6],
    ['out','calendar','tools',2500,'软件订阅',7],['in','moneybag','base',860000,'基本工资',9]
  ]
  db.entries=rows.map(([kind,icon,child,cents,note,offset],i)=>{
    const t=new Date(date.getTime()-offset*86400000-i*60000)
    const category='p-'+kind+'-'+icon
    return {id:'sample'+i,book:'p',kind,cents,category,subcategory:category+'-'+child,note,date:L.day(t),created:+t,updated:+t}
  })
  return db
}
if(typeof module!=='undefined') module.exports=sample
