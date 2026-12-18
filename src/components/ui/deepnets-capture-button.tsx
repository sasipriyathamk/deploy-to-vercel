"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { ScanSearch, X } from "lucide-react";
import s from "./deepnets-capture-button.module.css";

const Queue = dynamic(() => import("@/app/review/DeepnetsQueue"), {
  ssr: false,
  loading: () => <p role="status">Opening capture…</p>,
});

type Props = {
  mint: string;
  symbol: string;
  confidence: number | null;
  mc: number | null;
  labelled?: boolean;
};

function CaptureDialog({ mint, symbol, confidence, mc, onClose }: Props & { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return createPortal(
    <dialog ref={ref} className={s.dialog} aria-label={`Deepnets capture for ${symbol}`}
      onClose={onClose} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <div className={s.header}>
        <div><h2>{symbol} · Deepnets</h2><p>Existing public report · manual request</p></div>
        <button type="button" className={s.close} aria-label="Close Deepnets capture" onClick={() => ref.current?.close()}><X size={20} /></button>
      </div>
      <Queue candidates={[{ mint, symbol, confidence, mc }]} compact />
    </dialog>, document.body
  );
}

/** Opening the capture dialog never sends a request. Only the passcode-protected form can enqueue. */
export function DeepnetsCaptureButton({ labelled = false, ...token }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `Fetch Deepnets for ${token.symbol}`;
  return <>
    <button type="button" ref={trigger} className={s.trigger} title={label} aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} onClick={event => { event.stopPropagation(); setOpen(true); }}>
      <ScanSearch size={17} aria-hidden="true" />{labelled && <span>Fetch Deepnets</span>}
    </button>
    {open && <CaptureDialog {...token} onClose={() => { setOpen(false); trigger.current?.focus(); }} />}
  </>;
}
