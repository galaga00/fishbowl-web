"use client";

import { useLayoutEffect, useRef } from "react";

export function RoomDialog({ title, body, label, busy, error, onCancel, onConfirm }: {
  title: string;
  body: string;
  label: string;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog className="card room-dialog" ref={dialog} role="alertdialog"
      aria-labelledby="confirmation-title" aria-describedby="confirmation-body"
      onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
      <div className="stack">
        <h2 id="confirmation-title">{title}</h2>
        <p id="confirmation-body">{body}</p>
        {error ? <p className="notice" role="alert">{error}</p> : null}
        <div className="button-row">
          <button className="button secondary" disabled={busy} onClick={onCancel}>Cancel</button>
          <button className="button accent" disabled={busy} onClick={onConfirm}>{label}</button>
        </div>
      </div>
    </dialog>
  );
}
