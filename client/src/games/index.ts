// The game catalogue shown on the dashboard. Add new games here.
import { arcana } from "./arcana";
import type { GameModule } from "./types";

export const GAMES: GameModule[] = [arcana];

export function findGame(id: string): GameModule | undefined {
  return GAMES.find((g) => g.id === id);
}
