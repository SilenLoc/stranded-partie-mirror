import type { GameModule } from "../types";
import { Board } from "./board";

export const ideas: GameModule = {
  id: "ideas",
  title: "Idea Board",
  tagline: "Gather everyone's ideas on one wall.",
  description:
    "No winners, no rounds: everyone pins short ideas to one big board in 3D and sees the others' arrive live. Turn and zoom around the wall, select any text to copy it, or copy the whole board at once. The board stays in the room's history, so you can come back to it later.",
  maxPlayers: 64,
  accent: "#e0a84f",
  controls: [
    ["Enter", "pin an idea"],
    ["Drag", "turn the board"],
    ["Scroll", "zoom"],
    ["F", "whole board"],
  ],
  mount(ctx) {
    const board = new Board(ctx);
    // `?debug` exposes the board for automated tests and tinkering in the console.
    if (new URLSearchParams(location.search).has("debug")) (window as unknown as { ideas?: Board }).ideas = board;
    return () => board.destroy();
  },
};
