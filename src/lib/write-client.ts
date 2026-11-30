"use client";
/** Browser helper for gated writes: adds the saved passcode, asks for it once on a 401, then retries. */
const KEY = "keel_write_passcode";

export async function keelWrite(url: string, init: RequestInit = {}): Promise<Response> {
  const send = (code: string | null) => {
    const headers = new Headers(init.headers);
    if (code) headers.set("x-keel-passcode", code);
    return fetch(url, { ...init, headers });
  };
  let code = typeof window !== "undefined" ? window.localStorage.getItem(KEY) : null;
  let res = await send(code);
  if (res.status !== 401) return res;
  code = window.prompt("Keel passcode (saved on this device):")?.trim() || null;
  if (!code) return res;
  res = await send(code);
  if (res.ok) window.localStorage.setItem(KEY, code);
  else if (res.status === 401) window.localStorage.removeItem(KEY);
  return res;
}
