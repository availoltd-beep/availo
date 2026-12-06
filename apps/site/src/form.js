import "@fontsource/plus-jakarta-sans/latin-400.css";
import "@fontsource/plus-jakarta-sans/latin-600.css";
import "@fontsource/plus-jakarta-sans/latin-800.css";
import "./styles.css";
import "./form.css";
import { fullMobile, initMenu } from "./menu.js";

initMenu();

const API = (import.meta.env.VITE_API_URL ?? "https://api.availosolutions.com").replace(/\/$/, "");
const MAX_FILES = 5;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_TOTAL = 25 * 1024 * 1024;
const OK_EXT = /\.(pdf|jpe?g|png|webp|heic|heif|docx?)$/i;

const form = document.getElementById("enquiry");
const fileInput = document.getElementById("attachments");
const fileList = document.getElementById("file-list");
const drop = document.querySelector(".drop");
const formError = document.getElementById("form-error");
const submit = document.getElementById("submit");
const progress = document.getElementById("progress");
const bar = document.getElementById("progress-bar");
let files = [];

const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function renderFiles() {
  fileList.replaceChildren(...files.map((f, i) => {
    const li = document.createElement("li");
    const problem = f.size > MAX_FILE ? "Larger than 8 MB" : !OK_EXT.test(f.name) ? "Not a photo, PDF or Word file" : "";
    if (problem) li.className = "bad";
    li.innerHTML = `<span class="fname"></span><span class="fmeta"></span><button type="button" class="remove">Remove</button>`;
    li.querySelector(".fname").textContent = f.name;
    li.querySelector(".fmeta").textContent = problem || size(f.size);
    const btn = li.querySelector(".remove");
    btn.setAttribute("aria-label", `Remove ${f.name}`);
    btn.addEventListener("click", () => { files.splice(i, 1); renderFiles(); fileInput.focus(); });
    return li;
  }));
  drop.classList.toggle("full", files.length >= MAX_FILES);
}

function addFiles(list) {
  for (const f of list) {
    if (files.length >= MAX_FILES) { showFormError(`You can attach up to ${MAX_FILES} files.`); break; }
    if (!files.some((x) => x.name === f.name && x.size === f.size)) files.push(f);
  }
  fileInput.value = "";
  renderFiles();
}
fileInput.addEventListener("change", () => addFiles(fileInput.files));
for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
drop.addEventListener("drop", (e) => { if (e.dataTransfer?.files) addFiles(e.dataTransfer.files); });

// ---- Errors next to the field they belong to
function setFieldError(name, message) {
  const input = form.elements.namedItem(name);
  const field = (input instanceof RadioNodeList ? input[0] : input)?.closest(".field");
  if (!field) return false;
  let el = field.querySelector(".err");
  if (!message) { el?.remove(); field.classList.remove("invalid"); input?.removeAttribute?.("aria-invalid"); return true; }
  if (!el) { el = document.createElement("p"); el.className = "err"; el.id = `${name}-err`; field.appendChild(el); }
  el.textContent = message;
  field.classList.add("invalid");
  input.setAttribute("aria-invalid", "true");
  input.setAttribute("aria-describedby", el.id);
  return true;
}
function showFormError(message) { formError.textContent = message; formError.hidden = !message; }

const checks = {
  name: (v) => (v.trim() ? "" : "Enter your name."),
  mobile: (v) => (/^(\+?234|0)?[789][01]\d{8}$/.test(v.replace(/[\s-]/g, "")) ? "" : "Enter a Nigerian mobile number, e.g. 0803 123 4567."),
  email: (v) => (!v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? "" : "Enter an email address like name@example.com, or leave it empty."),
  organisation: (v) => (v.trim() ? "" : "Enter the property or company name."),
  propertyType: (v) => (v ? "" : "Choose the kind of property."),
  area: (v) => (v.trim() ? "" : "Enter the area and city."),
  spaces: (v) => (!v || (Number.isInteger(Number(v)) && Number(v) >= 1) ? "" : "Enter a whole number of spaces, or leave it empty."),
};
for (const [name, check] of Object.entries(checks)) {
  form.elements.namedItem(name).addEventListener("blur", (e) => { if (e.target.value || e.target.closest(".invalid")) setFieldError(name, check(e.target.value)); });
}
form.elements.namedItem("consent").addEventListener("change", (e) => { if (e.target.checked) setFieldError("consent", ""); });

function validate() {
  let first = null;
  for (const [name, check] of Object.entries(checks)) {
    const msg = check(form.elements.namedItem(name).value);
    setFieldError(name, msg);
    if (msg && !first) first = name;
  }
  if (!form.elements.namedItem("consent").checked) { setFieldError("consent", "Tick this so we can contact you about your enquiry."); first ??= "consent"; }
  const badFile = files.find((f) => f.size > MAX_FILE || !OK_EXT.test(f.name));
  const total = files.reduce((n, f) => n + f.size, 0);
  if (badFile) { showFormError(`Remove ${badFile.name} first: ${badFile.size > MAX_FILE ? "it's larger than 8 MB" : "only photos, PDF and Word files can be sent"}.`); first ??= "attachments"; }
  else if (total > MAX_TOTAL) { showFormError("Your files add up to more than 25 MB. Remove some or send smaller ones."); first ??= "attachments"; }
  else showFormError("");
  if (first) form.elements.namedItem(first)?.focus?.();
  return !first;
}

// ---- Send, with upload progress (photos on a mobile network can take a while)
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!validate()) return;
  const data = new FormData();
  for (const el of form.elements) {
    if (!el.name || el.type === "file" || el.type === "submit") continue;
    if (el.type === "checkbox") { if (el.checked) data.append(el.name, el.value); continue; }
    data.append(el.name, el.name === "mobile" ? fullMobile(el.value) : el.value);
  }
  for (const f of files) data.append("attachments", f, f.name);

  submit.disabled = true;
  submit.textContent = files.length ? "Sending…" : "Sending…";
  progress.hidden = files.length === 0;
  bar.style.width = "0%";
  const xhr = new XMLHttpRequest();
  xhr.open("POST", `${API}/partner-enquiries`);
  xhr.upload.addEventListener("progress", (ev) => { if (ev.lengthComputable) bar.style.width = `${Math.round((ev.loaded / ev.total) * 100)}%`; });
  xhr.addEventListener("load", () => {
    let body = {};
    try { body = JSON.parse(xhr.responseText || "{}"); } catch { /* not JSON */ }
    if (xhr.status === 201) return done(body.reference);
    reset();
    const fields = body?.error?.fields;
    if (Array.isArray(fields) && fields.length) {
      let first = null;
      for (const f of fields) { if (setFieldError(f.path, f.message) && !first) first = f.path; }
      showFormError("Some details need correcting.");
      if (first) form.elements.namedItem(first)?.focus?.();
      return;
    }
    if (xhr.status === 413) return showFormError("A file is too large. Each file can be up to 8 MB, and 25 MB together.");
    showFormError(body?.error?.message || "Your enquiry wasn't sent. Check your connection and try again.");
  });
  xhr.addEventListener("error", () => { reset(); showFormError("Your enquiry wasn't sent: there's no connection. Check your signal and try again; nothing you typed has been lost."); });
  xhr.send(data);
});

function reset() { submit.disabled = false; submit.textContent = "Send enquiry"; progress.hidden = true; }

function done(reference) {
  const mobile = form.elements.namedItem("mobile").value.trim();
  document.getElementById("ref").textContent = reference;
  document.getElementById("sent-mobile").textContent = mobile.startsWith("+") ? mobile : `+234 ${mobile.replace(/^0/, "")}`;
  form.hidden = true;
  const sent = document.getElementById("sent");
  sent.hidden = false;
  sent.focus();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
