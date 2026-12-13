"use client";

import { useState } from "react";

export function FigureAvatar({ src, name, tone }: { src: string | null; name: string; tone: number }) {
  const [failed, setFailed] = useState(false);
  const initial = [...name.trim()][0]?.toUpperCase() ?? "?";
  return (
    <span className="fav" data-tone={tone} aria-hidden>
      {src && !failed ? <img src={src} alt="" width={44} height={44} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : initial}
    </span>
  );
}
