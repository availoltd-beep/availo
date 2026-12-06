import "@fontsource/plus-jakarta-sans/latin-400.css";
import "@fontsource/plus-jakarta-sans/latin-600.css";
import "@fontsource/plus-jakarta-sans/latin-800.css";
import "./styles.css";
import "./form.css";
import { fullMobile, initMenu } from "./menu.js";

initMenu();

// Health Safety training requests: a place on a public course, or group training.
const API = (import.meta.env.VITE_API_URL ?? "https://api.availosolutions.com").replace(/\/$/, "");
const form = document.getElementById("training");
const formError = document.getElementById("form-error");
const submit = document.getElementById("submit");
const groupOnly = document.querySelectorAll(".group-only");
const peopleLabel = document.getElementById("people-label");
const locationLabel = document.getElementById("location-label");
const field = (name) => form.elements.namedItem(name);
const audience = () => form.querySelector('input[name="audience"]:checked')?.value ?? "individual";

// Arriving from a course card or a "train your team" link fills in the obvious answers.
const params = new URLSearchParams(location.search);
if (params.get("for") === "group") form.querySelector('input[name="audience"][value="group"]').checked = true;
const course = params.get("course");
if (course) { const box = form.querySelector(`input[name="courses"][value="${CSS.escape(course)}"]`); if (box) box.checked = true; }

function showAudience() {
  const group = audience() === "group";
  for (const el of groupOnly) el.hidden = !group;
  peopleLabel.textContent = group ? "How many people need training?" : "How many people, including you?";
  locationLabel.innerHTML = group ? 'Where should we train? <span class="opt">(optional)</span>' : 'Which area suits you? <span class="opt">(optional)</span>';
  field("location").placeholder = group ? "Your address, or ask us to suggest a venue" : "e.g. Ikeja, Lagos";
  const people = field("people");
  if (group && Number(people.value) < 5) people.value = "";
  if (!group && !people.value) people.value = "1";
  if (!group) { setFieldError("organisation", ""); setFieldError("organisationType", ""); }
}
for (const r of form.querySelectorAll('input[name="audience"]')) r.addEventListener("change", showAudience);
showAudience();

function setFieldError(name, message) {
  const el0 = name === "courses" ? document.getElementById("courses-field") : field(name);
  const input = el0 instanceof RadioNodeList ? el0[0] : el0;
  const box = name === "courses" ? el0 : input?.closest(".field");
  if (!box) return false;
  let el = box.querySelector(":scope > .err");
  if (!message) { el?.remove(); box.classList.remove("invalid"); return true; }
  if (!el) { el = document.createElement("p"); el.className = "err"; el.id = `${name}-err`; box.appendChild(el); }
  el.textContent = message;
  box.classList.add("invalid");
  if (name !== "courses") { input.setAttribute("aria-invalid", "true"); input.setAttribute("aria-describedby", el.id); }
  return true;
}
const showFormError = (m) => { formError.textContent = m; formError.hidden = !m; };
const chosenCourses = () => [...form.querySelectorAll('input[name="courses"]:checked')].map((b) => b.value);

const checks = {
  name: (v) => (v.trim() ? "" : "Enter your name."),
  mobile: (v) => (/^(\+?234|0)?[789][01]\d{8}$/.test(v.replace(/[\s-]/g, "")) ? "" : "Enter a Nigerian mobile number, e.g. 0803 123 4567."),
  email: (v) => (!v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? "" : "Enter an email address like name@example.com, or leave it empty."),
  organisation: (v) => (audience() !== "group" || v.trim() ? "" : "Enter the organisation's name."),
  people: (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 ? "" : "Enter how many people, as a whole number."),
};
for (const [name, check] of Object.entries(checks)) {
  field(name).addEventListener("blur", (e) => { if (e.target.value || e.target.closest(".invalid")) setFieldError(name, check(e.target.value)); });
}
form.addEventListener("change", (e) => {
  if (e.target.name === "courses" && chosenCourses().length) setFieldError("courses", "");
  if (e.target.name === "consent" && e.target.checked) setFieldError("consent", "");
});

function validate() {
  let first = null;
  for (const [name, check] of Object.entries(checks)) {
    const msg = check(field(name).value);
    setFieldError(name, msg);
    if (msg && !first) first = name;
  }
  if (!chosenCourses().length) { setFieldError("courses", "Choose at least one course."); first ??= "courses"; }
  if (!field("consent").checked) { setFieldError("consent", "Tick this so we can contact you about your request."); first ??= "consent"; }
  if (first) (first === "courses" ? form.querySelector('input[name="courses"]') : field(first))?.focus?.();
  return !first;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  showFormError("");
  if (!validate()) return;
  const group = audience() === "group";
  const body = {
    audience: audience(), name: field("name").value, mobile: fullMobile(field("mobile").value), email: field("email").value,
    organisation: group ? field("organisation").value : "", organisationType: group ? field("organisationType").value : "",
    people: field("people").value, courses: chosenCourses(), location: field("location").value,
    preferredMonth: field("preferredMonth").value, message: field("message").value,
    consent: field("consent").checked ? "yes" : "", website: field("website").value,
  };
  submit.disabled = true;
  submit.textContent = "Sending…";
  try {
    const res = await fetch(`${API}/training-enquiries`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (res.status === 201) return done(out.reference);
    const fields = out?.error?.fields;
    if (Array.isArray(fields) && fields.length) {
      let first = null;
      for (const f of fields) { if (setFieldError(f.path, f.message) && !first) first = f.path; }
      showFormError("Some details need correcting.");
      if (first) field(first)?.focus?.();
    } else showFormError(out?.error?.message || "Your request wasn't sent. Check your connection and try again.");
  } catch {
    showFormError("Your request wasn't sent: there's no connection. Check your signal and try again; nothing you typed has been lost.");
  } finally {
    submit.disabled = false;
    submit.textContent = "Send request";
  }
});

function done(reference) {
  const mobile = field("mobile").value.trim();
  document.getElementById("ref").textContent = reference;
  document.getElementById("sent-mobile").textContent = mobile.startsWith("+") ? mobile : `+234 ${mobile.replace(/^0/, "")}`;
  form.hidden = true;
  const sent = document.getElementById("sent");
  sent.hidden = false;
  sent.focus();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
