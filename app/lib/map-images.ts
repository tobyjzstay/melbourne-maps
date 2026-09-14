import { MAP } from "../constants";
import { BOX, calculateFontSize } from "../components/RouteIcon";
import { LabelSpec } from "./route-labels";

// Canvas-rasterised images registered on the map via addImage. Kept out of the map component so the
// pure raster maths (hatch tiles, SDFs, label chips) can be read and tested on their own.

export const SWAMP_IMAGE_ID = "ptv-swamp";
export const ARROW_IMAGE_ID = "route-arrow";
// Internal supersample for the arrow SDF: device px per base px. Cancelled by a matching pixelRatio in
// addImage, so the SDF gets enough source resolution for a usable distance gradient (at the raw base
// size it's too shallow and MapLibre renders only a faint core) WITHOUT changing the image's logical
// size — which stays the base arrow, keeping icon-size a plain multiplier of it.
export const ARROW_SS = 8;
// Device px per CSS px for the label chips (pass as addImage pixelRatio so the image stays crisp).
export const LABEL_PR = 2;

// Repeating tile for the p.168 hatch — a transparent image with 45° white marks, tiled along a
// route line by line-pattern. Transparent background makes it colour-independent (the coloured base
// line shows through the gaps), and line-pattern scales the tile height to the line width, so the
// geometry holds on any line (base x, selected 2x). The marks span the FULL width; the two coloured
// edge lines drawn on top (routes-line-hatch-edge) then cap them to the centre third, so no ragged
// ends show. Each mark is a 45° band 1/3 x wide along the line with a 1/3 x gap → repeat 2/3 x.
// Horizontal wrap copies keep it seamless across edges.
export function buildHatchImage(): ImageData {
  const H = 48; // maps to the line width (x); marks span the full height
  const mark = H * MAP.stroke.hatch.mark; // mark footprint along the line = 1/3 x
  const gap = H * MAP.stroke.hatch.gap; // colored gap between marks = 1/3 x
  const W = Math.round(mark + gap); // repeat = mark + gap = 2/3 x
  const lean = H; // 45°: the mark leans one full height across its rise
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  for (let dx = -W; dx <= W + H; dx += W) {
    ctx.beginPath();
    ctx.moveTo(dx, H); // bottom-left
    ctx.lineTo(dx + mark, H); // bottom-right
    ctx.lineTo(dx + mark - lean, 0); // top-right (leaned the other way → 45°)
    ctx.lineTo(dx - lean, 0); // top-left
    ctx.closePath();
    ctx.fill();
  }
  return ctx.getImageData(0, 0, W, H);
}

// Inverted route-code label image: a row of small boxes, one per route, box filled with the
// route colour and the code drawn in its text colour. Height = the selected-line stroke.
export function makeLabelImage(specs: LabelSpec[]): ImageData {
  const H = MAP.stroke.routeIdentifier;
  // Each box keeps the route icon's fixed BOX aspect ratio; the code text scales to fit it via
  // the icon's own calculateFontSize (long codes shrink) — so boxes read like mini route icons.
  const scale = H / BOX.height;
  const boxW = BOX.width * scale;
  const gap = 1; // transparent spacing between adjacent boxes
  const totalW = Math.max(
    1,
    specs.length * boxW + Math.max(0, specs.length - 1) * gap,
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(totalW * LABEL_PR);
  canvas.height = Math.round(H * LABEL_PR);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(LABEL_PR, LABEL_PR);
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  let x = 0;
  for (const s of specs) {
    ctx.fillStyle = s.bg;
    ctx.fillRect(x, 0, boxW, H);
    ctx.fillStyle = s.text;
    ctx.font = `${calculateFontSize(s.code || "", scale) + 2}px "NetworkSans", sans-serif`;
    ctx.fillText(s.code || "", x + boxW / 2, H / 2 + 0.5);
    x += boxW + gap;
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

// PTV "Swamp" fill: a staggered grid of open-land green dots on a light-green base,
// generated as a small tileable raster and applied to the landcover_wetland layer
// (e.g. Skeleton Creek), replacing Liberty's wetland_bg_11 grass-icon fill-pattern.
export function makeSwampPattern(): {
  data: Uint8Array;
  height: number;
  width: number;
} {
  const size = 16; // @pixelRatio 2 → an 8px tile → a fine, even dot grid when repeated
  const base = [215, 247, 176]; // openLand1 #d7f7b0
  const dot = [148, 235, 124]; // openLand3 #94eb7c
  const r = 2.3;
  const centers: [number, number][] = [
    [4, 4],
    [12, 12],
  ]; // staggered so the repeat reads as a regular dot field
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const isDot = centers.some(
        ([cx, cy]) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r,
      );
      const c = isDot ? dot : base;
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

// Signed distance from point p to the segment a→b (used to build the arrow SDF below).
function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// One-way route-line direction arrow (PTV MSG p.175). A right-pointing (+x) triangle: full-height
// base at the left, tip at the right-centre. MapLibre's line placement rotates it so +x runs along
// the line's travel direction, so the tip points the way the route travels. Rasterised @pixelRatio 2
// at the base (MAP.stroke.arrow) size — icon-size 1 draws it at that size (inner arrow), icon-size
// scale grows it for the outer arrow. Emitted as an SDF (distance in the alpha channel, edge at
// 0.5) so the arrow layers can tint it per-route via icon-color; RGB is ignored by SDF rendering.
export function makeArrowImage(): {
  data: Uint8Array;
  height: number;
  width: number;
} {
  const w = Math.max(1, Math.round(MAP.stroke.arrow.width * ARROW_SS));
  const h = Math.max(1, Math.round(MAP.stroke.arrow.height * ARROW_SS));
  const radius = ARROW_SS / 2; // SDF spread (device px) — narrow relative to the supersampled image, so edges stay crisp
  // Triangle vertices: base corners at the left, tip at the right-centre.
  const ax = 0;
  const ay = 0;
  const bx = 0;
  const by = h;
  const cx = w;
  const cy = h / 2;
  const sign = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ) => (x0 - x2) * (y1 - y2) - (x1 - x2) * (y0 - y2);
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      // Unsigned distance to the triangle boundary, signed negative when inside (all edge
      // cross-products share a sign for a point inside a triangle).
      const dist = Math.min(
        segmentDistance(px, py, ax, ay, bx, by),
        segmentDistance(px, py, bx, by, cx, cy),
        segmentDistance(px, py, cx, cy, ax, ay),
      );
      const d1 = sign(px, py, ax, ay, bx, by);
      const d2 = sign(px, py, bx, by, cx, cy);
      const d3 = sign(px, py, cx, cy, ax, ay);
      const inside = !(
        (d1 < 0 || d2 < 0 || d3 < 0) &&
        (d1 > 0 || d2 > 0 || d3 > 0)
      );
      const signed = inside ? -dist : dist;
      // MapLibre SDF encoding: edge (signed 0) → 0.5; inside → >0.5. Store in alpha.
      const a = Math.max(
        0,
        Math.min(255, Math.round(255 * (0.5 - signed / (2 * radius)))),
      );
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 255;
      data[i + 3] = a;
    }
  }
  return { width: w, height: h, data };
}
