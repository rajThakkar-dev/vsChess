import { randomUUID } from "node:crypto";
import { Chess, DEFAULT_POSITION } from "chess.js";

export class GameError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class Game {
  constructor(record) {
    if (!record) {
      this.reset("w");
      return;
    }
    this.chess = new Chess();
    for (const move of record.moves) this.chess.move(move);
    this.ply = record.moves.length;
    this.id = record.id;
    this.playerColor = record.playerColor;
    this.createdAt = record.createdAt;
    this.updatedAt = record.updatedAt;
    this.lastAgentMoveAt = record.lastAgentMoveAt;
    this.resigned = record.resigned ?? false;
    this.notes = record.notes ?? [];
  }

  record() {
    const { id, playerColor, createdAt, updatedAt, lastAgentMoveAt, resigned, notes } = this;
    return { id, playerColor, createdAt, updatedAt, lastAgentMoveAt, resigned, notes, moves: this.chess.history() };
  }

  reset(playerColor) {
    if (playerColor !== "w" && playerColor !== "b") {
      throw new GameError(400, "Choose White or Black.");
    }
    this.chess = new Chess();
    this.playerColor = playerColor;
    this.id = randomUUID();
    this.ply = 0;
    this.lastAgentMoveAt = null;
    this.createdAt = Date.now();
    this.updatedAt = this.createdAt;
    this.resigned = false;
    this.notes = [];
  }

  get version() {
    return `${this.id}:${this.ply}${this.resigned ? ":resigned" : ""}`;
  }

  get outcome() {
    const { chess } = this;
    if (this.resigned) return { reason: "Resignation", winner: this.playerColor === "w" ? "b" : "w" };
    if (chess.isCheckmate()) return { reason: "Checkmate", winner: chess.turn() === "w" ? "b" : "w" };
    if (chess.isStalemate()) return { reason: "Stalemate", winner: null };
    if (chess.isInsufficientMaterial()) return { reason: "Insufficient material", winner: null };
    if (chess.isThreefoldRepetition()) return { reason: "Threefold repetition", winner: null };
    if (chess.isDrawByFiftyMoves()) return { reason: "Fifty-move rule", winner: null };
    return null;
  }

  snapshot() {
    const { chess, outcome } = this;
    return {
      id: this.id,
      version: this.version,
      playerColor: this.playerColor,
      agentColor: this.playerColor === "w" ? "b" : "w",
      turn: chess.turn(),
      fen: chess.fen(),
      board: chess.board(),
      check: chess.inCheck(),
      outcome,
      lastAgentMoveAt: this.lastAgentMoveAt,
      history: this.history(),
      legalMoves: outcome ? [] : chess.moves({ verbose: true }).map(({ from, to, san, promotion }) => (
        { from, to, san, promotion }
      )),
    };
  }

  history() {
    return this.chess.history({ verbose: true }).map(({ color, from, to, san, captured }) => (
      { color, from, to, san, captured }
    ));
  }

  requirePlayable(version) {
    if (version !== this.version) {
      throw new GameError(409, "The position changed. Read the latest board and try again.");
    }
    if (this.outcome) {
      throw new GameError(409, "The game is over.");
    }
  }

  play(actor, { version, move }) {
    this.requirePlayable(version);
    const playerTurn = this.chess.turn() === this.playerColor;
    if ((actor === "player") !== playerTurn) {
      throw new GameError(409, actor === "player" ? "It's the agent's turn." : "It's the player's turn.");
    }
    if (typeof move !== "string" || !move.trim() || move.length > 20) {
      throw new GameError(400, "Enter a move such as Nf3 or e2e4.");
    }
    try {
      this.chess.move(move.trim());
    } catch {
      throw new GameError(422, "That move is illegal in this position.");
    }
    this.ply += 1;
    this.updatedAt = Date.now();
    if (actor === "agent") this.lastAgentMoveAt = this.updatedAt;
  }

  resign(version) {
    this.requirePlayable(version);
    this.resigned = true;
    this.updatedAt = Date.now();
  }

  pgn() {
    const { outcome, chess } = this;
    const result = outcome ? ({ w: "1-0", b: "0-1" }[outcome.winner] ?? "1/2-1/2") : "*";
    chess.setHeader("Event", "vsChess");
    chess.setHeader("Date", new Date(this.createdAt).toISOString().slice(0, 10).replaceAll("-", "."));
    chess.setHeader("White", this.playerColor === "w" ? "Player" : "AI agent");
    chess.setHeader("Black", this.playerColor === "b" ? "Player" : "AI agent");
    chess.setHeader("Result", result);
    return chess.pgn({ maxWidth: 80 });
  }

  review() {
    return { id: this.id, playerColor: this.playerColor, outcome: this.outcome, startingFen: DEFAULT_POSITION, history: this.history(), notes: this.notes, pgn: this.pgn() };
  }

  positionAt(ply) {
    const moves = this.chess.history();
    if (!Number.isInteger(ply) || ply < 0 || ply > moves.length) throw new GameError(400, "Invalid review ply.");
    const position = new Chess();
    for (const move of moves.slice(0, ply)) position.move(move);
    return position;
  }

  saveNotes(notes) {
    if (!this.outcome) throw new GameError(409, "Coaching is available after the game ends.");
    if (!Array.isArray(notes) || notes.length < 1 || notes.length > 3) {
      throw new GameError(400, "Provide one to three coaching notes.");
    }
    const seen = new Set();
    this.notes = notes.map((note) => {
      const { ply, title, explanation, tryMove } = note ?? {};
      if (!Number.isInteger(ply) || ply < 0 || ply > this.ply || seen.has(ply)
        || typeof title !== "string" || !title.trim() || title.length > 80
        || typeof explanation !== "string" || !explanation.trim() || explanation.length > 650) {
        throw new GameError(400, "Provide a distinct valid ply, title, and explanation for each note.");
      }
      seen.add(ply);
      let suggestion;
      if (tryMove !== undefined) {
        const position = this.positionAt(ply);
        try {
          if (typeof tryMove !== "string" || tryMove.length > 20) throw new Error();
          suggestion = position.move(tryMove).san;
        } catch {
          throw new GameError(422, `The practice move is illegal after ply ${ply}.`);
        }
      }
      return { ply, title: title.trim(), explanation: explanation.trim(), tryMove: suggestion };
    }).sort((first, second) => first.ply - second.ply);
  }
}
