import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, collection, doc, onSnapshot, addDoc, updateDoc, getDocs, deleteDoc, query, orderBy, writeBatch, setDoc, Bytes } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const AREAS = {
  1: ["Półki / ASO", "POSM", "Narzędzia egzekucji", "Strefa kasy", "Lodówka", "Ekspozycje dodatkowe", "Oprawa / klimat", "Inne"],
  2: ["Mocktail bar / degustacje", "Gry i aktywacje", "Chill / relaks", "Wellness / zdrowie", "Strefa foto", "Gadżety", "Oprawa / klimat", "Inne"]
};
const STAT = ["Nowy", "Do dyskusji", "Zaakceptowany", "Odrzucony"];
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = t => t ? new Date(t).toLocaleString("pl-PL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
const isImg = u => typeof u === "string" && u.startsWith("data:image/");

const ideas = new Map();
const filt = { 1: null, 2: null };
let q = "", db = null, cur = null, loaded = false;
let photos = [];          // [{id?, thumb, full, isNew}]
let removed = [];         // ids zdjęć do usunięcia przy zapisie
let vids = [], vRemoved = [], links = [], blobUrls = [];
let me = "";
try { me = localStorage.getItem("bp-name") || ""; } catch (e) {}

/* ---------- imię ---------- */
function showName() { $("who").textContent = me ? "Ty: " + me : "Podaj imię"; }
function askName() { $("nI").value = me; $("nov").hidden = false; setTimeout(() => $("nI").focus(), 30); }
$("nfm").addEventListener("submit", e => {
  e.preventDefault(); me = $("nI").value.trim(); if (!me) return;
  try { localStorage.setItem("bp-name", me); } catch (err) {}
  $("nov").hidden = true; showName();
});
$("who").onclick = askName;
showName();
const needName = () => { if (!me) { askName(); return true; } return false; };

/* ---------- renderowanie ---------- */
function chips(p) {
  const used = new Set([...ideas.values()].filter(i => !i.deleted && i.pion == p).map(i => i.area));
  $("f" + p).innerHTML = ['<button class="chip" data-f="' + p + '" data-v="" aria-pressed="' + (!filt[p]) + '">Wszystkie</button>']
    .concat(AREAS[p].filter(a => used.has(a)).map(a => '<button class="chip" data-f="' + p + '" data-v="' + esc(a) + '" aria-pressed="' + (filt[p] === a) + '">' + esc(a) + "</button>")).join("");
}
function card(i) {
  const n = i.photoCount || 0, c = (i.comments || []).length, f = (i.videoCount || 0) + (i.links || []).length;
  return '<button class="card" data-id="' + esc(i.id) + '">' + (isImg(i.cover) ? '<img loading="lazy" alt="" src="' + esc(i.cover) + '">' : "") +
    '<div class="cb"><h3>' + esc(i.title) + "</h3>" + (i.desc ? "<p>" + esc(i.desc) + "</p>" : "") +
    '<div class="meta"><span class="tag">' + esc(i.area || "Inne") + '</span><span class="pill s-' + esc((i.status || "Nowy").replace(/ /g, "-")) + '">' + esc(i.status || "Nowy") + "</span>" +
    (i.who ? "<span>" + esc(i.who) + "</span>" : "") + (n > 1 ? "<span>" + n + " zdj.</span>" : "") + (f ? "<span>" + f + " " + plural(f, "film", "filmy", "filmów") + "</span>" : "") + (c ? "<span>" + c + " kom.</span>" : "") + "</div></div></button>";
}
function render() {
  if (!loaded) return;
  const ql = q.toLowerCase();
  const total = [...ideas.values()].length;
  for (const p of [1, 2]) {
    chips(p);
    const list = [...ideas.values()].filter(i => !i.deleted && i.pion == p && (!filt[p] || i.area === filt[p]) &&
      (!ql || [i.title, i.desc, i.who, i.area].join(" ").toLowerCase().includes(ql))).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    $("c" + p).innerHTML = list.length ? list.map(card).join("") :
      '<div class="empty">' + (ql || filt[p] ? "Nic nie pasuje do filtra." : "Jeszcze nie ma pomysłów. Dodaj pierwszy!") +
      "</div>";
  }
  const m = missing().length;
  $("seedbar").innerHTML = m ? '<button class="seed" id="seed" type="button">Wczytaj ' + m + (total ? " nowych pomysłów z listy" : " pomysłów z maili i listy") + "</button>" : "";
  renderHist();
}
function renderHist() {
  const ev = [];
  for (const i of ideas.values()) for (const l of (i.log || [])) ev.push({ ...l, id: i.id, title: i.title, pion: i.pion, deleted: i.deleted });
  ev.sort((a, b) => (b.at || 0) - (a.at || 0));
  $("hl").innerHTML = ev.slice(0, 300).map(e => "<li><time>" + esc(fmt(e.at)) + "</time><span><b>" + esc(e.who || "?") + "</b> · " + esc(e.what) +
    ': <button class="lnk" data-id="' + esc(e.id) + '">' + esc(e.title) + '</button> <span style="color:var(--mute);font-size:13px">(Pion ' + esc(e.pion) + ")</span></span>" +
    (e.deleted && e.what === "usunięcie" ? '<button class="sm" data-restore="' + esc(e.id) + '">Przywróć</button>' : "<span></span>") + "</li>").join("") || "<li><span>Brak zmian.</span></li>";
}

/* ---------- okno pomysłu ---------- */
function fillAreas(p, v) { $("fA").innerHTML = AREAS[p].map(a => "<option" + (a === v ? " selected" : "") + ">" + esc(a) + "</option>").join(""); }
const MAXV = 25 * 1024 * 1024, CH = 900000;
const plural = (n, a, b, c) => n === 1 ? a : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)) ? b : c;
const mb = b => (b / 1048576).toFixed(1).replace(".", ",") + " MB";
function embedOf(u) {
  let m = u.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  if (m) return "https://www.youtube-nocookie.com/embed/" + m[1];
  m = u.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (m) return "https://player.vimeo.com/video/" + m[1];
  m = u.match(/drive\.google\.com\/file\/d\/([\w-]+)/);
  if (m) return "https://drive.google.com/file/d/" + m[1] + "/preview";
  return null;
}
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return u; } };
function drawView() {
  $("vph").innerHTML = photos.map((p, k) => '<figure><img alt="Zdjęcie ' + (k + 1) + '" src="' + esc(p.thumb) + '" data-big="' + k + '"></figure>').join("");
  $("vvid").innerHTML = vids.map((v, k) => '<div class="vid" id="vv' + k + '"><button type="button" class="play" data-play="' + k + '"' + (isImg(v.thumb) ? ' style="background-image:url(' + esc(v.thumb) + ')"' : "") + '><span>▶ Odtwórz film · ' + esc(mb(v.size || 0)) + "</span></button></div>").join("") +
    links.map(u => { const e = embedOf(u); return e ? '<div class="vid"><iframe src="' + esc(e) + '" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen loading="lazy" title="Film"></iframe></div>' :
      '<a class="lnkv" href="' + esc(u) + '" target="_blank" rel="noopener">▶ Otwórz film: ' + esc(host(u)) + "</a>"; }).join("");
}
function setMode(edit) {
  const i = cur ? ideas.get(cur) : null;
  $("vw").hidden = edit; $("fm").hidden = !edit;
  if (!edit && i) {
    $("dt").textContent = i.title;
    $("vmeta").innerHTML = '<span class="tag">Pion ' + esc(i.pion) + '</span><span class="tag">' + esc(i.area || "Inne") + '</span><span class="pill s-' + esc((i.status || "Nowy").replace(/ /g, "-")) + '">' + esc(i.status || "Nowy") + "</span>" +
      (i.who ? "<span>Zgłasza: " + esc(i.who) + "</span>" : "") + (i.updatedAt ? "<span>Zmiana: " + esc(fmt(i.updatedAt)) + "</span>" : "");
    $("vdesc").textContent = i.desc || "";
    drawView();
    setTimeout(() => $("vE").focus(), 30);
  } else {
    $("dt").textContent = i ? "Edycja pomysłu" : "Nowy pomysł – Pion " + $("fP").value;
    $("bX").textContent = i ? "Anuluj" : "Zamknij";
    setTimeout(() => $("fT").focus(), 30);
  }
}
function drawPh() {
  if (!$("vw").hidden) drawView();
  $("ph").innerHTML = photos.map((p, k) => '<figure><img alt="Zdjęcie ' + (k + 1) + '" src="' + esc(p.thumb) + '" data-big="' + k + '"><button type="button" class="x" data-rm="' + k + '" aria-label="Usuń zdjęcie">×</button></figure>').join("") +
    vids.map((v, k) => '<figure class="vf">' + (isImg(v.thumb) ? '<img alt="" src="' + esc(v.thumb) + '">' : '<div class="vph0"></div>') + '<span class="vl">▶ film · ' + esc(mb(v.size || 0)) + '</span><button type="button" class="x" data-vrm="' + k + '" aria-label="Usuń film">×</button></figure>').join("") +
    '<div class="up" id="upz" tabindex="0" role="button">+ Dodaj zdjęcia lub filmy<br>(kliknij, upuść lub wklej)</div>';
  $("ll").innerHTML = links.map((u, k) => '<li><a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u) + '</a><button type="button" class="x2" data-lrm="' + k + '" aria-label="Usuń link">×</button></li>').join("");
}
function drawCm() {
  const c = (cur && ideas.get(cur)?.comments) || [];
  $("cm").innerHTML = c.map(x => "<li><small>" + esc(x.who || "?") + " · " + esc(fmt(x.at)) + "</small>" + esc(x.text) + "</li>").join("") ||
    '<li style="background:none;padding:0;color:var(--mute)">Brak komentarzy.</li>';
}
async function openIdea(id, p) {
  if (needName()) return;
  cur = id || null; const i = id ? ideas.get(id) : null;
  $("fT").value = i?.title || ""; $("fD").value = i?.desc || ""; $("fW").value = i ? (i.who || "") : me;
  const pp = i ? i.pion : p; $("fP").value = String(pp); fillAreas(pp, i?.area || AREAS[pp][0]);
  $("fS").innerHTML = STAT.map(s => "<option" + (s === (i?.status || "Nowy") ? " selected" : "") + ">" + s + "</option>").join("");
  photos = []; removed = []; vids = []; vRemoved = []; links = [...(i?.links || [])]; $("lI").value = "";
  drawPh(); $("upm").textContent = ""; $("sm").textContent = "";
  $("bDel").hidden = !i; $("cmw").hidden = !i; if (i) drawCm();
  document.querySelector(".dlg").dataset.p = pp;
  $("ov").hidden = false; setMode(!i);
  if (i && (i.photoCount || i.videoCount)) {
    $("upm").textContent = "Wczytywanie załączników…";
    try {
      const [s, sv] = await Promise.all([
        i.photoCount ? getDocs(query(collection(db, "ideas", id, "photos"), orderBy("at"))) : { docs: [] },
        i.videoCount ? getDocs(query(collection(db, "ideas", id, "videos"), orderBy("at"))) : { docs: [] }]);
      if (cur !== id) return;
      photos = s.docs.map(d => ({ id: d.id, thumb: d.data().thumb, full: d.data().full })).filter(p => isImg(p.thumb));
      vids = sv.docs.map(d => ({ id: d.id, ...d.data() }));
      drawPh(); $("upm").textContent = "";
    } catch (e) { $("upm").textContent = "Nie udało się wczytać załączników."; }
  }
}
function closeDlg() { $("ov").hidden = true; cur = null; photos = []; removed = []; vids = []; vRemoved = []; for (const u of blobUrls) URL.revokeObjectURL(u); blobUrls = []; }
const addLog = (i, what) => [...((i && i.log) || []), { at: Date.now(), who: me, what }].slice(-40);

async function uploadVideo(id, v, label) {
  const ref = doc(collection(db, "ideas", id, "videos"));
  const u8 = new Uint8Array(await v.file.arrayBuffer());
  const n = Math.ceil(u8.length / CH);
  for (let k = 0; k < n; k++) {
    $("sm").textContent = label + " – " + Math.round(k / n * 100) + "%";
    await setDoc(doc(db, "ideas", id, "videos", ref.id, "chunks", String(k).padStart(4, "0")), { d: Bytes.fromUint8Array(u8.subarray(k * CH, (k + 1) * CH)) });
  }
  await setDoc(ref, { name: v.name, type: v.type, size: v.size, chunks: n, thumb: v.thumb || "", at: Date.now(), who: me });
}
async function removeVideo(id, vid) {
  const s = await getDocs(collection(db, "ideas", id, "videos", vid, "chunks"));
  for (const d of s.docs) await deleteDoc(doc(db, "ideas", id, "videos", vid, "chunks", d.id));
  await deleteDoc(doc(db, "ideas", id, "videos", vid));
}

async function save(e) {
  e.preventDefault(); if (!db || needName()) return;
  const v = { title: $("fT").value.trim(), pion: +$("fP").value, area: $("fA").value, status: $("fS").value, desc: $("fD").value.trim(), who: $("fW").value.trim() };
  if (!v.title) { $("fT").focus(); return; }
  if ($("lI").value.trim()) addLink();
  $("bS").disabled = true; $("sm").textContent = "Zapisywanie…";
  try {
    const newPh = photos.filter(p => p.isNew), newV = vids.filter(x => x.isNew);
    let id = cur, i = cur ? ideas.get(cur) : null;
    const meta = { photoCount: photos.length, videoCount: vids.length, links: [...links], cover: photos[0]?.thumb || vids[0]?.thumb || "" };
    if (!id) {
      const now = Date.now();
      const ref = await addDoc(collection(db, "ideas"), { ...v, ...meta, createdAt: now, updatedAt: now, deleted: false, comments: [], log: [{ at: now, who: me, what: "dodanie pomysłu" }] });
      id = ref.id;
    } else {
      const ch = [], L = { title: "nazwa", area: "obszar", status: "status", desc: "opis", who: "zgłaszający" };
      for (const k in L) if ((i[k] || "") !== v[k]) ch.push(L[k]);
      let what = ch.length ? "zmiana: " + ch.join(", ") : "";
      const add = t => { what = (what ? what + "; " : "") + t; };
      if (i.pion !== v.pion) add("przeniesienie do Pionu " + v.pion);
      if (newPh.length) add("dodanie zdjęć (" + newPh.length + ")");
      if (removed.length) add("usunięcie zdjęć (" + removed.length + ")");
      if (newV.length) add("dodanie filmów (" + newV.length + ")");
      if (vRemoved.length) add("usunięcie filmów (" + vRemoved.length + ")");
      if (String(i.links || []) !== String(links)) add("zmiana linków do filmów");
      if (!what) { closeDlg(); return; }
      await updateDoc(doc(db, "ideas", id), { ...v, ...meta, updatedAt: Date.now(), log: addLog(i, what) });
    }
    for (const [k, p] of newPh.entries()) {
      $("sm").textContent = "Zapisywanie zdjęć " + (k + 1) + "/" + newPh.length + "…";
      await addDoc(collection(db, "ideas", id, "photos"), { thumb: p.thumb, full: p.full, at: Date.now() + k, who: me });
    }
    for (const [k, x] of newV.entries()) await uploadVideo(id, x, "Wgrywanie filmu " + (k + 1) + "/" + newV.length);
    for (const pid of removed) await deleteDoc(doc(db, "ideas", id, "photos", pid));
    for (const vid of vRemoved) await removeVideo(id, vid);
    closeDlg();
  } catch (err) { console.error(err); $("sm").textContent = "Nie udało się zapisać. Spróbuj ponownie."; }
  finally { $("bS").disabled = false; }
}

/* ---------- zdjęcia: zmniejszanie do JPEG ---------- */
async function toJpeg(file, max, maxLen) {
  const b = await createImageBitmap(file);
  return fromSource(b, b.width, b.height, max, maxLen);
}
function fromSource(src, w, h, max, maxLen) {
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement("canvas"); c.width = Math.round(w * s); c.height = Math.round(h * s);
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height);
  let qy = 0.82, out = c.toDataURL("image/jpeg", qy);
  while (out.length > maxLen && qy > 0.35) { qy -= 0.1; out = c.toDataURL("image/jpeg", qy); }
  return out.length > maxLen ? null : out;
}
function videoThumb(file) {
  return new Promise(res => {
    const url = URL.createObjectURL(file), v = document.createElement("video");
    let done = false; const fin = x => { if (done) return; done = true; URL.revokeObjectURL(url); res(x); };
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
    v.onloadeddata = () => { try { v.currentTime = Math.min(1, (v.duration || 2) / 2); } catch (e) { fin(""); } };
    v.onseeked = () => { try { fin(fromSource(v, v.videoWidth, v.videoHeight, 520, 60000) || ""); } catch (e) { fin(""); } };
    v.onerror = () => fin("");
    setTimeout(() => fin(""), 8000);
  });
}
async function addFiles(files) {
  files = [...files];
  const imgs = files.filter(f => f.type.startsWith("image/")), mov = files.filter(f => f.type.startsWith("video/"));
  if (!imgs.length && !mov.length) return;
  let n = 0;
  for (const f of imgs) {
    $("upm").textContent = "Przygotowywanie zdjęcia " + (n + 1) + "/" + imgs.length + "…";
    try {
      const full = await toJpeg(f, 1600, 900000), thumb = await toJpeg(f, 520, 60000);
      if (!full || !thumb) throw 0;
      photos.push({ full, thumb, isNew: true }); n++; drawPh();
    } catch (e) { $("upm").textContent = "Nie udało się odczytać pliku " + f.name + "."; return; }
  }
  let m = 0, big = [];
  for (const f of mov) {
    if (f.size > MAXV) { big.push(f.name + " (" + mb(f.size) + ")"); continue; }
    $("upm").textContent = "Przygotowywanie filmu…";
    vids.push({ file: f, name: f.name, type: f.type || "video/mp4", size: f.size, thumb: await videoThumb(f), isNew: true }); m++; drawPh();
  }
  const parts = [];
  if (n) parts.push(n + " " + plural(n, "zdjęcie", "zdjęcia", "zdjęć"));
  if (m) parts.push(m + " " + plural(m, "film", "filmy", "filmów"));
  $("upm").textContent = (parts.length ? "Dodano " + parts.join(" i ") + " – kliknij Zapisz, żeby je zachować. " : "") +
    (big.length ? "Za duże (limit 25 MB): " + big.join(", ") + ". Wgraj je na YouTube, Google Drive lub SharePoint i wklej link poniżej." : "");
}
function addLink() {
  const u = $("lI").value.trim();
  if (!/^https:\/\/\S+$/.test(u)) { $("upm").textContent = "Link musi zaczynać się od https://"; return; }
  if (!links.includes(u)) links.push(u);
  $("lI").value = ""; drawPh(); $("upm").textContent = "Link dodany – kliknij Zapisz.";
}
async function playVideo(k) {
  const v = vids[k], box = $("vv" + k); if (!v || !box || !cur) return;
  box.innerHTML = '<div class="vload">Wczytywanie filmu…</div>';
  try {
    const s = await getDocs(collection(db, "ideas", cur, "videos", v.id, "chunks"));
    const parts = s.docs.sort((a, b) => a.id < b.id ? -1 : 1).map(d => d.data().d.toUint8Array());
    const url = URL.createObjectURL(new Blob(parts, { type: v.type || "video/mp4" })); blobUrls.push(url);
    box.innerHTML = ""; const el = document.createElement("video"); el.controls = true; el.playsInline = true; el.src = url; box.appendChild(el); el.play().catch(() => {});
  } catch (e) { box.innerHTML = '<div class="vload">Nie udało się wczytać filmu.</div>'; }
}

/* ---------- zdarzenia ---------- */
document.addEventListener("click", async e => {
  const t = e.target.closest("button,[data-big],#upz"); if (!t) return;
  if (t.dataset.add) { openIdea(null, +t.dataset.add); return; }
  if (t.classList.contains("card") || t.classList.contains("lnk")) { if (ideas.get(t.dataset.id)?.deleted) return; openIdea(t.dataset.id); return; }
  if (t.dataset.f) { filt[t.dataset.f] = t.dataset.v || null; render(); return; }
  if (t.dataset.big !== undefined) { const p = photos[+t.dataset.big]; if (p) { $("lbi").src = p.full || p.thumb; $("lb").hidden = false; } return; }
  if (t.id === "upz") { $("fF").click(); return; }
  if (t.dataset.play !== undefined) { playVideo(+t.dataset.play); return; }
  if (t.dataset.vrm !== undefined) { const [v] = vids.splice(+t.dataset.vrm, 1); if (v && v.id) vRemoved.push(v.id); drawPh(); $("upm").textContent = "Kliknij Zapisz, żeby zatwierdzić."; return; }
  if (t.dataset.lrm !== undefined) { links.splice(+t.dataset.lrm, 1); drawPh(); $("upm").textContent = "Kliknij Zapisz, żeby zatwierdzić."; return; }
  if (t.id === "lB") { addLink(); return; }
  if (t.dataset.rm !== undefined) { const [p] = photos.splice(+t.dataset.rm, 1); if (p && p.id) removed.push(p.id); drawPh(); $("upm").textContent = "Kliknij Zapisz, żeby zatwierdzić."; return; }
  if (t.dataset.restore) {
    if (needName()) return; const i = ideas.get(t.dataset.restore); if (!i) return; t.disabled = true;
    try { await updateDoc(doc(db, "ideas", i.id), { deleted: false, log: addLog(i, "przywrócenie") }); } catch (err) { t.disabled = false; } return;
  }
  if (t.id === "seed") { t.disabled = true; await seed(); return; }
  if (t.id === "tBoard" || t.id === "tHist") {
    const h = t.id === "tHist"; $("tBoard").setAttribute("aria-selected", !h); $("tHist").setAttribute("aria-selected", h); $("board").hidden = h; $("hist").hidden = !h; return;
  }
});
$("bX").onclick = () => { if (cur) { openIdea(cur); } else closeDlg(); };
$("vX").onclick = closeDlg;
$("vE").onclick = () => setMode(true);
$("ov").addEventListener("click", e => { if (e.target.id === "ov") closeDlg(); });
$("lb").onclick = () => { $("lb").hidden = true; };
document.addEventListener("keydown", e => {
  if (e.key === "Escape") { if (!$("lb").hidden) $("lb").hidden = true; else if (!$("ov").hidden) closeDlg(); }
  if ((e.key === "Enter" || e.key === " ") && e.target.id === "upz") { e.preventDefault(); $("fF").click(); }
});
$("fP").onchange = () => fillAreas(+$("fP").value, $("fA").value);
$("fm").addEventListener("submit", save);
$("fF").onchange = e => { addFiles(e.target.files); e.target.value = ""; };
$("ph").addEventListener("dragover", e => { e.preventDefault(); $("upz")?.classList.add("drag"); });
$("ph").addEventListener("dragleave", () => $("upz")?.classList.remove("drag"));
$("ph").addEventListener("drop", e => { e.preventDefault(); $("upz")?.classList.remove("drag"); addFiles(e.dataTransfer.files); });
$("ov").addEventListener("paste", e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); addFiles(f); } });
let dl = 0;
$("bDel").onclick = async () => {
  if (!cur) return;
  if (!dl) { dl = 1; $("bDel").textContent = "Na pewno usunąć?"; setTimeout(() => { dl = 0; $("bDel").textContent = "Usuń pomysł"; }, 4000); return; }
  dl = 0; $("bDel").textContent = "Usuń pomysł"; const i = ideas.get(cur);
  try { await updateDoc(doc(db, "ideas", cur), { deleted: true, log: addLog(i, "usunięcie") }); closeDlg(); } catch (err) { $("sm").textContent = "Nie udało się usunąć."; }
};
$("cB").onclick = async () => {
  const txt = $("cI").value.trim(); if (!txt || !cur || needName()) return; const i = ideas.get(cur); $("cB").disabled = true;
  try { await updateDoc(doc(db, "ideas", cur), { comments: [...(i.comments || []), { at: Date.now(), who: me, text: txt }].slice(-100), log: addLog(i, "komentarz") }); $("cI").value = ""; }
  catch (err) { $("sm").textContent = "Nie udało się dodać komentarza."; } finally { $("cB").disabled = false; }
};
$("lI").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); addLink(); } });
$("cI").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("cB").click(); } });
let qt; $("q").addEventListener("input", e => { clearTimeout(qt); qt = setTimeout(() => { q = e.target.value.trim(); render(); }, 150); });

/* ---------- pomysły z maili (jednorazowo, przyciskiem) ---------- */
const SEED = [
  [1, "„Kiedyś miałeś tylko to…” – historia Tymbarku na półce", "Ekspozycje dodatkowe", "Jadzia", "Fragment sklepu pokazuje, jak rosło portfolio Tymbarku od lat 90. do dziś: kiedyś kilka smaków, dziś kultowe smaki obok nowych połączeń i wersji bez cukru. Trzeba dopasować do tego, jak naprawdę zmieniały się oferta i wygląd opakowań. Łączy się z „Podróżą w czasie” w Pionie 2."],
  [2, "Bar degustacyjny „Wybierz swój moment”", "Mocktail bar / degustacje", "Adam Jarowicz", "Gość losuje kartę z codzienną sytuacją (przerwa w pracy, droga, spotkanie ze znajomymi), a obsługa dobiera do niej wariant Tymbark Zero i podaje próbkę. Pokazuje różne smaki i okazje, z którymi można kojarzyć markę. Bliski „Barowi personalizacji nastroju” – można połączyć."],
  [2, "Bar personalizacji nastroju", "Mocktail bar / degustacje", "Ewa Kupczyk", "Gość wybiera swój dzisiejszy mood: Focus, Chill, Fresh albo Energy. Każdy ma przypisany kolor, smak i wariant produktu. Łączy się z poczęstunkiem."],
  [2, "Mocktail bar i poczęstunek z produktów", "Mocktail bar / degustacje", "Ewa Kupczyk", "Desery na bazie produktów Maspexu i napoje komponowane na miejscu. Serce strefy chillu z briefu."],
  [2, "Wyzwanie „Smakuj i dopasuj”", "Gry i aktywacje", "Adam Jarowicz", "Próbki w nieoznaczonych kubkach – zadanie to dopasować je do właściwych butelek.\nWariant A: tylko różne smaki Tymbark Zero.\nWariant B: Tymbark Zero obok porównywalnych produktów konkurencji (dodatkowe pytanie: czy opakowanie pomogło w wyborze?)."],
  [2, "Podróż w czasie z Tymbarkiem", "Gry i aktywacje", "Jadzia", "Sentymentalna, zabawna strefa, w której spotykają się trzy światy: Tymbark z lat 90. i 2000., nowe odsłony kultowych smaków i zupełnie nowe propozycje.\n- Test smaku: wersja klasyczna kontra nowa, bez cukru.\n- Quiz „Od kiedy znasz ten smak?” – np. od którego roku jest z nami Jabłko-Mięta.\n- „Smak przyszłości?” – nowe, zaskakujące połączenia.\nŁączy się z półką „Kiedyś miałeś tylko to…” w Pionie 1."],
  [2, "Strefa chillout", "Chill / relaks", "Ewa Kupczyk", "Relaksacyjna muzyka do wyboru na słuchawkach (jak silent disco), siedziska i pufy."],
  [2, "Strefa zdjęciowa w stylu magazynu lifestyle", "Strefa foto", "Ewa Kupczyk", "Kolorowe tło i designerskie rekwizyty. Gość dostaje zdjęcie w formie okładki magazynu z wybranym przez siebie hasłem."],
  [2, "Stacja personalizacji gadżetów", "Gadżety", "Ewa Kupczyk", "Gość wybiera kolory, zawieszki i inicjały i tworzy własny przedmiot, np. koszulkę albo torbę."],
  [2, "Statki i łapa szczęścia", "Gry i aktywacje", "Adam Jarowicz", "Gra na dużej planszy do statków: po wskazaniu pola prowadzący odkrywa, czy jest trafienie, czy pudło. Obok działa łapa szczęścia z nagrodami: produkt, próbka albo drobny gadżet."],
  [2, "Gry zręcznościowe: Zero refleksu i „Traf do celu”", "Gry i aktywacje", "Adam Jarowicz", "Zero refleksu: uczestnik reaguje na podświetlające się pola lub przyciski i zdobywa punkty w krótkiej rundzie.\nTraf do celu: rzut obręczą lub woreczkiem do celów o różnej punktacji – wynik decyduje o nagrodzie lub próbce."],
  [2, "Pokój gry TRIKI × Tymbark Zero", "Gry i aktywacje", "Adam Jarowicz", "Osobny pokój w formule TRIKI z własnym wyzwaniem marki („Zero Challenge by Tymbark”). Kapsle jako waluta gry, ranking na żywo, a dla najlepszych produkty i próbki Tymbark Zero. Do sprawdzenia: czy zgodzi się Żabka."],
  [2, "Oprawa „tajemniczy ogród” albo agroturystyka", "Oprawa / klimat", "Karolina Pepłowska", "Klimat strefy: tajemniczy ogród albo agroturystyka i swojskość. Pasuje też do Pionu 1 jako oprawa całego stoiska. Karolina wysłała zdjęcia referencyjne w mailu – warto je tu dodać."],
  [2, "Gadżety dla uczestników", "Gadżety", "Ewa Kupczyk", "Saszetka typu crossbody, kolorowe skarpety wyrażające nastrój, koce à la piknikowe, organizer na ładowarki i słuchawki. Gadżety są dla wszystkich uczestników konferencji, nie tylko dla tej strefy."],
  [2, "Koncepcja: „Wejdź do Świata Zero”", "Oprawa / klimat", "", "Strefa doświadczeń, w której nowy wariant można nie tylko poznać, ale też spróbować, pobawić się nim, stworzyć coś własnego i podzielić się tym z innymi. Przekaz: wariant bez cukru to kolejna możliwość wyboru, a nie kompromis smakowy.\nTrzy filary:\n1. Doświadczenie marki – strefy aktywacji.\n2. Sampling i degustacja – możliwość spróbowania napoju.\n3. Zabawa i zaangażowanie – gry, wyzwania, personalizacja."],
  [2, "Strefa Smaku: „Czy rozpoznasz różnicę?”", "Mocktail bar / degustacje", "", "Degustacja klasycznego i nowego wariantu, test smakowy w ciemno, rozpoznawanie smaku. Blisko „Smakuj i dopasuj” i testu smaku z „Podróży w czasie” – można połączyć."],
  [2, "Strefa kreatywna: „Zaprojektuj swoje Zero”", "Gadżety", "", "Personalizacja etykiety, własna grafika lub hasło, druk spersonalizowanej naklejki lub etykiety na miejscu. Do tego personalizowane butelki wielokrotnego użytku z logo Tymbark."],
  [2, "Strefa Fun: „Zero Nudy”", "Gry i aktywacje", "", "Reakcjomat, gra świetlna z przyciskami, interaktywny quiz o smakach, mini wyzwania zręcznościowe. Blisko „Zero refleksu” i „Traf do celu”."],
  [2, "Strefa samplingowa: „Spróbuj Nowego Zero”", "Mocktail bar / degustacje", "", "Dedykowany bar, w którym Tymbark Zero jest serwowany w formie koktajli. Pasuje do mocktail baru z briefu."],
  [2, "Zero Challenge – strefa sportowo-rekreacyjna", "Gry i aktywacje", "", "Strefa piłkarska, koszykówka, tor przeszkód, refleksomierz, strefa tańca."],
  [2, "Strefa „Archiwum Zero”", "Oprawa / klimat", "", "Strefa pokazująca historię marki Tymbark i jej ewolucję. Łączy się z „Podróżą w czasie” i z półką „Kiedyś miałeś tylko to…” w Pionie 1."],
  [2, "Zero Prize – odbierz nagrodę", "Gadżety", "", "Punkt odbioru nagród za udział w aktywnościach strefy."]
];
const missing = () => { const have = new Set([...ideas.values()].map(i => i.title)); return SEED.filter(x => !have.has(x[1])); };
async function seed() {
  const list = missing(); if (!list.length) return;
  const b = writeBatch(db), t0 = Date.now();
  list.forEach(([pion, title, area, who, desc], k) => {
    const at = t0 - k * 60000;
    b.set(doc(collection(db, "ideas")), { pion, title, area, who, desc, status: "Nowy", photoCount: 0, cover: "", deleted: false, comments: [], createdAt: at, updatedAt: at, log: [{ at, who: who || "z listy pomysłów", what: "dodanie pomysłu" }] });
  });
  try { await b.commit(); } catch (e) { console.error(e); $("st").textContent = "Nie udało się wczytać pomysłów."; }
}

/* ---------- start ---------- */
const cfg = window.firebaseConfig;
if (!cfg || !cfg.apiKey || cfg.apiKey === "WKLEJ_TUTAJ") {
  $("setup").hidden = false; $("board").hidden = true; $("st").textContent = "Brak konfiguracji";
} else {
  const app = initializeApp(cfg);
  db = getFirestore(app);
  const auth = getAuth(app);
  const tm = setTimeout(() => { $("st").textContent = "Nie można połączyć się z bazą…"; }, 10000);
  signInAnonymously(auth).catch(e => { console.error(e); clearTimeout(tm); $("st").textContent = "Błąd logowania anonimowego – sprawdź INSTRUKCJA.md, krok 3."; });
  let started = false;
  onAuthStateChanged(auth, u => {
    if (!u || started) return; started = true;
    onSnapshot(collection(db, "ideas"), s => {
      clearTimeout(tm); $("st").textContent = "Na żywo";
      for (const ch of s.docChanges()) { if (ch.type === "removed") ideas.delete(ch.doc.id); else ideas.set(ch.doc.id, { ...ch.doc.data(), id: ch.doc.id }); }
      loaded = true; render();
      if (cur && !$("ov").hidden) drawCm();
    }, e => { console.error(e); clearTimeout(tm); $("st").textContent = "Brak dostępu do bazy – sprawdź reguły (INSTRUKCJA.md, krok 4)."; });
  });
  if (!me) askName();
}
