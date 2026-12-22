"use client";

import Image from "next/image";
import { ASSETS } from "@/lib/assets";

export type SetupPath = "quick" | "custom";

const choices = [
  { id: "quick", title: "Quick game", devices: "One shared phone", description: "Pick a built-in deck and start with two teams." },
  { id: "custom", title: "Custom game", devices: "Everyone’s phones or one shared phone", description: "Invite players, write prompts or vote on categories. Set teams and timing." }
] as const;

export function SetupChoice({ selected, busy, onSelect }: {
  selected: SetupPath | null;
  busy: boolean;
  onSelect: (path: SetupPath) => void;
}) {
  return (
    <section className={selected ? "setup-choice compact" : "setup-choice stack"} aria-label="Game setup">
      {!selected && (
        <div className="setup-intro">
          <div>
            <strong>You’re hosting</strong>
            <h2>How will you play?</h2>
          </div>
          <Image alt="" src={ASSETS.art.home.fishBowl} unoptimized width={106} height={112} />
        </div>
      )}
      <div className="setup-choices" role="group" aria-label="Choose game setup">
        {choices.map(({ id, title, devices, description }) => (
          <button key={id} type="button" className={selected === id ? "setup-option selected" : "setup-option"}
            aria-labelledby={`${id}-choice-title`} aria-describedby={`${id}-choice-description`}
            aria-pressed={selected === id} aria-controls={`${id}-setup`} disabled={busy}
            onClick={() => onSelect(id)}>
            <strong id={`${id}-choice-title`}>{title}</strong>
            <span id={`${id}-choice-description`} hidden={Boolean(selected)}><b>{devices}</b>{description}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
