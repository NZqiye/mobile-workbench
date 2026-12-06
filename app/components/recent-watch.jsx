"use client";

import MediaPoster from "./media-poster";
import styles from "./recent-watch.module.css";

function dateLabel(value) {
  const [, month, day] = String(value || "").split("-").map(Number);
  return month && day ? `${month} 月 ${day} 日` : value;
}

function progressLabel(record) {
  if (record.type === "电影") return record.status || "已观看";
  const episode = record.season && record.episode
    ? `第 ${record.season} 季 · 第 ${record.episode} 集`
    : record.episode ? `第 ${record.episode} 集` : "";
  return [episode, record.status].filter(Boolean).join(" · ") || "已观看";
}

export default function RecentWatch({ records = [] }) {
  return (
    <section className={styles.panel} aria-labelledby="recent-watch-title">
      <header className={styles.header}>
        <div>
          <h2 id="recent-watch-title">最近追更</h2>
          <p>最近看过的电视剧、电影、综艺和动漫</p>
        </div>
        {records.length > 0 && <span>{records.length} 部</span>}
      </header>
      {records.length === 0 ? (
        <p className={styles.empty}>记录观看进度或从 Trakt 同步后，最近的观看内容会显示在这里。</p>
      ) : (
        <div className={styles.list}>
          {records.map((record) => (
            <article className={styles.row} key={record.id}>
              <div className={styles.poster}><MediaPoster item={record.item} /></div>
              <div className={styles.copy}>
                <div className={styles.meta}>
                  <span>{record.type}</span>
                  <time dateTime={record.date}>{dateLabel(record.date)}{record.time ? ` · ${record.time.slice(0, 5)}` : ""}</time>
                </div>
                <strong>{record.title}</strong>
                <p>{[record.year, progressLabel(record)].filter(Boolean).join(" · ")}</p>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
