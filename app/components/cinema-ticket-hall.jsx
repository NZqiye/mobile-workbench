"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import MediaPoster from "./media-poster";
import styles from "./cinema-ticket-hall.module.css";

const pageSize = 24;

function displayDate(value) {
  return String(value || "").replaceAll("-", ".");
}

function ticketTitle(item) {
  return String(item?.titleZh || item?.title || item?.originalTitle || "").trim();
}

function ticketYear(item) {
  return String(item?.date || "").slice(0, 4) || "未记录年份";
}

function isMovie(item) {
  return item.type === "电影" || item.tmdbMediaType === "movie";
}

function TicketDialog({ titleId, onDismiss, children }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    const workArea = dialog.closest(".work-area");
    const previousOverflow = workArea?.style.overflow;
    const bodyOverflow = document.body.style.overflow;
    if (workArea) workArea.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      if (workArea) workArea.style.overflow = previousOverflow;
      document.body.style.overflow = bodyOverflow;
    };
  }, []);

  return (
    <dialog ref={dialogRef} className={styles.dialog} aria-labelledby={titleId} onCancel={onDismiss}
      onClick={event => { if (event.target === event.currentTarget) onDismiss(); }}>
      {children}
    </dialog>
  );
}

function TicketEditor({ ticket, today, movieItems, onSearchTmdb, onSave, onDismiss }) {
  const [draft, setDraft] = useState(() => ticket || { date: today });
  const [movieQuery, setMovieQuery] = useState("");
  const [movieSearchResults, setMovieSearchResults] = useState([]);
  const [movieSearchStatus, setMovieSearchStatus] = useState("");
  const [movieSearchBusy, setMovieSearchBusy] = useState(false);
  const [saveError, setSaveError] = useState("");
  const movieChoices = useMemo(() => movieItems.filter(isMovie), [movieItems]);

  function updateField(name, value) {
    setDraft(previous => ({ ...previous, [name]: value }));
  }

  function chooseMovie(item, title = ticketTitle(item)) {
    setDraft(previous => ({
      ...previous,
      consultationId: item?.id || "",
      title,
      titleZh: item?.titleZh || "",
      originalTitle: item?.originalTitle || "",
      year: item?.year || "",
      tmdbId: item?.tmdbId || "",
      tmdbMediaType: "movie",
      posterUrl: item?.posterUrl || "",
    }));
    setMovieSearchResults([]);
    setMovieSearchStatus(item ? `已选中《${title}》` : "");
  }

  async function searchMovies() {
    const term = movieQuery.trim();
    if (!term || movieSearchBusy) return;
    setMovieSearchBusy(true);
    setMovieSearchStatus("正在查找电影…");
    setMovieSearchResults([]);
    try {
      const movies = (await onSearchTmdb(term)).filter(isMovie);
      setMovieSearchResults(movies);
      setMovieSearchStatus(movies.length ? `找到 ${movies.length} 部电影` : "没有找到电影，可直接手动填写片名");
    } catch (error) {
      setMovieSearchStatus(`搜索失败：${error.message || "请稍后重试"}`);
    } finally {
      setMovieSearchBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    const title = String(draft.title || "").trim();
    if (!title) return setSaveError("请填写电影名称");
    try {
      onSave({
        ...draft,
        id: draft.id || crypto.randomUUID(),
        title,
        price: draft.price === "" || draft.price == null ? "" : Number(draft.price),
        rating: draft.rating ? Number(draft.rating) : "",
      });
    } catch {
      setSaveError("票根保存失败，请检查本机存储空间后重试。");
    }
  }

  return (
    <TicketDialog titleId="ticket-editor-title" onDismiss={onDismiss}>
      <form className={styles.form} onSubmit={submit}>
        <div className={styles.formHeading}>
          <h3 id="ticket-editor-title">{ticket ? "编辑票根" : "收录电影票根"}</h3>
          <button type="button" aria-label="关闭表单" onClick={onDismiss}>×</button>
        </div>
        {movieChoices.length > 0 && (
          <label className={`${styles.field} ${styles.wide}`}>
            <span>从电影片单带入海报</span>
            <select value={draft.consultationId || ""} onChange={event => chooseMovie(movieChoices.find(item => String(item.id) === event.target.value))}>
              <option value="">搜索或手动填写片名</option>
              {movieChoices.map(item => <option value={item.id} key={item.id}>{ticketTitle(item)}{item.year ? ` · ${item.year}` : ""}</option>)}
            </select>
          </label>
        )}
        {onSearchTmdb && (
          <div className={`${styles.movieSearch} ${styles.wide}`}>
            <label className={styles.field}>
              <span>搜索电影和海报</span>
              <div className={styles.movieSearchInput}>
                <input value={movieQuery} onChange={event => setMovieQuery(event.target.value)} onKeyDown={event => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    searchMovies();
                  }
                }} placeholder="输入片名查找" maxLength={100} />
                <button type="button" onClick={searchMovies} disabled={movieSearchBusy || !movieQuery.trim()}>{movieSearchBusy ? "查找中" : "搜索"}</button>
              </div>
            </label>
            {movieSearchStatus && <p className={styles.searchStatus} role="status">{movieSearchStatus}</p>}
            {movieSearchResults.length > 0 && (
              <div className={styles.movieSearchResults}>
                {movieSearchResults.map(item => (
                  <button type="button" key={`${item.tmdbId}-${item.tmdbMediaType}`} onClick={() => chooseMovie(item)}>
                    <MediaPoster item={item} className={styles.searchPoster} />
                    <span>{ticketTitle(item)}{item.year ? ` · ${item.year}` : ""}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <label className={`${styles.field} ${styles.wide}`}>
          <span>电影名称</span>
          <input autoComplete="off" required maxLength={120} value={draft.title || ""} onChange={event => chooseMovie(null, event.target.value)} placeholder="填写电影名称" />
        </label>
        <label className={styles.field}>
          <span>观影日期</span>
          <input type="date" required value={draft.date || ""} onChange={event => updateField("date", event.target.value)} />
        </label>
        <label className={styles.field}>
          <span>开场时间</span>
          <input type="time" value={draft.time || ""} onChange={event => updateField("time", event.target.value)} />
        </label>
        <label className={`${styles.field} ${styles.wide}`}>
          <span>电影院</span>
          <input maxLength={100} value={draft.cinema || ""} onChange={event => updateField("cinema", event.target.value)} placeholder="影院名称" />
        </label>
        <label className={styles.field}>
          <span>电影语言</span>
          <input maxLength={40} value={draft.language || ""} onChange={event => updateField("language", event.target.value)} placeholder="如 普通话、英语" />
        </label>
        <label className={styles.field}>
          <span>放映制式</span>
          <select value={draft.format || ""} onChange={event => updateField("format", event.target.value)}>
            <option value="">请选择</option>
            <option>2D</option><option>3D</option><option>IMAX</option><option>IMAX 2D</option><option>IMAX 3D</option>
            <option>中国巨幕</option><option>杜比影院</option><option>4DX</option><option>其他</option>
          </select>
        </label>
        <div className={`${styles.seating} ${styles.wide}`}>
          <label className={styles.field}>
            <span>影厅</span>
            <input maxLength={30} value={draft.hall || ""} onChange={event => updateField("hall", event.target.value)} placeholder="3 号厅" />
          </label>
          <label className={styles.field}>
            <span>排号</span>
            <input maxLength={20} value={draft.row || ""} onChange={event => updateField("row", event.target.value)} placeholder="8 排" />
          </label>
          <label className={styles.field}>
            <span>座号</span>
            <input maxLength={20} value={draft.seat || ""} onChange={event => updateField("seat", event.target.value)} placeholder="12 座" />
          </label>
        </div>
        <label className={styles.field}>
          <span>票价（元）</span>
          <input type="number" min="0" step="0.01" inputMode="decimal" value={draft.price ?? ""} onChange={event => updateField("price", event.target.value)} placeholder="选填" />
        </label>
        <label className={styles.field}>
          <span>我的评分</span>
          <select value={draft.rating ?? ""} onChange={event => updateField("rating", event.target.value)}>
            <option value="">暂不评分</option>
            {Array.from({ length: 20 }, (_, index) => 10 - index * 0.5).map(rating => <option value={rating} key={rating}>{rating} / 10</option>)}
          </select>
        </label>
        {saveError && <p className={styles.error} role="alert">{saveError}</p>}
        <div className={`${styles.actions} ${styles.wide}`}>
          <button type="button" onClick={onDismiss}>取消</button>
          <button type="submit">保存票根</button>
        </div>
      </form>
    </TicketDialog>
  );
}

export default function CinemaTicketHall({ tickets, movieItems, today, onSearchTmdb, onSave, onDelete }) {
  const [formOpen, setFormOpen] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [yearFilter, setYearFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const orderedTickets = useMemo(() => [...tickets].sort((left, right) => (
    String(right.date || "").localeCompare(String(left.date || ""))
    || String(right.time || "").localeCompare(String(left.time || ""))
    || Number(right.updatedAt || 0) - Number(left.updatedAt || 0)
  )), [tickets]);
  const years = [...new Set(orderedTickets.map(ticketYear))];
  const activeYear = years.includes(yearFilter) ? yearFilter : "all";
  const keyword = query.trim().toLocaleLowerCase();
  const filteredTickets = orderedTickets.filter(item => (
    (activeYear === "all" || ticketYear(item) === activeYear)
    && (!keyword || [ticketTitle(item), item.originalTitle, item.cinema, item.format, item.hall]
      .some(value => String(value || "").toLocaleLowerCase().includes(keyword)))
  ));
  const groups = new Map();
  filteredTickets.forEach((item, index) => {
    const year = ticketYear(item);
    if (!groups.has(year)) groups.set(year, { count: 0, items: [] });
    const group = groups.get(year);
    group.count++;
    if (index < visibleCount) group.items.push(item);
  });
  const selectedTicket = tickets.find(item => item.id === selectedTicketId);
  const filmCount = new Set(tickets.map(item => item.tmdbId ? `tmdb:${item.tmdbId}` : ticketTitle(item).toLocaleLowerCase())).size;

  function saveTicket(ticket) {
    onSave(ticket);
    setSelectedTicketId(ticket.id);
    setFormOpen(false);
  }

  function closeTicket() {
    setSelectedTicketId("");
    setDeleteError("");
  }

  function removeTicket(ticket) {
    if (!window.confirm(`删除《${ticketTitle(ticket)}》的这张票根？`)) return;
    try {
      onDelete(ticket.id);
      closeTicket();
    } catch {
      setDeleteError("票根移除失败，请检查本机存储空间后重试。");
    }
  }

  return (
    <section className={styles.hall} aria-labelledby="cinema-ticket-hall-title">
      <header className={styles.header}>
        <h2 id="cinema-ticket-hall-title">私人电影陈列馆</h2>
        {tickets.length > 0 && <div className={styles.collectionCount}>
          <span><strong>{tickets.length}</strong> 场放映</span>
          <i aria-hidden="true" />
          <span><strong>{filmCount}</strong> 部电影</span>
          <i aria-hidden="true" />
          <span><strong>{years.length}</strong> 个年份</span>
        </div>}
        <button className={styles.addButton} type="button" onClick={() => setFormOpen(true)}>
          ＋ {tickets.length ? "收录票根" : "收录第一张票根"}
        </button>
      </header>

      {formOpen && <TicketEditor ticket={selectedTicket} today={today} movieItems={movieItems} onSearchTmdb={onSearchTmdb} onSave={saveTicket} onDismiss={() => setFormOpen(false)} />}

      {tickets.length > 0 && <div className={styles.collectionToolbar}>
        <label className={styles.collectionSearch}>
          <span className={styles.visuallyHidden}>搜索片名或影院</span>
          <input type="search" value={query} onChange={event => { setQuery(event.target.value); setVisibleCount(pageSize); }} placeholder="搜索片名或影院" />
        </label>
        {years.length > 1 && (
          <select className={styles.yearFilter} aria-label="按年份筛选票根" value={activeYear}
            onChange={event => { setYearFilter(event.target.value); setVisibleCount(pageSize); }}>
            <option value="all">全部年份</option>
            {years.map(year => <option key={year} value={year}>{year}</option>)}
          </select>
        )}
      </div>}

      {filteredTickets.length > 0 ? (
        <div className={styles.yearGroups}>
          {[...groups].map(([year, group]) => group.items.length > 0 && (
            <section className={styles.yearGroup} key={year} aria-labelledby={`ticket-year-${year}`}>
              <h3 id={`ticket-year-${year}`} className={styles.yearHeading}><span>{year}</span><span>{group.count} 场放映</span></h3>
              <div className={styles.gallery}>
                {group.items.map(ticket => (
                  <button className={styles.posterCard} key={ticket.id} type="button" onClick={() => setSelectedTicketId(ticket.id)} aria-label={`查看《${ticketTitle(ticket)}》票根，${displayDate(ticket.date)} ${ticket.time || ""} ${ticket.cinema || ""}`}>
                    <MediaPoster item={ticket} className={styles.posterThumb} />
                    {ticket.format && <span className={styles.formatBadge}>{ticket.format}</span>}
                    <span className={styles.posterCaption}>
                      <strong>{ticketTitle(ticket) || "未命名电影"}</strong>
                      <time dateTime={ticket.date}>{displayDate(ticket.date)}{ticket.time ? ` · ${ticket.time.slice(0, 5)}` : ""}</time>
                      {ticket.cinema && <small>{ticket.cinema}</small>}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}
          {filteredTickets.length > visibleCount && (
            <button className={styles.loadMore} type="button" onClick={() => setVisibleCount(count => count + pageSize)}>
              继续浏览（还剩 {filteredTickets.length - visibleCount} 场）
            </button>
          )}
        </div>
      ) : (
        <div className={styles.emptyState}>
          {!tickets.length && <span className={styles.emptyMark} aria-hidden="true" />}
          <h3>{tickets.length ? "没有找到匹配的票根" : "还没有收藏票根"}</h3>
          <p>{tickets.length ? "换个片名、影院或年份试试。" : "从电影片单选择或搜索片名，填上场次和座位。每场观影都可以单独收藏。"}</p>
        </div>
      )}

      {selectedTicket && !formOpen && (
        <TicketDialog titleId="ticket-detail-title" onDismiss={closeTicket}>
          <section className={styles.detail}>
            <button className={styles.closeDetail} type="button" aria-label="关闭票根详情" onClick={closeTicket}>×</button>
            <article className={styles.fullTicket}>
              <MediaPoster item={selectedTicket} className={styles.detailPoster} />
              <div className={styles.perforation} aria-hidden="true" />
              <div className={styles.ticketDetails}>
                <div className={styles.ticketLabel}>CINEMA · 票根纪念 <span>{ticketYear(selectedTicket)} 馆藏</span></div>
                <h3 id="ticket-detail-title">{ticketTitle(selectedTicket) || "未命名电影"}</h3>
                {selectedTicket.originalTitle && selectedTicket.originalTitle !== ticketTitle(selectedTicket) && <p className={styles.originalTitle}>{selectedTicket.originalTitle}</p>}
                <time dateTime={selectedTicket.date}>{displayDate(selectedTicket.date)}{selectedTicket.time ? `　${selectedTicket.time.slice(0, 5)}` : ""}</time>
                <p className={styles.cinemaName}>{selectedTicket.cinema || "影院名称未记录"}</p>
                <dl className={styles.ticketFacts}>
                  {selectedTicket.language && <div><dt>电影语言</dt><dd>{selectedTicket.language}</dd></div>}
                  {selectedTicket.format && <div><dt>放映制式</dt><dd>{selectedTicket.format}</dd></div>}
                  {selectedTicket.hall && <div><dt>影厅</dt><dd>{selectedTicket.hall}{/厅/.test(selectedTicket.hall) ? "" : " 号厅"}</dd></div>}
                  {selectedTicket.row && <div><dt>排号</dt><dd>{selectedTicket.row}{/排/.test(selectedTicket.row) ? "" : " 排"}</dd></div>}
                  {selectedTicket.seat && <div><dt>座号</dt><dd>{selectedTicket.seat}{/座/.test(selectedTicket.seat) ? "" : " 座"}</dd></div>}
                  {selectedTicket.price !== "" && selectedTicket.price != null && <div><dt>票价</dt><dd>¥{Number(selectedTicket.price).toFixed(2)}</dd></div>}
                </dl>
                <div className={styles.ticketFooter}>
                  <div className={styles.barcode} aria-hidden="true" />
                  <span className={styles.catalogDate}>{String(selectedTicket.date || "").replaceAll("-", "")} · CINEMA</span>
                  <div className={styles.ratingStamp}><span>我的评分</span><strong>{selectedTicket.rating ? `${selectedTicket.rating}分` : "待评分"}</strong><small>满分 10</small></div>
                </div>
              </div>
            </article>
            {deleteError && <p className={styles.error} role="alert">{deleteError}</p>}
            <div className={styles.ticketActions}>
              <button type="button" onClick={() => { setDeleteError(""); setFormOpen(true); }}>编辑票根</button>
              <button type="button" onClick={() => removeTicket(selectedTicket)}>移除</button>
            </div>
          </section>
        </TicketDialog>
      )}
    </section>
  );
}
