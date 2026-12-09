// The game catalogue shown on the dashboard. Add new games here.
import { arcana } from "./arcana";
import { arcana3d } from "./arcana3d";
import type { GameModule } from "./types";

export const GAMES: GameModule[] = [arcana, arcana3d];

export function findGame(id: string): GameModule | undefined {
  return GAMES.find((g) => g.id === id);
}
