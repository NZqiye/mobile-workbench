const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

test('native bridge sends fund snapshots independently from fixed reminders', async () => {
  const listeners = new Map();
  const sent = [];
  const port = { postMessage: message => sent.push(JSON.parse(message)), close() {} };
  const context = vm.createContext({
    DOMException,
    Event,
    window: { addEventListener: (name, callback) => listeners.set(name, callback), dispatchEvent() {} },
    document: { documentElement: { classList: { add() {} } } },
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'android/assets/native-shell.js'), 'utf8'), context);
  listeners.get('message')({ data: 'qiye-native-port', ports: [port] });

  const snapshot = { funds: [{ code: '161725', name: '白酒', shares: 12.5 }], updatedAt: 42 };
  const request = context.window.QiyeNative.syncFundProfit(snapshot, 'test-workbench');
  assert.deepEqual(sent[0], {
    id: sent[0].id,
    action: 'fund-profit-sync',
    snapshot,
    owner: 'test-workbench',
  });
  port.onmessage({ data: JSON.stringify({ id: sent[0].id, notifications: { fundProfit: { count: 1 } } }) });
  assert.equal((await request).fundProfit.count, 1);
  const manifest = fs.readFileSync(path.join(root, 'android/AndroidManifest.xml'), 'utf8');
  assert.equal(context.window.QiyeNative.version, manifest.match(/android:versionName="([^"]+)"/)[1]);
});

test('Java fund policy handles Beijing schedule, weekends, fresh quotes and failures', () => {
  const before = Date.parse('2026-12-07T14:39:59+08:00');
  const exact = Date.parse('2026-12-07T14:40:00+08:00');
  const saturday = Date.parse('2026-12-12T14:40:00+08:00');
  const afterWindow = Date.parse('2026-12-07T15:30:00+08:00');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qiye-fund-profit-test-'));
  const javaHome = process.env.JAVA_HOME || 'C:/Program Files/ojdkbuild/java-17-openjdk-17.0.3.0.6-1';
  const source = `package cc.qiyeonline.workbench;
public class FundProfitPolicyCheck {
  static void check(boolean value) { if (!value) throw new AssertionError(); }
  public static void main(String[] args) {
    check(FundProfitPolicy.dateKey(${before}L).equals("2026-12-07"));
    check(FundProfitPolicy.nextDaily(${before}L) == ${exact}L);
    check(FundProfitPolicy.nextDaily(${exact}L) == ${Date.parse('2026-12-08T14:40:00+08:00')}L);
    check(FundProfitPolicy.weekend(${saturday}L));
    check(!FundProfitPolicy.weekend(${exact}L));
    check(FundProfitPolicy.withinReportWindow(${exact}L));
    check(!FundProfitPolicy.withinReportWindow(${before}L));
    check(!FundProfitPolicy.withinReportWindow(${afterWindow}L));
    check(FundProfitPolicy.validEstimateTime("2026-12-07 14:35", ${exact}L));
    check(!FundProfitPolicy.validEstimateTime("2026-12-07 14:41", ${exact}L));
    check(!FundProfitPolicy.validEstimateTime("2026-12-06 14:35", ${exact}L));
    check(FundProfitPolicy.validNavDate("2026-12-04", ${exact}L));
    check(!FundProfitPolicy.validNavDate("2026-12-07", ${exact}L));
    check(Math.abs(FundProfitPolicy.quoteProfit(true, 100, 1, 1.1, "2026-12-04", "2026-12-07 14:35", ${exact}L) - 10) < 0.000001);
    check(Double.isNaN(FundProfitPolicy.quoteProfit(false, 100, 1, 1.1, "2026-12-04", "2026-12-07 14:35", ${exact}L)));
    check(Double.isNaN(FundProfitPolicy.quoteProfit(true, 100, 1, 1.1, "2026-12-07", "2026-12-07 14:35", ${exact}L)));
  }
}`;
  try {
    fs.writeFileSync(path.join(folder, 'FundProfitPolicyCheck.java'), source);
    execFileSync(path.join(javaHome, 'bin/javac.exe'), [
      '-encoding', 'UTF-8',
      '-d', folder,
      path.join(root, 'android/src/cc/qiyeonline/workbench/FundProfitPolicy.java'),
      path.join(folder, 'FundProfitPolicyCheck.java'),
    ]);
    execFileSync(path.join(javaHome, 'bin/java.exe'), ['-cp', folder, 'cc.qiyeonline.workbench.FundProfitPolicyCheck']);
  } finally {
    assert.ok(path.resolve(folder).startsWith(path.join(path.resolve(os.tmpdir()), 'qiye-fund-profit-test-')));
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
