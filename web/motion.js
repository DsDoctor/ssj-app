'use strict';

// Always update the real controls synchronously. Animation never gates an action or a save.
const LedgerMotion = (() => {
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const ease='cubic-bezier(.2,.78,.2,1)'
  const enabled=()=>!reduced.matches && typeof Element.prototype.animate==='function'
  const playing=new WeakMap()
  function play(el,frames,duration=190) {
    if(!el || !enabled()) return
    playing.get(el)?.cancel()
    const animation=el.animate(frames,{duration,easing:ease})
    playing.set(el,animation)
    return animation
  }
  function reveal(el,x=0,y=6,duration=180) {
    return play(el,[{opacity:.2,transform:'translate('+x+'px,'+y+'px)'},{opacity:1,transform:'none'}],duration)
  }
  function highlight(el) {
    play(el,[{backgroundColor:'#e0eee8'},{backgroundColor:'transparent'}],410)
  }
  function chart(container) {
    if(!enabled()) return
    for(const bar of container.querySelectorAll('.bars div')) play(bar,[{transform:'scaleY(.08)'},{transform:'none'}],320)
    const ring=container.querySelector('.donut')
    play(ring,[{opacity:.2,transform:'scale(.86) rotate(-14deg)'},{opacity:1,transform:'none'}],260)
    for(const line of [...container.querySelectorAll('.rank progress')].slice(0,10))
      play(line,[{transform:'scaleX(.08)'},{transform:'none'}],300)
  }

  // Keep the departing content at its original scroll offset during navigation.
  // It is inert, is never the target of queries by id, and lasts at most one transition.
  let leaving
  function paint(page,nav,next,draw) {
    leaving?.remove()
    const previous=page.dataset.view
    page.dataset.view=next
    if(!previous || previous===next || !enabled()) return draw()
    const top=view=>view==='home'||view==='stats'
    const tabs=top(previous) && top(next)
    const edit=next==='editing'||previous==='editing'
    const depth=view=>top(view)?0:view==='child'?2:view==='editing'?3:1
    const direction=tabs?(next==='stats'?1:-1):Math.sign(depth(next)-depth(previous))
    const outgoing=document.createElement('div')
    outgoing.className='departing'
    outgoing.inert=true
    outgoing.setAttribute('aria-hidden','true')
    const old=document.createElement('main')
    old.className=page.className
    const scroll=page.scrollTop, inside=page.querySelector('.editor')?.scrollTop
    old.append(...page.childNodes)
    for(const el of old.querySelectorAll('[id]')) el.removeAttribute('id')
    outgoing.append(old)
    if(!nav.hidden && !tabs) {
      const oldNav=document.createElement('nav')
      oldNav.append(...nav.childNodes)
      outgoing.append(oldNav)
    }
    if(tabs) outgoing.style.bottom=nav.offsetHeight+'px'
    page.parentElement.append(outgoing)
    old.scrollTop=scroll
    if(inside) old.querySelector('.editor').scrollTop=inside
    leaving=outgoing
    draw()
    const travel=n=>edit?'translateY('+n+'px)':'translateX('+n+'px)'
    const distance=tabs?32:edit?78:52
    const duration=tabs?205:245
    const exit=play(outgoing,[{opacity:1,transform:'none'},
      {opacity:0,transform:travel(-direction*(direction<0?distance:distance/2))}],duration-35)
    exit.onfinish=exit.oncancel=()=>{
      outgoing.remove()
      if(leaving===outgoing) leaving=null
    }
    play(page,[{opacity:0,transform:travel(direction*(direction>0?distance:distance/2))},
      {opacity:1,transform:'none'}],duration)
    if(!nav.hidden && !tabs) reveal(nav,0,20,duration)
    if(tabs) reveal(nav.querySelector('.active .tab-icon'),0,4)
    if(next==='stats' || next==='detail') chart(page)
  }

  // Changing levels in one sheet keeps the backdrop in place. Only the content
  // moves horizontally, while the top edge settles to the new height.
  let resize
  function sheetChange(sheet,level,draw) {
    const previous=sheet.open ? Number(sheet.dataset.level) : 0
    const from=previous ? sheet.offsetHeight : 0
    resize?.cancel()
    sheet.dataset.level=level
    draw()
    if(!previous || !enabled()) return
    const to=sheet.offsetHeight
    if(from!==to) resize=play(sheet,[{height:from+'px'},{height:to+'px'}],220)
    if(previous!==level) {
      const dx=Math.sign(level-previous)*30
      reveal(sheet.querySelector('.sheet-top'),dx/2,0)
      reveal(sheet.querySelector('.sheet-body'),dx,0,215)
    }
  }
  function segment(button,update) {
    const group=button.parentElement
    const old=group.querySelector('.chosen')
    const dx=old.offsetLeft-button.offsetLeft
    update()
    const next=document.querySelector('[data-group="'+group.dataset.group+'"]')
    if(!dx || !next) return
    play(next.querySelector('.switch-track'),[{translate:dx+'px'},{translate:'0px'}],215)
    if(group.dataset.group!=='type') {
      play(next.querySelector('.chosen'),[{color:'#315959'},{color:'white'}],165)
    }
  }
  return {enabled,play,reveal,highlight,chart,paint,sheetChange,segment}
})()
