"use client";

import { useEffect, useRef } from "react";

export default function MobileNavigation({ open, pages, activePage, currentName, onClose, onSelect, renderIcon }) {
  const dialogRef = useRef(null);
  const drag = useRef(null);

  function startDrag(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const sheet = event.currentTarget.parentElement;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, start: event.clientY, time: event.timeStamp };
    sheet.style.transition = "none";
  }

  function moveDrag(event) {
    if (drag.current?.id !== event.pointerId) return;
    const distance = Math.max(0, event.clientY - drag.current.start);
    event.currentTarget.parentElement.style.translate = "0 " + distance + "px";
  }

  function endDrag(event) {
    if (drag.current?.id !== event.pointerId) return;
    const distance = event.clientY - drag.current.start;
    const elapsed = event.timeStamp - drag.current.time;
    const sheet = event.currentTarget.parentElement;
    drag.current = null;
    sheet.style.transition = "";
    sheet.style.translate = "";
    if (event.type === "pointerup" && (distance >= 88 || (distance > 36 && elapsed < 200))) onClose();
  }

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const workArea = document.querySelector(".work-area");
    const previousOverflow = workArea?.style.overflow;
    const bodyOverflow = document.body.style.overflow;
    if (workArea) workArea.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    dialog.showModal();
    dialog.querySelector("nav").scrollTop = 0;
    return () => {
      drag.current = null;
      const sheet = dialog.querySelector(".mobile-navigation-sheet");
      sheet.style.transition = "";
      sheet.style.translate = "";
      dialog.close();
      if (workArea) workArea.style.overflow = previousOverflow;
      document.body.style.overflow = bodyOverflow;
    };
  }, [open]);

  return <dialog ref={dialogRef} className="mobile-navigation-dialog" aria-labelledby="mobile-navigation-title" onCancel={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="mobile-navigation-sheet">
      <div className="mobile-navigation-handle" aria-hidden="true" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onLostPointerCapture={endDrag} onPointerCancel={endDrag} />
      <header><div><h2 id="mobile-navigation-title">全部栏目</h2><p>当前：{currentName || pages.find((page) => page.id === activePage)?.name}</p></div><button type="button" onClick={onClose} aria-label="关闭栏目菜单" autoFocus>×</button></header>
      <nav aria-label="全部栏目" className="mobile-navigation-grid">
        {pages.map((page) => <button type="button" key={page.id} aria-current={activePage === page.id ? "page" : undefined} onClick={() => onSelect(page.id)}>{renderIcon(page.icon)}<span>{page.name}</span>{activePage === page.id && <small>当前</small>}</button>)}
      </nav>
    </section>
  </dialog>;
}
