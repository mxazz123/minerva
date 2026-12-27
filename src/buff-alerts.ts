import { followView } from "./shell";

type Icon = { rgba: string; seconds: number | null };
const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d")!;
const tile = document.createElement("canvas");

followView<Icon[]>("buff-alerts-state", "page_view", (icons) => {
  if (!icons.length) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const side = Math.sqrt(atob(icons[0].rgba).length / 4);
  const size = side * 1.5;
  const stride = size + Math.floor(side / 8);
  canvas.width = stride * (icons.length - 1) + size;
  canvas.height = size;
  tile.width = tile.height = side;
  ctx.imageSmoothingEnabled = false;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.font = `900 ${size * 0.46}px Arial, sans-serif`;
  icons.forEach(({ rgba, seconds }, i) => {
    const x = i * stride;
    const pixels = Uint8ClampedArray.from(atob(rgba), (c) => c.charCodeAt(0));
    tile.getContext("2d")!.putImageData(new ImageData(pixels, side, side), 0, 0);
    // Keep the game's original numerals. Only the unnumbered blinking
    // icon needs an extra timer, with an outline and no background fill.
    const urgent = seconds === null || seconds < 5;
    ctx.strokeStyle = urgent ? "#ff684c" : "#b2dbff";
    ctx.lineWidth = Math.max(2, size / 32);
    ctx.beginPath();
    ctx.roundRect(x + ctx.lineWidth, ctx.lineWidth, size - ctx.lineWidth * 2, size - ctx.lineWidth * 2, size * 0.1);
    // Clip each captured square to its own border. Leave the corners
    // transparent so they show the game underneath the reminder.
    ctx.save();
    ctx.clip();
    ctx.drawImage(tile, x, 0, size, size);
    ctx.restore();
    ctx.stroke();
    if (seconds !== null && seconds >= 5) return;
    const text = String(seconds ?? "!");
    ctx.strokeStyle = "#130e18";
    ctx.lineWidth = size * 0.085;
    ctx.strokeText(text, x + size / 2, size * 0.54);
    ctx.fillStyle = "#ff4343";
    ctx.fillText(text, x + size / 2, size * 0.54);
  });
});
