"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { findExactTmdbMatch } from "../../lib/tmdb-match";
import { ticketFormats } from "../../lib/ticket-photo";
import MediaPoster from "./media-poster";
import TicketScanner from "./ticket-scanner";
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

function ticketFacts(ticket) {
  return [
    ["电影语言", ticket.language],
    ["放映制式", ticket.format],
    ["影厅", /^\d+$/.test(ticket.hall) ? `${ticket.hall} 号厅` : ticket.hall],
    ["排号", ticket.row && !/排/.test(ticket.row) ? `${ticket.row} 排` : ticket.row],
    ["座号", ticket.seat && !/[座列]/.test(ticket.seat) ? `${ticket.seat} 座` : ticket.seat],
    ["票价", ticket.price !== "" && ticket.price != null && `¥${Number(ticket.price).toFixed(2)}`],
  ].filter(([, value]) => value);
}

function isMovie(item) {
  return item.type === "电影" || item.tmdbMediaType === "movie";
}

function TicketDialog({ titleId, onDismiss, children }) {
  const dialogRef = useRef(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    const dialog = dialogRef.current;
    const workArea = dialog.closest(".work-area");
    const previousOverflow = workArea?.style.overflow;
    const bodyOverflow = document.body.style.overflow;
    if (workArea) workArea.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    dialog.showModal();
    const nativeBack = (event) => {
      event.preventDefault();
      dismissRef.current();
    };
    window.addEventListener("qiye-modal-back", nativeBack);
    return () => {
      window.removeEventListener("qiye-modal-back", nativeBack);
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
  const [scanning, setScanning] = useState(false);
  const edited = useRef(new Set());
  const movieRequest = useRef(0);
  const [movieSearchResults, setMovieSearchResults] = useState([]);
  const [movieSearchStatus, setMovieSearchStatus] = useState("");
  const [movieSearchBusy, setMovieSearchBusy] = useState(false);
  const [saveError, setSaveError] = useState("");
  const movieChoices = useMemo(() => movieItems.filter(isMovie), [movieItems]);
  const facts = ticketFacts(draft);
  if (draft.rating) facts.push(["评分", `评分 ${draft.rating} 分`]);
  useEffect(() => () => { movieRequest.current++; }, []);

  function updateField(name, value) {
    edited.current.add(name);
    setDraft(previous => ({ ...previous, [name]: value }));
  }

  function resetSearch() {
    movieRequest.current++;
    setMovieSearchBusy(false);
    setMovieSearchResults([]);
    setMovieSearchStatus("");
  }

  function chooseMovie(item, title = ticketTitle(item), automatic = false) {
    if (!automatic) edited.current.add("title");
    resetSearch();
    setSaveError("");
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
  }

  async function searchMovies(term, automatic = false) {
    if (!term) return;
    const movie = { title: term, tmdbMediaType: "movie" };
    if (automatic) {
      const local = findExactTmdbMatch(movie, movieChoices);
      if (local?.posterUrl || local?.tmdbId) return chooseMovie(local, ticketTitle(local), true);
    }
    if (!onSearchTmdb) return;
    const request = ++movieRequest.current;
    setMovieSearchBusy(true);
    setMovieSearchStatus("正在匹配海报…");
    setMovieSearchResults([]);
    try {
      const movies = (await onSearchTmdb(term)).filter(isMovie);
      if (request !== movieRequest.current) return;
      const match = automatic && findExactTmdbMatch(movie, movies);
      if (match) return chooseMovie(match, ticketTitle(match), true);
      setMovieSearchResults(movies);
      setMovieSearchStatus(movies.length ? "请选择对应的电影，或直接保存票根" : "未找到匹配的电影，可直接保存票根");
    } catch {
      if (request === movieRequest.current) setMovieSearchStatus("海报暂时无法加载，可直接保存票根");
    } finally {
      if (request === movieRequest.current) setMovieSearchBusy(false);
    }
  }

  function fillTicket(data) {
    const fields = {};
    for (const name of ["title", "date", "time", "cinema", "language", "format", "hall", "row", "seat", "price"]) {
      // Replace the previous scan, including blanks, but keep saved values and manual corrections.
      if (edited.current.has(name) || (ticket?.[name] != null && ticket[name] !== "")) continue;
      fields[name] = data[name] ?? "";
    }
    setSaveError("");
    setDraft(previous => ({ ...previous, ...fields }));
    if ("title" in fields) {
      chooseMovie(null, fields.title, true);
      if (fields.title) searchMovies(fields.title, true);
    }
    return Object.values(fields).filter(value => value !== "").length;
  }

  function submit(event) {
    event.preventDefault();
    if (scanning) return;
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
        <TicketScanner busy={scanning} onBusy={busy => { if (busy) resetSearch(); setScanning(busy); }}
          editing={Boolean(ticket)} draft={draft} onRead={fillTicket} />
        <div className={`${styles.movieSearch} ${styles.wide}`}>
          <div className={styles.movieLabel}>
            <label htmlFor="ticket-title">电影名称</label>
            {movieChoices.length > 0 && (
              <select aria-label="从电影片单带入海报" value="" onChange={event => chooseMovie(movieChoices.find(item => String(item.id) === event.target.value))}>
                <option value="" disabled>从片单选择</option>
                {movieChoices.map(item => <option value={item.id} key={item.id}>{ticketTitle(item)}{item.year ? ` · ${item.year}` : ""}</option>)}
              </select>
            )}
          </div>
          <div className={`${styles.field} ${styles.movieSearchInput}`}>
            {(draft.posterUrl || draft.tmdbId) && <MediaPoster item={draft} className={styles.selectedPoster} />}
            <input id="ticket-title" autoComplete="off" required maxLength={120} value={draft.title || ""}
              onChange={event => chooseMovie(null, event.target.value)} onKeyDown={event => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && onSearchTmdb) {
                  event.preventDefault();
                  searchMovies(event.currentTarget.value.trim());
                }
              }} placeholder="填写电影名称" />
            {onSearchTmdb && <button type="button" onClick={() => searchMovies(draft.title.trim())} disabled={movieSearchBusy || !draft.title?.trim()}>{movieSearchBusy ? "查找中" : "搜海报"}</button>}
          </div>
          {movieSearchStatus && <p className={styles.searchStatus} role="status">{movieSearchStatus}</p>}
          {movieSearchResults.length > 0 && (
            <div className={styles.movieSearchResults}>
              {movieSearchResults.map(item => (
                <button type="button" key={item.tmdbId} onClick={() => chooseMovie(item)}>
                  <MediaPoster item={item} className={styles.searchPoster} />
                  <span>{ticketTitle(item)}</span>
                  {item.year && <span>{item.year}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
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
        <details className={`${styles.extra} ${styles.wide}`}>
          <summary>
            <span>{facts.length ? "票面信息与评分" : "语言、制式、座位、票价与评分"}</span>
            <span>{facts.length ? "修改" : "选填"}</span>
            {facts.length > 0 && <strong>{facts.map(([label, value]) => <span key={label}>{value}</span>)}</strong>}
          </summary>
          <div className={styles.extraFields}>
            <label className={styles.field}>
              <span>电影语言</span>
              <input maxLength={40} value={draft.language || ""} onChange={event => updateField("language", event.target.value)} placeholder="如 普通话、英语" />
            </label>
            <label className={styles.field}>
              <span>放映制式</span>
              <select value={draft.format || ""} onChange={event => updateField("format", event.target.value)}>
                <option value="">请选择</option>
                {ticketFormats.map(format => <option key={format}>{format}</option>)}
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
          </div>
        </details>
        {saveError && <p className={styles.error} role="alert">{saveError}</p>}
        <div className={`${styles.actions} ${styles.wide}`}>
          <button type="button" onClick={onDismiss}>取消</button>
          <button type="submit" disabled={scanning}>保存票根</button>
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
                  <button className={styles.posterCard} key={ticket.id} type="button" onClick={() => setSelectedTicketId(ticket.id)} aria-label={`查看《${ticketTitle(ticket)}》票根，${displayDate(ticket.date)} ${ticket.time || ""} ${ticket.cinema || ""} ${ticket.format || ""}`}>
                    <MediaPoster item={ticket} className={styles.posterThumb} />
                    <span className={styles.posterCaption}>
                      <strong>{ticketTitle(ticket) || "未命名电影"}</strong>
                      {ticket.format && <span className={styles.formatBadge}>{ticket.format}</span>}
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
          <p>{tickets.length ? "换个片名、影院或年份试试。" : "拍下纸质电影票，或选择电子票截图，核对后就能收藏。"}</p>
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
                  {ticketFacts(selectedTicket).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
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
