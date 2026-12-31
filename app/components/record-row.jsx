"use client";

import { useRef, useState } from "react";

export default function RecordRow({ androidApp, subscription = false, item, editing, onEdit, onDelete, status, handle, children }) {
  const track = useRef(null);
  const [revealed, setRevealed] = useState(false);
  const title = subscription ? item.title : item.name;
  function reveal(show) {
    const el = track.current;
    el.scrollTo({ left: show ? el.scrollWidth : 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  const edit = <button type="button" aria-expanded={editing} onClick={(event) => {
    if (androidApp) reveal(false);
    onEdit(item, event.currentTarget);
  }}>编辑</button>;
  const remove = <button className="row-delete" type="button" onClick={() => {
    if (window.confirm("确定删除" + title + "？")) onDelete();
    else if (androidApp) reveal(false);
  }}>删除</button>;
  const actions = subscription ? "subscription-actions" : "asset-row-actions";
  if (!androidApp) return <>{children}<div className={actions}>{status}{edit}{remove}{handle}</div></>;

  return <div className="row-track" ref={track} onScroll={(event) => setRevealed(event.currentTarget.scrollLeft > 36)}
    onKeyDown={(event) => { if (event.key === "Escape" && revealed) reveal(false); }}>
    <div className="row-front">
      {children}
      <div className={actions}>
        {status}{edit}
        <button type="button" className="row-more" aria-expanded={revealed} aria-label={title + "的更多操作"} onClick={() => reveal(!revealed)}>
          <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
        </button>
        {handle}
      </div>
    </div>
    <div className="row-reveal" inert={!revealed}>{remove}</div>
  </div>;
}
