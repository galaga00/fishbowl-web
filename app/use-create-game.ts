"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { createGame } from "@/lib/game-api";
import { readableGameError } from "@/lib/player-session";

// Creating a room is separate from a rematch. The previous room and its
// private session stay intact, including when navigation or the request fails.
export function useCreateGame(source: "home_create" | "new_group") {
  const router = useRouter();
  const pending = useRef(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  async function create() {
    if (pending.current) return;
    pending.current = true;
    setCreating(true);
    setCreateError("");
    try {
      const { game, player } = await createGame("Host");
      trackAnalyticsEvent({
        eventName: "game_created",
        gameId: game.id,
        playerId: player.id,
        phase: game.phase,
        metadata: { source }
      });
      // Keep the button locked until the new route takes over.
      router.push(`/game/${game.id}`);
    } catch (error) {
      setCreateError(readableGameError(error));
      pending.current = false;
      setCreating(false);
    }
  }

  return { create, creating, createError, clearCreateError: () => setCreateError("") };
}
