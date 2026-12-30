import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Chess } from "chess.js";
import { GameError } from "./game.js";

const require = createRequire(import.meta.url);
const jobs = new Map();

function openEngine() {
  const folder = join(dirname(require.resolve("stockfish")), "bin");
  const executable = readdirSync(folder).find((file) => /lite-single\.js$/.test(file));
  if (!executable) throw new Error("Stockfish lite executable is missing.");
  const child = spawn(process.execPath, [join(folder, executable)], {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  let pending;
  let failure;

  const fail = (error) => {
    failure = error;
    pending?.finish(error);
  };
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("exit", () => fail(new Error("Stockfish stopped.")));
  lines.on("line", (line) => pending?.receive(line));

  function command(input, end) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const info = [];
      const timer = setTimeout(() => fail(new Error("Stockfish timed out.")), 12_000);
      pending = {
        receive(line) {
          if (line.startsWith(end)) this.finish();
          else if (line.startsWith("info ")) info.push(line);
        },
        finish(error) {
          clearTimeout(timer);
          pending = undefined;
          if (error) reject(error);
          else resolve(info);
        },
      };
      child.stdin.write(input + "\n");
    });
  }

  return {
    command,
    close() {
      lines.close();
      child.kill();
    },
  };
}

async function search(engine, gameMoves, forcedMove) {
  const position = gameMoves.length ? "position startpos moves " + gameMoves.join(" ") : "position startpos";
  const info = await engine.command(
    position + "\ngo nodes 20000" + (forcedMove ? " searchmoves " + forcedMove : ""),
    "bestmove",
  );
  for (const line of info.reverse()) {
    const score = line.match(/\bscore (cp|mate) (-?\d+) /);
    const pv = line.match(/\bpv (.+)$/);
    if (!score || !pv || /\b(?:lowerbound|upperbound)\b/.test(line)) continue;
    const wdl = line.match(/\bwdl (\d+) (\d+) (\d+)/);
    const value = Number(score[2]);
    const expected = wdl ? (Number(wdl[1]) + Number(wdl[2]) / 2) / 1000
      : score[1] === "mate" ? Number(value > 0) : 1 / (1 + Math.exp(-value / 180));
    return { score: { kind: score[1], value }, expected, moves: pv[1].split(" ").slice(0, 5) };
  }
  throw new Error("Stockfish did not return a variation.");
}

function variation(fen, engineMoves) {
  const chess = new Chess(fen);
  return engineMoves.map((move) => {
    const { san, from, to, captured, after } = chess.move(move);
    return { san, from, to, captured, fen: after };
  });
}

async function analyze(game, job) {
  const engine = openEngine();
  try {
    await engine.command("uci", "uciok");
    await engine.command("setoption name UCI_ShowWDL value true\nisready", "readyok");
    const history = game.chess.history({ verbose: true });
    const gameMoves = [];
    const points = [];
    for (const [ply, move] of history.entries()) {
      if (move.color === game.playerColor) {
        const best = await search(engine, gameMoves);
        if (best.moves[0] !== move.lan) {
          const played = await search(engine, gameMoves, move.lan);
          const loss = best.expected - played.expected;
          if (loss >= 0.045) {
            points.push({
              ply, loss,
              played: { score: played.score, line: variation(move.before, played.moves) },
              better: { score: best.score, line: variation(move.before, best.moves) },
            });
          }
        }
        job.checked += 1;
      }
      gameMoves.push(move.lan);
    }
    job.points = points.sort((first, second) => second.loss - first.loss).slice(0, 5)
      .sort((first, second) => first.ply - second.ply);
    job.status = "complete";
  } finally {
    engine.close();
  }
}

export function gameAnalysis(game, start = false) {
  let job = jobs.get(game.id);
  if (!start || (job && job.status !== "error")) return job ?? { status: "idle" };
  if (!game.outcome) throw new GameError(409, "Analysis is available after the game ends.");
  if ([...jobs.values()].some((entry) => entry.status === "running")) {
    throw new GameError(409, "Another game is being analyzed. Try again shortly.");
  }
  if (jobs.size >= 12) jobs.delete(jobs.keys().next().value);
  job = { status: "running", checked: 0, total: game.playerColor === "w" ? Math.ceil(game.ply / 2) : Math.floor(game.ply / 2) };
  jobs.set(game.id, job);
  void analyze(game, job).catch((error) => {
    console.error("Game analysis:", error.message);
    job.status = "error";
  });
  return job;
}
