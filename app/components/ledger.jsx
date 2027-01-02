"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { aiCategory, amountCents, keypadInput, ledgerCategories, ledgerCategory, ledgerDailyExpenses, ledgerSummary, ledgerEntryTypes, moneyText } from "../../lib/ledger";
import { ledgerPhoto } from "../../lib/ledger-photo";
import { preparePhoto } from "../../lib/photo";
import { bundledAssetUrl } from "../../lib/bundled-assets";
import LedgerIcon, { CategoryIcon } from "./ledger-icon";
import LedgerCsv from "./ledger-csv";
import styles from "./ledger.module.css";

const filters = { all: "全部", ...ledgerEntryTypes, ai: aiCategory, reimbursement: "待报销", flagged: "已标记" };
const filterIcons = {
  all: "leisure/notebook-223yak", expense: "finance/money-with-wings", income: "finance/money-bag",
  reimbursement: "finance/receipt-1", flagged: "dates/heart",
};
const keys = ["1", "2", "3", "退格", "4", "5", "6", "-", "7", "8", "9", "+", "再记", "0", ".", "保存"];
const defaultAccounts = ["微信", "支付宝", "银行卡", "现金", "信用卡"];

function shiftMonth(month, amount) {
  const day = new Date(month + "-01T00:00:00Z");
  day.setUTCMonth(day.getUTCMonth() + amount);
  return day.toISOString().slice(0, 7);
}

function matches(item, filter) {
  if (item.type === "transfer") return filter === "all";
  if (filter === "ai") return item.type === "expense" && item.category === aiCategory;
  if (filter === "reimbursement" || filter === "flagged") return item[filter];
  return filter === "all" || filter === item.type;
}

function BillFilter({ value, onChange }) {
  const dialog = useRef(null);
  useEffect(() => {
    function back(event) {
      if (!dialog.current?.open) return;
      event.preventDefault();
      dialog.current.close();
    }
    window.addEventListener("qiye-modal-back", back);
    return () => window.removeEventListener("qiye-modal-back", back);
  }, []);
  return <>
    <button className={styles.filterButton} aria-label="筛选账单" aria-haspopup="dialog"
      data-active={value !== "all"} onClick={() => dialog.current.showModal()}>
      <LedgerIcon name="筛选" size={17} />{filters[value]}
    </button>
    <dialog ref={dialog} className={styles.filterSheet} aria-label="筛选账单"
      onClick={e => { if (e.target === e.currentTarget) dialog.current.close(); }}>
      <div>
        <div className={styles.toolbar}>
          <h2>筛选账单</h2>
          <button aria-label="关闭" onClick={() => dialog.current.close()}><LedgerIcon name="关闭" size={18} /></button>
        </div>
        <div className={styles.filterGrid}>
          {Object.entries(filters).map(([key, label]) => <button key={key} aria-pressed={key === value}
            onClick={() => { dialog.current.close(); onChange(key); }}>
            {filterIcons[key] ? <img src={bundledAssetUrl(`/assets-icons/thiings/${filterIcons[key]}.webp`)} alt="" width="36" height="36" />
              : <CategoryIcon name={label} />}
            {label}
            {key === value && <LedgerIcon name="选中" size={18} />}
          </button>)}
        </div>
      </div>
    </dialog>
  </>;
}

const colors = ["#109b88", "#efa244", "#5b89e7", "#e66f76", "#9570d4", "#62b5cf", "#99b349", "#cf709e"];

function ExpenseChart({ totals, yearly }) {
  const [expanded, setExpanded] = useState(false);
  const categories = [...totals.categories].sort((a, b) => b[1] - a[1]);
  const color = i => colors[i] || `hsl(${i * 137.5} 55% 54%)`;
  let sum = 0;
  const slices = categories.map(([, cents], i) => {
    const start = sum;
    sum += cents;
    return `${color(i)} ${100 * start / totals.expense}% ${100 * sum / totals.expense}%`;
  });
  return <section className={styles.detail} aria-label="消费分布">
    <h2>消费分布 <small>{categories.length} 类</small></h2>
    {!totals.expense ? <p className={styles.local}>本{yearly ? "年" : "月"}暂无支出</p> :
      <div className={styles.chart}>
        <div className={styles.ring} style={{ "--slices": slices.join(",") }} role="img" aria-label={`支出占比饼图，共 ${moneyText(totals.expense)} 元`}>
          <small>{yearly ? "全年" : "当月"}支出</small>
          <strong>¥{moneyText(totals.expense)}</strong>
        </div>
        <div className={styles.legend}>
          {categories.slice(0, expanded ? categories.length : 4).map(([name, cents], i) => {
            const percent = 100 * cents / totals.expense;
            return <div key={name} className={styles.share}>
              <i style={{ background: color(i) }} /><CategoryIcon name={name} />
              <span>{name}<small>{percent < 0.1 ? "<0.1" : Number(percent.toFixed(1))}%</small></span>
              <b>¥{moneyText(cents)}</b>
            </div>;
          })}
          {categories.length > 4 && <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起分类" : `查看全部 ${categories.length} 类`}
          </button>}
        </div>
      </div>}
  </section>;
}

function DailyExpenseChart({ records, today }) {
  const days = ledgerDailyExpenses(records, today);
  const [selected, setSelected] = useState(14);
  const highest = Math.max(...days.map(day => day.cents));
  const total = days.reduce((sum, day) => sum + day.cents, 0);
  return <section className={styles.detail} aria-label="最近15天消费">
    <h2>最近15天消费 <small>截至今天</small></h2>
    <small className={styles.range}>{days[0].date} 至 {today}</small>
    <p className={styles.trendTotal}>累计支出 <b>¥{moneyText(total)}</b></p>
    <div className={styles.trendBars} role="group" aria-label="每日消费条形图">
      {days.map((day, i) => <button key={day.date} aria-pressed={i === selected} onClick={() => setSelected(i)}
        aria-label={`${day.date} 支出 ${moneyText(day.cents)} 元`}>
        <span className={styles.trendTrack}><span className={styles.trendFill} style={{ height: `${highest ? 100 * day.cents / highest : 0}%` }} /></span>
        <small>{day.date.slice(8)}</small>
      </button>)}
    </div>
    <div className={styles.trendReadout}>
      <button aria-label="前一天" disabled={selected === 0} onClick={() => setSelected(selected - 1)}><LedgerIcon name="左" /></button>
      <span role="status" aria-atomic="true">{days[selected].date} 支出 <b>¥{moneyText(days[selected].cents)}</b></span>
      <button aria-label="后一天" disabled={selected === days.length - 1} onClick={() => setSelected(selected + 1)}><LedgerIcon name="右" /></button>
    </div>
  </section>;
}

export default function Ledger({ records, today, draft, setDraft, onSave, onImport, accountKey, widgetView }) {
  const current = today.slice(0, 7);
  const [selectedMonth, setMonth] = useState(widgetView?.month || "");
  const month = selectedMonth || current;
  const [yearly, setYearly] = useState(widgetView?.yearly ?? false);
  const period = yearly ? month.slice(0, 4) : month;
  const [filter, setFilter] = useState("all");
  const [csvOpen, setCsvOpen] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const details = useRef(null);
  useEffect(() => {
    if (!widgetView) return;
    setMonth(widgetView.month || "");
    setYearly(widgetView.yearly);
    setFilter("all");
  }, [widgetView]);
  const totals = ledgerSummary(records, period);
  const days = new Map();
  const rows = records.filter(item => item.date.startsWith(period) && matches(item, filter))
    .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);
  for (const item of rows) {
    if (!days.has(item.date)) days.set(item.date, []);
    days.get(item.date).push(item);
  }
  function add() {
    setDraft({ date: today.startsWith(period) ? today : month + "-01", category: filter === "ai" ? aiCategory : undefined,
      type: filter === "income" ? "income" : "expense" });
  }
  function save(item, again) {
    onSave(item);
    if (!item.deleted) {
      setMonth(item.date.startsWith(current) ? "" : item.date.slice(0, 7));
      if (!matches(item, filter)) setFilter("all");
    }
    if (!again) setDraft(null);
  }
  function importEntries(entries) {
    onImport(entries);
    const latest = entries.reduce((date, item) => item.date > date ? item.date : date, "");
    setMonth(latest.slice(0, 7));
    setYearly(false);
    setFilter("all");
    setCsvOpen(false);
    setImportMessage(`已导入 ${entries.length} 笔，已切换到 ${latest.slice(0, 7)}。`);
  }
  return <section className={styles.ledger} aria-label="个人账本">
    <div className={styles.summary}>
      <div className={styles.toolbar}>
        <div className={styles.month}>
          <button aria-label="上一年" onClick={() => setMonth(shiftMonth(month, -12))}><LedgerIcon name="左" size={17} /></button>
          <button onClick={() => { setMonth(""); setYearly(false); }} title="回到本月">{month.slice(0, 4)} 年</button>
          <button aria-label="下一年" onClick={() => setMonth(shiftMonth(month, 12))}><LedgerIcon name="右" size={17} /></button>
        </div>
        <button className={styles.add} onClick={add}><LedgerIcon name="加" size={18} />记一笔</button>
      </div>
      <div className={styles.months} role="group" aria-label="月份选择">
        {Array.from({ length: 12 }, (_, i) => {
          const value = `${month.slice(0, 4)}-${String(i + 1).padStart(2, "0")}`;
          return <button key={value} aria-pressed={!yearly && month === value}
            onClick={() => { setMonth(value); setYearly(false); }}>{i + 1}月</button>;
        })}
      </div>
      <div className={styles.balanceLine}>
        <div><span>{yearly ? "年" : "月"}结余（元）</span>
          <strong className={styles.balance}>{moneyText(totals.income - totals.expense)}</strong>
        </div>
        <div className={styles.period} role="group" aria-label="统计周期">
          <button aria-pressed={!yearly} onClick={() => setYearly(false)}>月度</button>
          <button aria-pressed={yearly} onClick={() => setYearly(true)}>年度</button>
        </div>
      </div>
      <div className={styles.metrics} role="group" aria-label="收支汇总">
        <div>支出<b>{moneyText(totals.expense)}</b></div>
        <div>收入<b>{moneyText(totals.income)}</b></div>
      </div>
      <div className={styles.detailLink}>
        <small>仅保存在本机</small>
        <button onClick={() => { details.current.focus({ preventScroll: true }); details.current.scrollIntoView({ block: "start" }); }}>
          账单明细<LedgerIcon name="右" size={16} />
        </button>
      </div>
    </div>
    <ExpenseChart key={period} totals={totals} yearly={yearly} />
    <DailyExpenseChart key={today} records={records} today={today} />
    <div className={styles.detail} ref={details} tabIndex={-1}>
      <div className={styles.toolbar}>
        <h2>账单明细</h2>
        <button className={styles.csvOpen} onClick={() => { setImportMessage(""); setCsvOpen(true); }}>导入导出</button>
        <BillFilter value={filter} onChange={setFilter} />
      </div>
      <small className={styles.range}>{yearly ? period + " 年" : period.replace("-", " 年 ") + " 月"} · {rows.length} 笔</small>
      {importMessage && <p role="status" className={styles.local}>{importMessage}</p>}
      {!rows.length && <div className={styles.empty}>
        <LedgerIcon name="账本" size={39} />
        <p>{filter === "all" ? (yearly ? "这一年还没有账单" : "这个月还没有账单") : "没有符合条件的账单"}</p>
        <button onClick={filter === "all" ? add : () => setFilter("all")}>{filter === "all" ? "记下第一笔" : "查看全部"}</button>
      </div>}
      {[...days].map(([date, items]) => <section key={date} className={styles.day}>
        <h3>{date === today ? "今天 · " : ""}{Number(date.slice(5, 7))} 月 {Number(date.slice(8))} 日</h3>
        {items.map(item => <button className={styles.row} key={item.id} disabled={item.type === "transfer"} onClick={() => setDraft(item)} data-type={item.type}>
          <span className={styles.symbol}><CategoryIcon name={item.category} /></span>
          <span className={styles.info}>
            <b>{item.category}{item.flagged && <LedgerIcon name="标记" size={14} />}{item.reimbursement && <em>待报销</em>}</b>
            <small>{item.account}{item.toAccount && " → " + item.toAccount}{item.note && " · " + item.note}</small>
          </span>
          <strong>{item.type === "income" ? "+" : item.type === "expense" ? "−" : ""}¥{moneyText(item.cents)}</strong>
        </button>)}
      </section>)}
    </div>
    <small className={styles.local}>账单和凭证仅保存在本机，不参与云同步和通用备份。</small>
    {csvOpen && <LedgerCsv records={records} today={today} onImport={importEntries} onClose={() => setCsvOpen(false)} />}
    {draft && <EntryDialog key={draft.id || "new"} {...{ draft, records, today, accountKey }} onSave={save} onClose={() => setDraft(null)} />}
  </section>;
}

function EntryDialog({ draft, records, today, accountKey, onSave, onClose }) {
  const dialog = useRef(null);
  const file = useRef(null);
  const [type, setType] = useState(draft.type || "expense");
  const [category, setCategory] = useState(draft.category || ledgerCategories[type][0]);
  const [expression, setExpression] = useState(draft.id ? (draft.cents / 100).toFixed(2) : "");
  const [replace, setReplace] = useState(Boolean(draft.id));
  const [note, setNote] = useState(draft.note || "");
  const [date, setDate] = useState(draft.date || today);
  const [account, setAccount] = useState(draft.account || defaultAccounts[0]);
  const [flagged, setFlagged] = useState(Boolean(draft.flagged));
  const [reimbursement, setReimbursement] = useState(Boolean(draft.reimbursement));
  const [panel, setPanel] = useState("");
  const [custom, setCustom] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState(null);
  const [photoChanged, setPhotoChanged] = useState(false);
  const [preview, setPreview] = useState("");
  const cents = amountCents(expression);
  const categories = [...new Set([...ledgerCategories[type], ...records.filter(i => i.type === type).map(i => i.category), category])];
  const accounts = [...new Set([...defaultAccounts, ...records.flatMap(i => [i.account, i.toAccount]).filter(Boolean), account])];

  useLayoutEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (!draft.id || photoChanged) return;
    let active = true;
    ledgerPhoto(accountKey, draft.id).then(blob => { if (active && blob) setPhoto(blob); })
      .catch(() => { if (active) setError("本机凭证读取失败"); });
    return () => { active = false; };
  }, [draft.id, accountKey, photoChanged]);

  useEffect(() => {
    if (!photo) { setPreview(""); return; }
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  function back() {
    if (busy) return;
    if (panel) return setPanel("");
    const changed = draft.id
      ? cents !== draft.cents || note !== draft.note || type !== draft.type || category !== draft.category ||
        date !== draft.date || account !== draft.account || flagged !== !!draft.flagged || reimbursement !== !!draft.reimbursement
      : expression || note || flagged || reimbursement;
    if (changed || photoChanged) setPanel("discard");
    else onClose();
  }

  useEffect(() => {
    function handleBack(event) { event.preventDefault(); back(); }
    window.addEventListener("qiye-modal-back", handleBack);
    return () => window.removeEventListener("qiye-modal-back", handleBack);
  });

  function changeType(next) {
    if (next === type) return;
    setType(next);
    setCategory(ledgerCategories[next][0]);
    setPanel("");
    setError("");
  }

  async function choosePhoto(event) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    setBusy(true);
    try {
      const prepared = await preparePhoto(selected, { label: "凭证", maxSide: 1440, quality: 85 });
      URL.revokeObjectURL(prepared.url);
      setPhoto(prepared.blob);
      setPhotoChanged(true);
      setError("");
      setPanel("photo");
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function save(again = false, deleting = false) {
    if (busy) return;
    setError("");
    setStatus("");
    if (!deleting) {
      if (!cents || cents < 0) return setError("请输入大于 0 的有效金额");
      if (!date) return setError("请选择记账日期");
    }
    const id = draft.id || crypto.randomUUID();
    setBusy(true);
    try {
      if (photoChanged && !deleting) await ledgerPhoto(accountKey, id, photo);
      onSave(deleting ? { id, deleted: true } : {
        id, date, type, cents, category, account, note: note.trim(),
        ...(type === "expense" && reimbursement && { reimbursement }), ...(flagged && { flagged }),
      }, again);
      if (deleting) ledgerPhoto(accountKey, id, null).catch(() => {});
      if (again) {
        setStatus("已记 ¥" + moneyText(cents));
        setExpression(""); setNote(""); setFlagged(false); setReimbursement(false);
        setPhoto(null); setPhotoChanged(false);
      }
    } catch { setError("保存失败，请检查本机剩余空间后重试"); }
    finally { setBusy(false); }
  }

  function press(key) {
    if (busy) return;
    if (key === "保存" || key === "再记") return save(key === "再记");
    if (key === "删除") return setPanel("delete");
    setReplace(false);
    setStatus(""); setError("");
    setExpression(value => keypadInput(replace && /^[0-9.]$/.test(key) ? "" : value, key));
  }

  function handleKey(event) {
    if (panel || event.altKey || event.metaKey || event.ctrlKey || /INPUT|SELECT/.test(event.target.tagName)) return;
    const key = event.key === "Backspace" ? "退格" : event.key === "Delete" ? "清空" : event.key;
    if (!keys.includes(key) && key !== "清空") return;
    event.preventDefault();
    press(key);
  }

  function addCustom(event) {
    event.preventDefault();
    const name = custom.trim();
    if (!name) return;
    if (panel === "分类") setCategory(ledgerCategory(type, name));
    else setAccount(name);
    setPanel("");
  }

  return <dialog ref={dialog} className={styles.dialog} data-type={type} aria-label={draft.id ? "编辑账单" : "记一笔"}
    onCancel={e => { e.preventDefault(); back(); }} onKeyDown={handleKey}>
    <div className={styles.head} inert={!!panel}>
      <button aria-label="关闭" onClick={back}><LedgerIcon name="关闭" /></button>
      {Object.entries(ledgerEntryTypes).map(([value, name]) => <button key={value} aria-pressed={value === type} onClick={() => changeType(value)}>{name}</button>)}
      <button aria-label="新增分类" onClick={() => { setCustom(""); setPanel("分类"); }}><LedgerIcon name="加" /></button>
    </div>
    <div className={styles.grid} inert={!!panel} key={type} role="group" aria-label={ledgerEntryTypes[type] + "分类"}>
      {categories.map(name => <button key={name} aria-pressed={name === category} onClick={() => setCategory(name)}>
        <span><CategoryIcon name={name} /></span><b>{name}</b>
      </button>)}
    </div>
    <div className={styles.dock} inert={!!panel}>
      {error ? <div role="alert" className={styles.error}>{error}</div> : status && <div role="status">{status}</div>}
      <div className={styles.amountLine}>
        <input value={note} maxLength={160} aria-label="备注" placeholder="点此输入备注…" onChange={e => setNote(e.target.value)} />
        <div className={styles.amount}>
          <output aria-label="金额">{expression || "0.00"}</output>
          {/[+-]/.test(expression) && cents !== null && <small>＝ {moneyText(cents)}</small>}
        </div>
        {expression && <button className={styles.clear} aria-label="清空金额" title="清空金额" disabled={busy} onClick={() => press("清空")}><LedgerIcon name="关闭" size={16} /></button>}
      </div>
      <div className={styles.tools}>
        <select aria-label="账户" value={account} onChange={event => {
          if (!event.target.value) { setPanel("账户"); setCustom(""); }
          else setAccount(event.target.value);
        }}>
          {accounts.map(name => <option key={name}>{name}</option>)}
          <option value="">＋ 新账户</option>
        </select>
        <label>{date === today ? "今天" : date || "日期"}
          <input type="date" aria-label="记账日期" value={date} min="1900-01-01" max="9999-12-31" onChange={e => setDate(e.target.value)} />
        </label>
        {type === "expense" && <button aria-pressed={reimbursement} onClick={() => setReimbursement(!reimbursement)}>报销</button>}
        <button aria-pressed={!!photo} onClick={() => setPanel("photo")}>图片</button>
        <button aria-label="标记" aria-pressed={flagged} onClick={() => setFlagged(!flagged)}><LedgerIcon name="标记" size={17} /></button>
        <input ref={file} hidden type="file" accept="image/jpeg,image/png,image/webp" onChange={choosePhoto} aria-label="选择凭证" />
      </div>
      <div className={styles.pad} role="group" aria-label="金额键盘">
        {keys.map(value => {
          const key = draft.id && value === "再记" ? "删除" : value;
          return <button key={key} aria-label={key} disabled={busy} onClick={() => press(key)}>
            {key === "退格" ? <LedgerIcon name={key} /> : key === "-" ? "−" : key}
          </button>;
        })}
      </div>
    </div>
    {panel && <div className={styles.scrim} onClick={e => { if (e.target === e.currentTarget) back(); }}>
      <form className={styles.panel} onSubmit={addCustom}>
        {panel === "discard" ? <>
          <strong>这笔账还没保存</strong>
          <button type="button" autoFocus onClick={back}>继续编辑</button>
          <button type="button" onClick={onClose}>放弃修改</button>
        </> : panel === "delete" ? <>
          <strong>删除这笔{ledgerEntryTypes[draft.type]} ¥{moneyText(draft.cents)}？</strong>
          <button type="button" disabled={busy} onClick={() => save(false, true)}>确认删除</button>
        </> : panel === "photo" ? <>
          <strong>凭证图片</strong>
          <small>图片仅保存在这台设备上，不随账单同步或导出。</small>
          {preview && <img src={preview} alt="本机记账凭证" />}
          <button type="button" disabled={busy} onClick={() => file.current.click()}>{photo ? "更换图片" : "选择图片"}</button>
          {photo && <button type="button" onClick={() => { setPhoto(null); setPhotoChanged(true); setPanel(""); }}>移除图片</button>}
        </> : <>
          <strong>新增{panel === "分类" ? ledgerEntryTypes[type] + "分类" : "账户"}</strong>
          <input autoFocus aria-label="名称" value={custom} maxLength={10} placeholder="输入名称" onChange={e => setCustom(e.target.value)} />
          <button disabled={!custom.trim()}>确定</button>
        </>}
        {panel !== "discard" && error && <span role="alert" className={styles.error}>{error}</span>}
        {panel !== "discard" && <button type="button" onClick={back}>{panel === "photo" ? "完成" : "取消"}</button>}
      </form>
    </div>}
  </dialog>;
}
