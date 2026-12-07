import type { GameModule } from "../types";
import { Game } from "./game";

export const arcana: GameModule = {
  id: "arcana",
  title: "Arcana",
  tagline: "Duel with spells. Grow in power.",
  description:
    "A top-down arena for mages. Hurl firebolts, freeze rivals and blink away. Every hit earns experience: level up to unlock Frost Lance, Blink, Arcane Nova and Meteor, and pick a perk each level. Your progress, the hall of fame and the chat stay in the room's history.",
  maxPlayers: 16,
  accent: "#a96bff",
  controls: [
    ["WASD", "move"],
    ["Mouse", "aim & cast"],
    ["Space", "blink"],
    ["Q / E", "nova / meteor"],
  ],
  mount(ctx) {
    const game = new Game(ctx);
    // `?debug` exposes the game object for automated tests and tinkering in the console.
    if (new URLSearchParams(location.search).has("debug")) (window as unknown as { arcana?: Game }).arcana = game;
    return () => game.destroy();
  },
};
