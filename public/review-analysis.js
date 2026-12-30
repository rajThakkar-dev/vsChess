export async function analyzeGame(id, signal, onProgress) {
  const url = `/api/games/${id}/analysis`;
  const requestSignal = () => AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  let response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    signal: requestSignal(),
  });
  while (true) {
    const job = await response.json();
    if (!response.ok) throw new Error(job.error);
    if (job.status === "complete") return job.points;
    if (job.status !== "running") throw new Error("Analysis could not finish. Try again.");
    onProgress(job);
    await new Promise((resolve) => setTimeout(resolve, 450));
    response = await fetch(url, { signal: requestSignal() });
  }
}

export function scoreLabel({ kind, value }) {
  if (kind === "mate") return value > 0 ? `Mate in ${value}` : `Mated in ${Math.abs(value)}`;
  return `${value > 0 ? "+" : ""}${(value / 100).toFixed(2)}`;
}

export function arrow(move, kind, rotated) {
  const coordinates = (square) => {
    const x = "abcdefgh".indexOf(square[0]);
    const y = 8 - Number(square[1]);
    return rotated ? [7 - x, 7 - y] : [x, y];
  };
  const [x, y] = coordinates(move.from);
  const [toX, toY] = coordinates(move.to);
  const line = document.createElement("span");
  line.className = `review-arrow ${kind}`;
  line.setAttribute("aria-hidden", "true");
  line.style.left = `${(x + 0.5) * 12.5}%`;
  line.style.top = `${(y + 0.5) * 12.5}%`;
  line.style.width = `${Math.hypot(toX - x, toY - y) * 12.5 + 2}%`;
  line.style.rotate = `${Math.atan2(toY - y, toX - x)}rad`;
  return line;
}
