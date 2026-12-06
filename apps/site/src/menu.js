// Shared by both pages: the mobile menu and the footer year.
// Mobile menu: opens and closes with the button, closes on a link, Escape, or growing past mobile.
export function initMenu() {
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
}

// The mobile fields show +234 in front, so "803 123 4567" means +234 803 123 4567.
export function fullMobile(value) {
  const v = value.replace(/[\s-]/g, "");
  return /^[789][01]\d{8}$/.test(v) ? `+234${v}` : v;
}
