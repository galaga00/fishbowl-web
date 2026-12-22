"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { getSessionToken, saveSession, readableGameError, LAST_GAME_KEY } from "@/lib/player-session";
import { CategoryVoteLobby } from "@/app/category-vote-lobby";
import { usesCategoryVote } from "@/lib/category-vote";
import { QuickStart } from "@/app/quick-start";
import { SetupChoice, type SetupPath } from "@/app/setup-choice";
import { VersionSelector } from "@/app/version-selector";
import { GAME_VERSIONS, resolveGameVersion } from "@/lib/game-versions";
import { useQuery } from "convex/react";
import { InvitePlayers } from "@/app/invite-players";
import { RoomDialog } from "@/app/room-dialog";
import { useCreateGame } from "@/app/use-create-game";
import Link from "next/link";
import { useParams } from "next/navigation";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { CONFETTI_PIECES } from "@/lib/confetti";
import {
  startCategoryVoting,
  castCategoryVote,
  closeCategoryVoteRound,
  synchronizeClock,
  setGameVersion,
  adjustTeamScore,
  assignPlayerToTeam,
  endTurn,
  finishGame,
  joinGame,
  loadSnapshot,
  markCorrect,
  pauseGame,
  resetToLobby,
  redoLastFivePrompts,
  resumeGame,
  saveGameSetup,
  setDraftCardSelected,
  skipPrompt,
  startGame,
  startTurn,
  submitPrompts,
  undoLastAction,
  updatePlayerName
} from "@/lib/game-api";
import {
  FAMILY_FRIENDLY_DECK_FILTER,
  filterStarterDeckByCategories,
  setFamilyFriendlyDeckFilter,
  getDefaultPassPlayCardCount,
  hasFamilyFriendlyDeckFilter,
  MIXED_PASS_PLAY_CATEGORY,
  PASS_PLAY_CATEGORY_OPTIONS
} from "@/lib/pass-play-deck";
import type { GameSnapshot, Player, Prompt, Team } from "@/lib/types";
import {
  DEFAULT_PROMPTS_PER_PLAYER,
  DEFAULT_CARDS_DEALT_PER_PLAYER,
  DEFAULT_CARDS_KEPT_PER_PLAYER,
  DEFAULT_PLAY_MODE,
  DEFAULT_TEAM_COUNT,
  DEFAULT_TEAM_ASSIGNMENT_MODE,
  TURN_DURATION_OPTIONS,
  TURN_DURATION_SECONDS,
  getDraftSelectedCountForPlayer,
  getPlayerStorageKey,
  getPromptCountForPlayer,
  getPromptProgress,
  getSuggestedPromptsPerPlayer,
  getRoundSummary,
  getTeamRoster,
  getTeamBalanceWarning,
  getRoundName,
  getWinningTeams,
  hasPlayerDrafted,
  hasPlayerSubmitted,
  isPassAndPlay,
  getTurnSecondsLeft
} from "@/lib/game-utils";
import { getPromptCategoriesForPlayer } from "@/lib/prompt-categories";
import type { PlayMode, PromptMode, TeamAssignmentMode } from "@/lib/types";

type PassAndPlaySetupPlayer = {
  name: string;
  teamIndex: number;
};

type ActionResult = boolean | void | Promise<boolean | void>;

export default function GamePage() {
  const params = useParams<{ gameId: string }>();
  return <Room key={params.gameId} gameId={params.gameId} />;
}

function Room({ gameId }: { gameId: string }) {
  const { create, creating, createError, clearCreateError } = useCreateGame("new_group");
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<GameSnapshot | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  const [startingQuick, setStartingQuick] = useState(false);
  const [editingSetup, setEditingSetup] = useState(false);
  const [setupPath, setSetupPath] = useState<SetupPath | null>(null);
  const [confirmation, setConfirmation] = useState<{ title: string; body: string; label: string; action: () => Promise<void> } | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [acknowledgedLobbyTeamId, setAcknowledgedLobbyTeamId] = useState<string | null>(null);
  const [joinName, setJoinName] = useState("");
  const [promptText, setPromptText] = useState("");
  const [categoryPromptValues, setCategoryPromptValues] = useState<string[]>([]);
  const [promptsPerPlayer, setPromptsPerPlayer] = useState(DEFAULT_PROMPTS_PER_PLAYER);
  const promptCountEditedRef = useRef(false);
  const suggestedPromptCountRef = useRef(DEFAULT_PROMPTS_PER_PLAYER);
  const [turnDurationSeconds, setTurnDurationSeconds] = useState(TURN_DURATION_SECONDS);
  const [cardsDealtPerPlayer, setCardsDealtPerPlayer] = useState(DEFAULT_CARDS_DEALT_PER_PLAYER);
  const [cardsKeptPerPlayer, setCardsKeptPerPlayer] = useState(DEFAULT_CARDS_KEPT_PER_PLAYER);
  const [teamCount, setTeamCount] = useState(DEFAULT_TEAM_COUNT);
  const [teamNames, setTeamNames] = useState(() => Array.from({ length: DEFAULT_TEAM_COUNT }, (_, index) => `Team ${index + 1}`));
  const [expectedPlayers, setExpectedPlayers] = useState("");
  const [teamAssignmentMode, setTeamAssignmentMode] = useState<TeamAssignmentMode>(DEFAULT_TEAM_ASSIGNMENT_MODE);
  const [deckSelection, setDeckSelection] = useState<"draft" | "vote">("draft");
  const [voteCardCount, setVoteCardCount] = useState(40);
  const [voteCategoryCount, setVoteCategoryCount] = useState(3);
  const [promptMode, setPromptMode] = useState<PromptMode>("free");
  const [promptCategories, setPromptCategories] = useState<string[]>([MIXED_PASS_PLAY_CATEGORY]);
  const [playMode, setPlayMode] = useState<PlayMode>(DEFAULT_PLAY_MODE);
  const [passAndPlayCardCount, setPassAndPlayCardCount] = useState(getDefaultPassPlayCardCount(4));
  const [passAndPlayCategories, setPassAndPlayCategories] = useState<string[]>([MIXED_PASS_PLAY_CATEGORY]);
  const [passAndPlayPlayers, setPassAndPlayPlayers] = useState<PassAndPlaySetupPlayer[]>(
    Array.from({ length: 4 }, (_, index) => ({ name: `Player ${index + 1}`, teamIndex: index % DEFAULT_TEAM_COUNT }))
  );
  const [saving, setBusy] = useState(false);
  const busy = saving || creating || startingQuick;
  const [error, setError] = useState("");
  const actionInFlightRef = useRef(false);
  const refreshRequestIdRef = useRef(0);
  const liveSnapshot = useQuery(api.game.loadSnapshot, gameId && sessionToken !== null ? { gameId: gameId as Id<"games">, sessionToken } : "skip") as GameSnapshot | null | undefined;

  const refresh = useCallback(async () => {
    const requestId = refreshRequestIdRef.current + 1;
    refreshRequestIdRef.current = requestId;
    const nextSnapshot = await loadSnapshot(gameId);
    if (requestId === refreshRequestIdRef.current) {
      setSnapshot(nextSnapshot);
    }
    return nextSnapshot;
  }, [gameId]);

  useEffect(() => {
    const savedPlayerId = localStorage.getItem(getPlayerStorageKey(gameId));
    setSessionToken(getSessionToken(gameId));
    if (savedPlayerId) {
      localStorage.setItem(getPlayerStorageKey(gameId), savedPlayerId);
      setPlayerId(savedPlayerId);
    }
    refresh().catch((loadError) => setError(loadError instanceof Error ? loadError.message : "Could not load game."));
  }, [gameId, refresh]);

  useEffect(() => {
    if (liveSnapshot === null) { setSnapshot(null); setError("This room is no longer available. Create a new game from Home."); }
    if (liveSnapshot) setSnapshot((current) => !current || (liveSnapshot.server_now ?? 0) >= (current.server_now ?? 0) ? liveSnapshot : current);
  }, [liveSnapshot]);

  // The same URL hosts every phase. Don't carry a long lobby or setup
  // form's scroll position into the invite, next turn, or results.
  const phase = startingQuick ? "starting" : snapshot?.game.phase;
  const viewerId = snapshot?.viewer_player_id;
  useLayoutEffect(() => {
    if (!phase) return;
    window.scrollTo(0, 0);
  }, [phase, editingSetup, viewerId]);

  useEffect(() => {
    if (viewerId) localStorage.setItem(LAST_GAME_KEY, gameId);
  }, [gameId, viewerId]);

  useEffect(() => {
    if (error && !confirmation) document.getElementById("room-error")?.scrollIntoView({ block: "nearest" });
  }, [error, confirmation]);

  const me = useMemo(() => {
    if (!snapshot?.viewer_player_id) return null;
    return snapshot.players.find((player) => player.id === snapshot.viewer_player_id) ?? null;
  }, [snapshot]);

  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    async function syncClock() {
      if (document.visibilityState === "hidden") return;
      const sent = Date.now();
      try {
        const server = await synchronizeClock(gameId);
        if (!cancelled) setClockOffset(server - (sent + Date.now()) / 2);
      } catch { /* The game subscription and action errors provide connection recovery. */ }
    }
    void syncClock();
    window.addEventListener("online", syncClock);
    document.addEventListener("visibilitychange", syncClock);
    return () => { cancelled = true; window.removeEventListener("online", syncClock); document.removeEventListener("visibilitychange", syncClock); };
  }, [gameId, sessionToken]);

  const activePlayer = useMemo(() => {
    if (!snapshot) return null;
    return snapshot.players.find((player) => player.id === snapshot.game.active_player_id) ?? null;
  }, [snapshot]);

  const currentPrompt = useMemo(() => {
    if (!snapshot) return null;
    return snapshot.prompts.find((prompt) => prompt.id === snapshot.game.current_prompt_id) ?? null;
  }, [snapshot]);

  async function runAction(action: () => Promise<void>) {
    if (actionInFlightRef.current) return false;
    actionInFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
      return true;
    } catch (actionError) {
      setError(readableGameError(actionError));
      return false;
    } finally {
      actionInFlightRef.current = false;
      setBusy(false);
    }
  }

  function trackSnapshotEvent(eventName: string, nextSnapshot = snapshot, metadata: Record<string, unknown> = {}) {
    if (!nextSnapshot) return;
    const includeGameSettings = eventName === "game_started" || (nextSnapshot.game.phase !== "setup" && nextSnapshot.game.phase !== "lobby");
    trackAnalyticsEvent({
      eventName,
      gameId: nextSnapshot.game.id,
      playerId: playerId ?? me?.id ?? null,
      playMode: includeGameSettings ? nextSnapshot.game.play_mode : null,
      promptMode: includeGameSettings ? nextSnapshot.game.prompt_mode : null,
      phase: nextSnapshot.game.phase,
      playerCount: includeGameSettings ? nextSnapshot.players.length : null,
      teamCount: includeGameSettings ? nextSnapshot.teams.length : null,
      promptCount: includeGameSettings ? nextSnapshot.prompts.length : null,
      metadata: {
        roundNumber: nextSnapshot.game.round_number,
        turnNumber: nextSnapshot.game.turn_number,
        ...metadata
      }
    });
  }

  async function handleJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot) return;
    await runAction(async () => {
      const { player } = await joinGame(snapshot.game.code, joinName);
      localStorage.setItem(getPlayerStorageKey(snapshot.game.id), player.id);
      setPlayerId(player.id);
      setSessionToken(getSessionToken(snapshot.game.id));
      setAcknowledgedLobbyTeamId(null);
      trackSnapshotEvent("player_joined", snapshot, {
        joinedPlayerId: player.id,
        source: "game_join"
      });
    });
  }

  async function handleReclaimPlayer(token: string) {
    if (!snapshot) return;
    await runAction(async () => {
      const recovered = await loadSnapshot(snapshot.game.id, token.trim().toLowerCase());
      if (!recovered.viewer_player_id) throw new Error("That recovery code does not match a player in this room.");
      saveSession(snapshot.game.id, snapshot.game.code, recovered.viewer_player_id, token.trim().toLowerCase());
      setSessionToken(token.trim().toLowerCase());
      setPlayerId(recovered.viewer_player_id);
      setAcknowledgedLobbyTeamId(null);
    });
  }

  function handleEditSetup() {
    if (!snapshot) return;
    const game = snapshot.game;
    setPromptsPerPlayer(game.prompts_per_player);
    promptCountEditedRef.current = true;
    setTurnDurationSeconds(game.turn_duration_seconds);
    setCardsDealtPerPlayer(game.cards_dealt_per_player);
    setCardsKeptPerPlayer(game.cards_kept_per_player);
    setTeamCount(snapshot.teams.length);
    setTeamNames(snapshot.teams.map((team) => team.name));
    setExpectedPlayers(game.expected_players?.toString() ?? "");
    setTeamAssignmentMode(game.team_assignment_mode);
    setPromptMode(game.prompt_mode);
    setDeckSelection(game.deck_selection ?? "draft");
    setVoteCardCount(game.vote_card_count ?? 40);
    setVoteCategoryCount(game.vote_category_count ?? 3);
    setPromptCategories(game.prompt_categories ?? [MIXED_PASS_PLAY_CATEGORY]);
    setPassAndPlayCategories(game.prompt_categories ?? [MIXED_PASS_PLAY_CATEGORY]);
    setPlayMode(game.play_mode);
    setPassAndPlayCardCount(game.pass_play_card_count);
    setPassAndPlayPlayers(snapshot.players.map((player) => ({ name: player.name, teamIndex: Math.max(0, snapshot.teams.findIndex((team) => team.id === player.team_id)) })));
    setEditingSetup(true);
  }

  async function handleNameSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me) return;
    await runAction(() => updatePlayerName(gameId, me.id, joinName || me.name));
  }

  async function handleSubmitPrompts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot || !me) return;
    await runAction(async () => {
      const submittedCount =
        snapshot.game.prompt_mode === "category"
          ? categoryPromptValues.filter((value) => value.trim()).length
          : promptText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean).length;
      if (snapshot.game.prompt_mode === "category") {
        const promptTarget =
          snapshot.game.play_mode === "pass_and_play"
            ? snapshot.players.length * snapshot.game.prompts_per_player
            : snapshot.game.prompts_per_player;
        const categories = getPromptCategoriesForPlayer(
          snapshot.game.id,
          me.id,
          promptTarget,
          snapshot.game.prompt_categories ?? [MIXED_PASS_PLAY_CATEGORY]
        );
        const existingPromptCount =
          snapshot.game.play_mode === "pass_and_play" ? snapshot.prompts.length : getPromptCountForPlayer(me.id, snapshot.prompts);
        await submitPrompts(
          snapshot.game.id,
          me.id,
          categoryPromptValues
            .map((text, index) => ({
              text,
              category: categories[existingPromptCount + index]
            }))
            .filter((prompt) => prompt.text.trim())
        );
        setCategoryPromptValues([]);
      } else {
        await submitPrompts(
          snapshot.game.id,
          me.id,
          promptText
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
        );
        setPromptText("");
      }
      trackSnapshotEvent("prompts_submitted", snapshot, {
        submittedCount,
        passAndPlay: snapshot.game.play_mode === "pass_and_play"
      });
    });
  }

  async function handleSetupSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snapshot) return;
    const minimumExpectedPlayers = Math.max(1, snapshot.players.length);
    await runAction(async () => {
      await saveGameSetup(
        snapshot.game.id,
        promptsPerPlayer,
        teamNames.slice(0, teamCount),
        teamAssignmentMode,
        promptMode,
        expectedPlayers ? Math.max(minimumExpectedPlayers, Number(expectedPlayers)) : null,
        cardsDealtPerPlayer,
        cardsKeptPerPlayer,
        turnDurationSeconds,
        playMode,
        passAndPlayPlayers,
        passAndPlayCardCount,
        passAndPlayCategories,
        promptCategories,
        resolveGameVersion(snapshot.game.game_version) === "v2" && playMode === "multi_device" && promptMode === "deck" ? deckSelection : "draft",
        voteCardCount,
        voteCategoryCount
      );
      setEditingSetup(false);
    });
  }

  async function handleDraftCardToggle(draftCardId: string, selected: boolean) {
    if (!snapshot || !me) return;
    await runAction(() => setDraftCardSelected(snapshot, me.id, draftCardId, selected));
  }

  async function handleChooseTeam(teamId: string) {
    if (!me) return;
    await runAction(() => assignPlayerToTeam(gameId, me.id, teamId));
  }

  async function handleAssignPlayerToTeam(playerId: string, teamId: string) {
    await runAction(() => assignPlayerToTeam(gameId, playerId, teamId));
  }

  function suggestPromptCount(playerCount: number | null) {
    suggestedPromptCountRef.current = getSuggestedPromptsPerPlayer(playerCount);
    if (snapshot?.game.phase !== "setup" || resolveGameVersion(snapshot.game.game_version) !== "v2" || promptCountEditedRef.current) return;
    setPromptsPerPlayer(suggestedPromptCountRef.current);
  }

  function handlePromptCountChange(count: number) {
    promptCountEditedRef.current = true;
    setPromptsPerPlayer(count);
  }

  function handleExpectedPlayersChange(value: string) {
    const cleanValue = value ? String(Math.min(200, Math.max(1, Number(value)))) : "";
    setExpectedPlayers(cleanValue);
    suggestPromptCount(Number(cleanValue) || null);
  }

  function handlePlayModeChange(mode: PlayMode) {
    setPlayMode(mode);
    suggestPromptCount(mode === "pass_and_play" ? passAndPlayPlayers.length : Number(expectedPlayers) || null);
  }

  function handlePassAndPlayPlayerCountChange(nextCount: number) {
    const safeCount = Math.min(40, Math.max(2, nextCount));
    setPassAndPlayPlayers((currentPlayers) =>
      Array.from({ length: safeCount }, (_, index) => currentPlayers[index] ?? { name: `Player ${index + 1}`, teamIndex: index % teamCount })
    );
    setPassAndPlayCardCount(getDefaultPassPlayCardCount(safeCount));
    suggestPromptCount(safeCount);
  }

  function handleTeamCountChange(nextCount: number) {
    const safeCount = Math.min(12, Math.max(1, nextCount));
    setTeamCount(safeCount);
    setTeamNames((currentNames) =>
      Array.from({ length: safeCount }, (_, index) => currentNames[index] ?? `Team ${index + 1}`)
    );
    setPassAndPlayPlayers((currentPlayers) =>
      currentPlayers.map((player, index) => ({ ...player, teamIndex: Math.min(player.teamIndex ?? index % safeCount, safeCount - 1) }))
    );
  }

  if (!snapshot) {
    return (
      <main className="shell">
        <p className="muted">{error ? "Could not open this game" : "Loading game…"}</p>
        {error ? <><p className="notice" role="alert">{readableGameError(new Error(error))}</p><Link className="button secondary" href="/">Home</Link></> : null}
      </main>
    );
  }

  const host = snapshot.players.find((player) => player.id === snapshot.game.host_player_id);
  const isHost = Boolean(me?.is_host);
  const gameVersion = resolveGameVersion(snapshot.game.game_version);
  const promptProgress = getPromptProgress(snapshot);
  const joinUrl = typeof window === "undefined" ? "" : `${window.location.origin}/game/${snapshot.game.id}`;
  const inTurn = phase === "ready" || phase === "playing" || phase === "paused";
  const canInvite = isHost && phase === "lobby" && !editingSetup && !isPassAndPlay(snapshot) && snapshot.categoryVote?.status !== "voting";
  const canSwitch = isHost && !editingSetup && (phase === "lobby" || inTurn);
  const code = snapshot.game.code;

  return (
    <main className={`shell room-shell game-${gameVersion}`}>
      <header className="topbar">
        <div className="brand">
          <strong>Fish Bowl</strong>
          {isHost ? (
            <span className="eyebrow">{canInvite ? "You’re hosting" : <>Room <b className="code">{code}</b></>}</span>
          ) : <span className="eyebrow">{host ? `Host · ${host.name}` : `Room ${code}`}</span>}
        </div>
        <nav aria-label="Room">
          {canSwitch && <button className="button secondary" disabled={busy} onClick={() => { setError(""); setNewGroupOpen(true); }}>New group</button>}
          <Link className="button secondary" href="/">Home</Link>
        </nav>
      </header>

      {canInvite && <InvitePlayers code={code} url={joinUrl} count={snapshot.players.length} expected={snapshot.game.expected_players} />}
      {error && !confirmation && <p className="notice" id="room-error" role="alert">{error}</p>}
      {newGroupOpen ? (
        <RoomDialog title="Start with a new group?"
          body={`You’ll be the first player in a new room with a new code. Room ${code} keeps its players, cards and scores.${phase === "playing" ? " The current timer will keep running." : ""} Use Back to return here.`}
          label={creating ? "Creating room…" : "Create new room"} busy={busy} error={createError}
          onCancel={() => { setNewGroupOpen(false); clearCreateError(); }} onConfirm={create} />
      ) : confirmation ? (
        <RoomDialog {...confirmation} busy={busy} error={error}
          onCancel={() => { setConfirmation(null); setError(""); }}
          onConfirm={async () => { if (await runAction(confirmation.action)) setConfirmation(null); }} />
      ) : null}
      <div className="game-content">
        {startingQuick && snapshot.game.phase !== "setup" ? (
          <section className="card" role="status">Preparing your bowl…</section>
        ) : !me ? (
          <JoinThisGame
            snapshot={snapshot}
            onSubmit={handleJoin}
            name={joinName}
            setName={setJoinName}
            busy={busy}
            onReclaimPlayer={handleReclaimPlayer}
          />
        ) : snapshot.game.phase === "setup" || editingSetup ? (
          <div className="stack">
            {editingSetup ? <section className="notice stack"><p>Saving setup clears submitted prompts and drafted cards. Everyone will prepare the bowl again. Changing play mode may require players to rejoin.</p><button className="button secondary" disabled={busy} onClick={() => setEditingSetup(false)}>Cancel editing</button></section> : null}
            {isHost && gameVersion === "v2" && !editingSetup ? <SetupChoice selected={setupPath} busy={busy} onSelect={setSetupPath} /> : null}
            {isHost ? <div id="quick-setup" hidden={editingSetup || gameVersion !== "v2" || setupPath !== "quick"}>
              <QuickStart gameId={gameId} disabled={busy || editingSetup || gameVersion !== "v2" || setupPath !== "quick"} onComplete={refresh} onBusyChange={setStartingQuick} onError={setError} />
            </div> : null}
            <div id="custom-setup" hidden={isHost && !editingSetup && gameVersion === "v2" && setupPath !== "custom"}>
              <Setup
                busy={busy}
                isHost={isHost}
                onBack={editingSetup ? () => setEditingSetup(false) : gameVersion === "v2" ? () => setSetupPath(null) : undefined}
                editing={editingSetup}
                showPromptEstimate={gameVersion === "v2"}
                deckSelection={deckSelection} setDeckSelection={setDeckSelection}
                voteCardCount={voteCardCount} setVoteCardCount={setVoteCardCount}
                voteCategoryCount={voteCategoryCount} setVoteCategoryCount={setVoteCategoryCount}
                promptsPerPlayer={promptsPerPlayer}
                setPromptsPerPlayer={handlePromptCountChange}
                turnDurationSeconds={turnDurationSeconds}
                setTurnDurationSeconds={setTurnDurationSeconds}
                cardsDealtPerPlayer={cardsDealtPerPlayer}
                setCardsDealtPerPlayer={setCardsDealtPerPlayer}
                cardsKeptPerPlayer={cardsKeptPerPlayer}
                setCardsKeptPerPlayer={setCardsKeptPerPlayer}
                teamCount={teamCount}
                setTeamCount={handleTeamCountChange}
                teamNames={teamNames}
                setTeamNames={setTeamNames}
                expectedPlayers={expectedPlayers}
                setExpectedPlayers={handleExpectedPlayersChange}
                teamAssignmentMode={teamAssignmentMode}
                setTeamAssignmentMode={setTeamAssignmentMode}
                promptMode={promptMode}
                setPromptMode={setPromptMode}
                promptCategories={promptCategories}
                setPromptCategories={setPromptCategories}
                playMode={playMode}
                setPlayMode={handlePlayModeChange}
                passAndPlayCardCount={passAndPlayCardCount}
                setPassAndPlayCardCount={setPassAndPlayCardCount}
                passAndPlayCategories={passAndPlayCategories}
                setPassAndPlayCategories={setPassAndPlayCategories}
                passAndPlayPlayers={passAndPlayPlayers}
                setPassAndPlayPlayers={setPassAndPlayPlayers}
                setPassAndPlayPlayerCount={handlePassAndPlayPlayerCountChange}
                onSave={handleSetupSave}
              />
            </div>
            {isHost && snapshot.game.phase === "setup" ? <VersionSelector version={gameVersion} busy={busy} onChange={async (version) => {
              const saved = await runAction(() => setGameVersion(gameId, version));
              if (saved && version === "v2" && !promptCountEditedRef.current) {
                setPromptsPerPlayer(suggestedPromptCountRef.current);
              }
              return saved;
            }} /> : null}
          </div>
        ) : snapshot.game.phase === "lobby" && usesCategoryVote(snapshot.game) ? (
          <CategoryVoteLobby snapshot={snapshot} me={me} busy={busy}
            roster={<TeamRosters snapshot={snapshot} me={me} isHost={isHost} busy={busy} onAssignPlayerToTeam={handleAssignPlayerToTeam} />}
            onStartVoting={() => runAction(() => startCategoryVoting(snapshot))}
            onVote={(category) => runAction(() => castCategoryVote(snapshot, category))}
            onCloseRound={() => runAction(() => closeCategoryVoteRound(snapshot))}
            onStartGame={() => runAction(async () => { await startGame(snapshot); trackSnapshotEvent("game_started"); })}
            onEditSetup={handleEditSetup} onChooseTeam={handleChooseTeam}
            onRename={(name) => runAction(() => updatePlayerName(gameId, me.id, name))}
          />
        ) : snapshot.game.phase === "lobby" ? (
          <Lobby
            snapshot={snapshot}
            me={me}
            onEditSetup={handleEditSetup}
            isHost={isHost}
            busy={busy}
            joinName={joinName}
            setJoinName={setJoinName}
            promptText={promptText}
            setPromptText={setPromptText}
            categoryPromptValues={categoryPromptValues}
            setCategoryPromptValues={setCategoryPromptValues}
            promptProgress={promptProgress}
            onNameSave={handleNameSave}
            onPromptSubmit={handleSubmitPrompts}
            onChooseTeam={handleChooseTeam}
            onAssignPlayerToTeam={handleAssignPlayerToTeam}
            onDraftCardToggle={handleDraftCardToggle}
            teamStepAcknowledged={Boolean(me.team_id && acknowledgedLobbyTeamId === me.team_id)}
            onTeamStepContinue={() => setAcknowledgedLobbyTeamId(me.team_id)}
            onStart={() =>
              runAction(async () => {
                await startGame(snapshot);
                const startedSnapshot = await loadSnapshot(snapshot.game.id);
                trackSnapshotEvent("game_started", startedSnapshot, {
                  cardsDealtPerPlayer: startedSnapshot.game.cards_dealt_per_player,
                  cardsKeptPerPlayer: startedSnapshot.game.cards_kept_per_player,
                  expectedPlayers: startedSnapshot.game.expected_players,
                  passAndPlayCardCount: startedSnapshot.game.pass_play_card_count,
                  promptsPerPlayer: startedSnapshot.game.prompts_per_player,
                  selectedCategories: (startedSnapshot.game.prompt_categories ?? [MIXED_PASS_PLAY_CATEGORY]).join(","),
                  turnDurationSeconds: startedSnapshot.game.turn_duration_seconds
                });
              })
            }
          />
        ) : (
          <Play
            newGroup={isHost ? (
              <div className="new-group-action stack">
                <button className="button accent" disabled={busy} onClick={create} aria-describedby="new-group-hint">
                  {creating ? "Creating room…" : "New group"}
                </button>
                <p className="muted" id="new-group-hint">New room code, new players. These scores stay here.</p>
                {createError ? <p className="notice" role="alert">{createError}</p> : null}
              </div>
            ) : null}
            clockOffset={clockOffset}
            onExpireTurn={async () => {
              try { const ended = await endTurn(snapshot, true); if (ended) await refresh(); return ended; }
              catch (cause) { setError(readableGameError(cause)); return false; }
            }}
            snapshot={snapshot}
            me={me}
            activePlayer={activePlayer}
            currentPrompt={currentPrompt}
            busy={busy}
            isHost={isHost}
            onCorrect={() =>
              runAction(async () => {
                await markCorrect(snapshot);
                trackSnapshotEvent("correct", snapshot, {
                  promptId: snapshot.game.current_prompt_id
                });
              })
            }
            onSkip={() =>
              runAction(async () => {
                await skipPrompt(snapshot);
                trackSnapshotEvent("skip", snapshot, {
                  promptId: snapshot.game.current_prompt_id
                });
              })
            }
            onEndTurn={() =>
              runAction(async () => {
                await endTurn(snapshot);
                trackSnapshotEvent("turn_ended", snapshot);
              })
            }
            onStartTurn={() =>
              runAction(async () => {
                await startTurn(snapshot);
                trackSnapshotEvent("turn_started", snapshot, {
                  activePlayerId: snapshot.game.active_player_id,
                  currentTeamId: snapshot.game.current_team_id
                });
              })
            }
            onPause={() =>
              runAction(async () => {
                await pauseGame(snapshot);
                trackSnapshotEvent("game_paused", snapshot);
              })
            }
            onResume={() =>
              runAction(async () => {
                await resumeGame(snapshot);
                trackSnapshotEvent("game_resumed", snapshot);
              })
            }
            onUndo={() =>
              runAction(async () => {
                await undoLastAction(snapshot);
                trackSnapshotEvent("action_undone", snapshot, {
                  action: snapshot.latestUndoableEvent?.action ?? null
                });
              })
            }
            onScoreChange={(teamId, delta) =>
              runAction(async () => {
                await adjustTeamScore(snapshot, teamId, delta);
                trackSnapshotEvent("score_adjusted", snapshot, {
                  teamId,
                  delta
                });
              })
            }
            onRedoLastFive={() => setConfirmation({ title: "Redo recent prompts?", body: "Restore up to five prompts from this turn, reverse their points, and give the clue giver 15 seconds. The timer will stay paused until you resume.", label: "Redo prompts", action: () => redoLastFivePrompts(snapshot) })}
            onFinishGame={() => setConfirmation({ title: "End this game?", body: "Keep the scores and show the results now.", label: "End game now", action: () => finishGame(snapshot) })}
            onResetToLobby={() => setConfirmation({ title: "Return to the lobby?", body: "Reset scores and keep this bowl, players, and teams.", label: "Reset scores", action: () => resetToLobby(snapshot) })}
            onFreshRematch={() => setConfirmation({ title: "Play again with a fresh bowl?", body: usesCategoryVote(snapshot.game) ? "Keep your players and teams. Vote on new categories and fill a fresh secret bowl." : snapshot.game.prompt_mode === "deck" ? "Keep your players, teams, and settings. Deal fresh cards, using unseen cards first. Small categories may need some repeats." : "Keep your players and teams. Clear scores and collect new prompts.", label: "Start rematch", action: () => resetToLobby(snapshot, true) })}
          />
        )}
      </div>

      {isHost && phase !== "setup" && <span className="muted tiny version-label" aria-label="Selected game version">{GAME_VERSIONS[gameVersion].title}</span>}
      {me && sessionToken ? <details className="card recovery-details"><summary>Your recovery code</summary><p className="muted">Your seat is saved on this browser. Keep this code private; use it to rejoin this room on another device.</p><input className="input recovery-code" aria-label="Your private recovery code" value={sessionToken} readOnly onFocus={(event) => event.target.select()} /></details> : null}
    </main>
  );
}

function Setup({
  onBack,
  editing,
  busy,
  isHost,
  showPromptEstimate,
  deckSelection, setDeckSelection, voteCardCount, setVoteCardCount, voteCategoryCount, setVoteCategoryCount,
  promptsPerPlayer,
  setPromptsPerPlayer,
  turnDurationSeconds,
  setTurnDurationSeconds,
  cardsDealtPerPlayer,
  setCardsDealtPerPlayer,
  cardsKeptPerPlayer,
  setCardsKeptPerPlayer,
  teamCount,
  setTeamCount,
  teamNames,
  setTeamNames,
  expectedPlayers,
  setExpectedPlayers,
  teamAssignmentMode,
  setTeamAssignmentMode,
  promptMode,
  setPromptMode,
  promptCategories,
  setPromptCategories,
  playMode,
  setPlayMode,
  passAndPlayCardCount,
  setPassAndPlayCardCount,
  passAndPlayCategories,
  setPassAndPlayCategories,
  passAndPlayPlayers,
  setPassAndPlayPlayers,
  setPassAndPlayPlayerCount,
  onSave
}: {
  busy: boolean;
  isHost: boolean;
  onBack?: () => void;
  editing: boolean;
  showPromptEstimate: boolean;
  deckSelection: "draft" | "vote"; setDeckSelection: (value: "draft" | "vote") => void;
  voteCardCount: number; setVoteCardCount: (value: number) => void;
  voteCategoryCount: number; setVoteCategoryCount: (value: number) => void;
  promptsPerPlayer: number;
  setPromptsPerPlayer: (count: number) => void;
  turnDurationSeconds: number;
  setTurnDurationSeconds: (seconds: number) => void;
  cardsDealtPerPlayer: number;
  setCardsDealtPerPlayer: (count: number) => void;
  cardsKeptPerPlayer: number;
  setCardsKeptPerPlayer: (count: number) => void;
  teamCount: number;
  setTeamCount: (count: number) => void;
  teamNames: string[];
  setTeamNames: (names: string[]) => void;
  expectedPlayers: string;
  setExpectedPlayers: (count: string) => void;
  teamAssignmentMode: TeamAssignmentMode;
  setTeamAssignmentMode: (mode: TeamAssignmentMode) => void;
  promptMode: PromptMode;
  setPromptMode: (mode: PromptMode) => void;
  promptCategories: string[];
  setPromptCategories: (categories: string[]) => void;
  playMode: PlayMode;
  setPlayMode: (mode: PlayMode) => void;
  passAndPlayCardCount: number;
  setPassAndPlayCardCount: (count: number) => void;
  passAndPlayCategories: string[];
  setPassAndPlayCategories: (categories: string[]) => void;
  passAndPlayPlayers: PassAndPlaySetupPlayer[];
  setPassAndPlayPlayers: (players: PassAndPlaySetupPlayer[]) => void;
  setPassAndPlayPlayerCount: (count: number) => void;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [setupStep, setSetupStep] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(setupStep);
  useLayoutEffect(() => {
    if (previousStep.current === setupStep) return;
    previousStep.current = setupStep;
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [setupStep]);
  const voting = showPromptEstimate && promptMode === "deck" && playMode === "multi_device" && deckSelection === "vote";
  const selectedCategories = playMode === "pass_and_play" ? passAndPlayCategories : promptCategories;
  const capacity = useMemo(() => filterStarterDeckByCategories(selectedCategories).length, [selectedCategories]);
  const requestedCards = playMode === "pass_and_play" ? passAndPlayCardCount : Math.max(1, Number(expectedPlayers) || 1) * cardsDealtPerPlayer;
  const capacityError = !voting && promptMode === "deck" && requestedCards > capacity;
  const stepLabels = ["Mode", "Prompts", "Teams", "Review"];
  const isFirstStep = setupStep === 0;
  const isLastStep = setupStep === stepLabels.length - 1;
  const writtenPlayerCount = playMode === "pass_and_play" ? passAndPlayPlayers.length : Number(expectedPlayers) || null;

  if (!isHost) {
    return (
      <section className="card">
        <h2>Waiting for host</h2>
        <p className="muted">The host is choosing teams and prompt count.</p>
      </section>
    );
  }

  return (
    <form className="card setup-wizard stack" onSubmit={(event) => { if (!isLastStep || capacityError) { event.preventDefault(); return; } onSave(event); }}>
      <div className="setup-wizard-heading">
        <div>
          <span className="muted tiny">Step {setupStep + 1} of {stepLabels.length}</span>
          <h2 ref={heading} tabIndex={-1}>{stepLabels[setupStep]}</h2>
        </div>
        <div className="wizard-progress" aria-label="Setup progress">
          {stepLabels.map((label, index) => (
            <button
              aria-current={index === setupStep ? "step" : undefined}
              aria-label={`Go to ${label}`}
              className={index === setupStep ? "wizard-dot active" : index < setupStep ? "wizard-dot complete" : "wizard-dot"}
              key={label}
              type="button"
              disabled={busy}
              onClick={() => setSetupStep(index)}
            >{index + 1}</button>
          ))}
        </div>
      </div>

      {setupStep === 0 ? (
        <div className="stack">
          <div className="field">
            <label>Play mode</label>
            <div className="segmented">
              <button aria-pressed={playMode === "multi_device"} className={playMode === "multi_device" ? "segment active" : "segment"} type="button" onClick={() => setPlayMode("multi_device")}>
                <strong>Everyone joins</strong>
                <span>Players use their own phones.</span>
              </button>
              <button
                aria-pressed={playMode === "pass_and_play"} className={playMode === "pass_and_play" ? "segment active" : "segment"}
                type="button"
                onClick={() => {
                  setPlayMode("pass_and_play");
                  if (playMode !== "pass_and_play") setPromptMode("deck");
                }}
              >
                <strong>Pass & Play</strong>
                <span>One shared device, passed around.</span>
              </button>
            </div>
          </div>
          <div className="field">
            <label>Turn timer</label>
            <div className="segmented">
              {TURN_DURATION_OPTIONS.map((seconds) => (
                <button aria-pressed={turnDurationSeconds === seconds} className={turnDurationSeconds === seconds ? "segment active" : "segment"} type="button" key={seconds} onClick={() => setTurnDurationSeconds(seconds)}>
                  {seconds}s
                </button>
              ))}
            </div>
          </div>
          {playMode === "multi_device" ? (
            <div className="field">
              <label htmlFor="expectedPlayers">Expected players</label>
              <span className="muted" id="expected-hint">Include yourself. You’ll share the code in the lobby.</span>
              <input className="input" id="expectedPlayers" aria-describedby="expected-hint" inputMode="numeric" min={1} max={200} pattern="[0-9]*" type="text" value={expectedPlayers} onChange={(event) => setExpectedPlayers(event.target.value.replace(/\D/g, ""))} placeholder="Optional" />
            </div>
          ) : null}
        </div>
      ) : null}

      {setupStep === 1 ? (
        playMode === "pass_and_play" ? (
          <PassAndPlaySetup
            cardCount={passAndPlayCardCount}
            categories={passAndPlayCategories}
            playerCount={passAndPlayPlayers.length}
            players={passAndPlayPlayers}
            promptMode={promptMode}
            promptsPerPlayer={promptsPerPlayer}
            showPromptEstimate={showPromptEstimate}
            setCardCount={setPassAndPlayCardCount}
            setCategories={setPassAndPlayCategories}
            setPlayerCount={setPassAndPlayPlayerCount}
            setPlayers={setPassAndPlayPlayers}
            setPromptMode={setPromptMode}
            setPromptsPerPlayer={setPromptsPerPlayer}
            teamCount={teamCount}
            teamNames={teamNames}
            showPlayers={false}
          />
        ) : (
          <div className="stack">
            <div className="field">
              <label>Prompt mode</label>
              <div className="segmented">
                <button aria-pressed={promptMode === "free"} className={promptMode === "free" ? "segment active" : "segment"} type="button" onClick={() => setPromptMode("free")}>
                  <strong>Anything goes</strong>
                  <span>Players write their own prompts.</span>
                </button>
                <button aria-pressed={promptMode === "category"} className={promptMode === "category" ? "segment active" : "segment"} type="button" onClick={() => setPromptMode("category")}>
                  <strong>Category prompts</strong>
                  <span>Players write from assigned categories.</span>
                </button>
                <button aria-pressed={promptMode === "deck" && !voting} className={promptMode === "deck" && !voting ? "segment active" : "segment"} type="button" onClick={() => { setPromptMode("deck"); setDeckSelection("draft"); }}>
                  <strong>Deck draft</strong>
                  <span>Players choose cards from a shared deck.</span>
                </button>
                {showPromptEstimate ? <button aria-pressed={voting} className={voting ? "segment active" : "segment"} type="button" onClick={() => { setPromptMode("deck"); setDeckSelection("vote"); }}>
                  <strong>Category vote</strong>
                  <span>Vote together. Built-in cards fill a secret bowl.</span>
                </button> : null}
              </div>
            </div>
            {voting ? <div className="stack">
              <p>Everyone votes on the same three random categories each round. Winners stay secret, and cards are drawn evenly from the winning categories. No drafting or writing needed.</p>
              <p className="muted tiny">Uses the full built-in library. For an all-ages bowl, use the Family Quick game or the Family Friendly filter in Deck draft.</p>
              <div className="split">
                <div className="field"><label htmlFor="vote-card-count">Cards in the bowl</label><MobileNumberInput id="vote-card-count" min={10} max={80} value={voteCardCount} onValueChange={setVoteCardCount} /></div>
                <div className="field"><label htmlFor="vote-category-count">Categories in the bowl</label><MobileNumberInput id="vote-category-count" min={1} max={3} value={voteCategoryCount} onValueChange={setVoteCategoryCount} /></div>
              </div>
              <p className="muted">{voteCategoryCount} voting {voteCategoryCount === 1 ? "round" : "rounds"} · {voteCardCount} cards reused across all three game rounds.</p>
            </div> : <div className="field">
              <label htmlFor="promptCount">Prompts per player</label>
              <MobileNumberInput disabled={promptMode === "deck"} id="promptCount" describedBy={showPromptEstimate && promptMode !== "deck" ? "prompt-count-estimate" : undefined} min={1} max={20} value={promptsPerPlayer} onValueChange={setPromptsPerPlayer} />
              {showPromptEstimate && promptMode !== "deck" ? <PromptBowlEstimate id="prompt-count-estimate" playerCount={writtenPlayerCount} promptsPerPlayer={promptsPerPlayer} /> : null}
            </div>}
            {promptMode !== "free" && !voting ? (
              <CategorySelector
                categories={promptCategories}
                helpText={promptMode === "deck" ? "Cards will be dealt from these categories. Mixed pulls from the full deck." : "Players will be asked for prompt ideas from these categories. Mixed spreads the prompts across the full set."}
                familyFriendlyText={promptMode === "deck" ? "Uses simple, all-ages cards." : "Uses simple, all-ages prompts."}
                showFamilyFriendly
                setCategories={setPromptCategories}
              />
            ) : null}
            {promptMode === "deck" && !voting ? (
              <div className="split">
                <div className="field">
                  <label htmlFor="cardsDealt">Cards dealt</label>
                  <MobileNumberInput id="cardsDealt" min={1} max={20} value={cardsDealtPerPlayer} onCommit={(nextCount) => setCardsKeptPerPlayer(Math.min(cardsKeptPerPlayer, nextCount))} onValueChange={setCardsDealtPerPlayer} />
                </div>
                <div className="field">
                  <label htmlFor="cardsKept">Cards kept</label>
                  <MobileNumberInput id="cardsKept" min={1} max={cardsDealtPerPlayer} value={cardsKeptPerPlayer} onValueChange={setCardsKeptPerPlayer} />
                </div>
              </div>
            ) : null}
          </div>
        )
      ) : null}

      {showPromptEstimate && setupStep === 1 && playMode === "pass_and_play" && promptMode === "deck" ? <div className="notice stack">
        <p>Want everyone to vote on categories? Each player will need to join on their own phone.</p>
        <button className="button secondary" type="button" disabled={busy} onClick={() => { setPlayMode("multi_device"); setDeckSelection("vote"); }}>Use category voting</button>
      </div> : null}

      {setupStep === 2 ? (
        <div className="stack">
          <div className="split">
            <div className="field">
              <label htmlFor="teamCount">Teams</label>
              <MobileNumberInput id="teamCount" min={1} max={12} value={teamCount} onValueChange={setTeamCount} />
            </div>
            {playMode === "multi_device" ? (
              <div className="field">
                <label>Team assignment</label>
                <div className="segmented">
                  <button aria-pressed={teamAssignmentMode === "auto"} className={teamAssignmentMode === "auto" ? "segment active" : "segment"} type="button" onClick={() => setTeamAssignmentMode("auto")}>
                    Auto
                  </button>
                  <button aria-pressed={teamAssignmentMode === "choose"} className={teamAssignmentMode === "choose" ? "segment active" : "segment"} type="button" onClick={() => setTeamAssignmentMode("choose")}>
                    Players choose
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="stack">
            {teamNames.map((name, index) => (
              <div className="field" key={index}>
                <label htmlFor={`team-${index}`}>Team {index + 1}</label>
                <input className="input" id={`team-${index}`} value={name} onChange={(event) => {
                  const nextNames = [...teamNames];
                  nextNames[index] = event.target.value;
                  setTeamNames(nextNames);
                }} />
              </div>
            ))}
          </div>
          {playMode === "pass_and_play" ? (
            <PassAndPlaySetup
              cardCount={passAndPlayCardCount}
              categories={passAndPlayCategories}
              playerCount={passAndPlayPlayers.length}
              players={passAndPlayPlayers}
              promptMode={promptMode}
              promptsPerPlayer={promptsPerPlayer}
              setCardCount={setPassAndPlayCardCount}
              setCategories={setPassAndPlayCategories}
              setPlayerCount={setPassAndPlayPlayerCount}
              setPlayers={setPassAndPlayPlayers}
              setPromptMode={setPromptMode}
              setPromptsPerPlayer={setPromptsPerPlayer}
              teamCount={teamCount}
              teamNames={teamNames}
              showPrompts={false}
            />
          ) : null}
        </div>
      ) : null}

      {setupStep === 3 ? (
        <div className="setup-review-grid">
          <div><span>Mode</span><strong>{playMode === "pass_and_play" ? "Pass & Play" : "Everyone joins"}</strong></div>
          <div><span>Prompts</span><strong>{voting ? `Category vote · ${voteCategoryCount} categories` : promptMode === "deck" ? "Built-in deck" : promptMode === "category" ? "Categories" : "Anything goes"}</strong></div>
          <div><span>Teams</span><strong>{teamCount}</strong></div>
          <div><span>Timer</span><strong>{turnDurationSeconds}s</strong></div>
          <div><span>Players</span><strong>{playMode === "pass_and_play" ? passAndPlayPlayers.length : expectedPlayers || "Open"}</strong></div>
          <div><span>Cards</span><strong>{voting ? voteCardCount : playMode === "pass_and_play" && promptMode === "deck" ? passAndPlayCardCount : promptMode === "deck" ? `${cardsKeptPerPlayer} kept` : showPromptEstimate && writtenPlayerCount ? `${writtenPlayerCount * promptsPerPlayer} total · ${promptsPerPlayer} each` : `${promptsPerPlayer} each`}</strong></div>
        </div>
      ) : null}

      {promptMode === "deck" && !voting && setupStep > 0 ? <div className={capacityError ? "notice stack" : "muted tiny"} role={capacityError ? "alert" : "status"}>
        <p>{capacity} unique cards in these categories. {playMode === "pass_and_play" ? `${passAndPlayCardCount} requested.` : `Enough for ${Math.floor(capacity / cardsDealtPerPlayer)} hands of ${cardsDealtPerPlayer}.`}</p>
        {capacityError ? <><p>Choose fewer cards or add categories to make this game playable.</p><div className="button-row">
          {playMode === "pass_and_play" && capacity >= 10 ? <button className="button secondary" type="button" onClick={() => setPassAndPlayCardCount(Math.min(80, capacity))}>Use {Math.min(80, capacity)} cards</button> : null}
          <button className="button secondary" type="button" onClick={() => { if (playMode === "pass_and_play") setPassAndPlayCategories([MIXED_PASS_PLAY_CATEGORY]); else setPromptCategories([MIXED_PASS_PLAY_CATEGORY]); }}>Use Mixed categories</button>
        </div></> : null}
      </div> : null}
      {isLastStep && <p className="muted">{editing ? "Saving clears the bowl for everyone." : playMode === "multi_device"
        ? "Next, invite everyone by QR code or link. You’ll start the first turn when everyone is ready."
        : "Next, check the teams on this phone. Nobody needs to join."}</p>}
      <div className="wizard-actions">
        <button className="button secondary" disabled={(isFirstStep && !onBack) || busy} type="button" onClick={() => isFirstStep ? onBack?.() : setSetupStep(setupStep - 1)}>
          Back
        </button>
        {isLastStep ? (
          <button key="create-lobby" type="submit" className="button accent" disabled={busy || capacityError}>
            {busy ? "Saving…" : editing ? "Save setup" : "Create lobby"}
          </button>
        ) : (
          <button key="next-step" className="button accent" disabled={busy || (setupStep === 1 && capacityError)} type="button" onClick={() => setSetupStep((step) => Math.min(stepLabels.length - 1, step + 1))}>
            Next
          </button>
        )}
      </div>
    </form>
  );
}

function PromptBowlEstimate({ id, playerCount, promptsPerPlayer }: { id: string; playerCount: number | null; promptsPerPlayer: number }) {
  return (
    <div className="muted tiny" id={id} role="status" aria-live="polite">
      {playerCount ? <p>{playerCount} {playerCount === 1 ? "player" : "players"} × {promptsPerPlayer} {promptsPerPlayer === 1 ? "prompt" : "prompts"} = {playerCount * promptsPerPlayer} cards.</p> : <p>Enter Expected players in Mode to estimate the bowl size.</p>}
      <p>You can change this count. The same cards are used in all three rounds.</p>
    </div>
  );
}

function PassAndPlaySetup({
  cardCount,
  categories,
  playerCount,
  players,
  promptMode,
  promptsPerPlayer,
  setCardCount,
  setCategories,
  setPlayerCount,
  setPlayers,
  setPromptMode,
  setPromptsPerPlayer,
  showPlayers = true,
  showPrompts = true,
  showPromptEstimate = false,
  teamCount,
  teamNames
}: {
  cardCount: number;
  categories: string[];
  playerCount: number;
  players: PassAndPlaySetupPlayer[];
  promptMode: PromptMode;
  promptsPerPlayer: number;
  setCardCount: (count: number) => void;
  setCategories: (categories: string[]) => void;
  setPlayerCount: (count: number) => void;
  setPlayers: (players: PassAndPlaySetupPlayer[]) => void;
  setPromptMode: (mode: PromptMode) => void;
  setPromptsPerPlayer: (count: number) => void;
  showPlayers?: boolean;
  showPrompts?: boolean;
  showPromptEstimate?: boolean;
  teamCount: number;
  teamNames: string[];
}) {
  const groupedPlayers = teamNames.slice(0, teamCount).map((teamName, teamIndex) => ({
    teamName,
    players: players.filter((player) => player.teamIndex === teamIndex)
  }));

  return (
    <section className="setup-panel stack">
      {showPrompts ? (
        <>
          <div className="field">
            <label>Pass & Play prompts</label>
            <div className="segmented">
              <button aria-pressed={promptMode === "deck"} className={promptMode === "deck" ? "segment active" : "segment"} type="button" onClick={() => setPromptMode("deck")}>
                <strong>Built-in deck</strong>
                <span>Load cards automatically.</span>
              </button>
              <button aria-pressed={promptMode === "free"} className={promptMode === "free" ? "segment active" : "segment"} type="button" onClick={() => setPromptMode("free")}>
                <strong>Write prompts</strong>
                <span>Players make the deck together.</span>
              </button>
              <button aria-pressed={promptMode === "category"} className={promptMode === "category" ? "segment active" : "segment"} type="button" onClick={() => setPromptMode("category")}>
                <strong>Category prompts</strong>
                <span>Players write from assigned categories.</span>
              </button>
            </div>
          </div>

          <div className="split">
            <div className="field">
              <label htmlFor="passPlayerCount">Players</label>
              <MobileNumberInput id="passPlayerCount" min={2} max={40} value={playerCount} onValueChange={setPlayerCount} />
            </div>
            {promptMode === "deck" ? (
              <div className="field">
                <label htmlFor="passCardCount">Cards in game</label>
                <MobileNumberInput id="passCardCount" min={10} max={80} value={cardCount} onValueChange={setCardCount} />
                <p className="muted tiny">Default adjusts by player count to stay near a 40-50 card game.</p>
              </div>
            ) : (
              <div className="field">
                <label htmlFor="passPromptCount">Prompts per player</label>
                <MobileNumberInput id="passPromptCount" describedBy={showPromptEstimate ? "pass-prompt-count-estimate" : undefined} min={1} max={20} value={promptsPerPlayer} onValueChange={setPromptsPerPlayer} />
                {showPromptEstimate ? <PromptBowlEstimate id="pass-prompt-count-estimate" playerCount={playerCount} promptsPerPlayer={promptsPerPlayer} /> : null}
                <p className="muted tiny">Pass the phone around during the lobby and collect this many prompts per player.</p>
              </div>
            )}
          </div>

          {promptMode !== "free" ? (
            <CategorySelector
              categories={categories}
              helpText={promptMode === "deck" ? "Cards will be loaded from these categories. Mixed pulls from the full deck." : "The shared prompt form will ask for ideas from these categories."}
              familyFriendlyText={promptMode === "deck" ? "Uses simple, all-ages cards." : "Uses simple, all-ages prompts."}
              showFamilyFriendly
              setCategories={setCategories}
            />
          ) : null}
        </>
      ) : null}

      {showPlayers ? <div className="stack">
        <h3>Players</h3>
        {players.map((player, index) => (
          <div className="player-setup-row" key={index}>
            <div className="field">
              <label htmlFor={`pass-player-${index}`}>Player {index + 1}</label>
              <input
                className={isDefaultPassAndPlayPlayerName(player.name, index) ? "input placeholder-value" : "input"}
                id={`pass-player-${index}`}
                value={player.name}
                onFocus={() => {
                  if (!isDefaultPassAndPlayPlayerName(player.name, index)) return;
                  const nextPlayers = [...players];
                  nextPlayers[index] = { ...player, name: "" };
                  setPlayers(nextPlayers);
                }}
                placeholder={`Player ${index + 1}`}
                onChange={(event) => {
                  const nextPlayers = [...players];
                  nextPlayers[index] = { ...player, name: event.target.value };
                  setPlayers(nextPlayers);
                }}
              />
            </div>
            <div className="field">
              <label htmlFor={`pass-team-${index}`}>Team</label>
              <select
                className="team-select wide"
                id={`pass-team-${index}`}
                value={player.teamIndex}
                onChange={(event) => {
                  const nextPlayers = [...players];
                  nextPlayers[index] = { ...player, teamIndex: Number(event.target.value) };
                  setPlayers(nextPlayers);
                }}
              >
                {teamNames.slice(0, teamCount).map((teamName, teamIndex) => (
                  <option key={teamIndex} value={teamIndex}>
                    {teamName || `Team ${teamIndex + 1}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))}
      </div> : null}

      {showPlayers ? <div className="team-rosters">
        {groupedPlayers.map((team, teamIndex) => (
          <section className="team-roster" key={teamIndex}>
            <div className="team-roster-heading">
              <strong>{team.teamName}</strong>
              <span>{team.players.length}</span>
            </div>
            <ul className="list">
              {team.players.map((player, index) => (
                <li className="list-item compact" key={`${team.teamName}-${index}`}>
                  {player.name || "Unnamed player"}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div> : null}
    </section>
  );
}

function CategorySelector({
  categories,
  familyFriendlyText = "Uses simple, all-ages cards.",
  helpText,
  showFamilyFriendly = false,
  setCategories
}: {
  categories: string[];
  familyFriendlyText?: string;
  helpText?: string;
  showFamilyFriendly?: boolean;
  setCategories: (categories: string[]) => void;
}) {
  const familyFriendlyEnabled = hasFamilyFriendlyDeckFilter(categories);

  function toggleCategory(categoryId: string) {
    if (categoryId === MIXED_PASS_PLAY_CATEGORY) {
      setCategories(setFamilyFriendlyDeckFilter([MIXED_PASS_PLAY_CATEGORY], familyFriendlyEnabled));
      return;
    }

    const withoutMixed = categories.filter((category) => category !== MIXED_PASS_PLAY_CATEGORY && category !== FAMILY_FRIENDLY_DECK_FILTER);
    const nextCategories = withoutMixed.includes(categoryId)
      ? withoutMixed.filter((category) => category !== categoryId)
      : [...withoutMixed, categoryId];
    setCategories(setFamilyFriendlyDeckFilter(nextCategories.length > 0 ? nextCategories : [MIXED_PASS_PLAY_CATEGORY], familyFriendlyEnabled));
  }

  function toggleFamilyFriendly() {
    setCategories(setFamilyFriendlyDeckFilter(categories, !familyFriendlyEnabled));
  }

  return (
    <div className="field">
      <label>Categories</label>
      {helpText ? <p className="muted tiny">{helpText}</p> : null}
      <div className="category-toggle-grid">
        {showFamilyFriendly ? (
          <button
            aria-pressed={familyFriendlyEnabled}
            className={familyFriendlyEnabled ? "team-choice selected" : "team-choice"}
            type="button"
            onClick={toggleFamilyFriendly}
          >
            <strong>Family Friendly</strong>
            <span>{familyFriendlyEnabled ? "Included" : familyFriendlyText}</span>
          </button>
        ) : null}
        <button
          aria-pressed={categories.includes(MIXED_PASS_PLAY_CATEGORY)}
          className={categories.includes(MIXED_PASS_PLAY_CATEGORY) ? "team-choice selected" : "team-choice"}
          type="button"
          onClick={() => toggleCategory(MIXED_PASS_PLAY_CATEGORY)}
        >
          <strong>Mixed</strong>
          <span>Balanced pull</span>
        </button>
        {PASS_PLAY_CATEGORY_OPTIONS.map((category) => (
          <button
            aria-pressed={categories.includes(category.id)}
            className={categories.includes(category.id) ? "team-choice selected" : "team-choice"}
            key={category.id}
            type="button"
            onClick={() => toggleCategory(category.id)}
          >
            <strong>{category.label}</strong>
            <span>{categories.includes(category.id) ? "Included" : "Tap to include"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function isDefaultPassAndPlayPlayerName(name: string, index: number) {
  return name === `Player ${index + 1}`;
}

function MobileNumberInput({
  disabled = false,
  describedBy,
  id,
  max,
  min,
  onCommit,
  onValueChange,
  value
}: {
  disabled?: boolean;
  describedBy?: string;
  id: string;
  max: number;
  min: number;
  onCommit?: (value: number) => void;
  onValueChange: (value: number) => void;
  value: number;
}) {
  const [draftValue, setDraftValue] = useState(String(value));

  useEffect(() => {
    setDraftValue(String(value));
  }, [value]);

  function clamp(nextValue: number) {
    return Math.min(max, Math.max(min, nextValue));
  }

  function commit(nextDraftValue: string) {
    if (!nextDraftValue) {
      setDraftValue(String(value));
      onCommit?.(value);
      return;
    }

    const nextValue = clamp(Number(nextDraftValue));
    setDraftValue(String(nextValue));
    if (nextValue !== value) onValueChange(nextValue);
    onCommit?.(nextValue);
  }

  return (
    <input
      className="input"
      aria-describedby={describedBy}
      disabled={disabled}
      id={id}
      inputMode="numeric"
      max={max}
      min={min}
      pattern="[0-9]*"
      type="text"
      value={draftValue}
      onBlur={() => commit(draftValue)}
      onChange={(event) => {
        const nextDraftValue = event.target.value.replace(/\D/g, "");
        setDraftValue(nextDraftValue);
        if (!nextDraftValue) return;
        onValueChange(clamp(Number(nextDraftValue)));
      }}
    />
  );
}

function JoinThisGame({ snapshot, onSubmit, name, setName, busy, onReclaimPlayer }: {
  snapshot: GameSnapshot;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  name: string;
  setName: (name: string) => void;
  busy: boolean;
  onReclaimPlayer: (token: string) => void;
}) {
  const [recoveryCode, setRecoveryCode] = useState("");
  if (snapshot.game.access_version !== 2) return <section className="card stack"><h2>This room has retired</h2><p>This older room predates secure player sessions. Start a new game to play.</p><Link className="button accent" href="/">Create a new game</Link></section>;
  const canJoin = snapshot.game.phase === "lobby" && snapshot.game.play_mode === "multi_device";
  return <div className="stack">
    {canJoin ? <form className="card stack" onSubmit={onSubmit}>
      <h2>Join this game</h2><p className="muted">Enter your name. This browser will remember your seat.</p>
      <div className="field"><label htmlFor="name">Your name</label><input className="input" id="name" maxLength={60} required value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" /></div>
      <button className="button accent" disabled={busy}>Join</button>
    </form> : <section className="card stack"><h2>{snapshot.game.phase === "setup" ? "Waiting for the host" : snapshot.game.play_mode === "pass_and_play" ? "Use the shared phone" : snapshot.game.phase === "finished" ? "This game has finished" : "This game has started"}</h2><p className="muted">{snapshot.game.phase === "setup"
      ? "When the lobby opens, you can join here. Keep this page open."
      : "Already playing? Recover your seat below, or return to the browser where you joined."}</p></section>}
    <details className="card"><summary>Rejoin with a recovery code</summary><form className="stack" onSubmit={(event) => { event.preventDefault(); onReclaimPlayer(recoveryCode); }}><p className="muted">Use the private code saved from your original browser.</p><label htmlFor="recoveryCode">Recovery code</label><input className="input" id="recoveryCode" autoComplete="off" autoCapitalize="off" spellCheck={false} value={recoveryCode} onChange={(event) => setRecoveryCode(event.target.value)} /><button className="button secondary" disabled={busy || !recoveryCode.trim()}>Recover my seat</button></form></details>
  </div>;
}

function Lobby({
  snapshot,
  onEditSetup,
  me,
  isHost,
  busy,
  joinName,
  setJoinName,
  promptText,
  setPromptText,
  categoryPromptValues,
  setCategoryPromptValues,
  promptProgress,
  onNameSave,
  onPromptSubmit,
  onChooseTeam,
  onAssignPlayerToTeam,
  onDraftCardToggle,
  teamStepAcknowledged,
  onTeamStepContinue,
  onStart
}: {
  snapshot: GameSnapshot;
  onEditSetup: () => void;
  me: Player;
  isHost: boolean;
  busy: boolean;
  joinName: string;
  setJoinName: (name: string) => void;
  promptText: string;
  setPromptText: (text: string) => void;
  categoryPromptValues: string[];
  setCategoryPromptValues: (values: string[]) => void;
  promptProgress: { submittedTotal: number; requiredTotal: number; expectedTotal: number | null; isComplete: boolean };
  onNameSave: (event: FormEvent<HTMLFormElement>) => void;
  onPromptSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onChooseTeam: (teamId: string) => void;
  onAssignPlayerToTeam: (playerId: string, teamId: string) => void;
  onDraftCardToggle: (draftCardId: string, selected: boolean) => void;
  teamStepAcknowledged: boolean;
  onTeamStepContinue: () => void;
  onStart: () => void;
}) {
  const [confirmingStart, setConfirmingStart] = useState(false);
  useEffect(() => { setConfirmingStart(false); }, [snapshot.players.length]);
  const [selectedDraftOrder, setSelectedDraftOrder] = useState<string[]>([]);
  const myPromptCount = getPromptCountForPlayer(me.id, snapshot.prompts);
  const myDraftCards = useMemo(() => snapshot.draftCards.filter((card) => card.player_id === me.id), [me.id, snapshot.draftCards]);
  const selectedDraftIds = useMemo(() => myDraftCards.filter((card) => card.selected).map((card) => card.id), [myDraftCards]);
  const selectedDraftSignature = selectedDraftIds.join("|");
  const myDraftSelectedCount = getDraftSelectedCountForPlayer(me.id, snapshot);
  const passAndPlay = isPassAndPlay(snapshot);
  const isDeckDraft = snapshot.game.prompt_mode === "deck";
  const passAndPlayDeck = passAndPlay && isDeckDraft;
  const sharedPromptTarget = snapshot.players.length * snapshot.game.prompts_per_player;
  const submittedPromptCount = passAndPlay ? snapshot.prompts.length : myPromptCount;
  const requiredPromptCount = passAndPlayDeck ? snapshot.game.pass_play_card_count : passAndPlay ? sharedPromptTarget : snapshot.game.prompts_per_player;
  const myPromptsLeft = Math.max(0, requiredPromptCount - submittedPromptCount);
  const pendingPromptLines = promptText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean).length;
  const categoryPrompts = getPromptCategoriesForPlayer(
    snapshot.game.id,
    me.id,
    requiredPromptCount,
    snapshot.game.prompt_categories ?? [MIXED_PASS_PLAY_CATEGORY]
  );
  const remainingCategories = categoryPrompts.slice(submittedPromptCount, submittedPromptCount + myPromptsLeft);
  const pendingCategoryPromptCount = categoryPromptValues.filter((value) => value.trim()).length;
  const pendingPromptCount = snapshot.game.prompt_mode === "category" ? pendingCategoryPromptCount : pendingPromptLines;
  const canSubmitPrompts = !isDeckDraft && myPromptsLeft > 0 && pendingPromptCount > 0;
  const canSelfSwitchTeams = snapshot.game.team_assignment_mode === "choose" && !passAndPlay;
  const needsTeam = canSelfSwitchTeams && !me.team_id;
  const assignedTeam = snapshot.teams.find((team) => team.id === me.team_id) ?? null;
  const showTeamStep = !isHost && !passAndPlay && (needsTeam || !teamStepAcknowledged);
  const requiredDraftCount = snapshot.game.cards_kept_per_player;
  const draftIsReady = isDeckDraft && myDraftSelectedCount >= requiredDraftCount;
  const promptIsReady = !isDeckDraft && !passAndPlay && submittedPromptCount >= requiredPromptCount;
  const allPlayersHaveTeams = snapshot.players.every((player) => Boolean(player.team_id));
  const canStart = promptProgress.isComplete && allPlayersHaveTeams;
  const progressLabel = passAndPlayDeck ? "Card deck" : isDeckDraft ? "Draft progress" : "Prompt progress";
  const teamBalanceWarning = getTeamBalanceWarning(snapshot);
  const startBlockMessage = getLobbyStartBlockMessage(snapshot, promptProgress);
  const soloHost = !passAndPlay && snapshot.players.length === 1;
  const expectedPlayerWarning = snapshot.game.expected_players && snapshot.players.length < snapshot.game.expected_players
    ? `${snapshot.players.length} of ${snapshot.game.expected_players} expected players have joined. Joining closes when you start.`
    : soloHost ? "Only you have joined. Starting now will close this game to other players." : "";

  function startStatus() {
    if (needsTeam) return "Choose your team below to get started.";
    if (myPromptsLeft > 0 && !passAndPlayDeck) {
      if (isDeckDraft) return `Pick ${myPromptsLeft} more ${myPromptsLeft === 1 ? "card" : "cards"} below.`;
      return passAndPlay ? "Fill the shared bowl below." : "Everyone needs to submit prompts, including you.";
    }
    return startBlockMessage || expectedPlayerWarning || "Ready to play. Start when everyone is here.";
  }

  useEffect(() => {
    setSelectedDraftOrder((currentOrder) => {
      const nextOrder = currentOrder.filter((cardId) => selectedDraftIds.includes(cardId));
      for (const cardId of selectedDraftIds) {
        if (!nextOrder.includes(cardId)) nextOrder.push(cardId);
      }
      return nextOrder;
    });
  }, [selectedDraftIds, selectedDraftSignature]);

  function handleStartClick() {
    if (startBlockMessage) return;
    if (expectedPlayerWarning) { setConfirmingStart(true); return; }
    onStart();
  }

  const ownTaskDone = passAndPlay ? myPromptsLeft === 0 : draftIsReady || promptIsReady;
  const startControls = useRef<HTMLElement>(null);
  const wasDone = useRef(ownTaskDone);
  useLayoutEffect(() => {
    if (isHost && ownTaskDone && !wasDone.current) {
      startControls.current?.scrollIntoView({ block: "nearest" });
    }
    wasDone.current = ownTaskDone;
  }, [ownTaskDone, isHost]);

  const readyNote = !needsTeam && (promptIsReady || draftIsReady) ? (
    <div className={isHost ? "ready-toast" : "ready-toast player-ready"} role="status">
      {isHost ? canStart ? "Your part is done. Start when everyone is here." : "You’re ready. Check the lobby for who’s left."
        : "You're ready. Waiting for the host to start."}
    </div>
  ) : null;

  const playerTask = passAndPlayDeck ? (
    <section className="card stack">
      <h2>{canStart ? "Card deck ready" : "Card deck needs attention"}</h2>
      <p className="muted">
        {snapshot.prompts.length} cards are loaded for this one-phone game. Start when teams look right.
      </p>
    </section>
  ) : isDeckDraft ? (
    <section className="card stack draft-pick-card">
      <h2>Pick your cards</h2>
      <p className={draftIsReady ? "task-callout success" : "task-callout"}>
        {needsTeam
          ? "Choose a team first."
          : draftIsReady
            ? "Tap a picked card to swap it."
            : `Pick ${requiredDraftCount} cards for the shared deck. You have picked ${myDraftSelectedCount} of ${requiredDraftCount}.`}
      </p>
      <div className="draft-grid">
        {myDraftCards.map((card) => {
          const pickIndex = selectedDraftOrder.indexOf(card.id);
          return (
            <button
              className={card.selected ? (draftIsReady ? "draft-card selected ready" : "draft-card selected picking") : "draft-card"}
              disabled={busy || needsTeam || (!card.selected && myDraftSelectedCount >= requiredDraftCount)}
              aria-pressed={card.selected}
              key={card.id}
              onClick={() => onDraftCardToggle(card.id, !card.selected)}
              type="button"
            >
              {pickIndex >= 0 ? <span className="pick-order">{pickIndex + 1} / {requiredDraftCount}</span> : null}
              <span className={card.selected ? "pill" : "pill pending"}>{card.selected ? "Picked" : "Available"}</span>
              <strong>{card.title}</strong>
              <span>{card.description}</span>
            </button>
          );
        })}
      </div>
      {readyNote}
    </section>
  ) : (
    <form className="card stack" onSubmit={onPromptSubmit}>
      <h2>Submit prompts</h2>
      {readyNote}
      {myPromptsLeft > 0 ? <>
        <p className="task-callout">
          {needsTeam
            ? "Choose a team first."
            : passAndPlay
              ? `Add prompts for the group. Shared prompts: ${snapshot.prompts.length} / ${sharedPromptTarget}.`
              : `Add your prompts. You have ${myPromptsLeft} left.`}
        </p>
        {snapshot.game.prompt_mode === "category" ? (
          <div className="stack">
            {remainingCategories.map((category, index) => (
              <div className="field category-field" key={`${category}-${index}`}>
                <label htmlFor={`category-prompt-${index}`}>Write a prompt for</label>
                <strong>{category}</strong>
                <input
                  className="input"
                  id={`category-prompt-${index}`}
                  value={categoryPromptValues[index] ?? ""}
                  onChange={(event) => {
                    const nextValues = [...categoryPromptValues];
                    nextValues[index] = event.target.value;
                    setCategoryPromptValues(nextValues);
                  }}
                  placeholder={category.includes(" ") ? "Your funny answer" : category}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="field">
            <label htmlFor="prompts">Prompts</label>
            <span className="muted" id="prompt-hint">Write one idea per line. You can submit a few at a time.</span>
            <textarea
              className="textarea"
              id="prompts"
              value={promptText}
              onChange={(event) => setPromptText(event.target.value)}
              aria-describedby="prompt-hint"
              placeholder={"Moon landing\nPizza oven\nTap dance"}
            />
          </div>
        )}
        {pendingPromptCount > myPromptsLeft && <p className="notice warning" role="status">Only {myPromptsLeft} left. Remove the extra lines before submitting.</p>}
        <button className="button accent" disabled={busy || needsTeam || !canSubmitPrompts || pendingPromptCount > myPromptsLeft}>
          {pendingPromptCount ? `Submit ${pendingPromptCount} prompt${pendingPromptCount === 1 ? "" : "s"}` : "Submit prompts"}
        </button>
      </> : passAndPlay ? <p className="task-callout success">All {sharedPromptTarget} prompts are in.</p> : null}
    </form>
  );

  if (showTeamStep) {
    return (
      <div className="stack">
        <section className="card stack primary-step-card">
          <h2>{needsTeam ? "Pick a team" : "Team selected"}</h2>
          <p className="task-callout">
            {needsTeam
              ? `Choose your team before ${isDeckDraft ? "picking cards" : "submitting prompts"}.`
              : `You're on ${assignedTeam?.name ?? "your team"}. Head to ${isDeckDraft ? "card picking" : "prompt submission"} when you're ready.`}
          </p>
          {needsTeam ? (
            <div className="team-choice-grid">
              {snapshot.teams.map((team) => (
                <button className="team-choice" key={team.id} onClick={() => onChooseTeam(team.id)} disabled={busy}>
                  <strong>{team.name}</strong>
                  <span>{getTeamRoster(team.id, snapshot.players).length} players</span>
                </button>
              ))}
            </div>
          ) : (
            <button className="button accent" type="button" onClick={onTeamStepContinue} disabled={busy}>
              Continue
            </button>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="stack">
      {isHost && (
        <section className="card lobby-start stack" ref={startControls} aria-label="Host controls">
          <div className="button-row">
            <button className="button accent" disabled={busy || !canStart} onClick={handleStartClick} aria-describedby="start-status">
              Start game
            </button>
            {resolveGameVersion(snapshot.game.game_version) === "v2" && <button className="button secondary" disabled={busy} onClick={onEditSetup}>Edit setup</button>}
          </div>
          <p id="start-status" className="muted" role="status">
            {startStatus()}
          </p>
          {confirmingStart && canStart && expectedPlayerWarning && (
            <RoomDialog title={soloHost ? "Start alone?" : "Start with fewer players?"} body={expectedPlayerWarning}
              label={soloHost ? "Start alone" : "Start with these players"} busy={busy} error=""
              onCancel={() => setConfirmingStart(false)} onConfirm={() => { setConfirmingStart(false); onStart(); }} />
          )}
        </section>
      )}

      {canSelfSwitchTeams ? (
        <section className="card stack">
          <h2>{needsTeam ? "Choose your team" : "Switch team"}</h2>
          <div className="team-choice-grid">
            {snapshot.teams.map((team) => (
              <button aria-pressed={me.team_id === team.id} className={me.team_id === team.id ? "team-choice selected" : "team-choice"} key={team.id} onClick={() => onChooseTeam(team.id)} disabled={busy || me.team_id === team.id}>
                <strong>{team.name}</strong>
                <span>{me.team_id === team.id ? "Your team" : `${getTeamRoster(team.id, snapshot.players).length} players`}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {playerTask}

      <section className="card stack">
        <h2>Lobby</h2>
        <p className="muted">
          {snapshot.game.expected_players
            ? `Players: ${snapshot.players.length} / ${snapshot.game.expected_players}. `
            : `${snapshot.players.length} ${snapshot.players.length === 1 ? "player" : "players"} joined. `}
          {progressLabel}: {promptProgress.submittedTotal} / {promptProgress.requiredTotal}.
          {promptProgress.expectedTotal && promptProgress.expectedTotal !== promptProgress.requiredTotal
            ? ` Expected total: ${promptProgress.expectedTotal}.`
            : ""}
        </p>
        {passAndPlay ? <p className="muted">Pass & Play is on. Keep this phone with the host, then pass it to each active player when prompted.</p> : null}
        {isHost && teamBalanceWarning ? <p className="notice warning">{teamBalanceWarning}</p> : null}
        <TeamRosters snapshot={snapshot} me={me} isHost={isHost} busy={busy} onAssignPlayerToTeam={onAssignPlayerToTeam} />
      </section>

      {!passAndPlay ? (
        <details className="card rename-player">
          <summary>Edit your name · {me.name}</summary>
          <form className="stack" onSubmit={onNameSave}>
            <div className="field">
              <label htmlFor="rename">Name</label>
              <input
                className="input"
                id="rename"
                maxLength={60}
                value={joinName}
                placeholder={me.name}
                onChange={(event) => setJoinName(event.target.value)}
              />
            </div>
            <button className="button secondary" disabled={busy || !joinName.trim()}>
              Save name
            </button>
          </form>
        </details>
      ) : null}

    </div>
  );
}

function getLobbyStartBlockMessage(
  snapshot: GameSnapshot,
  promptProgress: { submittedTotal: number; requiredTotal: number; expectedTotal: number | null; isComplete: boolean }
) {
  const playersWithoutTeams = snapshot.players.filter((player) => !player.team_id);
  if (playersWithoutTeams.length > 0) {
    return `Everyone needs a team before the game starts. Still choosing: ${formatPlayerNames(playersWithoutTeams)}.`;
  }

  if (snapshot.game.play_mode === "pass_and_play") {
    if (promptProgress.isComplete) return "";
    const remaining = Math.max(0, promptProgress.requiredTotal - promptProgress.submittedTotal);
    const itemLabel = snapshot.game.prompt_mode === "deck" ? "card" : "prompt";
    return `This Pass & Play setup is not ready yet. Add ${remaining} more ${itemLabel}${remaining === 1 ? "" : "s"} before starting.`;
  }

  if (snapshot.game.prompt_mode === "deck") {
    const unfinishedPlayers = snapshot.players.filter((player) => !hasPlayerDrafted(player.id, snapshot));
    if (unfinishedPlayers.length > 0) {
      return `Not everyone is done picking cards yet. Still picking: ${formatPlayerNames(unfinishedPlayers)}.`;
    }
  } else {
    const unfinishedPlayers = snapshot.players.filter((player) => !hasPlayerSubmitted(player.id, snapshot.prompts, snapshot.game.prompts_per_player));
    if (unfinishedPlayers.length > 0) {
      return `Not everyone is done submitting prompts yet. Still working: ${formatPlayerNames(unfinishedPlayers)}.`;
    }
  }

  if (!promptProgress.isComplete) {
    return "The shared deck is not ready yet. Wait for everyone to finish before starting.";
  }

  return "";
}

function formatPlayerNames(players: Player[]) {
  return players
    .slice(0, 4)
    .map((player) => player.name)
    .join(", ")
    .concat(players.length > 4 ? `, and ${players.length - 4} more` : "");
}

function TeamRosters({
  snapshot,
  me,
  isHost,
  busy,
  onAssignPlayerToTeam
}: {
  snapshot: GameSnapshot;
  me: Player;
  isHost: boolean;
  busy: boolean;
  onAssignPlayerToTeam: (playerId: string, teamId: string) => void;
}) {
  const unassignedPlayers = snapshot.players.filter((player) => !player.team_id);

  return (
    <div className="team-rosters">
      {snapshot.teams.map((team) => {
        const roster = getTeamRoster(team.id, snapshot.players);
        return (
          <section className="team-roster" key={team.id}>
            <div className="team-roster-heading">
              <strong>{team.name}</strong>
              <span>{roster.length}</span>
            </div>
            <ul className="list">
              {roster.map((player) => (
                <li className="list-item compact" key={player.id}>
                  <PlayerLobbyRow
                    busy={busy}
                    isHost={isHost}
                    me={me}
                    player={player}
                    snapshot={snapshot}
                    onAssignPlayerToTeam={onAssignPlayerToTeam}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {unassignedPlayers.length > 0 ? (
        <section className="team-roster">
          <div className="team-roster-heading">
            <strong>Choosing</strong>
            <span>{unassignedPlayers.length}</span>
          </div>
          <ul className="list">
            {unassignedPlayers.map((player) => (
              <li className="list-item compact" key={player.id}>
                <PlayerLobbyRow
                  busy={busy}
                  isHost={isHost}
                  me={me}
                  player={player}
                  snapshot={snapshot}
                  onAssignPlayerToTeam={onAssignPlayerToTeam}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function PlayerLobbyRow({
  busy,
  isHost,
  me,
  player,
  snapshot,
  onAssignPlayerToTeam
}: {
  busy: boolean;
  isHost: boolean;
  me: Player;
  player: Player;
  snapshot: GameSnapshot;
  onAssignPlayerToTeam: (playerId: string, teamId: string) => void;
}) {
  const voting = usesCategoryVote(snapshot.game);
  const isDeckDraft = snapshot.game.prompt_mode === "deck";
  const passAndPlay = isPassAndPlay(snapshot);
  const progressCount = isDeckDraft
    ? getDraftSelectedCountForPlayer(player.id, snapshot)
    : getPromptCountForPlayer(player.id, snapshot.prompts);
  const progressRequired = isDeckDraft ? snapshot.game.cards_kept_per_player : snapshot.game.prompts_per_player;
  const isReady = isDeckDraft
    ? hasPlayerDrafted(player.id, snapshot)
    : hasPlayerSubmitted(player.id, snapshot.prompts, snapshot.game.prompts_per_player);

  return (
    <div className="player-row">
      <span>
        {player.name}
        {player.id === me.id ? " (you)" : ""}
      </span>
      <div className="player-row-actions">
        <span className={isReady ? "pill" : "pill pending"}>
          {player.team_id ? (voting ? "Joined" : passAndPlay ? "Pass & Play" : `${progressCount} / ${progressRequired}`) : "No team"}
        </span>
        {isHost ? (
          <select
            className="team-select"
            aria-label={`Team for ${player.name}`}
            disabled={busy}
            value={player.team_id ?? ""}
            onChange={(event) => onAssignPlayerToTeam(player.id, event.target.value)}
          >
            <option value="" disabled>
              Move
            </option>
            {snapshot.teams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </select>
        ) : null}
      </div>
    </div>
  );
}

function Play({
  newGroup,
  snapshot,
  clockOffset,
  onExpireTurn,
  me,
  activePlayer,
  currentPrompt,
  busy,
  isHost,
  onCorrect,
  onSkip,
  onEndTurn,
  onStartTurn,
  onPause,
  onResume,
  onUndo,
  onScoreChange,
  onRedoLastFive,
  onFinishGame,
  onResetToLobby,
  onFreshRematch
}: {
  newGroup: React.ReactNode;
  snapshot: GameSnapshot;
  clockOffset: number;
  onExpireTurn: () => Promise<boolean>;
  me: Player;
  activePlayer: Player | null;
  currentPrompt: Prompt | null;
  busy: boolean;
  isHost: boolean;
  onCorrect: () => ActionResult;
  onSkip: () => ActionResult;
  onEndTurn: () => ActionResult;
  onStartTurn: () => ActionResult;
  onPause: () => ActionResult;
  onResume: () => ActionResult;
  onUndo: () => ActionResult;
  onScoreChange: (teamId: string, delta: number) => ActionResult;
  onRedoLastFive: () => ActionResult;
  onFinishGame: () => void;
  onResetToLobby: () => void;
  onFreshRematch: () => void;
}) {
  const isActive = me.id === activePlayer?.id;
  const improved = resolveGameVersion(snapshot.game.game_version) === "v2";
  const passAndPlay = isPassAndPlay(snapshot);
  const isController = isActive || (isHost && passAndPlay);
  const [now, setNow] = useState(Date.now());
  const [autoEndedTurnId, setAutoEndedTurnId] = useState<string | null>(null);
  const [confirmingEndTurn, setConfirmingEndTurn] = useState(false);
  const expiryAttempts = useRef({ turnId: "", count: 0, nextAt: 0 });
  const autoEndAttemptingTurnIdRef = useRef<string | null>(null);
  const secondsLeft = getTurnSecondsLeft(snapshot.activeTurn?.started_at, snapshot.game.turn_duration_seconds, snapshot.game.phase === "paused" && snapshot.game.paused_at ? Date.parse(snapshot.game.paused_at) : now + clockOffset);
  const isTurnRunning = snapshot.game.phase === "playing";
  const isPaused = snapshot.game.phase === "paused";
  const canRedoLastFive = isPaused || (snapshot.game.phase === "ready" && snapshot.latestUndoableEvent?.action === "end_turn");
  const promptLabel = snapshot.game.prompt_mode === "deck" ? "card" : "prompt";
  const showRoundIntro = snapshot.game.round_number > 1 && !snapshot.prompts.some(prompt => prompt.status === "correct");
  const isLastActivePrompt = isTurnRunning && Boolean(currentPrompt) && !snapshot.prompts.some((prompt) => prompt.status === "available");

  useEffect(() => {
    if (!isTurnRunning) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [isTurnRunning, snapshot.activeTurn?.id]);

  useEffect(() => {
    if (
      !isTurnRunning ||
      !snapshot.activeTurn ||
      busy ||
      secondsLeft > 0 ||
      autoEndedTurnId === snapshot.activeTurn.id ||
      autoEndAttemptingTurnIdRef.current === snapshot.activeTurn.id
    ) {
      return;
    }

    const activeTurnId = snapshot.activeTurn.id;
    if (expiryAttempts.current.turnId !== activeTurnId) expiryAttempts.current = { turnId: activeTurnId, count: 0, nextAt: 0 };
    if (expiryAttempts.current.count >= 3 || Date.now() < expiryAttempts.current.nextAt) return;
    expiryAttempts.current.count += 1;
    expiryAttempts.current.nextAt = Date.now() + 2_000;
    autoEndAttemptingTurnIdRef.current = activeTurnId;

    void Promise.resolve(onExpireTurn())
      .then((result) => {
        if (result !== false) {
          setAutoEndedTurnId(activeTurnId);
        }
      })
      .finally(() => {
        if (autoEndAttemptingTurnIdRef.current === activeTurnId) {
          autoEndAttemptingTurnIdRef.current = null;
        }
      });

  }, [autoEndedTurnId, busy, isTurnRunning, onExpireTurn, secondsLeft, snapshot.activeTurn, now]);

  useEffect(() => {
    if (!isTurnRunning) setConfirmingEndTurn(false);
  }, [isTurnRunning, snapshot.activeTurn?.id]);

  if (snapshot.game.phase === "finished") {
    return (
      <div className="stack winner-stage">
        <div className="winner-confetti" aria-hidden="true">
          {CONFETTI_PIECES.map((piece, index) => (
            <span
              key={`winner-confetti-${index}`}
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
        <Scoreboard snapshot={snapshot} celebrateWinner />
        <section className="card winner-card stack">
          <h2>Game finished</h2>
          <p className="muted">{snapshot.game.finish_reason === "host" ? "The host ended this game. Here are the final scores." : "All prompts were guessed through Charades."}</p>
          <div className="winner-callout">{getWinningTeams(snapshot.teams).map((team) => team.name).join(" + ")} {getWinningTeams(snapshot.teams).length > 1 ? "tie!" : "wins!"}</div>
          {isHost ? <>
            {newGroup}
            <div className="rematch-options stack">
              <strong>Same group</strong>
              <p className="muted">Keep players and teams. Reset scores.</p>
              {improved ? <>
                <button className="button" disabled={busy} onClick={onFreshRematch}>Play again · fresh bowl</button>
                <button className="button secondary" disabled={busy} onClick={onResetToLobby}>Play again · same bowl</button>
              </> : <button className="button secondary" disabled={busy} onClick={onResetToLobby}>Reset to lobby</button>}
            </div>
          </> : <p className="muted">Stay here for a rematch, or go Home to join another group.</p>}
        </section>
      </div>
    );
  }

  return (
    <div className="stack play-stage">
      <section className="card stack game-top-card">
        {improved ? <>
          <div className="turn-context"><span className="pill">Round {snapshot.game.round_number} · {getRoundName(snapshot.game.round_number)}</span><h2><span>{activePlayer?.name ?? "Next player"} is up</span> <span className="muted">· {snapshot.teams.find((team) => team.id === snapshot.game.current_team_id)?.name}</span></h2><p className="muted tiny">{getRoundSummary(snapshot.game.round_number)}</p></div>
          <div className="turn-progress" aria-label="Turn progress"><span><strong>{snapshot.prompts.filter((prompt) => prompt.status !== "correct").length}</strong> cards left</span><span><strong>{snapshot.activeTurn?.correct_count ?? 0}</strong> correct this turn</span></div>
        </> : null}
        {snapshot.game.phase === "ready" ? (
          <div className={showRoundIntro ? "ready-panel round-transition stack" : "ready-panel stack"}>
            {showRoundIntro ? (
              <>
                <span className="pill">Round {snapshot.game.round_number - 1} complete</span>
                <h2>Next up: {getRoundName(snapshot.game.round_number)}</h2>
                {!improved && <p className="muted">{getRoundSummary(snapshot.game.round_number)}</p>}
              </>
            ) : null}
            <p className="muted tiny">
              {isController
                ? passAndPlay
                  ? `Pass the phone to ${activePlayer?.name ?? "the active player"}. Tap Ready to start the ${snapshot.game.turn_duration_seconds}-second timer.`
                  : `You’re giving clues. Tap Ready to start the ${snapshot.game.turn_duration_seconds}-second timer.`
                : `Waiting for ${activePlayer?.name ?? "the active player"} to start.`}
            </p>
            {isController ? (
              <button className="button accent" disabled={busy} onClick={onStartTurn}>
                Ready!
              </button>
            ) : null}
          </div>
        ) : null}
        {isPaused ? (
          <div className="ready-panel stack">
            <h2>Game paused</h2>
            <p className="muted">{secondsLeft}s remaining. Your card stays hidden until play resumes.</p>
          </div>
        ) : null}
        {isTurnRunning ? (
          <>
            {secondsLeft <= 0 ? <div className="stack"><p className="muted" role="status">Time is up. Passing to the next player…</p>{expiryAttempts.current.count >= 3 ? <button className="button secondary" onClick={() => { expiryAttempts.current.count = 0; expiryAttempts.current.nextAt = 0; setNow(Date.now()); }}>Retry turn handoff</button> : null}</div> : null}
            <div className="turn-focus">
              <div className="prompt" aria-live="polite">{isController ? currentPrompt?.text ?? "Loading card…" : `${activePlayer?.name ?? "The clue giver"} is giving clues`}</div>
              <div className={secondsLeft <= 10 ? "timer urgent" : "timer"} aria-label={`${secondsLeft} seconds remaining`}>
                {secondsLeft}s
              </div>
            </div>
            <p className="muted">
              {isController
                ? passAndPlay
                  ? `${activePlayer?.name ?? "Active player"} is holding the phone. No peeking from the team.`
                  : "Show this screen to no one."
                : me.team_id === snapshot.game.current_team_id ? "Your team is guessing. Call out your answers!" : "The other team is guessing."}
            </p>
          </>
        ) : null}
        {isController && isTurnRunning ? (
          <div className="turn-actions">
            <button
              className="button correct-action"
              disabled={busy || secondsLeft <= 0}
              onClick={() => {
                setConfirmingEndTurn(false);
                onCorrect();
              }}
            >
              Correct
            </button>
            <button
              className="button skip-action"
              aria-describedby={isLastActivePrompt ? "last-prompt-note" : undefined}
              disabled={busy || secondsLeft <= 0 || isLastActivePrompt}
              onClick={() => {
                setConfirmingEndTurn(false);
                onSkip();
              }}
            >
              Skip
            </button>
            {isLastActivePrompt ? (
              <p className="last-prompt-note" id="last-prompt-note" role="status">
                This is the last {promptLabel}. Mark it correct or end the turn.
              </p>
            ) : null}
            {isHost && improved && <button className="button secondary" disabled={busy} onClick={onPause}>Pause</button>}
            <div className="end-turn-panel">
              {confirmingEndTurn ? (
                <div className="end-turn-confirm">
                  <span>End this turn?</span>
                  <div className="button-row">
                    <button className="button secondary compact-button" disabled={busy} onClick={() => setConfirmingEndTurn(false)}>
                      Cancel
                    </button>
                    <button
                      className="button danger compact-button"
                      disabled={busy}
                      onClick={() => {
                        setConfirmingEndTurn(false);
                        onEndTurn();
                      }}
                    >
                      End now
                    </button>
                  </div>
                </div>
              ) : (
                <button className="button danger ghost-danger" disabled={busy} onClick={() => setConfirmingEndTurn(true)}>
                  End turn
                </button>
              )}
            </div>
          </div>
        ) : null}
        {isController && isTurnRunning && currentPrompt?.description && <p className="card-note">{currentPrompt.description}</p>}
        <div className="round-meta play-details">
          {!improved ? <span>Round {snapshot.game.round_number}: {getRoundName(snapshot.game.round_number)}</span> : null}
          <span>Turn {snapshot.game.turn_number}</span>
          {!improved && <span>{snapshot.game.turn_duration_seconds}s timer</span>}
          {!improved && <span>{activePlayer?.name ?? "Someone"} is up</span>}
        </div>
      </section>
      <Scoreboard snapshot={snapshot} />
      {isHost ? (
        <HostPlayControls
          improved={improved}
          busy={busy}
          canRedoLastFive={canRedoLastFive}
          canUndo={Boolean(snapshot.latestUndoableEvent)}
          isPaused={isPaused}
          isTurnRunning={isTurnRunning}
          pauseByCard={improved && isTurnRunning && isController}
          onFinishGame={onFinishGame}
          onPause={onPause}
          onRedoLastFive={onRedoLastFive}
          onResetToLobby={onResetToLobby}
          onResume={onResume}
          onScoreChange={onScoreChange}
          onUndo={onUndo}
          teams={snapshot.teams}
        />
      ) : null}
    </div>
  );
}

function HostPlayControls({
  improved,
  busy,
  canRedoLastFive,
  canUndo,
  isPaused,
  isTurnRunning,
  pauseByCard,
  onFinishGame,
  onPause,
  onRedoLastFive,
  onResetToLobby,
  onResume,
  onScoreChange,
  teams,
  onUndo
}: {
  improved: boolean;
  busy: boolean;
  canRedoLastFive: boolean;
  canUndo: boolean;
  isPaused: boolean;
  isTurnRunning: boolean;
  pauseByCard: boolean;
  onFinishGame: () => void;
  onPause: () => void;
  onRedoLastFive: () => void;
  onResetToLobby: () => void;
  onResume: () => void;
  onScoreChange: (teamId: string, delta: number) => void;
  teams: Team[];
  onUndo: () => void;
}) {
  const additionalControls = <div className="stack">
      <button className="button secondary redo-button" disabled={busy || !canRedoLastFive} onClick={onRedoLastFive}>
        Redo last 5
      </button>
      <div className="host-score-editor" aria-label="Adjust scores">
        {teams.map((team) => (
          <div className="host-score-row" key={team.id}>
            <span>{team.name}</span>
            <div className="score-stepper">
              <button
                className="score-step-button"
                disabled={busy || team.score <= 0}
                aria-label={`Remove point from ${team.name}`}
                onClick={() => onScoreChange(team.id, -1)}
              >
                -
              </button>
              <strong aria-label={`${team.name} score`}>{team.score}</strong>
              <button
                className="score-step-button"
                disabled={busy}
                aria-label={`Add point to ${team.name}`}
                onClick={() => onScoreChange(team.id, 1)}
              >
                +
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="button-row">
        <button className="button warn" disabled={busy} onClick={onResetToLobby}>
          Return to lobby
        </button>
        <button className="button danger" disabled={busy} onClick={onFinishGame}>
          End game
        </button>
      </div>
    </div>;

  return (
    <section className="host-play-controls stack">
      <h2>Host controls</h2>
      <div className="button-row">
        {pauseByCard ? null : isPaused ? (
          <button className="button accent" disabled={busy} onClick={onResume}>Resume</button>
        ) : (
          <button className="button secondary" disabled={busy || !isTurnRunning} onClick={onPause}>Pause</button>
        )}
        <button className="button secondary" disabled={busy || !canUndo} onClick={onUndo}>Undo last</button>
      </div>
      {improved ? <details className="host-more"><summary>More host controls</summary>{additionalControls}</details> : additionalControls}
    </section>
  );
}

function Scoreboard({ snapshot, celebrateWinner = false }: { snapshot: GameSnapshot; celebrateWinner?: boolean }) {
  const winningTeamIds = new Set(celebrateWinner ? getWinningTeams(snapshot.teams).map((team) => team.id) : []);
  return (
    <section className="score-grid">
      {snapshot.teams.map((team) => (
        <div className={winningTeamIds.has(team.id) ? "score winner" : resolveGameVersion(snapshot.game.game_version) === "v2" && snapshot.game.current_team_id === team.id ? "score active-team" : "score"} key={team.id}>
          <span className="muted tiny">{team.name}</span>
          <strong>{team.score}</strong>
        </div>
      ))}
    </section>
  );
}
