import { byId, colorName, element, files, moveRows, openReview, pieceNames, pieces, refreshReview } from "/review.js";

const board = document.querySelector("#board");
const status = document.querySelector("#connection");
const turn = document.querySelector("#turn");
const moves = document.querySelector("#moves");
const notation = document.querySelector("#notation");
const playButton = document.querySelector("#play-button");
const newGame = document.querySelector("#new-game");
const errorText = document.querySelector("#error");
const promotion = document.querySelector("#promotion");
const setup = document.querySelector("#setup");
const cancelPremove = byId("cancel-premove");

const squares = [];
let state;
let selected;
let focusedIndex = 0;
let connected = false;
let busy = false;
let pendingPromotion;
let agent = {};
let testRequestedAt = 0;
let drag;
let premove;
let premoveMessage = "";

for (let index = 0; index < 64; index += 1) {
  const square = element("button", `square ${(Math.floor(index / 8) + index % 8) % 2 ? "dark" : "light"}`);
  square.type = "button";
  square.tabIndex = index === 0 ? 0 : -1;
  square.setAttribute("aria-label", "Loading");
  square.addEventListener("click", () => selectSquare(square.dataset.square));
  square.addEventListener("focus", () => {
    squares[focusedIndex].tabIndex = -1;
    focusedIndex = index;
    square.tabIndex = 0;
  });
  board.append(square);
  squares.push(square);
}

board.addEventListener("keydown", (event) => {
  const row = Math.floor(focusedIndex / 8);
  const column = focusedIndex % 8;
  const offsets = {
    ArrowLeft: column > 0 ? -1 : 0,
    ArrowRight: column < 7 ? 1 : 0,
    ArrowUp: row > 0 ? -8 : 0,
    ArrowDown: row < 7 ? 8 : 0,
  };
  if (Object.hasOwn(offsets, event.key)) {
    event.preventDefault();
    squares[focusedIndex + offsets[event.key]].focus();
  }
  if (event.key === "Escape" && (drag || selected || premove)) {
    event.preventDefault();
    clearPremove();
  }
});

function playerCanMove() {
  return connected && !busy && state && !state.outcome && state.turn === state.playerColor;
}

function playerCanQueue() {
  return connected && !busy && state && !state.outcome && state.turn === state.agentColor;
}

function cellAt(square) {
  return state.board[8 - Number(square[1])][files.indexOf(square[0])];
}

function canQueueMove(from, to) {
  if (!from || from === to) return false;
  const piece = cellAt(from);
  if (piece?.color !== state.playerColor || cellAt(to)?.color === piece.color) return false;
  const dx = files.indexOf(to[0]) - files.indexOf(from[0]);
  const dy = Number(to[1]) - Number(from[1]);
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  const diagonal = x === y;
  const straight = x === 0 || y === 0;
  switch (piece.type) {
    case "p": {
      const forward = piece.color === "w" ? 1 : -1;
      const home = piece.color === "w" ? "2" : "7";
      return (x <= 1 && dy === forward) || (x === 0 && dy === 2 * forward && from[1] === home);
    }
    case "n": return x * y === 2;
    case "b": return diagonal;
    case "r": return straight;
    case "q": return diagonal || straight;
    case "k": {
      if (x <= 1 && y <= 1) return true;
      const home = piece.color === "w" ? "1" : "8";
      const right = dx > 0 ? "k" : "q";
      return from === `e${home}` && y === 0 && x === 2
        && state.fen.split(" ")[2].includes(piece.color === "w" ? right.toUpperCase() : right);
    }
    default: return false;
  }
}

function renderPlayer(id, label, color) {
  const box = document.querySelector(id);
  const icon = element("span", "player-icon", color === "w" ? "♔" : "♚");
  icon.setAttribute("aria-hidden", "true");
  const identity = element("div");
  identity.append(element("span", "player-name", label), element("span", "player-color", colorName(color)));
  const captures = state.history.filter((move) => move.color === color && move.captured);
  const captured = element("span", "captures", captures.map(({ captured }) => pieces[captured]).join(" "));
  if (captures.length) captured.setAttribute("aria-label", `Captured ${captures.map(({ captured }) => pieceNames[captured]).join(", ")}`);
  box.replaceChildren(icon, identity, captured);
}

function renderBoard(canMove, canQueue) {
  const rotated = state.playerColor === "b";
  const last = state.history.at(-1);
  const destinations = new Set(canMove ? state.legalMoves.filter(({ from }) => from === selected).map(({ to }) => to) : []);
  const sources = new Set(canMove ? state.legalMoves.map(({ from }) => from) : []);
  squares.forEach((button, index) => {
    const row = Math.floor(index / 8);
    const column = index % 8;
    const file = files[rotated ? 7 - column : column];
    const rank = rotated ? row + 1 : 8 - row;
    const square = file + rank;
    const cell = cellAt(square);
    button.dataset.square = square;
    button.setAttribute("aria-label", cell ? `${square}, ${colorName(cell.color)} ${pieceNames[cell.type]}` : square);
    button.setAttribute("aria-pressed", String(square === selected));
    button.classList.toggle("selected", square === selected);
    button.classList.toggle("draggable", sources.has(square) || (canQueue && cell?.color === state.playerColor));
    button.classList.toggle("target", destinations.has(square));
    button.classList.toggle("capture", destinations.has(square) && Boolean(cell));
    button.classList.toggle("premove", square === premove?.from || square === premove?.to);
    button.classList.toggle("drag-source", Boolean(drag?.ghost) && square === drag.from);
    button.classList.toggle("last", square === last?.from || square === last?.to);
    button.classList.toggle("checked", state.check && cell?.type === "k" && cell.color === state.turn);
    button.replaceChildren();
    if (cell) button.append(element("span", `piece${cell.color === "w" ? " white" : ""}`, pieces[cell.type]));
    if (column === 0) button.append(element("span", "rank", String(rank)));
    if (row === 7) button.append(element("span", "file", file));
  });
}

function setText(id, value) {
  const node = byId(id);
  if (node.textContent !== value) node.textContent = value;
}

function renderAgent() {
  const fresh = agent.lastSeenAt && Date.now() - agent.lastSeenAt < 45_000;
  let label = "No agent check-in yet";
  if (agent.lastSeenAt) {
    const time = new Date(agent.lastSeenAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (!fresh) label = `Agent inactive · Last seen ${time}`;
    else if (!state?.outcome && state?.turn === state?.playerColor && agent.activity === "wait") label = "Agent is waiting for your move";
    else if (!state?.outcome && state?.turn === state?.agentColor && agent.activity !== "test") label = "Agent checked in · Its turn";
    else label = `Agent checked in at ${time}`;
  }
  setText("agent-status", label);
  if (agent.testedAt && agent.testedAt >= testRequestedAt) {
    const time = new Date(agent.testedAt).toLocaleTimeString();
    setText("test-status", `Connection verified at ${time}.`);
  } else if (testRequestedAt) {
    setText("test-status", "Waiting for your agent to call test_connection.");
  } else {
    setText("test-status", "Waiting for a test from your agent.");
  }
  if (state && !state.outcome && state.turn === state.agentColor) {
    setText("hint", !connected ? "Waiting for the board to reconnect." : fresh && agent.activity !== "test"
      ? "Queue a premove while the agent thinks."
      : "Send the play prompt or resume your agent session. You can queue a premove while you wait.");
  }
}

function render() {
  setText("connection", connected ? "Board live" : "Board reconnecting");
  status.classList.toggle("live", connected);
  if (!state) {
    renderAgent();
    return;
  }
  board.setAttribute("aria-busy", "false");
  const canMove = Boolean(playerCanMove());
  const yourTurn = state.turn === state.playerColor;
  renderBoard(canMove, Boolean(playerCanQueue()));
  cancelPremove.hidden = !premove;
  setText("premove-status", premove ? `Premove queued: ${premove.from} → ${premove.to}${premove.promotion ? ` (${pieceNames[premove.promotion]})` : ""}.` : premoveMessage);
  notation.disabled = !canMove;
  playButton.disabled = !canMove;
  newGame.disabled = busy || !connected;
  byId("resign").disabled = busy || !connected || Boolean(state.outcome);
  byId("resign").hidden = Boolean(state.outcome);
  byId("review-game").hidden = !state.outcome;
  byId("live-pgn").hidden = !state.history.length && !state.outcome;
  byId("live-pgn").href = `/api/games/${state.id}/pgn`;

  if (state.outcome) {
    setText("turn", state.outcome.winner ? `${colorName(state.outcome.winner)} wins` : "Draw");
    setText("hint", state.outcome.reason);
  } else if (yourTurn) {
    setText("turn", state.check ? "Your turn · Check" : "Your turn");
    setText("hint", "Tap a piece and its destination, or drag it to move.");
  } else {
    setText("turn", state.check ? "Agent’s turn · Check" : "Agent’s turn");
  }
  renderAgent();
}

function applyState(next) {
  if (state?.version === next.version) return;
  const newPosition = state?.id !== next.id;
  state = next;
  endDrag();
  selected = undefined;
  premoveMessage = "";
  if (newPosition || state.outcome) premove = undefined;
  if (promotion.open) promotion.close("");
  if (newPosition) {
    notation.value = "";
    document.querySelector("#color").value = state.playerColor;
  }
  renderPlayer("#opponent", "AI agent", state.agentColor);
  renderPlayer("#player", "You", state.playerColor);
  moves.replaceChildren(...moveRows(state.history, (ply) => void openReview(state.id, ply)));
  moves.scrollTop = moves.scrollHeight;
  refreshReview(state.id);
}

async function request(path, body) {
  if (path !== "player-move") premove = undefined;
  busy = true;
  errorText.textContent = "";
  render();
  try {
    const response = await fetch(`/api/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    notation.value = "";
  } catch (error) {
    errorText.textContent = error.name === "TypeError" || error.name === "TimeoutError"
      ? "The board server is unavailable. Try again when it reconnects."
      : error.message;
  } finally {
    busy = false;
    render();
    submitPremove();
  }
}

function play(move, version = state.version) {
  return request("player-move", { move, version });
}

function submitPremove() {
  if (!premove || !playerCanMove()) return;
  const { from, to, promotion, ply } = premove;
  premove = undefined;
  if (state.history.length === ply + 1
    && state.legalMoves.some((move) => move.from === from && move.to === to && move.promotion === promotion)) {
    void play(from + to + (promotion ?? ""), state.version);
  } else {
    premoveMessage = "Premove canceled. That move is no longer available.";
    render();
  }
}

function queueMove(from, to, promotion) {
  premove = { from, to, promotion, ply: state.history.length };
  premoveMessage = "";
  selected = undefined;
  render();
}

function clearPremove() {
  if (premove) premoveMessage = "Premove canceled.";
  premove = undefined;
  selected = undefined;
  endDrag();
  render();
}

function tryMove(from, to) {
  const queue = Boolean(playerCanQueue());
  const option = playerCanMove() && state.legalMoves.find((move) => move.from === from && move.to === to);
  if (!option && !(queue && canQueueMove(from, to))) return false;
  const promotes = queue ? cellAt(from).type === "p" && (to[1] === "8" || to[1] === "1") : option.promotion;
  if (promotes) {
    pendingPromotion = { from, to, queue, version: state.version };
    promotion.returnValue = "";
    promotion.showModal();
  } else if (queue) {
    queueMove(from, to);
  } else {
    void play(from + to);
  }
  return true;
}

function selectSquare(square) {
  if (!playerCanMove() && !playerCanQueue()) return;
  errorText.textContent = "";
  if (tryMove(selected, square)) return;
  const canSelect = playerCanQueue() ? cellAt(square)?.color === state.playerColor : state.legalMoves.some(({ from }) => from === square);
  selected = selected !== square && canSelect ? square : undefined;
  render();
}

function endDrag(snapBack = false) {
  if (!drag) return;
  const { pointerId, ghost, source, hover } = drag;
  drag = undefined;
  source.classList.remove("drag-source");
  hover?.classList.remove("drag-hover", "drag-valid");
  board.classList.remove("dragging");
  if (board.hasPointerCapture(pointerId)) board.releasePointerCapture(pointerId);
  if (!ghost) return;
  if (snapBack && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const bounds = source.getBoundingClientRect();
    const animation = ghost.animate({
      left: `${bounds.x + bounds.width / 2}px`, top: `${bounds.y + bounds.height / 2}px`, opacity: 0,
    }, { duration: 140, easing: "ease-out" });
    animation.finished.then(() => ghost.remove(), () => ghost.remove());
  } else {
    ghost.remove();
  }
}

function squareUnderPointer(event) {
  return document.elementFromPoint(event.clientX, event.clientY)?.closest("#board .square");
}

board.addEventListener("pointerdown", (event) => {
  const source = event.target.closest(".draggable");
  if (!source || event.button !== 0 || !event.isPrimary || (!playerCanMove() && !playerCanQueue())) return;
  drag = { source, from: source.dataset.square, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  source.setPointerCapture(event.pointerId);
});

board.addEventListener("pointermove", (event) => {
  if (drag?.pointerId !== event.pointerId) return;
  if (event.pointerType === "mouse" && !(event.buttons & 1)) {
    endDrag();
    return;
  }
  if (!drag.ghost) {
    const threshold = event.pointerType === "touch" ? 7 : 4;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < threshold) return;
    board.setPointerCapture(event.pointerId);
    const original = drag.source.querySelector(".piece");
    drag.ghost = element("span", `${original.className} drag-ghost`, original.textContent);
    drag.ghost.setAttribute("aria-hidden", "true");
    drag.ghost.style.fontSize = getComputedStyle(original).fontSize;
    document.body.append(drag.ghost);
    board.classList.add("dragging");
    selected = drag.from;
    renderBoard(Boolean(playerCanMove()), Boolean(playerCanQueue()));
  }
  drag.ghost.style.left = `${event.clientX}px`;
  drag.ghost.style.top = `${event.clientY - (event.pointerType === "touch" ? 18 : 0)}px`;
  const hover = squareUnderPointer(event);
  if (hover === drag.hover) return;
  drag.hover?.classList.remove("drag-hover", "drag-valid");
  drag.hover = hover;
  if (!hover || hover === drag.source) return;
  hover.classList.add("drag-hover");
  const valid = playerCanQueue() ? canQueueMove(drag.from, hover.dataset.square) : hover.classList.contains("target");
  hover.classList.toggle("drag-valid", valid);
});

board.addEventListener("pointerup", (event) => {
  if (drag?.pointerId !== event.pointerId) return;
  const { ghost, from } = drag;
  const destination = ghost && squareUnderPointer(event)?.dataset.square;
  const valid = destination && (playerCanQueue() ? canQueueMove(from, destination)
    : playerCanMove() && state.legalMoves.some(({ from: source, to }) => source === from && to === destination));
  endDrag(Boolean(ghost) && !valid);
  if (!valid) return;
  errorText.textContent = "";
  tryMove(from, destination);
});
board.addEventListener("pointercancel", () => endDrag());
board.addEventListener("lostpointercapture", (event) => {
  if (event.target === board && event.pointerId === drag?.pointerId) endDrag();
});

promotion.addEventListener("close", () => {
  const pending = pendingPromotion;
  pendingPromotion = undefined;
  if (!promotion.returnValue || !pending || pending.version !== state.version) return;
  const { from, to, queue, version } = pending;
  if (queue && playerCanQueue()) queueMove(from, to, promotion.returnValue);
  else if (!queue && playerCanMove()) void play(from + to + promotion.returnValue, version);
});

cancelPremove.addEventListener("click", clearPremove);

document.querySelector("#move-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (playerCanMove() && notation.value.trim()) void play(notation.value);
});

newGame.addEventListener("click", () => {
  void request("new", { playerColor: document.querySelector("#color").value });
});

byId("resign").addEventListener("click", () => {
  if (window.confirm("Resign this game?")) void request("resign", { version: state.version });
});
byId("review-game").addEventListener("click", () => void openReview(state.id));

byId("setup-button").addEventListener("click", async () => {
  setup.showModal();
  try {
    const response = await fetch("/api/setup", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error();
    const { mcpPath, port } = await response.json();
    const env = port !== 3210 ? { VSCHESS_PORT: String(port) } : undefined;
    const quotedPath = "'" + mcpPath.replaceAll("'", "''") + "'";
    const options = env ? ` --env VSCHESS_PORT=${port}` : "";
    setText("mcp-command", `codex mcp add vschess${options} -- node ${quotedPath}`);
    setText("mcp-config", JSON.stringify({ mcpServers: { vschess: { command: "node", args: [mcpPath], env } } }, null, 2));
  } catch {
    setText("mcp-command", "Could not load the command. Reopen setup once the board reconnects.");
  }
});

setup.addEventListener("click", async (event) => {
  const source = event.target.dataset.copy;
  if (!source) return;
  try {
    await navigator.clipboard.writeText(byId(source).textContent);
    if (source === "test-prompt") {
      testRequestedAt = Date.now();
      renderAgent();
    }
    setText("copy-status", source.endsWith("prompt") ? "Copied. Paste the prompt into your agent session." : "Copied.");
  } catch {
    byId(source).hidden = false;
    setText("copy-status", "Select the text to copy it manually.");
  }
});

const events = new EventSource("/api/events");
events.onmessage = (event) => {
  connected = true;
  applyState(JSON.parse(event.data));
  render();
  submitPremove();
};
events.onerror = () => {
  connected = false;
  clearPremove();
};
events.addEventListener("agent", (event) => {
  agent = JSON.parse(event.data);
  renderAgent();
});
events.addEventListener("review-updated", (event) => refreshReview(JSON.parse(event.data).id));
setInterval(renderAgent, 5000);
