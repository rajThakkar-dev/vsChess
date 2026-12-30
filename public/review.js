import { Chess } from "/chess.js";
import { analyzeGame, arrow, scoreLabel } from "/review-analysis.js";

export const files = "abcdefgh";
export const pieces = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
export const pieceNames = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };
export const colorName = (color) => color === "w" ? "White" : "Black";
export const byId = (id) => document.getElementById(id);

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function moveRows(history, onSelect, currentPly) {
  const rows = [];
  for (let index = 0; index < history.length; index += 2) {
    const row = element("div", "move-row");
    row.append(element("span", "move-number", `${index / 2 + 1}.`));
    history.slice(index, index + 2).forEach(({ san }, offset) => {
      const ply = index + offset + 1;
      const move = element("button", "move-entry", san);
      move.type = "button";
      move.dataset.ply = ply;
      move.setAttribute("aria-label", `Review move ${Math.ceil(ply / 2)}, ${ply % 2 ? "White" : "Black"}, ${san}`);
      if (ply === currentPly) move.setAttribute("aria-current", "step");
      move.addEventListener("click", () => onSelect(ply));
      row.append(move);
    });
    rows.push(row);
  }
  return rows.length ? rows : [element("p", "", "No moves yet")];
}

const review = byId("review");
const library = byId("library");
const moveList = byId("review-moves");
const status = byId("review-status");
const practice = byId("practice");
const practiceStatus = byId("practice-status");
const practiceMove = byId("practice-move");
const navigation = [
  [byId("review-first"), () => 0, () => ply === 0],
  [byId("review-prev"), () => ply - 1, () => ply === 0],
  [byId("review-next"), () => ply + 1, () => ply === game.history.length],
  [byId("review-last"), () => game.history.length, () => ply === game.history.length],
];
let game;
let activeId;
let requestNumber = 0;
let ply = 0;
let trial;
let positions = [];
let analysisController;
let point;
let branch = "before";
let branchStep = 0;
let selected;
const reviewBoard = byId("review-board");
const pointList = byId("turning-points");
const branchButtons = ["before", "played", "better", "try"];

async function get(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Could not load the saved game data. Try again.");
  return response.json();
}

function resultText(outcome) {
  if (!outcome) return "Unfinished";
  return outcome.winner ? `${colorName(outcome.winner)} wins · ${outcome.reason}` : `Draw · ${outcome.reason}`;
}

async function loadLibrary() {
  const list = byId("game-list");
  list.replaceChildren(element("p", "hint", "Loading games…"));
  try {
    const games = await get("/api/games");
    list.replaceChildren(...games.map(({ id, playerColor, updatedAt, plies, outcome, current }) => {
      const row = element("div", "saved-game");
      const details = element("div");
      const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(updatedAt);
      details.append(
        element("p", "", current ? "Current game" : date),
        element("p", "", `${colorName(playerColor)} · ${plies} ${plies === 1 ? "ply" : "plies"} · ${resultText(outcome)}`),
      );
      const button = element("button", "button secondary", "Review");
      button.addEventListener("click", () => {
        library.close();
        void openReview(id);
      });
      row.append(details, button);
      return row;
    }));
  } catch (error) {
    list.replaceChildren(element("p", "error", error.message));
  }
}

export async function openReview(id, targetPly) {
  analysisController?.abort();
  pointList.replaceChildren();
  byId("analysis-status").textContent = "";
  byId("analysis-progress").hidden = true;
  byId("analyze-game").hidden = false;
  byId("point-explanation").hidden = true;
  point = undefined;
  activeId = id;
  if (!review.open) review.showModal();
  byId("review-content").hidden = true;
  status.textContent = "Loading game…";
  await loadReview(id, targetPly);
  if (activeId === id && game?.id === id && game.outcome && targetPly === undefined && review.open) void startAnalysis();
}

async function loadReview(id, targetPly) {
  const request = ++requestNumber;
  try {
    const loaded = await get(`/api/games/${id}/review`);
    if (request !== requestNumber || !review.open) return;
    const chess = new Chess(loaded.startingFen);
    positions = [chess.fen(), ...loaded.history.map(({ san }) => chess.move(san).after)];
    game = loaded;
    byId("review-pgn").href = `/api/games/${id}/pgn`;
    byId("coaching").hidden = !game.outcome;
    byId("analysis-panel").hidden = !game.outcome;
    byId("coach-status").textContent = "";
    byId("coach-hint").textContent = game.notes.length
      ? "Select a turning point to explore it."
      : "Send the review prompt to your agent to get up to three turning points.";
    byId("coach-notes").replaceChildren(...game.notes.map((note) => {
      const card = element("details", "coach-note");
      const button = element("button", "button secondary", note.tryMove ? "Open practice position" : "Show position");
      button.addEventListener("click", () => {
        goTo(note.ply);
        if (note.tryMove) practiceMove.focus();
      });
      card.append(element("summary", "", note.title), element("p", "", note.explanation), button);
      return card;
    }));
    moveList.replaceChildren(...moveRows(game.history, goTo));
    byId("review-content").hidden = false;
    goTo(targetPly ?? game.history.length, Boolean(point && point.ply === targetPly));
  } catch (error) {
    if (request === requestNumber) status.textContent = error.message;
  }
}

function renderPosition() {
  const line = point?.[branch]?.line;
  const preview = line?.[branchStep];
  const position = new Chess(preview?.fen ?? positions[ply]);
  if (trial) position.move(trial.san);
  const last = preview ?? trial ?? game.history[ply - 1];
  const squares = position.board().flat();
  const rotated = game.playerColor === "b";
  const interactive = point && branch === "try" && !trial;
  const focusSquare = reviewBoard.contains(document.activeElement) ? document.activeElement.dataset.square : null;
  const legal = interactive ? position.moves({ verbose: true }) : [];
  const targets = new Set(legal.filter((move) => move.from === selected).map((move) => move.to));
  const tabSquare = focusSquare ?? selected ?? legal[0]?.from;
  if (rotated) squares.reverse();
  reviewBoard.replaceChildren(...squares.map((piece, index) => {
    const row = Math.floor(index / 8);
    const column = index % 8;
    const file = files[rotated ? 7 - column : column];
    const rank = rotated ? row + 1 : 8 - row;
    const square = file + rank;
    const tile = element(interactive ? "button" : "div", `square ${(row + column) % 2 ? "dark" : "light"}`);
    tile.classList.toggle("last", square === last?.from || square === last?.to);
    const label = piece ? `${square}, ${colorName(piece.color)} ${pieceNames[piece.type]}` : square;
    if (interactive) {
      tile.type = "button";
      tile.dataset.square = square;
      tile.tabIndex = square === tabSquare ? 0 : -1;
      tile.setAttribute("aria-label", label);
      tile.classList.toggle("selected", square === selected);
      tile.classList.toggle("target", targets.has(square));
      tile.classList.toggle("capture", targets.has(square) && Boolean(piece));
      tile.addEventListener("click", () => practiceSquare(square, legal));
    }
    if (piece) {
      const glyph = element("span", `piece${piece.color === "w" ? " white" : ""}`, pieces[piece.type]);
      if (interactive) glyph.setAttribute("aria-hidden", "true");
      else {
        glyph.setAttribute("role", "img");
        glyph.setAttribute("aria-label", label);
      }
      tile.append(glyph);
    }
    if (column === 0) tile.append(element("span", "rank", String(rank)));
    if (row === 7) tile.append(element("span", "file", file));
    return tile;
  }));
  if (interactive && focusSquare) reviewBoard.querySelector(`[data-square="${focusSquare}"]`)?.focus();
  const arrows = point && branch === "before" ? [
    arrow(point.played.line[0], "played", rotated),
    arrow(point.better.line[0], "better", rotated),
  ] : [];
  byId("review-arrows").replaceChildren(...arrows);
}

function goTo(target, keepPoint = false) {
  ply = target;
  if (!keepPoint) point = undefined;
  selected = undefined;
  trial = undefined;
  practiceMove.value = "";
  practiceStatus.textContent = "";
  practice.hidden = Boolean(point) || !game.notes.some((note) => note.ply === ply && note.tryMove);
  status.textContent = ply ? `After ${Math.ceil(ply / 2)}${ply % 2 ? "." : "…"} ${game.history[ply - 1].san} · ${resultText(game.outcome)}`
    : `Starting position · ${resultText(game.outcome)}`;
  for (const [button, , disabled] of navigation) button.disabled = disabled();
  for (const button of moveList.querySelectorAll("[data-ply]")) {
    if (Number(button.dataset.ply) === ply) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  }
  const activeMove = moveList.querySelector('[aria-current="step"]');
  if (activeMove) {
    const bounds = moveList.getBoundingClientRect();
    const activeBounds = activeMove.getBoundingClientRect();
    if (activeBounds.top < bounds.top) moveList.scrollTop -= bounds.top - activeBounds.top;
    if (activeBounds.bottom > bounds.bottom) moveList.scrollTop += activeBounds.bottom - bounds.bottom;
  } else {
    moveList.scrollTop = 0;
  }
  renderBranch();
}

async function startAnalysis() {
  const controller = new AbortController();
  analysisController?.abort();
  analysisController = controller;
  const progress = byId("analysis-progress");
  const message = byId("analysis-status");
  const button = byId("analyze-game");
  button.hidden = true;
  progress.hidden = false;
  progress.removeAttribute("value");
  message.textContent = "Starting Stockfish…";
  try {
    const points = await analyzeGame(game.id, controller.signal, ({ checked, total }) => {
      message.textContent = `Analyzing your moves · ${checked} of ${total}`;
      progress.max = total || 1;
      progress.value = checked;
    });
    if (controller.signal.aborted) return;
    message.textContent = points.length
      ? "Select a turning point to compare moves and play through both lines."
      : "Stockfish found no clear turning points in your moves at this search depth.";
    pointList.replaceChildren(...points.map((entry) => {
      const card = element("button", "point-card");
      card.type = "button";
      card.dataset.ply = entry.ply;
      const number = `${Math.floor(entry.ply / 2) + 1}${entry.ply % 2 ? "…" : "."}`;
      card.append(
        element("strong", "", `${number} ${entry.played.line[0].san}`),
        element("span", "", `Engine prefers ${entry.better.line[0].san}`),
      );
      card.addEventListener("click", () => selectPoint(entry));
      return card;
    }));
    if (points.length && !point && ply === game.history.length) selectPoint(points[0]);
  } catch (error) {
    if (controller.signal.aborted) return;
    message.textContent = error.message;
    button.textContent = "Retry analysis";
    button.hidden = false;
  } finally {
    if (!controller.signal.aborted) progress.hidden = true;
  }
}

function selectPoint(entry) {
  point = entry;
  branch = "before";
  goTo(entry.ply, true);
}

function changeBranch(next) {
  branch = next;
  branchStep = 0;
  trial = undefined;
  selected = undefined;
  byId("branch-feedback").textContent = "";
  renderBranch();
  if (next === "try") reviewBoard.querySelector('[tabindex="0"]')?.focus();
}

function renderBranch() {
  byId("review-branch").hidden = !point;
  byId("point-explanation").hidden = !point;
  byId("review-promotion").hidden = true;
  for (const card of pointList.children) {
    card.setAttribute("aria-pressed", String(Number(card.dataset.ply) === point?.ply));
  }
  if (point) {
    for (const name of branchButtons) byId(`branch-${name}`).setAttribute("aria-pressed", String(branch === name));
    const played = point.played;
    const better = point.better;
    const reply = played.line[1];
    let consequence = "";
    if (reply?.san.endsWith("#")) consequence = `After ${played.line[0].san}, the opponent can checkmate with ${reply.san}. `;
    else if (reply?.captured) consequence = `After ${played.line[0].san}, the engine reply ${reply.san} takes your ${pieceNames[reply.captured]}. `;
    byId("point-explanation").textContent = consequence
      + `Stockfish scores ${played.line[0].san} at ${scoreLabel(played.score)} and ${better.line[0].san} at ${scoreLabel(better.score)} from your side.`;
    const line = point[branch]?.line ?? [];
    byId("branch-line").replaceChildren(...line.map((move, index) => {
      const step = element("button", "button secondary", move.san);
      step.setAttribute("aria-pressed", String(index === branchStep));
      step.addEventListener("click", () => {
        branchStep = index;
        renderBranch();
        byId("branch-line").children[index]?.focus();
      });
      return step;
    }));
    if (branch === "before") {
      byId("branch-feedback").textContent = `Coral shows ${played.line[0].san}. Green shows ${better.line[0].san}.`;
    } else if (branch === "try" && !trial) {
      byId("branch-feedback").textContent = "Select a piece and a destination to try a move.";
    }
  }
  renderPosition();
}

function practiceSquare(square, legal) {
  const options = legal.filter((move) => move.from === selected && move.to === square);
  if (!options.length) {
    selected = legal.some((move) => move.from === square) && selected !== square ? square : undefined;
    renderBranch();
    return;
  }
  function play(move) {
    trial = move;
    const recommendation = point.better.line[0].san;
    byId("branch-feedback").textContent = move.san === recommendation
      ? `${move.san} matches the engine’s recommendation.`
      : `You tried ${move.san}. Choose Engine to see how ${recommendation} plays out.`;
    renderBranch();
    byId("branch-try").focus();
  }
  if (options.length === 1) {
    play(options[0]);
  } else {
    const choices = byId("review-promotion");
    choices.replaceChildren(...options.map((move) => {
      const button = element("button", "button secondary", pieceNames[move.promotion]);
      button.addEventListener("click", () => play(move));
      return button;
    }));
    choices.hidden = false;
    choices.firstElementChild.focus();
  }
}

reviewBoard.addEventListener("keydown", (event) => {
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };
  if (!Object.hasOwn(offsets, event.key) || !event.target.dataset.square) return;
  const buttons = [...reviewBoard.children];
  const index = buttons.indexOf(event.target);
  if ((event.key === "ArrowLeft" && index % 8 === 0) || (event.key === "ArrowRight" && index % 8 === 7)) return;
  const next = buttons[index + offsets[event.key]];
  event.preventDefault();
  if (!next) return;
  for (const button of buttons) button.tabIndex = button === next ? 0 : -1;
  next.focus();
});

for (const name of branchButtons) byId(`branch-${name}`).addEventListener("click", () => changeBranch(name));
byId("analyze-game").addEventListener("click", () => void startAnalysis());
review.addEventListener("close", () => analysisController?.abort());

practice.addEventListener("submit", (event) => {
  event.preventDefault();
  const chess = new Chess(positions[ply]);
  const note = game.notes.find((entry) => entry.ply === ply);
  try {
    trial = chess.move(practiceMove.value.trim());
    practiceStatus.textContent = trial.san === note.tryMove
      ? `${trial.san} matches the agent’s suggestion.`
      : `You tried ${trial.san}. The agent suggested ${note.tryMove}.`;
    renderPosition();
  } catch {
    practiceStatus.textContent = "That move is illegal from this position.";
  }
});

byId("coach-prompt").addEventListener("click", async () => {
  const prompt = `Review my finished vsChess game ${game.id}. Call get_review with this gameId, then publish_review for the same game with one to three turning points. For each, give the ply, a short title, and an explanation of what mattered. Include a legal tryMove in at least one position if possible. Do not play any moves in the live game.`;
  try {
    await navigator.clipboard.writeText(prompt);
    byId("coach-status").textContent = "Copied. Send the prompt to your agent.";
  } catch {
    byId("coach-status").textContent = prompt;
  }
});

for (const [button, target] of navigation) button.addEventListener("click", () => goTo(target()));

byId("library-button").addEventListener("click", () => {
  library.showModal();
  void loadLibrary();
});

export function refreshReview(id) {
  if (review.open && activeId === id && game?.id === id) void loadReview(id, ply);
  if (library.open) void loadLibrary();
}
