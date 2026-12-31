"use client";

import { useLayoutEffect, useRef, useState } from "react";

function scrollBehavior() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

export default function CategoryRail({ items, selected, onSelect, label, panelId }) {
  const rail = useRef(null);
  const [edges, setEdges] = useState("");

  function updateEdges() {
    const el = rail.current;
    const left = el.scrollLeft > 2;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    setEdges(left && right ? "left right" : left ? "left" : right ? "right" : "");
  }

  useLayoutEffect(() => {
    const el = rail.current;
    const active = el.querySelector('[aria-selected="true"]');
    function align() {
      el.style.setProperty("--bar-left", active.offsetLeft + "px");
      el.style.setProperty("--bar-width", active.offsetWidth + "px");
      const x = active.offsetLeft - el.scrollLeft;
      if (x < 18 || x + active.offsetWidth > el.clientWidth - 18) {
        el.scrollTo({ left: active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2, behavior: scrollBehavior() });
      }
      updateEdges();
    }
    align();
    const observer = new ResizeObserver(align);
    observer.observe(el);
    observer.observe(active);
    return () => observer.disconnect();
  }, [selected]);

  function moveFocus(event, index) {
    const n = items.length;
    const next = { Home: 0, End: n - 1, ArrowLeft: (index + n - 1) % n, ArrowRight: (index + 1) % n }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    rail.current.children[next].focus({ preventScroll: true });
    onSelect(items[next].id);
  }

  const forward = edges.includes("right");
  function page() {
    const el = rail.current;
    el.scrollBy({ left: (forward ? 1 : -1) * el.clientWidth * .74, behavior: scrollBehavior() });
  }
  return <div className="category-rail">
    <div className={"category-tabs " + edges} ref={rail} role="tablist" aria-label={label} onScroll={updateEdges}>
      {items.map(({ id, label }, i) => (
        <button key={id} type="button" role="tab" id={panelId + "-" + id} aria-controls={panelId} aria-selected={selected === id}
          tabIndex={selected === id ? 0 : -1} onClick={() => onSelect(id)} onKeyDown={(event) => moveFocus(event, i)}>{label}</button>
      ))}
    </div>
    {edges && <button type="button" className="category-step" aria-label={forward ? "查看后面的分类" : "查看前面的分类"} onClick={page}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={forward ? "m9 6 6 6-6 6" : "m15 6-6 6 6 6"} /></svg>
    </button>}
  </div>;
}
