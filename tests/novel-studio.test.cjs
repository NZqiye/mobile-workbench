const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');
const ctx=vm.createContext({crypto});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../lib/novel-studio.js'),'utf8').replace(/export /g,''),ctx);
const plain=value=>JSON.parse(JSON.stringify(value));
const original={id:'chapter-1',kind:'chapter',workId:'work-1',title:'第一章',content:'原始稿',revision:'a',ancestors:[],updatedAt:1};

test('Chinese text counts characters and Latin words without punctuation',()=>{
 assert.equal(ctx.novelWordCount('夜色初深。Hello world! 2026'),7);
 assert.equal(ctx.novelWordCount(' \n，！'),0);
});
test('sequential revisions retain ancestry and recoverable original content',()=>{
 const next=ctx.reviseNovelDocument(original,{content:'新版'},2,'b');
 assert.equal(next.history[0].content,'原始稿');assert.deepEqual(plain(next.ancestors),['a']);
 assert.equal(ctx.mergeNovelDocuments([next],[original])[0].content,'新版');
 assert.equal(ctx.mergeNovelDocuments([original],[next])[0].content,'新版');
});
test('concurrent revisions preserve both texts and stable copies across repeated and reversed merges',()=>{
 const left=ctx.reviseNovelDocument(original,{content:'手机稿'},2,'b');
 const right=ctx.reviseNovelDocument(original,{content:'电脑稿'},3,'c');
 const merged=ctx.mergeNovelDocuments([left],[right]);
 assert.equal(merged.length,2);assert.deepEqual(plain(merged.map(x=>x.content)).sort(),['手机稿','电脑稿'].sort());
 assert.deepEqual(plain(ctx.mergeNovelDocuments([right],[left])),plain(merged));
 assert.equal(ctx.mergeNovelDocuments(merged,[right,left,original]).length,2);
 const copy=merged.find(x=>x.conflictOf);
 const editedCopy=ctx.reviseNovelDocument(copy,{content:'整理冲突稿'},4,'d');
 const again=ctx.mergeNovelDocuments([left,editedCopy],[right,original]);
 assert.equal(again.find(x=>x.id===copy.id).content,'整理冲突稿');
});
test('recycle and restore remain revisions and stale cloud records cannot resurrect a deleted chapter',()=>{
 const deleted=ctx.reviseNovelDocument(original,{deleted:true},2,'b');
 assert.equal(ctx.mergeNovelDocuments([deleted],[original])[0].deleted,true);
 const restored=ctx.reviseNovelDocument(deleted,{deleted:false},3,'c');
 assert.equal(ctx.mergeNovelDocuments([deleted],[restored])[0].deleted,false);
 assert.equal(restored.content,original.content);
});
test('a resolved descendant does not manufacture a conflict when all earlier branches arrive out of order',()=>{
 const left=ctx.reviseNovelDocument(original,{content:'左稿'},2,'b');
 const right=ctx.reviseNovelDocument(original,{content:'右稿'},3,'c');
 const resolved=ctx.reviseNovelDocument({...left,ancestors:['a','c']},{content:'合稿'},4,'d');
 assert.equal(ctx.mergeNovelDocuments([original,right],[left,resolved]).length,1);
 assert.equal(ctx.mergeNovelDocuments([original,right],[left,resolved])[0].content,'合稿');
});
test('server keeps manuscript snapshots append-only and returns conflicting originals together',async()=>{
 const api=vm.createContext({Buffer,Response,Request,JSON,mergeNovelDocuments:ctx.mergeNovelDocuments,isAuthorized:()=>true,isSameOrigin:()=>true,readJson:r=>r.json(),validSyncName:()=>true,syncBodyLimit:4e6,nowText:()=>'',watchSyncHeadName:'__watch_sync_v1',watchSyncNames:['consultations','watchCheckins','deletedIds:consultations','deletedIds:watchCheckins','deletedTmdbWatchlist']});
 const l=ctx.reviseNovelDocument(original,{content:'手机'},2,'b'),r=ctx.reviseNovelDocument(original,{content:'电脑'},3,'c');
 let deletionCalls=0;
 api.syncConfig=()=>({page:'app_state',userId:'personal-workbench',supabase:{from:()=>({select(){return this;},eq(){return this;},like(){return this;},order(){return this;},range:async()=>({data:[{title:'personal-workbench:novelDocuments',note:JSON.stringify([l])},{title:'personal-workbench:novelDocuments',note:JSON.stringify([r])}]}),insert:()=>({select:async()=>({data:[{id:1}]})}),delete:()=>{deletionCalls++;throw Error('must not delete manuscripts')}})}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/api/sync/route.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/export /g,''),api);
 const response=await api.GET(new Request('https://app.test/api/sync'));assert.equal((await response.json()).items.novelDocuments.length,2);
 const post=await api.POST(new Request('https://app.test/api/sync',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'novelDocuments',value:[l]})}));assert.equal(post.status,200);assert.equal(deletionCalls,0);
});
test('export includes ordered chapters and volumes, excludes deleted drafts and private settings',()=>{
 const work={id:'work-1',title:'山海记',synopsis:'故事简介',outline:'私人剧透'};
 const docs=[{...original,order:2,volume:'第一卷'},{...original,id:'chapter-2',title:'序章',order:1,content:'序言'},{...original,id:'deleted',deleted:true,content:'不要导出'}];
 const md=ctx.exportNovel(work,docs,'md');
 assert.ok(md.indexOf('序章')<md.indexOf('第一章'));assert.match(md,/## 第一卷/);assert.match(md,/### 第一章/);
 assert.ok(!md.includes('私人剧透'));assert.ok(!md.includes('不要导出'));
 const txt=ctx.exportNovel(work,docs,'txt');assert.ok(!txt.includes('# '));assert.ok(txt.includes('原始稿'));
});
test('history is bounded and restoring a snapshot can itself be undone through another version',()=>{
 let doc=original;
 for(let i=0;i<15;i++)doc=ctx.reviseNovelDocument(doc,{content:'稿'+i},i+2,'v'+i);
 assert.equal(doc.history.length,8);
 const last=doc.content;const restore=ctx.reviseNovelDocument(doc,{content:doc.history[0].content},100,'restore');
 assert.equal(restore.history.at(-1).content,last);
});
test('full backups accept novel documents but older backups do not erase novels by adding an empty field',()=>{
 const backupCtx=vm.createContext({});vm.runInContext(fs.readFileSync(path.join(__dirname,'../lib/markdown-backup.js'),'utf8').replace(/export /g,''),backupCtx);
 const result=backupCtx.decodeMarkdownBackup(JSON.stringify({version:1,novelDocuments:[original]}));assert.equal(result.novelDocuments[0].content,'原始稿');
 const old=backupCtx.decodeMarkdownBackup(JSON.stringify({version:1,notes:[]}));assert.equal(old.novelDocuments,undefined);
 assert.throws(()=>backupCtx.decodeMarkdownBackup(JSON.stringify({version:1,novelDocuments:{}})));
});
