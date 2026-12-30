import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Game, GameError } from "./game.js";
import { GameStore } from "./game-store.js";
import { gameAnalysis } from "./analysis.js";
import { host, origin, port } from "./config.js";

const store = new GameStore();
let agent = { lastSeenAt: null, testedAt: null, activity: null };
const mcpPath = fileURLToPath(new URL("./mcp.js", import.meta.url));
const listeners = new Set();
const assets = new Map(await Promise.all([
  ["/", "./public/index.html", "text/html; charset=utf-8"],
  ["/styles.css", "./public/styles.css", "text/css; charset=utf-8"],
  ["/app.js", "./public/app.js", "text/javascript; charset=utf-8"],
  ["/review.js", "./public/review.js", "text/javascript; charset=utf-8"],
  ["/review-analysis.js", "./public/review-analysis.js", "text/javascript; charset=utf-8"],
  ["/chess.js", "./node_modules/chess.js/dist/esm/chess.js", "text/javascript; charset=utf-8"],
].map(async ([path, file, type]) => [
  path, { type, body: await readFile(new URL(file, import.meta.url)) },
])));

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw new GameError(415, "Expected a JSON request.");
  }
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    body += chunk;
    if (body.length > 4096) {
      req.resume();
      throw new GameError(413, "Request too large.");
    }
  }
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new GameError(400, "Expected a JSON object.");
  }
}

function sendEvent(res, state, event = "message") {
  if (res.writableLength > 64 * 1024) {
    res.destroy();
    return;
  }
  res.write(`event: ${event}\ndata: ${JSON.stringify(state)}\n\n`);
}

function broadcast(state, event) {
  for (const listener of listeners) sendEvent(listener, state, event);
}

function checkIn(activity) {
  const now = Date.now();
  agent = { ...agent, activity, lastSeenAt: now };
  if (activity === "test") agent.testedAt = now;
  broadcast(agent, "agent");
}

const server = createServer(async (req, res) => {
  if (req.headers.host !== `${host}:${port}` || (req.headers.origin && req.headers.origin !== origin)) {
    return json(res, 403, { error: "Use the local vsChess address." });
  }
  try {
    const { pathname: path, searchParams } = new URL(req.url, origin);
    const gameRoute = path.match(/^\/api\/games\/([0-9a-f-]{36})\/(review|pgn|analysis)$/);
    if (req.method === "GET") {
      if (path === "/api/game") return json(res, 200, store.current.snapshot());
      if (path === "/api/games") return json(res, 200, store.list());
      if (path === "/api/setup") return json(res, 200, { mcpPath, port });
      if (gameRoute) {
        const game = store.find(gameRoute[1]);
        if (gameRoute[2] === "analysis") return json(res, 200, gameAnalysis(game));
        if (gameRoute[2] === "review") {
          if (!searchParams.has("ply")) return json(res, 200, game.review());
          const ply = Number(searchParams.get("ply"));
          const position = game.positionAt(ply);
          return json(res, 200, { ply, fen: position.fen(), legalMoves: position.moves() });
        }
        res.writeHead(200, {
          "Content-Type": "application/x-chess-pgn",
          "Content-Disposition": `attachment; filename="vschess-${game.id}.pgn"`,
        });
        return res.end(game.pgn());
      }
      if (path === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        listeners.add(res);
        res.on("close", () => listeners.delete(res));
        sendEvent(res, store.current.snapshot());
        sendEvent(res, agent, "agent");
        return;
      }
      const asset = assets.get(path);
      if (asset) {
        res.writeHead(200, { "Content-Type": asset.type, "X-Content-Type-Options": "nosniff" });
        return res.end(asset.body);
      }
    }
    if (req.method === "POST" && gameRoute?.[2] === "analysis") {
      await readJson(req);
      return json(res, 202, gameAnalysis(store.find(gameRoute[1]), true));
    }
    if (req.method === "POST" && path === "/api/agent-state") {
      const { activity, gameId } = await readJson(req);
      if (!["test", "read", "wait"].includes(activity)) throw new GameError(400, "Unknown agent activity.");
      if (gameId && gameId !== store.current.id) throw new GameError(409, "A new game started.");
      checkIn(activity);
      return json(res, 200, activity === "test" ? { connected: true } : store.current.snapshot());
    }
    if (req.method === "POST" && gameRoute?.[2] === "review") {
      const { notes } = await readJson(req);
      const game = store.find(gameRoute[1]);
      game.saveNotes(notes);
      store.commit(game);
      broadcast({ id: game.id }, "review-updated");
      return json(res, 200, { saved: game.notes.length, gameId: game.id });
    }
    if (req.method === "POST" && ["/api/new", "/api/player-move", "/api/agent-move", "/api/resign"].includes(path)) {
      const body = await readJson(req);
      const game = new Game(store.current.record());
      if (path === "/api/new") game.reset(body.playerColor);
      else if (path === "/api/resign") game.resign(body.version);
      else game.play(path === "/api/player-move" ? "player" : "agent", body);
      store.commit(game, game.id);
      if (path === "/api/agent-move") checkIn("move");
      const state = game.snapshot();
      broadcast(state);
      return json(res, 200, state);
    }
    return json(res, 404, { error: "Route not found." });
  } catch (error) {
    if (error instanceof GameError) return json(res, error.status, { error: error.message });
    console.error(error);
    return json(res, 500, { error: "The game server encountered an error." });
  }
});

setInterval(() => {
  for (const listener of listeners) {
    if (listener.writableLength > 64 * 1024) listener.destroy();
    else listener.write(": keepalive\n\n");
  }
}, 15_000).unref();

server.listen(port, host, () => console.log(`vsChess is running at ${origin}`));
