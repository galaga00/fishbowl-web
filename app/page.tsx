"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { getSessionToken, LAST_GAME_KEY, readableGameError } from "@/lib/player-session";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ASSETS } from "@/lib/assets";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { CONFETTI_PIECES } from "@/lib/confetti";
import { useCreateGame } from "./use-create-game";
import { joinGame, loadSnapshot } from "@/lib/game-api";
import { normalizeCode } from "@/lib/game-utils";

const titleLetters = Array.from("Fish Bowl");
const howToPages = [
  { title: "Choose teams or let Fish Bowl pick!", body: "" },
  { title: "Pick the cards you want to use or create your own!", body: "" },
  { title: "Round 1", body: "Say anything to describe the card." },
  { title: "Round 2", body: "Use only one word." },
  { title: "Round 3", body: "Act out the card. No sounds!" },
  { body: "Team with the most points wins!" }
];

export default function Home() {
  const router = useRouter();
  const [interactive, setInteractive] = useState(false);
  const { create, creating, createError, clearCreateError } = useCreateGame("home_create");
  const [recent, setRecent] = useState<{ id: string; code: string; status: string } | "checking" | "unavailable" | null>(null);
  useEffect(() => {
    setInteractive(true);
    const saved = localStorage.getItem(LAST_GAME_KEY);
    if (!saved || !getSessionToken(saved)) return;
    // Reserve the last-room slot before enabling the buttons. A slow
    // verification must not shift Join Game under a tap on Create Game.
    setRecent("checking");
    let cancelled = false;
    // A saved id alone doesn't tell us if the room still exists or is playable.
    loadSnapshot(saved).then(({ game, viewer_player_id }) => {
      if (cancelled) return;
      if (!viewer_player_id) {
        setRecent("unavailable");
        return;
      }
      const status = {
        setup: "Setup", lobby: "Lobby", ready: "Ready", playing: "Playing",
        paused: "Paused", finished: "Final scores"
      }[game.phase];
      setRecent({ id: game.id, code: game.code, status });
    }).catch(() => {
      if (!cancelled) setRecent("unavailable");
    });
    return () => { cancelled = true; };
  }, []);
  const [mode, setMode] = useState<"menu" | "join" | "howTo">("menu");
  const [howToIndex, setHowToIndex] = useState(0);
  const [playerName, setPlayerName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [joining, setJoining] = useState(false);
  const busy = joining || creating;
  const [error, setError] = useState("");
  const isFinalHowToPage = mode === "howTo" && howToIndex === howToPages.length - 1;
  const currentHowToPage = howToPages[howToIndex];
  const roundTitleMatch = currentHowToPage.title?.match(/^Round (\d+)$/);

  async function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || joinCode.length !== 5) return;
    setJoining(true);
    setError("");
    try {
      const { game, player } = await joinGame(normalizeCode(joinCode), playerName);
      trackAnalyticsEvent({
        eventName: "player_joined",
        gameId: game.id,
        playerId: player.id,
        phase: game.phase,
        metadata: { source: "home_join" }
      });
      router.push(`/game/${game.id}`);
    } catch (joinError) {
      setError(readableGameError(joinError));
      setJoining(false);
    }
  }

  return (
    <main className="home-shell">
      <section
        className={mode === "join" ? "home-art-stage joining" : mode === "howTo" ? "home-art-stage how-to-mode" : "home-art-stage"}
        aria-labelledby="home-title"
      >
        {isFinalHowToPage ? (
          <div className="how-to-confetti" aria-hidden="true">
            {CONFETTI_PIECES.map((piece, index) => (
              <span
                key={`confetti-${index}`}
                style={
                  {
                    "--confetti-color": piece.color,
                    "--confetti-delay": piece.delay,
                    "--confetti-duration": piece.duration,
                    "--confetti-left": piece.left,
                    "--confetti-rotate": piece.rotate,
                    "--confetti-size": piece.size,
                    "--confetti-sway": piece.sway
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
        ) : null}

        <div className="home-title-lockup">
          {mode === "howTo" ? (
            <h1 className="home-rule-title" id="home-title">
              <span className={roundTitleMatch ? "home-rule-round round-label" : "home-rule-round"}>
                {roundTitleMatch ? (
                  <>
                    <span>Round</span>
                    <span className="round-number">{roundTitleMatch[1]}</span>
                  </>
                ) : (
                  currentHowToPage.title ?? ""
                )}
              </span>
              <span className="home-rule-copy">{currentHowToPage.body}</span>
            </h1>
          ) : (
            <h1 id="home-title" aria-label="Fish Bowl">
              {titleLetters.map((letter, index) => (
                <span
                  aria-hidden="true"
                  className={letter === " " ? "home-title-space" : "home-title-letter"}
                  key={`${letter}-${index}`}
                  style={{ "--wave-index": index } as React.CSSProperties}
                >
                  {letter}
                </span>
              ))}
            </h1>
          )}
        </div>

        {mode === "howTo" ? (
          <div
            className={
              ASSETS.art.howTo.steps[howToIndex].endsWith("step-1.png")
                ? "home-illustration-frame how-to-illustration-frame bleed"
                : "home-illustration-frame how-to-illustration-frame"
            }
            key="how-to-illustration"
            role="img"
            aria-label="How to play artwork."
          >
            <Image
              className="how-to-art"
              key={`how-to-step-${howToIndex}`}
              src={ASSETS.art.howTo.steps[howToIndex]}
              alt=""
              fill
              priority
              unoptimized
              sizes="(max-width: 520px) min(100vw, 430px), 430px"
            />
          </div>
        ) : (
          <div className="home-illustration-frame" key="home-illustration" role="img" aria-label="A fish singing into a microphone inside a fish bowl.">
            <Image
              className="home-art-layer home-art-bottom"
              src={ASSETS.art.home.fishBowlLayers.bottom}
              alt=""
              fill
              priority
              sizes="(max-width: 520px) calc(100vw - 44px), 476px"
            />
            <Image
              className="home-art-layer home-art-fish"
              src={ASSETS.art.home.fishBowlLayers.fish}
              alt=""
              fill
              priority
              sizes="(max-width: 520px) calc(100vw - 44px), 476px"
            />
            <Image
              className="home-art-layer home-art-top"
              src={ASSETS.art.home.fishBowlLayers.top}
              alt=""
              fill
              priority
              sizes="(max-width: 520px) calc(100vw - 44px), 476px"
            />
          </div>
        )}

        <div className="home-action-panel">
          {mode === "join" ? (
            <form className="home-join-form" onSubmit={handleJoin}>
              <h2>Join a game</h2>
              <div className="field">
                <label htmlFor="joinName">Your name</label>
                <input
                  className="input"
                  id="joinName"
                  maxLength={60}
                  value={playerName}
                  onChange={(event) => setPlayerName(event.target.value)}
                  placeholder="Optional"
                  autoComplete="name"
                />
              </div>
              <div className="field">
                <label htmlFor="joinCode">Join code</label>
                <input
                  className="input"
                  id="joinCode"
                  value={joinCode}
                  onChange={(event) => { setJoinCode(normalizeCode(event.target.value)); setError(""); }}
                  aria-describedby="join-hint"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="ABCDE"
                  inputMode="text"
                  autoCapitalize="characters"
                />
                <span className="muted" id="join-hint">{joinCode.length > 5
                  ? "That code is too long. Use just the 5 characters on the host’s screen."
                  : "Enter the 5 characters on the host’s screen."}</span>
              </div>
              <div className="home-button-grid">
                <button className="button secondary" type="button" disabled={busy} onClick={() => { setMode("menu"); setError(""); }}>
                  Back
                </button>
                <button className="button accent" disabled={busy || joinCode.length !== 5}>
                  {joining ? "Joining…" : "Join Game"}
                </button>
              </div>
            </form>
          ) : mode === "howTo" ? (
            <div className="how-to-nav" aria-label="How to play navigation">
              {howToIndex > 0 ? (
                <button
                  className="home-icon-button"
                  type="button"
                  aria-label="Back"
                  onClick={() => setHowToIndex((currentIndex) => Math.max(0, currentIndex - 1))}
                >
                  <ArrowLeftIcon />
                </button>
              ) : (
                <span className="home-icon-spacer" aria-hidden="true" />
              )}
              <button
                className="home-icon-button"
                type="button"
                aria-label="Home"
                onClick={() => {
                  setHowToIndex(0);
                  setMode("menu");
                }}
              >
                <HomeIcon />
              </button>
              {howToIndex < howToPages.length - 1 ? (
                <button
                  className="home-icon-button accent"
                  type="button"
                  aria-label="Next"
                  onClick={() => setHowToIndex((currentIndex) => Math.min(howToPages.length - 1, currentIndex + 1))}
                >
                  <ArrowRightIcon />
                </button>
              ) : (
                <span className="home-icon-spacer" aria-hidden="true" />
              )}
            </div>
          ) : (
            <div className="home-button-grid">
              <button className="button accent" disabled={busy || !interactive} type="button" onClick={create}
                aria-describedby="create-hint">
                {creating ? "Creating room…" : "Create Game"}
                <span id="create-hint" aria-hidden="true">New group · New room code</span>
              </button>
              <button className="button" disabled={busy || !interactive} type="button" onClick={() => { clearCreateError(); setMode("join"); }}>
                Join Game
              </button>
              <button className="button secondary" disabled={busy || !interactive} type="button" onClick={() => { clearCreateError(); setMode("howTo"); }}>
                How to Play
              </button>
              {recent && (typeof recent === "string" || busy) ? (
                <div role="status" className="button continue-game recent-status">
                  {recent === "unavailable" ? "Last game unavailable" : busy ? "Opening a room…" : "Checking last game…"}
                  <span>Saved on this browser</span>
                </div>
              ) : recent ? (
                <Link className="button continue-game" href={`/game/${recent.id}`} aria-describedby="recent-room">
                  {recent.status === "Final scores" ? "View last game" : "Continue my game"}
                  <span id="recent-room" aria-hidden="true">{recent.code} · {recent.status}</span>
                </Link>
              ) : null}
            </div>
          )}

          {error || createError ? (
            <p className="notice" role="alert">
              {error || createError}
            </p>
          ) : null}
        </div>
      </section>
    </main>
  );
}

function ArrowLeftIcon() {
  return (
    <svg aria-hidden="true" className="home-nav-icon" viewBox="0 0 24 24">
      <path d="M15 5 8 12l7 7" />
    </svg>
  );
}

function ArrowRightIcon() {
  return (
    <svg aria-hidden="true" className="home-nav-icon" viewBox="0 0 24 24">
      <path d="m9 5 7 7-7 7" />
    </svg>
  );
}

function HomeIcon() {
  return (
    <svg aria-hidden="true" className="home-nav-icon" viewBox="0 0 24 24">
      <path d="M4 11.5 12 5l8 6.5" />
      <path d="M6.5 10.5V20h11v-9.5" />
      <path d="M10 20v-5h4v5" />
    </svg>
  );
}
