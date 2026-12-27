import { createContext, useContext, useState } from "react";

export const TokenImages = createContext({});

export function Avatar({ token, compact = false }) {
  const { mint, symbol } = token;
  const src = useContext(TokenImages)[mint];
  const [failed, setFailed] = useState(null);
  const label = symbol || mint || "?";
  return (
    <span aria-hidden="true" className={compact ? "token-icon mini" : "token-icon"}
      style={{ "--hue": (mint || label).charCodeAt(0) * 17 % 360 }}>
      {src && src !== failed ? (
        <img src={src} alt="" width="40" height="40" loading="lazy" decoding="async"
          referrerPolicy="no-referrer" onError={() => setFailed(src)} />
      ) : label.slice(0, 2).toUpperCase()}
    </span>
  );
}
