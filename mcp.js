import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { origin } from "./config.js";

const server = new McpServer({ name: "vschess", version: "1.0.0" });

async function gameRequest(path, { body, signal } = {}) {
  try {
    const response = await fetch(`${origin}/api/${path}`, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
      ...(body && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    const data = await response.json();
    if (!response.ok) return { content: [{ type: "text", text: data.error }], isError: true };
    if (!data.board) return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
    const { board, history, legalMoves, lastAgentMoveAt, ...position } = data;
    const summary = {
      ...position,
      history: history.map(({ san }) => san),
      legalMoves: legalMoves?.map(({ san }) => san) ?? [],
    };
    return { content: [{ type: "text", text: JSON.stringify(summary) }], structuredContent: summary };
  } catch {
    return {
      isError: true,
      content: [{ type: "text", text: `Could not reach the local board at ${origin}. Start it with npm start.` }],
    };
  }
}

server.registerTool("test_connection", {
  description: "Verify the connection to the vsChess board and report the result on the setup screen. Does not make a move.",
  annotations: { readOnlyHint: true, openWorldHint: false },
}, () => gameRequest("agent-state", { body: { activity: "test" } }));

server.registerTool("get_game", {
  description: "Read the live chess position, turn, your color, move history, and legal moves. Colors are w (White) and b (Black).",
  annotations: { readOnlyHint: true, openWorldHint: false },
}, () => gameRequest("agent-state", { body: { activity: "read" } }));

server.registerTool("play_move", {
  description: "Play one move as the agent and display it on the user's board. Call get_game first and play only when turn equals agentColor and outcome is null.",
  inputSchema: {
    version: z.string().describe("Position version from the latest get_game response."),
    move: z.string().max(20).describe("A legal SAN or coordinate move, such as Nf3, e2e4, or e7e8q."),
  },
  annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, (body) => gameRequest("agent-move", { body }));

server.registerTool("wait_for_turn", {
  description: "Wait up to 20 seconds for your turn or the game to end. The result contains the latest position even on timeout. Use while playing if the board is waiting for the human.",
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async ({ signal }) => {
  const deadline = Date.now() + 20_000;
  let result = await gameRequest("agent-state", { body: { activity: "wait" }, signal });
  const gameId = result.structuredContent?.id;
  while (true) {
    const position = result.structuredContent;
    if (result.isError) return result;
    if (position.id !== gameId) {
      return { isError: true, content: [{ type: "text", text: "A new game started. Ask the player before joining it." }] };
    }
    if (position.outcome || Date.now() >= deadline) return result;
    if (position.turn === position.agentColor) {
      return gameRequest("agent-state", { body: { activity: "read", gameId }, signal });
    }
    await delay(750, undefined, { signal });
    result = await gameRequest("game", { signal });
  }
});

server.registerTool("get_review", {
  description: "Read a finished game for post-game coaching. Includes PGN, ordered moves, and starting FEN. Pass a ply (number of half-moves from the start) to also see that position's FEN and legal moves.",
  inputSchema: { gameId: z.uuid(), ply: z.number().int().nonnegative().optional() },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, ({ gameId, ply }) => gameRequest(`games/${gameId}/review${ply === undefined ? "" : `?ply=${ply}`}`));

server.registerTool("publish_review", {
  description: "Save coaching notes for a finished game. A ply counts half-moves from the start (ply 0 is the initial position). Explain what mattered in the position after that ply. An optional legal tryMove lets the player practice the suggestion.",
  inputSchema: {
    gameId: z.uuid(),
    notes: z.array(z.object({
      ply: z.number().int().nonnegative(),
      title: z.string().trim().min(1).max(80),
      explanation: z.string().trim().min(1).max(650),
      tryMove: z.string().trim().min(1).max(20).optional(),
    })).min(1).max(3),
  },
  annotations: { destructiveHint: false, openWorldHint: false },
}, ({ gameId, notes }) => gameRequest(`games/${gameId}/review`, { body: { notes } }));

await server.connect(new StdioServerTransport());
