'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function fixture(){
  const source=fs.readFileSync(path.resolve(__dirname,'../src/runtime/host.cjs'),'utf8'),start=source.indexOf('let __press = null;'),end=source.indexOf('let viewerProc = null;',start);
  assert.ok(start>0&&end>start);
  const mouse=[],keys=[],pending=[];let time=1000,focus='/home';
  const widget={id:1,__p:{name:'card'},focusKey:'card'},hit={w:widget,x:0,y:0,ww:1920,hh:1080};
  const context={__E:{},__hits:[hit],console:{log(){}},Date:{now:()=>time},Math,Number,Set,
    nrdpReal:{gibbon:{scene:{width:1920,height:1080},__evl:{mouse:[event=>mouse.push(event)]}}},sandbox:{__menuAllowed:true,__activePathFn:()=>focus},sceneScale:()=>1.5,
    dispatchKey:(...args)=>keys.push(args),setTimeout:fn=>{pending.push(fn);return 1;},setInterval:()=>({unref(){}})};
  vm.createContext(context);vm.runInContext(source.slice(start,end),context);
  return{context,mouse,keys,widget,hit,advance:ms=>time+=ms,focus:value=>focus=value,flush:()=>{while(pending.length)pending.shift()();}};
}
test('actual host pointer events share AUI logical coordinates at scaled scene sizes',()=>{
  const f=fixture();f.context.dispatchMouse('press',.5,.5,0,1);f.context.dispatchMouse('release',.5,.5,0,0);
  assert.equal(f.mouse.length,2);assert.equal(f.mouse[0].data.global.x,640);assert.equal(f.mouse[0].data.global.y,360);assert.equal(f.mouse[0].data.widgets[0].x,640);
  f.mouse.length=0;f.context.clickHit(f.hit);f.flush();assert.equal(f.mouse.length,2);assert.equal(f.mouse[0].data.global.x,640);assert.equal(f.mouse[0].data.global.y,360);
  f.mouse.length=0;f.context.dispatchMouse('press',NaN,.5,0,1);f.context.dispatchMouse('press',1.2,.5,0,1);assert.equal(f.mouse.length,0);
});
test('modern-route wheel fallback supports both axes, fractional accumulation and bounded rate',()=>{
  const f=fixture();f.context.dispatchPointerLine('WHEEL 0.5 0.5 0 -0.5');assert.equal(f.keys.length,0);
  f.context.dispatchPointerLine('WHEEL 0.5 0.5 0 -0.6');assert.equal(f.keys[0][0],'down');
  f.context.dispatchPointerLine('WHEEL 0.5 0.5 3 0');assert.equal(f.keys.length,1);
  f.advance(100);f.context.dispatchPointerLine('WHEEL 0.5 0.5 1 0');assert.equal(f.keys[1][0],'right');
  f.advance(100);f.context.dispatchPointerLine('MOUSE wheel 0.5 0.5 2 0');assert.equal(f.keys[2][0],'left');
  assert.ok(f.keys.every(key=>key[3]===true));
});
test('wheel input over playback controls never synthesizes seek or playback keys',()=>{
  const f=fixture();f.widget.__p.name='scrubhead-hitbox';f.context.dispatchWheel(.5,.5,3,0);assert.equal(f.keys.length,0);
  f.widget.__p.name='card';f.focus('/playback/controls');f.advance(100);f.context.dispatchWheel(.5,.5,0,-1);assert.equal(f.keys.length,0);
});
test('a touch tap emits one pointer click pair and a swipe emits navigation without a click',()=>{
  const f=fixture();f.context.dispatchPointerLine('TOUCH start 0.5 0.5');f.context.dispatchPointerLine('TOUCH end 0.5 0.5');
  assert.deepEqual(f.mouse.filter(event=>['mousePress','mouseRelease'].includes(event.data.type)).map(event=>event.data.type),['mousePress','mouseRelease']);assert.equal(f.keys.length,0);
  f.mouse.length=0;f.advance(100);f.context.dispatchTouch('start',.6,.5);f.advance(100);f.context.dispatchTouch('move',.3,.5);f.context.dispatchTouch('end',.2,.5);
  assert.equal(f.keys[0][0],'right');assert.equal(f.mouse.some(event=>['mousePress','mouseRelease'].includes(event.data.type)),false);
});
test('touch dragging uses the original draggable mouse contract and cancellation cannot click',()=>{
  const f=fixture();f.widget.draggable=true;f.context.dispatchTouch('start',.2,.5);f.advance(40);f.context.dispatchTouch('move',.5,.5);f.context.dispatchTouch('end',.5,.5);
  const drag=f.mouse.filter(event=>['mousePress','mouseMove','mouseRelease'].includes(event.data.type));assert.ok(drag.some(event=>event.data.type==='mouseMove'&&event.data.buttons===1));assert.equal(drag.at(-1).data.type,'mouseRelease');
  f.mouse.length=0;f.advance(100);f.context.dispatchTouch('start',.5,.5);f.context.dispatchTouch('cancel',.5,.5);
  const cancelledRelease=f.mouse.find(event=>event.data.type==='mouseRelease');assert.ok(cancelledRelease);assert.equal(cancelledRelease.data.widgets.length,0);assert.equal(f.mouse.at(-1).data.type,'mouseChange');assert.equal(f.keys.length,0);
});
