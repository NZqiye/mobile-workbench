const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

function javaMethod(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, signature);
  let depth = 1, end = source.indexOf("{", start) + 1;
  for (; depth; end++) {
    if (source[end] === "{") depth++;
    if (source[end] === "}") depth--;
  }
  return source.slice(start, end);
}

test("native poster cache recovers artwork and retries failures without a refresh loop", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "qiye-widget-posters-"));
  const javaRoot = "C:/Program Files/ojdkbuild/java-17-openjdk-17.0.3.0.6-1/bin";
  const source = fs.readFileSync("android/src/cc/qiyeonline/workbench/WidgetImages.java", "utf8");
  // Exercise the real cache, retry and metadata code; Android bitmaps and image downloads are stubbed.
  const methods = ["static String posterKey(", "private static File file(", "static Bitmap poster(", "static void refresh(", "private static String resolvePoster(", "private static Bitmap downloadPoster("].map(signature => javaMethod(source, signature));
  const files = {
    "android/content/Context.java": `package android.content; public class Context {
      private final java.io.File cache; public Context(java.io.File cache){this.cache=cache;}
      public Context getApplicationContext(){return this;} public java.io.File getCacheDir(){return cache;}
      public java.io.File getNoBackupFilesDir(){return new java.io.File(cache.getParentFile(),"no-backup");} }`,
    "android/os/SystemClock.java": `package android.os; public class SystemClock { public static volatile long time=1000; public static long elapsedRealtime(){return time;} }`,
    "android/graphics/Bitmap.java": `package android.graphics; public class Bitmap {
      public enum CompressFormat{PNG} public void recycle(){}
      public boolean compress(CompressFormat format,int quality,java.io.OutputStream out)throws java.io.IOException{out.write("image".getBytes());return true;} }`,
    "android/graphics/BitmapFactory.java": `package android.graphics; public class BitmapFactory {
      public static Bitmap decodeStream(java.io.InputStream stream)throws java.io.IOException{return new String(stream.readAllBytes()).equals("image")?new Bitmap():null;} }`,
    "org/json/JSONObject.java": `package org.json; public class JSONObject {
      private final java.util.Map<String,Object> values=new java.util.HashMap<>();
      public JSONObject(){} public JSONObject(String json){if(json.startsWith("posterUrl="))values.put("posterUrl",json.substring(10));}
      public JSONObject put(String key,Object value){values.put(key,value);return this;}
      public String optString(String key){return String.valueOf(values.getOrDefault(key,""));} }`,
    "org/json/JSONArray.java": `package org.json; public class JSONArray {
      private final java.util.List<JSONObject> rows=new java.util.ArrayList<>();
      public JSONArray put(JSONObject row){rows.add(row);return this;} public JSONObject getJSONObject(int i){return rows.get(i);} public int length(){return rows.size();} }`,
    "cc/qiyeonline/workbench/WorkbenchWidgets.java": `package cc.qiyeonline.workbench;
      import org.json.*; import android.content.Context;
      class WorkbenchWidgets { static JSONArray rows=new JSONArray(); static int updates; static boolean active=true;
      static boolean hasWatch(Context c){return active;} static JSONObject read(Context c){return new JSONObject();}
      static String today(){return "2027-01-02";} static JSONArray upcoming(JSONObject data,String today){return rows;}
      static void updateAll(Context c){updates++;WidgetImages.refresh(c);} }`,
    "cc/qiyeonline/workbench/WidgetImages.java": `package cc.qiyeonline.workbench;
      import android.content.Context; import android.graphics.*; import java.io.*; import java.net.*; import java.nio.file.*;
      import java.security.MessageDigest; import java.util.*; import java.util.concurrent.*; import java.util.concurrent.atomic.*; import org.json.*;
      final class WidgetImages {
      private static final ExecutorService worker=Executors.newSingleThreadExecutor();
      private static final AtomicBoolean running=new AtomicBoolean(),pending=new AtomicBoolean();
      private static final Map<String,Long> retryAfter=new HashMap<>();
      ${methods.join(" ")}
      private static Bitmap download(String url)throws Exception{return PosterCheck.download(url);}
      static void idle()throws Exception{for(int i=0;i<100;i++){worker.submit(()->{}).get(2,TimeUnit.SECONDS);if(!running.get()&&!pending.get())return;}throw new AssertionError("refresh loop");}
      static void stop(){worker.shutdownNow();} }`,
    "cc/qiyeonline/workbench/PosterCheck.java": `package cc.qiyeonline.workbench;
      import android.content.Context; import android.graphics.*; import android.os.SystemClock;
      import java.net.*; import java.io.*; import java.nio.file.*; import org.json.*;
      public class PosterCheck {
      static int images,artworks; static boolean offline;
      static void check(boolean value,String message){if(!value)throw new AssertionError(message);}
      static JSONObject row(String id,String poster){return new JSONObject().put("id",id).put("tmdbId",id).put("tmdbType","tv").put("poster",poster);}
      static Bitmap download(String url)throws Exception{
        images++; if(offline||url.endsWith("stale.jpg")||url.endsWith("w185/app-only.jpg"))throw new IOException("offline");
        check(url.startsWith("https://image.tmdb.org/t/p/w185/")||url.equals("https://image.tmdb.org/t/p/w342/app-only.jpg"),"thumbnail origin");
        return new Bitmap();
      }
      static void refresh(Context context)throws Exception{WidgetImages.refresh(context);WidgetImages.idle();}
      public static void main(String[] args)throws Exception{
        URL.setURLStreamHandlerFactory(protocol->protocol.equals("https")?new URLStreamHandler(){
          protected URLConnection openConnection(URL url){return new HttpURLConnection(url){
            public void disconnect(){} public boolean usingProxy(){return false;} public void connect(){}
            public int getResponseCode(){artworks++;check(url.getHost().equals("qiyeonline.cc.cd")&&url.getQuery().matches("id=[1-9][0-9]*&type=tv"),"exact artwork identity");return offline?503:200;}
            public InputStream getInputStream(){return new ByteArrayInputStream("posterUrl=https://image.tmdb.org/t/p/w342/recovered.jpg".getBytes());}
          };}
        }:null);
        Context context=new Context(new File(args[0]));
        try{
          JSONObject missing=row("146339","");WorkbenchWidgets.rows=new JSONArray().put(missing);
          check(WidgetImages.poster(context,missing)==null,"cold read should show a placeholder");
          check(new File(context.getNoBackupFilesDir(),"widget-posters").list().length==0,"cold read must not create an empty poster");
          refresh(context);
          check(images==1&&artworks==1&&WorkbenchWidgets.updates==1,"missing poster is recovered once");
          check(WidgetImages.poster(context,missing)!=null,"recovered poster is available to widget");
          refresh(context);check(images==1&&artworks==1,"cache avoids network and repaint loop");
          File saved=new File(context.getNoBackupFilesDir(),"widget-posters");
          check(saved.isDirectory(),"posters must survive cache cleanup");
          File legacy=new File(context.getCacheDir(),"widget-posters");
          legacy.mkdirs();
          File thumbnail=saved.listFiles()[0];
          File old=new File(legacy,thumbnail.getName());
          Files.move(thumbnail.toPath(),old.toPath());
          offline=true;refresh(context);
          check(WidgetImages.poster(context,missing)!=null&&thumbnail.isFile()&&images==1,"upgrade should reuse 1.3.9 artwork offline");
          offline=false;
          Files.write(thumbnail.toPath(),new byte[]{0});
          SystemClock.time+=60001;refresh(context);check(images==2&&WidgetImages.poster(context,missing)!=null,"corrupt cache is redownloaded");
          JSONObject stale=row("42","https://image.tmdb.org/t/p/w185/stale.jpg");WorkbenchWidgets.rows=new JSONArray().put(stale);refresh(context);
          check(images==5&&artworks==3&&WidgetImages.poster(context,stale)!=null,"failed old URL uses recovered artwork");
          JSONObject appOnly=row("43","https://image.tmdb.org/t/p/w185/app-only.jpg");WorkbenchWidgets.rows=new JSONArray().put(appOnly);refresh(context);
          check(images==7&&artworks==3&&WidgetImages.poster(context,appOnly)!=null,"use the app image when the widget thumbnail is unavailable");
          JSONObject retry=row("99","");WorkbenchWidgets.rows=new JSONArray().put(retry);offline=true;refresh(context);
          int failures=artworks;refresh(context);check(artworks==failures,"failed downloads respect cooldown");
          offline=false;SystemClock.time+=60001;refresh(context);check(WidgetImages.poster(context,retry)!=null,"later refresh retries offline failure");
          JSONObject invalid=row("../1", "https://private.invalid/image.jpg");WorkbenchWidgets.rows=new JSONArray().put(invalid);int before=images+artworks;refresh(context);
          check(before==images+artworks,"invalid identity and poster do not trigger requests");
          WorkbenchWidgets.active=false;WorkbenchWidgets.rows=new JSONArray().put(row("101",""));refresh(context);
          check(before==images+artworks,"no downloads without an installed watch widget");
          System.out.println("poster recovery, cache, stale URL, cooldown, retry and no refresh loop passed");
        }finally{WidgetImages.stop();}
      } }`,
  };
  try {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(folder, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    execFileSync(path.join(javaRoot, "javac.exe"), ["-encoding", "UTF-8", "-d", folder, "android/src/cc/qiyeonline/workbench/WidgetPolicy.java", ...Object.keys(files).map(name => path.join(folder, name))], { timeout: 30000 });
    const result = execFileSync(path.join(javaRoot, "java.exe"), ["-cp", folder, "cc.qiyeonline.workbench.PosterCheck", path.join(folder, "cache")], { encoding: "utf8", timeout: 15000 });
    assert.match(result, /no refresh loop passed/);
  } finally {
    assert.ok(path.resolve(folder).startsWith(path.join(path.resolve(os.tmpdir()), "qiye-widget-posters-")));
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("modern watch lists scroll without recycling individual posters and legacy rows clear recycled images", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "qiye-widget-row-"));
  const javaRoot = "C:/Program Files/ojdkbuild/java-17-openjdk-17.0.3.0.6-1/bin";
  const files = {
    "android/content/Context.java": `package android.content; public class Context { public String getPackageName(){return "cc.qiyeonline.workbench";} }`,
    "android/content/Intent.java": `package android.content; public class Intent {}`,
    "android/os/Build.java": `package android.os; public class Build { public static class VERSION { public static int SDK_INT=35; } }`,
    "android/view/View.java": `package android.view; public class View { public static final int VISIBLE=0,GONE=8; }`,
    "android/graphics/Bitmap.java": `package android.graphics; public class Bitmap {
      public enum CompressFormat { WEBP }
      public Bitmap asShared(){return this;} public void recycle(){}
      public boolean compress(CompressFormat format,int quality,java.io.ByteArrayOutputStream out){
        out.writeBytes(new byte[quality>70?12000:5000]);return true;
      } }`,
    "android/graphics/drawable/Icon.java": `package android.graphics.drawable; public class Icon {
      public static Icon createWithData(byte[] data,int start,int length){
        if(length!=5000||start!=0||data.length!=length)throw new AssertionError("bounded thumbnail");
        return new Icon();
      } }`,
    "android/util/LruCache.java": `package android.util; public class LruCache<K,V> extends java.util.HashMap<K,V> {public LruCache(int size){} }`,
    "org/json/JSONObject.java": `package org.json; public class JSONObject {
      private final java.util.Map<String,Object> data=new java.util.HashMap<>();
      public JSONObject put(String key,Object value){data.put(key,value);return this;}
      public String optString(String key){return optString(key,"");}
      public String optString(String key,String fallback){return String.valueOf(data.getOrDefault(key,fallback));} }`,
    "org/json/JSONArray.java": `package org.json; public class JSONArray {
      private final java.util.List<JSONObject> data=new java.util.ArrayList<>();
      public JSONArray put(JSONObject item){data.add(item);return this;} public int length(){return data.size();}
      public JSONObject optJSONObject(int index){return index>=0&&index<data.size()?data.get(index):null;} }`,
    "android/widget/RemoteViews.java": `package android.widget;
      import java.util.*; import android.graphics.Bitmap; import android.content.Intent;
      public class RemoteViews {
      private final Map<Integer,Integer> visibility=new HashMap<>(); private final Map<Integer,Bitmap> images=new HashMap<>();
      public final List<RemoteViews> children=new ArrayList<>();
      public boolean cleared,clickable;
      public RemoteViews(String pkg,int layout){}
      public void removeAllViews(int id){children.clear();cleared=true;}
      public void addView(int id,RemoteViews child){children.add(child);}
      public void setViewVisibility(int id,int value){visibility.put(id,value);}
      public void setImageViewResource(int id,int resource){images.put(id,null);}
      // Simulate a launcher forwarding the row without the parent RemoteViews bitmap table.
      public void setImageViewBitmap(int id,Bitmap bitmap){images.put(id,null);}
      public void setImageViewIcon(int id,android.graphics.drawable.Icon icon){images.put(id,icon==null?null:new Bitmap());}
      public void setTextViewText(int id,String text){} public void setTextColor(int id,int color){}
      public void setOnClickFillInIntent(int id,Intent intent){clickable=true;}
      public void reapply(Map<Integer,Integer> v,Map<Integer,Bitmap> i){v.putAll(visibility);i.putAll(images);}
      public static class RemoteCollectionItems {
        private final List<RemoteViews> views; RemoteCollectionItems(List<RemoteViews> views){this.views=views;}
        public RemoteViews getItemView(int index){return views.get(index);}
        public int getItemCount(){return views.size();}
        public static class Builder { private final List<RemoteViews> views=new ArrayList<>();
          public Builder setViewTypeCount(int count){return this;} public Builder setHasStableIds(boolean value){return this;}
          public Builder addItem(long id,RemoteViews view){views.add(view);return this;}
          public RemoteCollectionItems build(){return new RemoteCollectionItems(views);} } } }`,
    "android/widget/RemoteViewsService.java": `package android.widget; public abstract class RemoteViewsService extends android.content.Context {
      public abstract RemoteViewsFactory onGetViewFactory(android.content.Intent intent);
      public interface RemoteViewsFactory {void onCreate();void onDataSetChanged();void onDestroy();int getCount();RemoteViews getViewAt(int position);RemoteViews getLoadingView();int getViewTypeCount();long getItemId(int position);boolean hasStableIds();} }`,
    "cc/qiyeonline/workbench/R.java": `package cc.qiyeonline.workbench; class R {
      static class layout {static int widget_watch_row=1,widget_watch_rows=2;}
      static class id {static int widget_row_title=1,widget_row_meta=2,widget_row_countdown=3,widget_row_poster=4,widget_row_placeholder=5,widget_row=6,widget_watch_rows=7;} }`,
    "cc/qiyeonline/workbench/WidgetImages.java": `package cc.qiyeonline.workbench; class WidgetImages {
      static String posterKey(org.json.JSONObject row){return row.optString("poster");}
      static android.graphics.Bitmap poster(android.content.Context c,org.json.JSONObject row){return "cached".equals(row.optString("poster"))?new android.graphics.Bitmap():null;}
      static void refresh(android.content.Context c){} }`,
    "cc/qiyeonline/workbench/WorkbenchWidgets.java": `package cc.qiyeonline.workbench; class WorkbenchWidgets {
      static org.json.JSONArray rows; static String today(){return "2027-01-02";}
      static org.json.JSONObject read(android.content.Context c){return new org.json.JSONObject();}
      static org.json.JSONArray upcoming(org.json.JSONObject data,String today){return rows;} }`,
    "cc/qiyeonline/workbench/RowCheck.java": `package cc.qiyeonline.workbench;
      import android.widget.*;import android.content.*;import android.view.View;import android.graphics.Bitmap;import org.json.*;import java.util.*;
      public class RowCheck {
      static void check(boolean condition,String message){if(!condition)throw new AssertionError(message);}
      static void verify(RemoteViews present,RemoteViews absent){
        Map<Integer,Integer> visible=new HashMap<>();Map<Integer,Bitmap> images=new HashMap<>();
        visible.put(R.id.widget_row_poster,View.GONE);visible.put(R.id.widget_row_placeholder,View.VISIBLE);
        for(int index=0;index<40;index++){
          present.reapply(visible,images);
          check(visible.get(R.id.widget_row_poster)==View.VISIBLE,"old hidden poster must become visible");
          check(visible.get(R.id.widget_row_placeholder)==View.GONE,"old upper placeholder must be hidden");
          check(images.get(R.id.widget_row_poster)!=null,"poster must bind");
          absent.reapply(visible,images);
          check(visible.get(R.id.widget_row_placeholder)==View.VISIBLE,"missing poster must show placeholder");
          check(images.get(R.id.widget_row_poster)==null,"recycled image must clear");
        }
      }
      public static void main(String[] args){
        JSONObject present=new JSONObject().put("id","present").put("poster","cached").put("date",WorkbenchWidgets.today());
        JSONObject absent=new JSONObject().put("id","absent").put("date",WorkbenchWidgets.today());
        WorkbenchWidgets.rows=new JSONArray().put(present).put(absent);
        RemoteViews.RemoteCollectionItems collection=WidgetWatchService.collection(new Context(),WorkbenchWidgets.rows,WorkbenchWidgets.today());
        check(collection.getItemCount()==1,"do not recycle poster rows while scrolling");
        RemoteViews column=collection.getItemView(0);
        check(column.cleared&&column.children.size()==2&&column.clickable,"replace rows and preserve tap on the collection");
        verify(column.children.get(0),column.children.get(1));
        check(WidgetWatchService.collection(new Context(),new JSONArray(),WorkbenchWidgets.today()).getItemCount()==0,"show empty state");
        android.os.Build.VERSION.SDK_INT=30;
        RemoteViewsService.RemoteViewsFactory factory=new WidgetWatchService().onGetViewFactory(new Intent());factory.onCreate();
        check(factory.getCount()==2&&factory.getViewAt(0).clickable,"legacy list still opens the calendar");
        verify(factory.getViewAt(0),factory.getViewAt(1));
        System.out.println("legacy visibility and repeated recycling passed");
      } }`,
  };
  try {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(folder, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    execFileSync(path.join(javaRoot, "javac.exe"), ["-encoding", "UTF-8", "-d", folder,
      "android/src/cc/qiyeonline/workbench/WidgetPolicy.java", "android/src/cc/qiyeonline/workbench/WidgetWatchService.java",
      ...Object.keys(files).map(name => path.join(folder, name))], { timeout: 30000 });
    const result = execFileSync(path.join(javaRoot, "java.exe"), ["-cp", folder, "cc.qiyeonline.workbench.RowCheck"], { encoding: "utf8", timeout: 15000 });
    assert.match(result, /legacy visibility and repeated recycling passed/);
  } finally {
    assert.ok(path.resolve(folder).startsWith(path.join(path.resolve(os.tmpdir()), "qiye-widget-row-")));
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
