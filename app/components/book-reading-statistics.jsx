"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatReadingTime, getReadingTimeParts } from "../../lib/book-shelf";
import { readingStatistics } from "../../lib/book-reading-stats";
import { bundledAssetUrl } from "../../lib/bundled-assets";
import styles from "./book-reading-statistics.module.css";

const periods = [
  { key: "day", label: "每日", range: "近 14 天", unit: "天" },
  { key: "week", label: "每周", range: "近 8 周", unit: "周" },
  { key: "month", label: "每月", range: "今年各月", unit: "个月" },
  { key: "year", label: "每年", range: "近 5 年", unit: "年" },
];
const iconPaths = {
  book: "leisure/book", shelf: "home/bookshelf", clock: "sport/stopwatch",
  calendar: "dates/calendar", hourglass: "dates/hourglass", trophy: "sport/trophy", medal: "sport/gold-medal",
};

function StatIcon({ name, className }) {
  return <img className={className || styles.icon} src={bundledAssetUrl(`/assets-icons/thiings/${iconPaths[name]}.webp`)} width="40" height="40" alt="" aria-hidden="true" />;
}

function durationLabel(seconds) {
  return seconds > 0 && seconds < 60 ? `${seconds}秒` : formatReadingTime(seconds);
}

function Duration({ seconds, className }) {
  const parts = seconds > 0 && seconds < 60 ? [{ value: seconds, unit: "秒" }] : getReadingTimeParts(seconds);
  return <strong className={`${styles.duration} ${className || ""}`} aria-label={durationLabel(seconds)}>
    {parts.map(({ value, unit }) => <span key={unit}><b>{value}</b><small>{unit}</small></span>)}
  </strong>;
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function axisLabel(seconds) {
  if (seconds >= 3600) return `${Number((seconds / 3600).toFixed(1))}时`;
  return seconds >= 60 ? `${Math.round(seconds / 60)}分` : `${seconds}秒`;
}

export default function BookReadingStatistics({ books }) {
  const [now, setNow] = useState(() => new Date());
  const [period, setPeriod] = useState("day");
  const [selectedKey, setSelectedKey] = useState(null);
  const [calendarMonth, setCalendarMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  const [selectedDay, setSelectedDay] = useState(() => dateKey(now));
  const chartRef = useRef(null);
  const statistics = useMemo(() => readingStatistics(books, now), [books, now]);
  const today = dateKey(now);
  const series = statistics.series[period];
  const periodInfo = periods.find(item => item.key === period);
  const selectedPoint = series.find(point => point.key === selectedKey) || series.filter(point => !point.future).at(-1);
  const seriesTotal = series.reduce((sum, point) => sum + point.seconds, 0);
  const seriesDays = series.reduce((sum, point) => sum + point.activeDays, 0);
  const peak = series.reduce((best, point) => point.seconds > best.seconds ? point : best, series[0]);
  const maximum = Math.max(...series.map(point => point.seconds));
  const step = maximum >= 3600 ? 3600 : maximum >= 60 ? 600 : 10;
  const ceiling = maximum ? Math.ceil(maximum / step) * step : 0;
  const currentMonthKey = today.slice(0, 7);
  const monthKey = dateKey(calendarMonth).slice(0, 7);
  const monthDays = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate();
  const monthStart = (calendarMonth.getDay() + 6) % 7;
  const monthEntries = Object.entries(statistics.byDate).filter(([key]) => key.startsWith(monthKey));
  const monthTotal = monthEntries.reduce((sum, [, seconds]) => sum + seconds, 0);
  const monthMaximum = Math.max(1, ...monthEntries.map(([, seconds]) => seconds));
  const periodCards = [
    { key: "today", title: "今日阅读", icon: "clock", note: statistics.today ? "今天也有好好读书" : "从今天的一页开始" },
    { key: "week", title: "本周阅读", icon: "calendar", note: `${statistics.series.week.at(-1).activeDays} 天有阅读` },
    { key: "month", title: "本月阅读", icon: "book", note: `${statistics.series.month[now.getMonth()].activeDays} 天有阅读` },
    { key: "year", title: "今年阅读", icon: "trophy", note: `${statistics.series.year.at(-1).activeDays} 天有阅读` },
  ];

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const selected = chart?.querySelector('[aria-pressed="true"]');
    if (selected) chart.scrollLeft = selected.offsetLeft - chart.clientWidth / 2 + selected.clientWidth / 2;
  }, [period]);

  function moveMonth(offset) {
    const next = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + offset, 1);
    setCalendarMonth(next);
    setSelectedDay(dateKey(next).slice(0, 7) === currentMonthKey ? today : dateKey(next));
  }

  return <section className={styles.statistics} aria-label="阅读统计">
    <section className={`${styles.panel} ${styles.overview}`} aria-label="阅读概览">
      <div className={styles.total}>
        <div><h3>阅读的积累</h3><p>累计阅读时长</p><Duration seconds={statistics.total} className={styles.totalDuration} /></div>
        <StatIcon name="hourglass" className={styles.heroIcon} />
      </div>
      <div className={styles.bookCounts} aria-label="书架统计">
        {[{ icon: "shelf", label: "本藏书", count: books.length }, { icon: "book", label: "本在读", count: books.filter(book => book.status === "在读").length }, { icon: "trophy", label: "本已读", count: books.filter(book => book.status === "已读").length }].map(item => <div key={item.label}>
          <StatIcon name={item.icon} /><span><strong>{item.count}</strong><small>{item.label}</small></span>
        </div>)}
      </div>
    </section>

    <div className={styles.periodCards} role="group" aria-label="分时阅读统计">
      {periodCards.map(card => <section className={`${styles.panel} ${styles.periodCard}`} key={card.key} aria-label={card.title}>
        <div className={styles.cardHeading}><h4>{card.title}</h4><StatIcon name={card.icon} /></div>
        <Duration seconds={statistics[card.key]} /><p>{card.note}</p>
      </section>)}
    </div>

    <div className={styles.detailGrid}>
      <section className={`${styles.panel} ${styles.trend}`} aria-label="阅读趋势">
        <header className={styles.panelHeading}><div><h3>阅读时光</h3><p>看见每一天的积累</p></div><StatIcon name="clock" /></header>
        <div className={styles.periodSwitch} role="group" aria-label="趋势周期">
          {periods.map(item => <button type="button" key={item.key} aria-pressed={period === item.key} onClick={() => { setPeriod(item.key); setSelectedKey(null); }}>{item.label}</button>)}
        </div>
        <div className={styles.trendSummary}><span>{periodInfo.range} · 合计</span><Duration seconds={seriesTotal} /></div>
        <div className={styles.plot}>
          <div className={styles.axis} aria-hidden="true"><span>{ceiling ? axisLabel(ceiling) : ""}</span><span>{ceiling ? axisLabel(ceiling / 2) : ""}</span><span>0</span></div>
          <div className={styles.chartScroll} ref={chartRef}>
            <div className={styles.bars} style={{ "--bar-count": series.length }} aria-label={`${periodInfo.range}阅读时长柱状图`}>
              {series.map(point => <button className={styles.barButton} type="button" key={point.key} aria-pressed={point.key === selectedPoint.key} disabled={point.future} aria-label={`${point.detail}，${point.future ? "尚未到来" : durationLabel(point.seconds)}`} onClick={() => setSelectedKey(point.key)}>
                <span className={styles.barTrack}><span className={styles.barFill} data-empty={!point.seconds} data-future={point.future} style={{ height: point.seconds && ceiling ? `${point.seconds / ceiling * 100}%` : "3px" }} /></span>
                <span className={styles.barLabel}>{point.label}</span>
              </button>)}
            </div>
          </div>
        </div>
        <p className={styles.chartHint}>{maximum ? "横向滑动图表，点选查看时长" : "这一段时光还没有阅读记录，读过的每一页都会慢慢留下痕迹。"}</p>
        <div className={styles.pointDetail} aria-live="polite"><span>{selectedPoint.detail}</span><strong>{durationLabel(selectedPoint.seconds)}</strong></div>
        <dl className={styles.trendFacts}>
          <div><dt>阅读天数</dt><dd>{seriesDays}<small> 天</small></dd></div>
          <div><dt>{periodInfo.unit === "天" ? "单日最长" : `单${periodInfo.unit === "个月" ? "月" : periodInfo.unit}最长`}</dt><dd>{durationLabel(peak.seconds)}</dd></div>
        </dl>
      </section>

      <section className={`${styles.panel} ${styles.calendar}`} aria-label="每日阅读日历">
        <header className={styles.panelHeading}><div><h3>阅读日历</h3><p>颜色越深，读得越久</p></div><StatIcon name="calendar" /></header>
        <div className={styles.monthNavigation}>
          <button type="button" aria-label="上个月" onClick={() => moveMonth(-1)}><span aria-hidden="true">‹</span></button>
          <strong>{calendarMonth.getFullYear()} 年 {calendarMonth.getMonth() + 1} 月</strong>
          <button type="button" aria-label="下个月" disabled={monthKey >= currentMonthKey} onClick={() => moveMonth(1)}><span aria-hidden="true">›</span></button>
        </div>
        <div className={styles.monthSummary}><span>{monthEntries.length} 天有阅读</span><strong>{durationLabel(monthTotal)}</strong>{monthKey !== currentMonthKey && <button type="button" onClick={() => { setCalendarMonth(new Date(now.getFullYear(), now.getMonth(), 1)); setSelectedDay(today); }}>回到本月</button>}</div>
        <div className={styles.weekdays} aria-hidden="true">{["一", "二", "三", "四", "五", "六", "日"].map(day => <span key={day}>{day}</span>)}</div>
        <div className={styles.calendarDays} role="group" aria-label="阅读日期">
          {Array.from({ length: monthStart }, (_, index) => <span key={`blank-${index}`} />)}
          {Array.from({ length: monthDays }, (_, index) => {
            const day = index + 1;
            const key = `${monthKey}-${String(day).padStart(2, "0")}`;
            const seconds = statistics.byDate[key] || 0;
            return <button type="button" key={key} data-level={seconds ? Math.max(1, Math.ceil(seconds / monthMaximum * 4)) : 0} data-today={key === today} aria-pressed={key === selectedDay} disabled={key > today} aria-label={`${key}，${key > today ? "尚未到来" : durationLabel(seconds)}`} onClick={() => setSelectedDay(key)}>{day}</button>;
          })}
        </div>
        <div className={styles.legend} aria-label="阅读热度由少到多"><span>少</span>{[0, 1, 2, 3, 4].map(level => <i data-level={level} key={level} />)}<span>多</span></div>
        <div className={styles.pointDetail} aria-live="polite"><span>{selectedDay}{selectedDay === today ? " · 今天" : ""}</span><strong>{durationLabel(statistics.byDate[selectedDay] || 0)}</strong></div>
        <div className={styles.habits}>
          <StatIcon name="medal" /><div><span>当前连续</span><strong>{statistics.currentStreak}<small> 天</small></strong></div><div><span>最长连续</span><strong>{statistics.longestStreak}<small> 天</small></strong></div><div><span>累计读过</span><strong>{statistics.activeDays}<small> 天</small></strong></div>
        </div>
      </section>
    </div>
    <p className={styles.note}>按本地日期记录，本周从周一开始，月份和年份按自然周期统计。{statistics.untracked > 0 && `另有 ${durationLabel(statistics.untracked)} 旧阅读记录未标注日期，仅计入累计时长。`}</p>
  </section>;
}
