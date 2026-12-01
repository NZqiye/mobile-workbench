const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

function load() {
  const context = vm.createContext({ ...crypto, Buffer, URL, URLSearchParams, AbortSignal, Response, Date });
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'../lib/zlibrary.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,''),context);
  return context;
}
const session = {id:'15',key:'test-session-key',email:'reader@example.test'};
test('Z-Library sessions encrypt tokens and are bound to the workbench login, expire and reject tampering',()=>{
  const ctx=load(),secret='s'.repeat(40),now=1700000000000;
  const token=ctx.sealZLibrarySession(session,'primary-login',secret,now);
  assert.ok(!token.includes(session.key));
  assert.equal(ctx.openZLibrarySession(token,'primary-login',secret,now+1).key,session.key);
  assert.equal(ctx.openZLibrarySession(token,'other-login',secret,now+1),null);
  assert.equal(ctx.openZLibrarySession(token,'primary-login',secret,now+31*86400000),null);
  assert.equal(ctx.openZLibrarySession(token.slice(0,-6)+'AAAAAA','primary-login',secret,now),null);
  assert.equal(ctx.openZLibrarySession(token,'primary-login','x'.repeat(40),now),null);
});
test('login sends credentials only to the pinned HTTPS endpoint and returns a usable session without a password',async()=>{
  const ctx=load(),calls=[];
  const result=await ctx.loginZLibrary('reader@example.test','dummy-pass',async(url,init)=>{calls.push({url,init});return Response.json({success:1,user:{id:15,remix_userkey:session.key,name:'Reader'}})});
  assert.equal(calls[0].url,'https://z-lib.sk/eapi/user/login');
  assert.equal(calls[0].init.redirect,'manual');
  assert.equal(calls[0].init.body.get('password'),'dummy-pass');
  assert.equal(result.id,'15');assert.equal(result.password,undefined);
  await assert.rejects(ctx.loginZLibrary('bad','p',()=>{throw Error('unexpected')}),/有效邮箱/);
});
test('upstream access blocks and non-JSON do not masquerade as invalid passwords or an empty catalogue',async()=>{
  const ctx=load();
  for(const status of [307,403,517]) await assert.rejects(ctx.loginZLibrary('a@b.test','p',async()=>new Response('',{status})),e=>e.status===503&&/拦截/.test(e.message));
  await assert.rejects(ctx.loginZLibrary('a@b.test','p',async()=>new Response('<html>captcha</html>')),e=>e.status===503);
  await assert.rejects(ctx.loginZLibrary('a@b.test','p',async()=>Response.json({success:0,error:'private debug message'})),e=>e.status===401&&!e.message.includes('private debug'));
});
test('search normalizes editions, pagination, unsafe covers and malicious external links',async()=>{
  const ctx=load();let request;
  const result=await ctx.searchZLibrary('召唤万岁',1,session,async(url,init)=>{
    request={url,init};return Response.json({success:1,books:[{id:'9',hash:'abc123',title:'召唤万岁',author:'霞飞双颊',extension:'epub',cover:'javascript:alert(1)',href:'https://attacker.test/',filesizeString:'1 MB'},{id:'bad',hash:'../etc',title:'invalid'}],pagination:{next:2}});
  });
  assert.equal(request.url,'https://z-lib.sk/eapi/book/search');
  assert.equal(request.init.body.get('message'),'召唤万岁');
  assert.equal(request.init.headers['remix-userkey'],session.key);
  assert.equal(result.items.length,1);assert.equal(result.items[0].cover,'');
  assert.equal(result.items[0].url,'https://z-lib.sk/book/9/abc123');assert.equal(result.items[0].format,'EPUB');assert.equal(result.nextPage,2);
  await assert.rejects(ctx.searchZLibrary('book',0,session,()=>{throw Error('unexpected')}),/页码/);
});
test('native bridge routes credential operations independently from notification and audio replies',async()=>{
  const pendingMessages=[],listeners=new Map();
  const context=vm.createContext({window:{addEventListener:(n,f)=>listeners.set(n,f),dispatchEvent(){}},document:{documentElement:{classList:{add(){}}}},DOMException,Event});
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'../android/assets/native-shell.js'),'utf8'),context);
  const port={postMessage:m=>pendingMessages.push(JSON.parse(m)),close(){}};
  listeners.get('message')({data:'qiye-native-port',ports:[port]});
  const promise=context.window.QiyeNative.bookCredentials('get','personal-workbench');
  const sent=pendingMessages[0];assert.equal(sent.action,'book-credentials');assert.equal(sent.password,undefined);
  port.onmessage({data:JSON.stringify({id:sent.id,credentials:{email:'reader@example.test',password:'test-only'}})});
  assert.equal((await promise).password,'test-only');
});

test('API requires workbench authorization, same-origin requests and a bound session before searching',async()=>{
  const ctx=load();
  let authorized=false,sameOrigin=true,searchCalls=0;
  Object.assign(ctx,{
    isAuthorized:()=>authorized,isSameOrigin:()=>sameOrigin,
    unauthorizedResponse:()=>Response.json({error:'unauthorized'},{status:401}),
    readJson:r=>r.json(),requestSessionToken:()=> 'current-workbench-login',
    process:{env:{WORKBENCH_SESSION_SECRET:'s'.repeat(40)}},
  });
  const source=fs.readFileSync(require('node:path').join(__dirname,'../app/api/zlibrary/route.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,'');
  vm.runInContext(source,ctx);
  const request=(payload,cookie='')=>new Request('https://app.example/api/zlibrary',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(payload)});
  assert.equal((await ctx.POST(request({action:'login'}))).status,401);
  authorized=true;sameOrigin=false;assert.equal((await ctx.POST(request({action:'login'}))).status,403);sameOrigin=true;
  assert.equal((await ctx.POST(request(null))).status,400);
  assert.equal((await ctx.POST(request({action:'search',keyword:'book'}))).status,401);
  ctx.searchZLibrary=async()=>{searchCalls++;return{items:[],page:1,nextPage:null}};
  const binding=ctx.zLibraryBinding('current-workbench-login');
  const token=ctx.sealZLibrarySession(session,binding,'s'.repeat(40));
  const cookie='workbench_zlibrary='+token;
  assert.equal((await ctx.POST(request({action:'search',keyword:'book'},cookie))).status,200);
  assert.equal(searchCalls,1);
  const loggedOut=await ctx.POST(request({action:'logout'},cookie));
  assert.match(loggedOut.headers.get('set-cookie'),/HttpOnly.*SameSite=Strict.*Max-Age=0/);
  const other=ctx.sealZLibrarySession(session,'another-login','s'.repeat(40));
  assert.equal((await ctx.POST(request({action:'search',keyword:'book'},'workbench_zlibrary='+other))).status,401);
});
