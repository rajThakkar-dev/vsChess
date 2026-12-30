# vsChess

Play a game of chess in your browser against an AI agent connected through the Model Context Protocol. The browser and the agent share the same position. When either side makes a legal move, the board updates live.

## Start the board

Install Node.js 20 or later, then run these commands from the project folder.

```sh
npm ci
npm start
```

Open [the local board](http://127.0.0.1:3210). You start as White. To let the agent move first, select **Play as Black** under **New game** and click **Start**.

## Connect the agent

Click **Connect an agent** on the board. It shows the Codex command and the JSON configuration for clients that launch a local **stdio** MCP server. For example, the configuration for this workspace is:

```json
{
  "mcpServers": {
    "vschess": {
      "command": "node",
      "args": ["C:\\Raj\\vsChess\\mcp.js"]
    }
  }
}
```

For Codex, run the following in PowerShell and start a new session if needed.

```powershell
codex mcp add vschess -- node C:\Raj\vsChess\mcp.js
```

Start a fresh agent session after registering the server. Click **Test connection** and send the copied prompt. The setup dialog shows when the agent calls the test tool successfully. Then click **Copy play prompt** and send it to the same agent. Keep its session active during play and approve MCP calls if your client prompts you.

**Board live** tracks the browser connection. The game panel separately shows recent agent activity. If the agent goes more than 45 seconds without checking in, the board shows its last check-in time.

## Play, save, and review

- Click or tap a piece and its destination, drag a piece, use the arrow keys and Enter, or enter a move in SAN or coordinate notation.
- Moves and results are saved to `data/games.json` on this computer. Restart the board server to reopen the current game. Starting a new game keeps played games in **Saved games**, where you can review them or export PGN.
- Click a move in the live history to open its position on a separate review board. Use the move list or navigation buttons to step through the game. Use **Resign** to end the live game and record the result.
- Click **Review game** after the game ends. Stockfish runs locally and picks up to five turning points from your moves. **Compare** draws both moves on the board. **Played** and **Engine** let you step through the two lines, and **Try it** lets you make a move on the review board. The game record stays the same.
- Open **Agent notes** for optional commentary from a connected agent. Published notes appear alongside the engine review.

One live game is shared by local tabs and MCP clients. If port 3210 is in use, set `VSCHESS_PORT` to a free port for both processes. To use a separate save file, set `VSCHESS_DATA_FILE` on the board server before starting it. Use a distinct save file for each concurrently running board server.

Automatic review uses the local single-threaded lite build of [Stockfish.js](https://github.com/nmrugg/stockfish.js/tree/v19.0.2), distributed under GPL-3.0.

| MCP tool | Behavior |
| --- | --- |
| `test_connection` | Reports a successful check-in on the setup screen without making a move. |
| `get_game` | Returns whose turn it is, the agent's color, FEN, move history, legal moves, and the current position version. |
| `play_move` | Accepts SAN or a coordinate move and the current position version. Validates turn and legality and updates all open boards. |
| `wait_for_turn` | Waits up to about 20 seconds for the agent's turn or a game result. The agent can call it again after a timeout. |
| `get_review` | Reads a game's PGN and move history. Passing a ply also returns the FEN and legal moves at that position. |
| `publish_review` | Saves up to three coaching notes for a finished game. Suggested practice moves are checked for legality. |
