import "@fontsource/plus-jakarta-sans/latin-400.css";
import "@fontsource/plus-jakarta-sans/latin-600.css";
import "@fontsource/plus-jakarta-sans/latin-800.css";
import "./styles.css";

// The hero lot: two rows of bays in road-marking lines. Bays light up amber one after
// another, once, as if spaces were coming free. Off for anyone who prefers reduced motion.
const NS = "http://www.w3.org/2000/svg";
const BAY_W = 48;
const BAY_H = 132;
const X0 = 58;
const COUNT = 8;
// Which bays end up free, booked or accessible. Two accessible bays, as at a real site.
const STATE = {
  top: ["taken", "free", "taken", "taken", "free", "taken", "free", "taken"],
  bottom: ["access", "access", "free", "taken", "taken", "free", "taken", "free"],
};

function el(name, attrs) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

function drawRow(group, y, states, top) {
  const lineTop = top ? y : y + BAY_H;
  group.appendChild(el("line", { x1: X0, y1: lineTop, x2: X0 + BAY_W * COUNT, y2: lineTop, stroke: "#F4F6FB", "stroke-opacity": 0.55, "stroke-width": 3 }));
  states.forEach((state, i) => {
    const x = X0 + i * BAY_W;
    const bay = el("g", { class: `bay bay-${state}` });
    bay.appendChild(el("rect", { class: "fill", x: x + 5, y: y + 6, width: BAY_W - 10, height: BAY_H - 12, rx: 5 }));
    if (state === "access") {
      bay.appendChild(el("rect", { x: x + 5, y: y + 6, width: BAY_W - 10, height: BAY_H - 12, rx: 5, fill: "url(#hatch)" }));
      const cy = top ? y + 40 : y + BAY_H - 40;
      bay.appendChild(el("circle", { class: "glyph", cx: x + BAY_W / 2, cy, r: 9 }));
    }
    if (state === "taken") {
      const cy = top ? y + 50 : y + BAY_H - 50;
      bay.appendChild(el("rect", { class: "car", x: x + 11, y: cy - 30, width: BAY_W - 22, height: 60, rx: 9 }));
    }
    group.appendChild(bay);
    group.appendChild(el("line", { x1: x, y1: y, x2: x, y2: y + BAY_H, stroke: "#F4F6FB", "stroke-opacity": 0.55, "stroke-width": 3 }));
  });
  const xEnd = X0 + BAY_W * COUNT;
  group.appendChild(el("line", { x1: xEnd, y1: y, x2: xEnd, y2: y + BAY_H, stroke: "#F4F6FB", "stroke-opacity": 0.55, "stroke-width": 3 }));
}

const topRow = document.getElementById("row-top");
const bottomRow = document.getElementById("row-bottom");
if (topRow && bottomRow) {
  drawRow(topRow, 26, STATE.top, true);
  drawRow(bottomRow, 242, STATE.bottom, false);
  const free = [...document.querySelectorAll(".bay-free")];
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce) {
    free.forEach((b) => b.classList.add("on"));
  } else {
    free.forEach((b, i) => setTimeout(() => b.classList.add("on"), 500 + i * 260));
  }
}

// Mobile menu: opens and closes with the button, closes on a link, Escape, or growing past mobile.
const menuBtn = document.querySelector(".menu-btn");
const menu = document.getElementById("mobile-menu");
if (menuBtn && menu) {
  const setOpen = (open) => {
    menuBtn.setAttribute("aria-expanded", String(open));
    menu.hidden = !open;
    menuBtn.querySelector(".menu-label").textContent = open ? "Close" : "Menu";
  };
  menuBtn.addEventListener("click", () => setOpen(menuBtn.getAttribute("aria-expanded") !== "true"));
  menu.addEventListener("click", (e) => { if (e.target.closest("a")) setOpen(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) { setOpen(false); menuBtn.focus(); }
  });
  window.matchMedia("(min-width: 901px)").addEventListener("change", (e) => { if (e.matches) setOpen(false); });
}

const year = document.getElementById("year");
if (year) year.textContent = String(new Date().getFullYear());
