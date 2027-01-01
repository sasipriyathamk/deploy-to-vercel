"use client";

import { useState } from "react";
import { httpsUrl } from "@/lib/logic/metadata";

const HUES = [152, 200, 265, 320, 28, 48, 180, 340];
function hueOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length]!;
}

/** Token avatar: the stored image, else a coloured initial. */
export function Avatar({ src, label, size = 40 }: { src: string | null; label: string; size?: number }) {
  return <AvatarImage key={httpsUrl(src) ?? ""} src={httpsUrl(src)} label={label} size={size} />;
}

function AvatarImage({ src, label, size }: { src: string | null; label: string; size: number }) {
  const [broken, setBroken] = useState(false);
  const initial = (label.replace(/^\$/, "").trim()[0] ?? "?").toUpperCase();
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42), "--h": hueOf(label) } as React.CSSProperties;
  return (
    <span className="av" style={style} aria-hidden>
      {src && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        initial
      )}
    </span>
  );
}
