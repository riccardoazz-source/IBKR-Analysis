"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";

// A detail row inside a horizontally scrolling table (.tbl-x) spans the whole
// table, which on a phone is far wider than the screen: its chart, legend and
// nested tables run off the right edge. This pins the content to the visible
// part of the scroll container instead, and lets its text wrap again (table
// cells are nowrap app-wide).
export default function PinnedPanel({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    const scroller = ref.current?.closest(".tbl-x") as HTMLElement | null;
    if (!scroller) return;
    const update = () => setWidth(scroller.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={ref} style={{ position: "sticky", left: 0, width: width ?? "100%", whiteSpace: "normal" }}>
      {children}
    </div>
  );
}
