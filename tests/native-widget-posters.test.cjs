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
  const methods = ["private static String posterKey(", "private static File file(", "static Bitmap poster(", "static void refresh(", "private static String resolvePoster(", "private static Bitmap downloadPoster("].map(signature => javaMethod(source, signature));
  const files = {
    "android/content/Context.java": `package android.content; public class Context {
      private final java.io.File cache; public Context(java.io.File cache){this.cache=cache;}
      public Context getApplicationContext(){return this;} public java.io.File getCacheDir(){return cache;} }`,
    "android/os/SystemClock.java": `package android.os; public class SystemClock { public static volatile long time=1000; public static long elapsedRealtime(){return time;} }`,
    "android/graphics/Bitmap.java": `package android.graphics; public class Bitmap {
      public enum CompressFormat{PNG} public void recycle(){}
      public boolean compress(CompressFormat format,int quality,java.io.OutputStream out)throws java.io.IOException{out.write("image".getBytes());return true;} }`,
    "android/graphics/BitmapFactory.java": `package android.graphics; public class BitmapFactory {
      public static Bitmap decodeFile(String file){try{return new String(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(file))).equals("image")?new Bitmap():null;}catch(Exception e){return null;}} }`,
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
      import android.content.Context; import android.graphics.*; import java.io.*; import java.net.*;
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
          JSONObject missing=row("146339","");WorkbenchWidgets.rows=new JSONArray().put(missing);refresh(context);
          check(images==1&&artworks==1&&WorkbenchWidgets.updates==1,"missing poster is recovered once");
          check(WidgetImages.poster(context,missing)!=null,"recovered poster is available to widget");
          refresh(context);check(images==1&&artworks==1,"cache avoids network and repaint loop");
          for(File file:new File(context.getCacheDir(),"widget-posters").listFiles())Files.write(file.toPath(),new byte[]{0});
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
