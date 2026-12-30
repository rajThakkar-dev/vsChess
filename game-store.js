import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Game, GameError } from "./game.js";

const dataFile = process.env.VSCHESS_DATA_FILE
  ? resolve(process.env.VSCHESS_DATA_FILE)
  : fileURLToPath(new URL("./data/games.json", import.meta.url));

export class GameStore {
  constructor() {
    try {
      this.data = JSON.parse(readFileSync(dataFile, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const initial = new Game().record();
      this.data = { currentId: initial.id, games: { [initial.id]: initial } };
    }
    this.current = this.find(this.data.currentId);
  }

  find(id) {
    if (!Object.hasOwn(this.data.games, id)) throw new GameError(404, "Game not found.");
    return new Game(this.data.games[id]);
  }

  list() {
    return Object.values(this.data.games)
      .filter((record) => record.moves.length || record.resigned || record.id === this.current.id)
      .sort((first, second) => second.updatedAt - first.updatedAt)
      .map((record) => ({
        id: record.id,
        playerColor: record.playerColor,
        updatedAt: record.updatedAt,
        plies: record.moves.length,
        outcome: this.find(record.id).outcome,
        current: record.id === this.current.id,
      }));
  }

  commit(game, currentId = this.current.id) {
    const games = { ...this.data.games, [game.id]: game.record() };
    if (currentId !== this.current.id && !this.current.ply && !this.current.outcome) delete games[this.current.id];
    const data = { currentId, games };
    mkdirSync(dirname(dataFile), { recursive: true });
    writeFileSync(`${dataFile}.tmp`, JSON.stringify(data), { flush: true });
    renameSync(`${dataFile}.tmp`, dataFile);
    this.data = data;
    if (game.id === currentId) this.current = game;
  }
}
