"use client";

import { useEffect, useState } from "react";
import styles from "./native-notification-panel.module.css";

const categories = [["tasks", "待办"], ["habits", "习惯打卡"], ["watch", "追剧"], ["anniversaries", "纪念日"], ["subscriptions", "订阅与话费"]];
const formatTime = value => new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));

export default function NativeNotificationPanel({ compact = false, onSettings }) {
  const [supported, setSupported] = useState(false);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => {
    let active = true;
    const refresh = () => {
      const native = window.QiyeNative;
      setSupported(Boolean(native?.notificationState));
      if (native?.notificationState) native.notificationState().then(async value => {
        if (value.categories && categories.some(([kind]) => value.categories[kind] === false) && native.configureNotifications) {
          value = await native.configureNotifications(Object.fromEntries(categories.map(([kind]) => [kind, true])));
        }
        if (active) setState(value);
      }).catch(error => { if (active) setStatus(error.message); });
    };
    const receive = event => { setState(event.detail); setStatus(""); };
    const failed = event => setStatus(event.detail);
    refresh();
    window.addEventListener("qiye-native-ready", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("qiye-notification-state", receive);
    window.addEventListener("qiye-notification-error", failed);
    return () => {
      active = false;
      window.removeEventListener("qiye-native-ready", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("qiye-notification-state", receive);
      window.removeEventListener("qiye-notification-error", failed);
    };
  }, []);
  async function act(method, message = "") {
    setBusy(true); setStatus("");
    try {
      const value = await window.QiyeNative[method]();
      setState(value);
      window.dispatchEvent(new CustomEvent("qiye-notification-state", { detail: value }));
      setStatus(value.permitted ? message : "系统通知未允许，请在通知设置中开启。");
    } catch (error) { setStatus(error.message || "连接失败，请稍后重试。"); }
    finally { setBusy(false); }
  }
  const enabled = state?.enabled && state?.permitted;
  if (compact) {
    if (!supported || !state || enabled && !state.error) return null;
    return <section className={`panel ${styles.panel}`} aria-label="开启手机提醒"><div className="panel-head"><div><h2>开启重要提醒</h2><p>待办、习惯、追剧、纪念日、订阅与基金盈亏</p></div><button type="button" className="chip-button" disabled={busy} onClick={() => act("enableNotifications")}>{busy ? "开启中…" : "开启提醒"}</button></div>{(status || state.error) && <p role="status" className={styles.status}>{status || state.error}</p>}<button type="button" className={styles.settingsLink} onClick={onSettings}>查看提醒设置</button></section>;
  }
  return <section className={`panel ${styles.panel}`} aria-label="App 消息提醒">
    <div className="panel-head"><div><h2>消息提醒</h2><p>{!supported ? "安装新版后开启" : !state ? "正在读取提醒状态…" : enabled ? "已开启" : state.enabled ? "系统通知未允许" : "未开启"}</p></div>{supported ? !enabled && <button className="chip-button" type="button" disabled={busy || !state} onClick={() => act("enableNotifications")}>{busy ? "处理中…" : "允许手机提醒"}</button> : <a href="https://github.com/NZqiye/mobile-workbench/releases/latest" target="_blank" rel="noopener noreferrer">下载新版</a>}</div>
    {enabled && state.nextAt > 0 && <p className={styles.description}>下次提醒 · {formatTime(state.nextAt)}（北京时间）</p>}
    {supported && state && categories.some(([kind]) => state.channels?.[kind] === false) && <p className={styles.status} role="status">系统阻止了{categories.filter(([kind]) => state.channels?.[kind] === false).map(([, title]) => title).join("、")}提醒，请在通知设置中允许。</p>}
    {supported && state && !state.categories && <p className={styles.description}>当前安装包仅支持待办提醒，更新 App 后可接收全部提醒。</p>}
    {supported && state && <div className={styles.actions}>
      <button type="button" disabled={busy || !enabled} onClick={() => act("testNotification", "测试通知已发送，请查看手机通知栏。")}>发送测试通知</button>
      <button type="button" onClick={() => window.QiyeNative.openNotificationSettings()}>通知设置</button>
      {!state.exact && <button type="button" onClick={() => window.QiyeNative.openExactAlarmSettings()}>允许准时提醒</button>}
    </div>}
    <details className={styles.rules}>
      <summary>提醒时间与规则</summary>
      <dl>
        <div><dt>待办</dt><dd>按设置时间提醒，已完成的不提醒</dd></div>
        <div><dt>习惯打卡</dt><dd>每天 21:00，汇总未打卡习惯；当天全部完成则不提醒</dd></div>
        <div><dt>追剧</dt><dd>有更新的当天 20:00 提醒；看完或弃剧不提醒</dd></div>
        <div><dt>纪念日</dt><dd>提前 1 天和当天 09:00，支持公历、农历</dd></div>
        <div><dt>订阅与话费</dt><dd>提前 3 天和当天 09:00；永久会员不提醒，话费按余额估算</dd></div>
        <div><dt>基金盈亏</dt><dd>交易日 14:40 推送盘中估算；休市日显示休市，网络失败不显示旧数据</dd></div>
      </dl>
      <p>以上均为北京时间。电脑上修改后，打开手机 App 同步一次。</p>
      <p>已安排的提醒可在锁屏、离线时发送。若有延迟或收不到，请检查通知、准时提醒和后台运行权限；强行停止后需重新打开 App。</p>
      {state?.lastSynced > 0 && <p>最近同步 · {formatTime(state.lastSynced)}</p>}
    </details>
    {(status || state?.error) && <p className={styles.status} role="status">{status || state.error}</p>}
  </section>;
}
