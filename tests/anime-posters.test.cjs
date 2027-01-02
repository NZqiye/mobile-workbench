const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function animeRoute({tmdb = true, matches = true, posterPath = '/tmdb.jpg', year = '2026', sequel = false, duplicateMovie = false} = {}) {
  const subject = {id:10,name:sequel?'氷の城壁 第2期':'Anime',name_cn:sequel?'冰之城墙 第二季':'动画作品',date:'2026-10-01',type:2,images:{large:'https://lain.bgm.tv/pic/cover/l/large.jpg',common:'https://lain.bgm.tv/pic/cover/c/common.jpg'},rating:{score:8},collection:{}};
  const source=fs.readFileSync(path.join(__dirname,'../app/api/anime-updates/route.js'),'utf8').replace(/^import .*;\r?\n/,'').replace('export const maxDuration','const maxDuration').replace('export async function GET','async function GET');
  // Keep the mocked show in the active season regardless of the test runner's date.
  class SeasonDate extends Date {
    constructor(...args) { super(...(args.length ? args : [SeasonDate.now()])); }
    static now() { return Date.parse("2026-10-02T00:00:00Z"); }
  }
  const context=vm.createContext({URL,Response,AbortSignal,Intl,Date:SeasonDate,tmdbToken:tmdb?'test':'',
    fetch:async url=>({ok:true,json:async()=>String(url).endsWith('/calendar')?[]:{data:[subject]}}),
    fetchTmdb:async url=>({ok:true,json:async()=>{const parsed=new URL(url);const title=sequel?'氷の城壁':'Anime';const candidate={id:90,name:title,original_name:sequel?'Ice Wall':'Anime',first_air_date:`${year}-10-01`,media_type:'tv',genre_ids:[16],poster_path:posterPath};return parsed.pathname.includes('/search/multi')?({results:matches&&(parsed.searchParams.get('query')===title||!sequel)?[candidate,...(duplicateMovie?[{...candidate,id:91,media_type:'movie'}]:[])]:[]}):({poster_path:null,images:{posters:[{file_path:'/localized-poster.jpg',iso_639_1:'ja'}]}})}}),
    mapTmdbResult:item=>({tmdbId:item.id,tmdbMediaType:item.media_type,title:'动画作品',posterUrl:item.poster_path?`https://image.tmdb.org/t/p/w342${item.poster_path}`:'',summary:'中文简介'}),
  });
  vm.runInContext(source,context);
  return {get:async()=>(await context.GET({url:'http://localhost/api/anime-updates'})).json(),normalize:context.normalizeSubject,seasonless:context.seasonlessTitle,isMusic:context.isMusicSubject,normalizeSubjects:context.normalizeSubjects};
}

test('music videos and songs are excluded from anime recommendations',()=>{
  const route=animeRoute();
  assert.equal(route.isMusic({name:'世界计划 六周年歌曲 2DMV'}),true);
  assert.equal(route.isMusic({name:'普通动画',meta_tags:['music video']}),true);
  assert.equal(route.normalizeSubjects([{id:1,type:2,name:'世界计划 六周年歌曲 2DMV'}]).length,0);
  assert.equal(route.normalizeSubjects([{id:2,type:2,name:'普通动画'}]).length,1);
});

test('anime recommendations do not use Bangumi images as posters',()=>{
  const route=animeRoute();
  assert.equal(route.normalize({id:1,name:'作品',images:{large:'large',common:'common'}},0).posterUrl,'');
  assert.equal(route.normalize({id:1,name:'作品',images:{large:'large'}},0).posterUrl,'');
  assert.equal(route.normalize({id:1,name:'作品'},0).posterUrl,'');
});

test('TMDB enrichment supplies the matching work poster without a Bangumi fallback',async()=>{
  const data=await animeRoute().get();
  const item=data.sections.find(section=>section.id==='animeHot').items[0];
  assert.equal(item.bangumiId,10);
  assert.equal(item.tmdbId,90);
  assert.equal(item.posterUrl,'https://image.tmdb.org/t/p/w342/tmdb.jpg');
  assert.equal(item.posterFallbackUrl,undefined);
});

test('a unique exact TMDB title is matched despite a different franchise premiere year',async()=>{
  const data=await animeRoute({year:'2021'}).get();
  const item=data.sections.find(section=>section.id==='animeHot').items[0];
  assert.equal(item.tmdbId,90);
  assert.equal(item.posterUrl,'https://image.tmdb.org/t/p/w342/tmdb.jpg');
});

test('TMDB poster images are checked when the search result omits poster_path',async()=>{
  const data=await animeRoute({posterPath:null}).get();
  const item=data.sections.find(section=>section.id==='animeHot').items[0];
  assert.equal(item.posterUrl,'https://image.tmdb.org/t/p/w342/localized-poster.jpg');
});

test('seasoned anime titles fall back to an exact TMDB franchise title',async()=>{
  const data=await animeRoute({sequel:true,year:'2021'}).get();
  const item=data.sections.find(section=>section.id==='animeHot').items[0];
  assert.equal(item.tmdbId,90);
  assert.equal(item.posterUrl,'https://image.tmdb.org/t/p/w342/tmdb.jpg');
});

test('the TV series wins when TMDB lists duplicate TV and movie entries for one anime',async()=>{
  const data=await animeRoute({duplicateMovie:true}).get();
  const item=data.sections.find(section=>section.id==='animeHot').items[0];
  assert.equal(item.tmdbId,90);
  assert.equal(item.tmdbMediaType,'tv');
});

test('season suffixes in Japanese, Chinese and CLANNAD subtitle forms reduce to the franchise title',()=>{
  const route=animeRoute();
  assert.equal(route.seasonless('転生したら剣でしたII'),'転生したら剣でした');
  assert.equal(route.seasonless('3月のライオン 第2シリーズ'),'3月のライオン');
  assert.equal(route.seasonless('CLANNAD 〜AFTER STORY〜'),'CLANNAD');
});

test('unmatched anime and an unconfigured TMDB show no non-TMDB poster',async()=>{
  for(const options of [{matches:false},{tmdb:false}]){
    const data=await animeRoute(options).get();
    const item=data.sections.find(section=>section.id==='animeHot').items[0];
    assert.equal(item.posterUrl,'');
    assert.equal(item.tmdbId,undefined);
  }
});
