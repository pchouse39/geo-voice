import type { PlaceCategory } from "../types.js";

export type IconName =
  | PlaceCategory
  | "arrow"
  | "star"
  | "star-filled"
  | "nav"
  | "locate"
  | "speaker"
  | "stop"
  | "compass"
  | "search"
  | "library";

const SVG_NS = "http://www.w3.org/2000/svg";

type SvgShape =
  | ["path", string]
  | ["circle", string, string, string]
  | ["rect", string, string, string, string, string?];

const ICON_SHAPES: Record<IconName, SvgShape[]> = {
  // 7 類地點分類
  culture: [
    ["path", "M3 10h18"],
    ["path", "M5 10v9M9 10v9M15 10v9M19 10v9"],
    ["path", "M2 19h20M12 3L3 8h18z"],
  ],
  park: [
    ["path", "M12 21v-6"],
    ["path", "M12 3l6 8h-3l4 5H5l4-5H6z"],
  ],
  market: [
    ["path", "M3 9l1.5-5h15L21 9"],
    ["path", "M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"],
    ["path", "M5 12v8h14v-8"],
  ],
  transit: [
    ["rect", "5", "4", "14", "12", "2"],
    ["path", "M5 11h14M8 16l-2 4M16 16l2 4"],
    ["circle", "9", "13.5", "0.8"],
    ["circle", "15", "13.5", "0.8"],
  ],
  hospital: [
    ["rect", "4", "4", "16", "16", "3"],
    ["path", "M12 8v8M8 12h8"],
  ],
  fuel: [
    ["rect", "4", "4", "10", "16", "1"],
    ["path", "M6.5 8h5v4h-5z"],
    ["path", "M14 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-3-3"],
  ],
  convenience: [
    ["path", "M6 8h12l1 12H5z"],
    ["path", "M9 8V6a3 3 0 0 1 6 0v2"],
  ],
  // 動態方位箭頭（預設指向正北 0°）
  arrow: [["path", "M12 4l6 15-6-4-6 4z"]],
  // 操作與狀態
  star: [
    [
      "path",
      "M12 3.5l2.6 5.3 5.9.9-4.3 4.2 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.2 5.9-.9z",
    ],
  ],
  "star-filled": [
    [
      "path",
      "M12 3.5l2.6 5.3 5.9.9-4.3 4.2 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.2 5.9-.9z",
    ],
  ],
  nav: [["path", "M3 11l18-8-8 18-2-8z"]],
  locate: [
    ["circle", "12", "12", "6"],
    ["circle", "12", "12", "1.5"],
    ["path", "M12 2v3M12 19v3M2 12h3M19 12h3"],
  ],
  speaker: [
    ["path", "M5 9v6h4l5 4V5L9 9H5z"],
    ["path", "M17.5 8.5a5 5 0 0 1 0 7M19.8 6a8.5 8.5 0 0 1 0 12"],
  ],
  stop: [["rect", "6", "6", "12", "12", "2"]],
  // 底部導覽
  compass: [
    ["circle", "12", "12", "9"],
    ["path", "M16 8l-2.5 5.5L8 16l2.5-5.5z"],
  ],
  search: [
    ["circle", "11", "11", "7"],
    ["path", "M20 20l-4.2-4.2"],
  ],
  library: [
    ["path", "M6 4h12a1 1 0 0 1 1 1v15l-7-4-7 4V5a1 1 0 0 1 1-1z"],
  ],
};

/**
 * 建立完全離線、嚴格符合 CSP（無 innerHTML / 無外部字型 CDN）之單色線條 SVG 圖示。
 */
export function createIcon(name: IconName, size = 14, rotateDeg?: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", name === "star-filled" || name === "stop" || name === "arrow" ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.classList.add("ui-icon");
  if (typeof rotateDeg === "number" && Number.isFinite(rotateDeg)) {
    svg.style.transform = `rotate(${Math.round(rotateDeg)}deg)`;
  }

  for (const shape of ICON_SHAPES[name]) {
    if (shape[0] === "path") {
      const el = document.createElementNS(SVG_NS, "path");
      el.setAttribute("d", shape[1]);
      svg.appendChild(el);
    } else if (shape[0] === "circle") {
      const el = document.createElementNS(SVG_NS, "circle");
      el.setAttribute("cx", shape[1]);
      el.setAttribute("cy", shape[2]);
      el.setAttribute("r", shape[3]);
      svg.appendChild(el);
    } else if (shape[0] === "rect") {
      const el = document.createElementNS(SVG_NS, "rect");
      el.setAttribute("x", shape[1]);
      el.setAttribute("y", shape[2]);
      el.setAttribute("width", shape[3]);
      el.setAttribute("height", shape[4]);
      if (shape[5]) el.setAttribute("rx", shape[5]);
      svg.appendChild(el);
    }
  }
  return svg;
}
