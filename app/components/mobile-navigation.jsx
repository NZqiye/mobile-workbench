"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { SelectChevron } from "./workbench-select";

export default function MobileNavigation({ pages, activePage, onClose, onSelect, renderIcon }) {
  const dialogRef = useRef(null);
  const drag = useRef(null);

  const [expanded, setExpanded] = useState(false);

  function startDrag(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const sheet = event.currentTarget.parentElement;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, start: event.clientY, height: sheet.offsetHeight, time: event.timeStamp };
    sheet.style.transition = "none";
  }

  function moveDrag(event) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    const distance = event.clientY - start.start;
    const height = start.height - distance;
    const max = Math.min(innerHeight * .84, 680);
    const sheet = event.currentTarget.parentElement;
    sheet.style.height = Math.max(0, height > max ? max + (height - max) * .18 : height) + "px";
    dialogRef.current.style.setProperty("--shade", Math.min(.32, Math.max(.01, height / innerHeight * .6)));
  }

  function endDrag(event) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    drag.current = null;
    const sheet = event.currentTarget.parentElement;
    sheet.style.transition = "";
    sheet.style.height = "";
    dialogRef.current.style.removeProperty("--shade");
    if (event.type !== "pointerup") return;
    const distance = event.clientY - start.start;
    const fast = event.timeStamp - start.time < 200;
    if (distance > (expanded ? start.height * .48 : 88) || (!expanded && fast && distance > 36)) onClose();
    else if (Math.abs(distance) > (fast ? 24 : 44)) setExpanded(distance < 0);
  }

  useLayoutEffect(() => {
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
      sheet.style.height = "";
      dialog.style.removeProperty("--shade");
      dialog.close();
      if (workArea) workArea.style.overflow = previousOverflow;
      document.body.style.overflow = bodyOverflow;
    };
  }, []);

  return <dialog ref={dialogRef} className="mobile-navigation-dialog" aria-labelledby="mobile-navigation-title" onCancel={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className={"mobile-navigation-sheet" + (expanded ? " expanded" : "")}>
      <div className="mobile-navigation-handle" aria-hidden="true" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onLostPointerCapture={endDrag} onPointerCancel={endDrag} />
      <header>
        <h2 id="mobile-navigation-title">全部栏目</h2>
        <button type="button" className="menu-size" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : "展开"}<SelectChevron /></button>
        <button type="button" onClick={onClose} aria-label="关闭栏目菜单" autoFocus>×</button>
      </header>
      <nav aria-label="全部栏目" className="mobile-navigation-grid">
        {pages.map((page) => <button type="button" key={page.id} aria-current={activePage === page.id ? "page" : undefined} onClick={() => onSelect(page.id)}>{renderIcon(page.icon)}<span>{page.name}</span></button>)}
      </nav>
    </section>
  </dialog>;
}
