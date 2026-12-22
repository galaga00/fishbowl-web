"use client";

import Image from "next/image";
import { useState } from "react";

export function InvitePlayers({ url, code, count, expected }: {
  url: string; code: string; count: number; expected: number | null;
}) {
  const [message, setMessage] = useState("");
  const [showLink, setShowLink] = useState(false);
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=192x192&data=${encodeURIComponent(url)}`;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Link copied.");
    } catch {
      setShowLink(true);
      setMessage("Press and hold the link to copy it.");
    }
  }

  async function share() {
    setMessage("");
    try {
      await navigator.share({ title: "Fish Bowl", text: `Join my Fish Bowl game with code ${code}`, url });
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setShowLink(true);
      setMessage("Sharing is unavailable. Copy the link below.");
    }
  }

  return (
    <section className="card invite-panel stack" aria-label="Invite players">
      <div className="invite-heading">
        <h2>Invite players</h2>
        <strong role="status">{count}{expected ? ` of ${expected}` : ""} joined</strong>
      </div>
      <div className="invite-main">
        <Image className="qr" src={qrUrl} alt="QR code for joining this game" width={144} height={144} unoptimized />
        <div>
          <span className="muted">Join code</span>
          <strong className="code">{code}</strong>
          <p className="muted">Scan or enter this code on each phone.</p>
        </div>
      </div>
      <div className="button-row">
        <button className="button accent" type="button" onClick={copyLink}>Copy link</button>
        {typeof navigator.share === "function" ?
          <button className="button secondary" type="button" onClick={share}>Share</button> :
          <a className="button secondary" href={`sms:?&body=${encodeURIComponent("Join my Fish Bowl game: " + url)}`}>Text link</a>}
      </div>
      {message && <p role="status">{message}</p>}
      <details open={showLink} onToggle={event => setShowLink(event.currentTarget.open)}>
        <summary>Join link</summary>
        <a className="input tiny" href={url}>{url}</a>
      </details>
    </section>
  );
}
