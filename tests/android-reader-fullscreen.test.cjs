const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const project = path.resolve(__dirname, '..');
const bridgeScript = fs.readFileSync(path.join(project, 'android/assets/native-shell.js'), 'utf8');
const helperScript = fs.readFileSync(path.join(project, 'lib/native-shell.js'), 'utf8').replace('export function ', 'function ');
const activity = fs.readFileSync(path.join(project, 'android/src/cc/qiyeonline/workbench/MainActivity.java'), 'utf8');

function bridge() {
  const listeners = new Map();
  const sent = [];
  const port = { postMessage: message => sent.push(JSON.parse(message)), close() {} };
  const context = vm.createContext({ DOMException, Event,
    window: { addEventListener: (name, callback) => listeners.set(name, callback), dispatchEvent() {} },
    document: { documentElement: { classList: { add() {} } } },
  });
  vm.runInContext(bridgeScript, context);
  vm.runInContext(helperScript, context);
  return { sent, context, connect: () => listeners.get('message')({ data: 'qiye-native-port', ports: [port] }) };
}

test('reader fullscreen sends explicit enter and exit actions only through a connected bridge', () => {
  const harness = bridge();
  assert.equal(vm.runInContext('setNativeReaderFullscreen(true)', harness.context), false);
  assert.equal(harness.sent.length, 0);
  harness.connect();
  assert.equal(vm.runInContext('setNativeReaderFullscreen(true)', harness.context), true);
  assert.equal(vm.runInContext('setNativeReaderFullscreen(false)', harness.context), true);
  assert.deepEqual(harness.sent, [
    { action: 'reader-fullscreen', enabled: true },
    { action: 'reader-fullscreen', enabled: false },
  ]);
  harness.connect();
  assert.equal(vm.runInContext('setNativeReaderFullscreen(true)', harness.context), true);
  assert.deepEqual(harness.sent.at(-1), { action: 'reader-fullscreen', enabled: true });
});

test('reader helper safely handles SSR, ordinary browsers, old apps and invalid bridge calls', () => {
  for (const environment of [{}, { window: {} }, { window: { QiyeNative: {} } }, { window: { QiyeNative: { setReaderFullscreen() { throw new Error('Disconnected'); } } } }]) {
    const context = vm.createContext(environment);
    vm.runInContext(helperScript, context);
    assert.equal(vm.runInContext('setNativeReaderFullscreen(true)', context), false);
  }
  const harness = bridge();
  harness.connect();
  for (const value of [undefined, null, 'true', 1, {}]) {
    assert.equal(harness.context.window.QiyeNative.setReaderFullscreen(value), false);
  }
  assert.equal(harness.sent.length, 0);
});

function methodBody(signature) {
  const start = activity.indexOf(signature);
  assert.notEqual(start, -1, signature);
  const opening = activity.indexOf('{', start);
  let depth = 1;
  let end = opening + 1;
  while (depth && end < activity.length) {
    if (activity[end] === '{') depth++;
    if (activity[end] === '}') depth--;
    end++;
  }
  assert.equal(depth, 0);
  return activity.slice(start, end);
}

test('Android reader bridge validates the trusted page and boolean before changing UI on the main thread', () => {
  const callback = methodBody('@Override public void onMessage(WebMessagePort port, WebMessage message)');
  const action = callback.slice(callback.indexOf('case "reader-fullscreen":'), callback.indexOf('case "notification-state":'));
  assert.match(callback, /if \(!trusted\(Uri\.parse\(web\.getUrl\(\)\)\)\) return;/);
  assert.match(action, /data\.opt\("enabled"\) instanceof Boolean/);
  assert.match(action, /runOnUiThread\(/);
  assert.ok(action.includes('if (web != null && trusted(Uri.parse(web.getUrl()))) setReaderFullscreen(enabled)'));
  assert.match(methodBody('@Override public void onPageStarted'), /setReaderFullscreen\(false\)/);
  assert.match(methodBody('private void showNetworkError()'), /setReaderFullscreen\(false\)/);
  assert.match(methodBody('@Override public void onDestroy()'), /setReaderFullscreen\(false\)/);
  assert.match(methodBody('@Override public void onResume()'), /if \(readerFullscreen\) setReaderFullscreen\(true\)/);
  assert.match(methodBody('@Override public void onWindowFocusChanged'), /if \(hasFocus && readerFullscreen\) setReaderFullscreen\(true\)/);
  assert.match(methodBody('private void goBack()'), /window\.__qiyeHandleBack/);
});

test('real Android fullscreen and inset handling preserve cutouts and the keyboard while restoring normal bars', () => {
  const fullscreen = methodBody('private void setReaderFullscreen(boolean enabled)');
  const listenerStart = activity.indexOf('root.setOnApplyWindowInsetsListener((view, insets) -> {');
  assert.notEqual(listenerStart, -1);
  const listenerOpening = activity.indexOf('{', listenerStart);
  const listenerEnd = activity.indexOf('\n        });', listenerOpening);
  assert.notEqual(listenerEnd, -1);
  const insetBody = activity.slice(listenerOpening + 1, listenerEnd)
    .replaceAll('android.graphics.Insets', 'Insets').replaceAll('android.view.DisplayCutout', 'DisplayCutout');
  const source = `import java.util.Arrays;
public final class ReaderFullscreenCheck {
  static final class Build { static final class VERSION { static int SDK_INT; } }
  static class View {
    static final int SYSTEM_UI_FLAG_LIGHT_STATUS_BAR=1, SYSTEM_UI_FLAG_FULLSCREEN=2, SYSTEM_UI_FLAG_HIDE_NAVIGATION=4, SYSTEM_UI_FLAG_IMMERSIVE_STICKY=8, SYSTEM_UI_FLAG_LAYOUT_STABLE=16, SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN=32, SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION=64;
    int flags, applied; int[] padding;
    void setSystemUiVisibility(int value) { flags=value; }
    void setPadding(int left,int top,int right,int bottom) { padding=new int[]{left,top,right,bottom}; }
    void requestApplyInsets() { applied++; }
  }
  static final class WindowInsetsController {
    static final int BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE=2, BEHAVIOR_DEFAULT=1, APPEARANCE_LIGHT_STATUS_BARS=8;
    int hidden, shown, behavior, appearance;
    void setSystemBarsBehavior(int value) { behavior=value; }
    void hide(int types) { hidden=types; }
    void show(int types) { shown=types; }
    void setSystemBarsAppearance(int value,int mask) { appearance=value & mask; }
  }
  static final class Window {
    final View decor=new View(); final WindowInsetsController controller=new WindowInsetsController();
    View getDecorView() { return decor; }
    WindowInsetsController getInsetsController() { return controller; }
  }
  static final class Insets {
    int left,top,right,bottom;
    Insets(int left,int top,int right,int bottom) { this.left=left;this.top=top;this.right=right;this.bottom=bottom; }
  }
  static final class DisplayCutout {
    int getSafeInsetLeft() { return 8; } int getSafeInsetTop() { return 32; }
    int getSafeInsetRight() { return 0; } int getSafeInsetBottom() { return 5; }
  }
  static final class WindowInsets {
    static final class Type { static int systemBars() { return 1; } static int displayCutout() { return 2; } static int ime() { return 4; } }
    boolean keyboard; int cutoutReads;
    Insets getInsets(int types) {
      int left=0,top=0,right=0,bottom=0;
      if ((types & Type.systemBars())!=0) { left=16;top=24;right=12;bottom=48; }
      if ((types & Type.displayCutout())!=0) { left=Math.max(left,8);top=Math.max(top,32);bottom=Math.max(bottom,5); }
      if ((types & Type.ime())!=0 && keyboard) bottom=320;
      return new Insets(left,top,right,bottom);
    }
    boolean isVisible(int types) { return keyboard; }
    int getSystemWindowInsetLeft() { return 16; } int getSystemWindowInsetTop() { return 32; }
    int getSystemWindowInsetRight() { return 12; } int getSystemWindowInsetBottom() { return keyboard ? 320 : 48; }
    DisplayCutout getDisplayCutout() { cutoutReads++; return new DisplayCutout(); }
  }
  static final class DisplayMetrics { float density=1; }
  static final class Resources { DisplayMetrics getDisplayMetrics() { return new DisplayMetrics(); } }
  static final class Web { int events; void evaluateJavascript(String script,Object callback) { events++; } }
  private final View root=new View(); private final Window window=new Window(); private final Web web=new Web();
  private boolean readerFullscreen,keyboardVisible;
  Window getWindow() { return window; } Resources getResources() { return new Resources(); }
  ${fullscreen}
  WindowInsets applyInsets(View view,WindowInsets insets) { ${insetBody} }
  static void check(boolean value) { if (!value) throw new AssertionError(); }
  static void padding(ReaderFullscreenCheck reader,int... expected) { check(Arrays.equals(reader.root.padding,expected)); }
  public static void main(String[] arguments) {
    Build.VERSION.SDK_INT=30;
    ReaderFullscreenCheck modern=new ReaderFullscreenCheck(); WindowInsets insets=new WindowInsets();
    modern.applyInsets(modern.root,insets); padding(modern,16,32,12,48);
    modern.setReaderFullscreen(true); modern.applyInsets(modern.root,insets);
    padding(modern,8,32,0,5); check(modern.readerFullscreen);
    check(modern.window.controller.hidden==WindowInsets.Type.systemBars());
    check(modern.window.controller.behavior==WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    insets.keyboard=true; modern.applyInsets(modern.root,insets); padding(modern,8,32,0,320);
    check(modern.keyboardVisible && modern.web.events==1);
    modern.setReaderFullscreen(false); modern.applyInsets(modern.root,insets);
    padding(modern,16,32,12,320); check(!modern.readerFullscreen);
    check(modern.window.controller.shown==WindowInsets.Type.systemBars());
    check(modern.window.controller.behavior==WindowInsetsController.BEHAVIOR_DEFAULT);
    check(modern.window.controller.appearance==WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
    check(modern.window.decor.flags==View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR && modern.root.applied==2);
    Build.VERSION.SDK_INT=28;
    ReaderFullscreenCheck legacy=new ReaderFullscreenCheck(); insets=new WindowInsets();
    legacy.setReaderFullscreen(true); legacy.applyInsets(legacy.root,insets); padding(legacy,8,32,0,5);
    check((legacy.window.decor.flags & View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY)!=0);
    check((legacy.window.decor.flags & View.SYSTEM_UI_FLAG_HIDE_NAVIGATION)!=0);
    check((legacy.window.decor.flags & View.SYSTEM_UI_FLAG_FULLSCREEN)!=0);
    insets.keyboard=true; legacy.applyInsets(legacy.root,insets); padding(legacy,8,32,0,320);
    legacy.setReaderFullscreen(false); legacy.applyInsets(legacy.root,insets); padding(legacy,16,32,12,320);
    check(legacy.window.decor.flags==View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
    Build.VERSION.SDK_INT=26;
    ReaderFullscreenCheck oldest=new ReaderFullscreenCheck(); insets=new WindowInsets();
    oldest.setReaderFullscreen(true); oldest.applyInsets(oldest.root,insets); padding(oldest,0,0,0,0);
    check(insets.cutoutReads==0);
    insets.keyboard=true; oldest.applyInsets(oldest.root,insets); padding(oldest,0,0,0,320);
    oldest.setReaderFullscreen(false); oldest.applyInsets(oldest.root,insets); padding(oldest,16,32,12,320);
  }
}`;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'qiye-reader-fullscreen-'));
  const javaHome = process.env.JAVA_HOME || 'C:/Program Files/ojdkbuild/java-17-openjdk-17.0.3.0.6-1';
  try {
    const javaSource = path.join(temporary, 'ReaderFullscreenCheck.java');
    fs.writeFileSync(javaSource, source);
    execFileSync(path.join(javaHome, 'bin/javac.exe'), ['-encoding', 'UTF-8', '-d', temporary, javaSource]);
    execFileSync(path.join(javaHome, 'bin/java.exe'), ['-cp', temporary, 'ReaderFullscreenCheck']);
  } finally {
    assert.ok(path.resolve(temporary).startsWith(path.join(path.resolve(os.tmpdir()), 'qiye-reader-fullscreen-')));
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
