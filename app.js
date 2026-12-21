import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  serverTimestamp,
  setDoc,
  writeBatch,
  onSnapshot,
  runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

import { readWorkbook, parseSection, suggestedYear, seasonKey, seasonForDate, prepareImport } from "./termin-import.js?v=20261221-1";

const APP_ROOT = ["apps", "skulemusikken"];
const $ = (selector) => document.querySelector(selector);

const DEFAULT_DATES = [
  "2026-08-20", "2026-08-27", "2026-09-03", "2026-09-10", "2026-09-24",
  "2026-10-01", "2026-10-15", "2026-10-22", "2026-10-29", "2026-11-05",
  "2026-11-12", "2026-11-19", "2026-11-26", "2026-12-03", "2026-12-17"
];

const BASE_EVENTS = [
  { id:"seminar-2026-08-21", date:"2026-08-21", title:"Seminar", time:"17:30–19:45", details:"Oppmøte 17:15. Aspirantkorpset har ikke seminar." },
  { id:"seminar-2026-08-22", date:"2026-08-22", title:"Seminar", time:"10:00–16:00", details:"Aspirantkorps: seminar 11:00–15:00." },
  { id:"andeslepp-2026-09", date:null, monthLabel:"September", title:"Andeslepp", time:"18:00", details:"Dato er ikke oppgitt i terminlista." },
  { id:"haustferie-2026-10-08", date:"2026-10-08", title:"Haustferie", time:"", details:"Ingen ordinær øving." },
  { id:"seminar-2026-10-23", date:"2026-10-23", title:"Seminar", time:"17:30–19:45", details:"Oppmøte 17:15. Aspirantkorpset har ikke seminar." },
  { id:"seminar-2026-10-24", date:"2026-10-24", title:"Seminar", time:"10:00–16:00", details:"Aspirantkorps: seminar 11:00–15:00." },
  { id:"jubileum-2026-10-25", date:"2026-10-25", title:"Jubileumskonsert", time:"", details:"Tidspunkt er ikke oppgitt i terminlista." },
  { id:"julegrantenning-2026-11-29", date:"2026-11-29", title:"Julegrantenning", time:"16:00", details:"Hovudkorps." },
  { id:"julekonsert-2026-12-10", date:"2026-12-10", title:"Julekonsert", time:"18:00", details:"" }
];

const firebaseConfig = window.SKULEMUSIKKEN_FIREBASE_CONFIG;
const firebaseReady = Boolean(firebaseConfig && firebaseConfig.apiKey && firebaseConfig.projectId);

let auth = null;
let db = null;
let currentUser = null;
let approvedUser = false;
let currentRole = null;
let schedules = new Map();
let scheduleReadable = false;
let privateRows = [];
let duties = makeDefaultDuties();
let eventDocs = new Map();
let activeView = "home";
const viewHashes = {
  home:"#home", calendar:"#timelineSection", duties:"#vakter",
  history:"#tidligere", events:"#arrangement", account:"#profileSection", import:"#adminSection"
};
function viewFromHash() {
  return Object.keys(viewHashes).find(key=>viewHashes[key]===location.hash) || "home";
}
function updateView() {
  // Do not expose administrator controls while the member role is unknown.
  const allowedView=activeView==="import"&&currentRole!=="admin"?"account":activeView;
  $("#nextSection").hidden=allowedView!=="home";
  $("#homeArrangements").hidden=allowedView!=="home";
  $("#timelineSection").hidden=!["calendar","duties","history","events"].includes(allowedView);
  $("#profileSection").hidden=allowedView!=="account";
  $("#corpsSection").hidden=allowedView!=="duties";
  $("#addDutyBtn").hidden=allowedView!=="duties"||!approvedUser;
  $("#adminSection").hidden=allowedView!=="import";
  $("#importNav").hidden=currentRole!=="admin";
  document.querySelectorAll(".bottom-nav [data-view]").forEach(link=>{
    const selected=link.dataset.view===(allowedView==="events"?"calendar":allowedView);
    link.classList.toggle("active",selected);
    if(selected)link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  });
}
function navigate(view) {
  if(!viewHashes[view])return;
  if(view==="import"&&currentRole!=="admin")view="account";
  activeView=view;
  if(location.hash!==viewHashes[view]) history.pushState(null,"",viewHashes[view]);
  updateView();renderTimeline();
  window.scrollTo({top:0,behavior:"auto"});
}

function dutiesCollection() { return collection(db, ...APP_ROOT, "duties"); }
function dutyDocument(date) { return doc(db, ...APP_ROOT, "duties", date); }
function eventDocument(eventId) { return doc(db, ...APP_ROOT, "duties", `event-${eventId}`); }
function memberDocument(uid) { return doc(db, ...APP_ROOT, "members", uid); }

function scheduleCollection() { return collection(db, ...APP_ROOT, "schedule"); }
function scheduleDocument(key) { return doc(db, ...APP_ROOT, "schedule", key); }
function legacyEvent(base) {
  const monthKey = base.date?.slice(0,7) || (base.id === "andeslepp-2026-09" ? "2026-09" : "");
  return {kind:"event", ...base, monthKey};
}
function publicItems() {
  const original = [
    ...DEFAULT_DATES.map(date=>({kind:"duty",id:date,date,monthKey:date.slice(0,7),title:"Øving",time:"",details:""})),
    ...BASE_EVENTS.map(legacyEvent)
  ].filter(item=>!schedules.has(seasonForDate(item.date||item.monthKey)));
  return [...original, ...[...schedules.values()].flat()];
}
function makeDefaultDuties() {
  return publicItems().filter(item=>item.kind==="duty").map(item=>({ ...item,hoved:"",junior:"",aspirant:"",styre:"" }));
}
function currentBaseEvents() { return publicItems().filter(item=>item.kind==="event"); }
function seasonItems(key) { return publicItems().filter(item => seasonForDate(item.date||item.monthKey)===key); }
function sanitizeSchedule(data,key) {
  if (!Array.isArray(data?.items)) return [];
  return data.items.filter(item=>item && ["duty","event"].includes(item.kind) && typeof item.id==="string" &&
    /^[a-zA-Z0-9æøåÆØÅ_-]+$/.test(item.id) && typeof item.title==="string" &&
    typeof item.monthKey==="string" && /^20\d{2}-\d{2}$/.test(item.monthKey) &&
    (item.date===null||typeof item.date==="string"&&/^20\d{2}-\d{2}-\d{2}$/.test(item.date)) && seasonForDate(item.date||item.monthKey)===key &&
    (item.kind !== "duty" || item.date===item.id)).map(item=>({
      id:item.id,kind:item.kind,date:item.date,monthKey:item.monthKey,title:item.title,
      time:typeof item.time==="string"?item.time:"",details:typeof item.details==="string"?item.details:""
    }));
}
function listenPublicSchedule() {
  onSnapshot(scheduleCollection(), snapshot=>{
    scheduleReadable=true;
    schedules=new Map(snapshot.docs.filter(entry=>/^20\d{2}-(var|haust)$/.test(entry.id)).map(entry=>[entry.id,sanitizeSchedule(entry.data(),entry.id)]));
    duties=mergeDuties(privateRows);
    render();
    if(approvedUser)loadPrivateData().catch(console.error);
  }, error=>{
    scheduleReadable=false;
    console.warn("Terminlisten i Firebase kunne ikke leses",error.code);
  });
}

function parseDateOnly(value) {
  const [y,m,d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function todayDateOnly() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatDate(value) {
  return new Intl.DateTimeFormat("nb-NO", { weekday:"long", day:"numeric", month:"long" }).format(parseDateOnly(value));
}

function monthName(value) {
  return new Intl.DateTimeFormat("nb-NO", { month:"long" }).format(parseDateOnly(value));
}

function escapeHtml(value="") {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function setAuthStatus(message, kind="info") {
  $("#authStatus").textContent = message;
  $("#authStatus").dataset.kind = kind;
}

function mergeDuties(rows) {
  const map = new Map(makeDefaultDuties().map(row => [row.date, row]));
  rows.filter(row => row.date && !row.eventId).forEach(row => {
    const base = map.get(row.date);
    if (!base && schedules.has(seasonForDate(row.date)) && !row.manual) return;
    map.set(row.date, {
      ...(base || {}),
      id:row.date,
      date:row.date,
      hoved:row.hoved || "",
      junior:row.junior || "",
      aspirant:row.aspirant || "",
      styre:row.styre || ""
    });
  });
  return [...map.values()].sort((a,b) => a.date.localeCompare(b.date));
}

function resolvedEvents() {
  return currentBaseEvents().map(base => {
    const saved = eventDocs.get(base.id) || {};
    return {
      ...base,
      ...saved,
      id:base.id,
      kind:"event",
      date:saved.date === "" ? null : (saved.date ?? base.date)
    };
  });
}

function dutyToTimeline(duty) {
  return {
    kind:"duty",
    id:duty.id,
    date:duty.date,
    title:duty.title || "Øving",
    time:duty.time || "",
    details:duty.details || "",
    hoved:duty.hoved,
    junior:duty.junior,
    aspirant:duty.aspirant,
    styre:duty.styre
  };
}

function eventToTimeline(event) {
  return { kind:"event", ...event };
}

function timelineItems() {
  const dated = [...duties.map(dutyToTimeline), ...resolvedEvents().filter(e => e.date).map(eventToTimeline)]
    .sort((a,b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
  const undated = resolvedEvents().filter(e => !e.date).map(eventToTimeline);
  return [...dated, ...undated];
}

function privateLines(item) {
  if (!approvedUser) return `<p class="muted">Logg inn for å se vakter og komité.</p><a class="private-login" href="#profileSection">Logg inn</a>`;
  const fields = [
    ["Hovedkorps", item.hoved, "hoved"], ["Juniorkorps", item.junior, "junior"], ["Aspirantkorps", item.aspirant, "aspirant"],
    ["Styrevakt", item.styre, "styre"], ["Komité", item.komite, "komite"], ["Mat", item.mat, "mat"]
  ].filter(([,value,role])=>value || (item.kind==="duty"&&["hoved","junior","aspirant","styre"].includes(role)));
  if (!fields.length) return `<p class="muted">Ingen vakt/komité er oppgitt.</p>`;
  return fields.map(([label,value,role]) => `<div class="timeline-meta role-${role}"><strong>${label}</strong><span class="${value?"":"unassigned"}">${escapeHtml(value||"Ikke tildelt")}</span></div>`).join("");
}

function renderTimelineCard(item) {
  const dateLabel = item.date ? formatDate(item.date) : "Dato mangler";
  const typeLabel = item.title || "Øving";
  const editButton = approvedUser
    ? `<button class="edit-btn" type="button" data-edit-kind="${item.kind}" data-edit-id="${item.id}">Rediger</button>`
    : "";
  return `<article class="timeline-card ${item.kind}" id="activity-${item.kind}-${escapeHtml(item.id)}" tabindex="-1">
    <div class="timeline-date">${escapeHtml(dateLabel)}</div>
    <div class="timeline-content">
      <div class="timeline-title-row">
        <div>
          <span class="timeline-type">${escapeHtml(typeLabel)}</span>
          ${item.time ? `<span class="timeline-time">${escapeHtml(item.time)}</span>` : ""}
        </div>
        ${editButton}
      </div>
      ${item.details ? `<p class="muted timeline-details">${escapeHtml(item.details)}</p>` : ""}
      <div class="timeline-private">${privateLines(item)}</div>
    </div>
  </article>`;
}

function isPastItem(item, today=todayDateOnly()) {
  return item.date ? parseDateOnly(item.date)<today :
    Boolean(item.monthKey && parseDateOnly(item.monthKey+"-01") < new Date(today.getFullYear(), today.getMonth(), 1));
}

function isMajorEvent(item) {
  // Excel distinguishes rehearsal and event/free-day; remove free days and routine rehearsals
  // without requiring manual categories or hard-coded dates for the other events.
  if (item.kind !== "event") return false;
  const title=(item.title||"").toLocaleLowerCase("nb-NO").trim();
  return Boolean(title) && !/ferie|fridag|skolefri|skulefri|helligdag|heilagdag|planleggingsdag|ingen (?:ordinær )?[øo]v|[øo]ving (?:utgår|utg[åa]r|avlyst)|^(?:fri|avlyst|stengt)(?:$|[\s.!–-])|^([øo]ving|felles[øo]ving|ekstra[øo]ving)(?:$|[\s.!–-])/i.test(title);
}

function upcomingMajorEvents() {
  const today=todayDateOnly();
  const key=item=>item.date||(item.monthKey?item.monthKey+"-99":"9999");
  return timelineItems().filter(item=>isMajorEvent(item)&&!isPastItem(item,today))
    .sort((a,b)=>key(a).localeCompare(key(b)));
}

function renderEventShortcuts() {
  const seen=new Set();
  const items=upcomingMajorEvents().filter(item=>{
    const title=item.title.trim().toLocaleLowerCase("nb-NO");
    if(seen.has(title))return false;
    seen.add(title);
    return true;
  }).slice(0,4);
  $("#allEventsBtn").hidden=items.length===0;
  const container=$("#eventShortcuts");
  container.replaceChildren();
  if (!items.length) {
    const empty=document.createElement("p");
    empty.className="event-shortcuts-empty";
    empty.textContent="Ingen større arrangement planlagt ennå.";
    container.append(empty);
    return;
  }
  for (const item of items) {
    const btn=document.createElement("button");
    btn.type="button";
    btn.className="event-shortcut";
    btn.dataset.eventId=item.id;
    const name=document.createElement("strong");
    name.textContent=item.title;
    const date=document.createElement("span");
    date.textContent=item.date
      ? new Intl.DateTimeFormat("nb-NO",{day:"numeric",month:"short"}).format(parseDateOnly(item.date))
      : item.monthKey ? monthName(item.monthKey+"-01")+" · dato kommer" : "Dato kommer";
    btn.append(name,date);
    container.append(btn);
  }
}

function renderTimeline() {
  const allItems = timelineItems();
  const today = todayDateOnly();
  const isPast = item => isPastItem(item,today);
  const upcomingItems = allItems.filter(item => !isPast(item));
  const pastItems = allItems.filter(isPast);

  const historyView=activeView==="history";
  const eventsView=activeView==="events";
  $("#timelineTitle").textContent=historyView?"Tidligere vakter":eventsView?"Større arrangement":activeView==="duties"?"Vakter":"Terminliste";
  const sortKey = item => item.date || (item.monthKey ? item.monthKey+"-99" : "9999");
  const visibleItems = (historyView ? pastItems : eventsView ? upcomingItems.filter(isMajorEvent) : upcomingItems).sort((a,b)=>
    historyView?sortKey(b).localeCompare(sortKey(a)):sortKey(a).localeCompare(sortKey(b)));
  const container = $("#timelineList");
  $("#timelineEmpty").hidden = visibleItems.length !== 0;
  $("#timelineEmpty").textContent=historyView?"Ingen tidligere aktiviteter eller vakter.":eventsView?"Ingen større arrangement planlagt ennå.":"Ingen kommende aktiviteter.";
  let currentMonth = "";
  let html = "";
  visibleItems.forEach(item => {
    const monthDate = item.date || (item.monthKey ? item.monthKey+"-01" : "");
    const month = monthDate ? monthName(monthDate)+" "+monthDate.slice(0,4) : (item.monthLabel || "Uten dato");
    if (month !== currentMonth) {
      currentMonth = month;
      html += `<h3 class="month-heading">${escapeHtml(month.charAt(0).toUpperCase() + month.slice(1))}</h3>`;
    }
    html += renderTimelineCard(item);
  });
  container.innerHTML = html;
}

function nextTimelineItem() {
  const today = todayDateOnly();
  return timelineItems().find(item => item.date && parseDateOnly(item.date) >= today) || null;
}

function renderNext() {
  const next = nextTimelineItem();
  $("#heroEditBtn").hidden=!approvedUser||!next;
  if (!next) {
    $("#nextItemDate").textContent = "";
    $("#nextItemTitle").textContent = "Ingen kommende aktiviteter";
    $("#nextItemSummary").innerHTML = "";
    return;
  }
  const date = formatDate(next.date);
  $("#nextItemDate").textContent=date.charAt(0).toUpperCase()+date.slice(1);
  $("#nextItemTitle").textContent = next.title || "Øving";
  const time = next.time ? `<strong class="hero-time">${escapeHtml(next.time)}</strong>` : "";
  const details = next.details ? `<p class="muted">${escapeHtml(next.details)}</p>` : "";
  const dutiesAndAssignments = `<div class="timeline-private next-private">${privateLines(next)}</div>`;
  $("#nextItemSummary").innerHTML = `${time}${details}${dutiesAndAssignments}`;
}

function render() {
  renderNext();
  renderEventShortcuts();
  renderTimeline();
  $("#addDutyBtn").disabled = !approvedUser;
  updateView();
}

async function loadPrivateData() {
  const userId=currentUser?.uid;
  const snapshot = await getDocs(dutiesCollection());
  if(!approvedUser||currentUser?.uid!==userId)return;
  const rows = snapshot.docs.map(entry => ({ id:entry.id, ...entry.data() }));
  privateRows=rows;
  duties = mergeDuties(rows);
  eventDocs = new Map(rows.filter(row => row.eventId).map(row => [row.eventId, row]));
  render();
}

async function checkMembership(user) {
  const memberSnap = await getDoc(memberDocument(user.uid));
  if(currentUser?.uid!==user.uid)return;
  approvedUser = memberSnap.exists();
  currentRole = approvedUser ? (memberSnap.data()?.role || "member") : null;
  if (!approvedUser) {
    duties = makeDefaultDuties();
    eventDocs = new Map();
    setAuthStatus(`Innlogget, men ikke godkjent ennå. UID: ${user.uid}`, "warning");
    render();
    return;
  }
  setAuthStatus(`Innlogget som ${user.email || "godkjent bruker"}`, "success");
  await loadPrivateData();
}

function openDutyDialog(duty=null) {
  if (!approvedUser) return;
  $("#dutyForm").reset();
  const isExisting = Boolean(duty);
  $("#dutyDateInput").disabled = isExisting;
  $("#dutyDateHelp").hidden = !isExisting;
  if (duty) {
    $("#dutyDateInput").value = duty.date;
    $("#hovedInput").value = duty.hoved || "";
    $("#juniorInput").value = duty.junior || "";
    $("#aspirantInput").value = duty.aspirant || "";
    $("#styreInput").value = duty.styre || "";
  } else {
    const next = duties.find(d => !d.hoved && !d.junior && !d.aspirant && !d.styre);
    $("#dutyDateInput").value = next?.date || "";
  }
  $("#dutyDialog").showModal();
}

function openEventDialog(eventId) {
  if (!approvedUser) return;
  const base = currentBaseEvents().find(e => e.id === eventId);
  if (!base) return;
  const saved = eventDocs.get(eventId) || {};
  const merged = { ...base, ...saved, date:saved.date === "" ? null : (saved.date ?? base.date) };
  $("#eventEditForm").reset();
  $("#eventIdInput").value = eventId;
  $("#eventDateInput").value = merged.date || "";
  $("#eventTimeInput").value = merged.time || "";
  $("#eventTitleInput").value = merged.title || "";
  $("#eventDetailsInput").value = merged.details || "";
  $("#eventHovedInput").value = merged.hoved || "";
  $("#eventJuniorInput").value = merged.junior || "";
  $("#eventAspirantInput").value = merged.aspirant || "";
  $("#eventStyreInput").value = merged.styre || "";
  $("#eventKomiteInput").value = merged.komite || "";
  $("#eventMatInput").value = merged.mat || "";
  $("#eventEditDialog").showModal();
}

function parseRows(text, count) {
  const rows = [], errors = [];
  text.split(/\r?\n/).forEach((raw,index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const separator = line.includes("\t") ? "\t" : "|";
    const parts = line.split(separator).map(x => x.trim());
    if (parts.length !== count) errors.push(`Linje ${index + 1}: forventet ${count} felt.`);
    else rows.push(parts);
  });
  return { rows, errors };
}

$("#loginBtn").addEventListener("click", async () => {
  if (!auth) return;
  try { await signInWithPopup(auth, new GoogleAuthProvider()); }
  catch (error) { console.error(error); setAuthStatus("Innlogging feilet.", "error"); }
});
$("#logoutBtn").addEventListener("click", async () => { if (auth) await signOut(auth); });
$("#addDutyBtn").addEventListener("click", () => openDutyDialog());
$("#jumpToTimelineBtn").addEventListener("click", () => navigate("calendar"));
$("#allEventsBtn").addEventListener("click", () => navigate("events"));
$("#eventShortcuts").addEventListener("click", event => {
  const button=event.target.closest("[data-event-id]");
  if(!button) return;
  navigate("events");
  const card=document.getElementById("activity-event-"+button.dataset.eventId);
  if(card){
    card.focus({preventScroll:true});
    card.scrollIntoView({block:"start",behavior:"auto"});
  }
});
$("#heroEditBtn").addEventListener("click",()=>{
  if(!approvedUser)return;
  const next=nextTimelineItem();
  if(!next)return;
  if(next.kind==="duty") {
    const duty=duties.find(d=>d.id===next.id);
    if(duty)openDutyDialog(duty);
  }else openEventDialog(next.id);
});
document.querySelector(".bottom-nav").addEventListener("click",event=>{
  const link=event.target.closest("[data-view]");
  if(!link)return;
  event.preventDefault();navigate(link.dataset.view);
});
$(".header-account").addEventListener("click",event=>{event.preventDefault();navigate("account");});
$("#nextItemSummary").addEventListener("click",event=>{
  if(event.target.closest(".private-login")){event.preventDefault();navigate("account");}
});
$("#timelineList").addEventListener("click",event=>{
  if(event.target.closest(".private-login")){event.preventDefault();navigate("account");}
});
window.addEventListener("hashchange",()=>{activeView=viewFromHash();updateView();renderTimeline();window.scrollTo(0,0);});
window.addEventListener("popstate",()=>{activeView=viewFromHash();updateView();renderTimeline();window.scrollTo(0,0);});
activeView=viewFromHash();
updateView();
$("#closeDutyBtn").addEventListener("click", () => $("#dutyDialog").close());
$("#cancelDutyBtn").addEventListener("click", () => $("#dutyDialog").close());
$("#closeEventEditBtn").addEventListener("click", () => $("#eventEditDialog").close());
$("#cancelEventEditBtn").addEventListener("click", () => $("#eventEditDialog").close());

$("#timelineList").addEventListener("click", event => {
  const button = event.target.closest("[data-edit-kind]");
  if (!button) return;
  if (button.dataset.editKind === "duty") {
    const duty = duties.find(d => d.id === button.dataset.editId);
    if (duty) openDutyDialog(duty);
  } else {
    openEventDialog(button.dataset.editId);
  }
});

$("#dutyForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!approvedUser || !db) return;
  const date = $("#dutyDateInput").value;
  if (!date) return;
  await setDoc(dutyDocument(date), {
    date,
    ...(!makeDefaultDuties().some(d=>d.date===date)?{manual:true}:{}),
    hoved:$("#hovedInput").value.trim(),
    junior:$("#juniorInput").value.trim(),
    aspirant:$("#aspirantInput").value.trim(),
    styre:$("#styreInput").value.trim(),
    updatedAt:serverTimestamp(),
    updatedBy:currentUser?.uid || null
  }, { merge:true });
  $("#dutyDialog").close();
  await loadPrivateData();
});

$("#eventEditForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!approvedUser || !db) return;
  const eventId = $("#eventIdInput").value;
  await setDoc(eventDocument(eventId), {
    eventId,
    date:$("#eventDateInput").value || "",
    time:$("#eventTimeInput").value.trim(),
    title:$("#eventTitleInput").value.trim(),
    details:$("#eventDetailsInput").value.trim(),
    hoved:$("#eventHovedInput").value.trim(),
    junior:$("#eventJuniorInput").value.trim(),
    aspirant:$("#eventAspirantInput").value.trim(),
    styre:$("#eventStyreInput").value.trim(),
    komite:$("#eventKomiteInput").value.trim(),
    mat:$("#eventMatInput").value.trim(),
    updatedAt:serverTimestamp(),
    updatedBy:currentUser?.uid || null
  }, { merge:true });
  $("#eventEditDialog").close();
  await loadPrivateData();
});

$("#importDutyBtn").addEventListener("click", () => { $("#importForm").reset(); $("#importResult").textContent=""; $("#importDialog").showModal(); });
$("#importEventBtn").addEventListener("click", () => { $("#eventImportForm").reset(); $("#eventImportResult").textContent=""; $("#eventImportDialog").showModal(); });
$("#closeImportBtn").addEventListener("click", () => $("#importDialog").close());
$("#cancelImportBtn").addEventListener("click", () => $("#importDialog").close());
$("#closeEventImportBtn").addEventListener("click", () => $("#eventImportDialog").close());
$("#cancelEventImportBtn").addEventListener("click", () => $("#eventImportDialog").close());

$("#importForm").addEventListener("submit", async event => {
  event.preventDefault();
  if(currentRole!=="admin"||!db)return;
  const parsed = parseRows($("#importText").value, 5);
  if (parsed.errors.length) return $("#importResult").textContent = parsed.errors.join(" ");
  const batch = writeBatch(db);
  parsed.rows.forEach(([date,hoved,junior,aspirant,styre]) => batch.set(dutyDocument(date), { date,hoved,junior,aspirant,styre,updatedAt:serverTimestamp(),updatedBy:currentUser?.uid || null }, { merge:true }));
  await batch.commit();
  $("#importResult").textContent = `${parsed.rows.length} vaktdatoer importert.`;
  await loadPrivateData();
});

$("#eventImportForm").addEventListener("submit", async event => {
  event.preventDefault();
  if(currentRole!=="admin"||!db)return;
  const parsed = parseRows($("#eventImportText").value, 7);
  if (parsed.errors.length) return $("#eventImportResult").textContent = parsed.errors.join(" ");
  const valid = new Set(currentBaseEvents().map(e => e.id));
  const bad = parsed.rows.find(([eventId]) => !valid.has(eventId));
  if (bad) return $("#eventImportResult").textContent = `Ukjent arrangement-id: ${bad[0]}`;
  const batch = writeBatch(db);
  parsed.rows.forEach(([eventId,hoved,junior,aspirant,styre,komite,mat]) => batch.set(eventDocument(eventId), { eventId,hoved,junior,aspirant,styre,komite,mat,updatedAt:serverTimestamp(),updatedBy:currentUser?.uid || null }, { merge:true }));
  await batch.commit();
  $("#eventImportResult").textContent = `${parsed.rows.length} arrangement oppdatert.`;
  await loadPrivateData();
});

let importSections=[], importRows=[], importBusy=false;
const assignmentLabels={hoved:"Hovedkorps",junior:"Juniorkorps",aspirant:"Aspirantkorps",styre:"Styrevakt",komite:"Komité",mat:"Mat"};
function localDateString(){
  const now=new Date(), pad=n=>String(n).padStart(2,"0");
  return now.getFullYear()+"-"+pad(now.getMonth()+1)+"-"+pad(now.getDate());
}
function activeSection(){return importSections[Number($("#scheduleSection").value)];}
function refreshImportCount(){
  const selected=importRows.filter(r=>r.include);
  $("#scheduleCount").textContent=selected.length+" aktiviteter • "+selected.filter(r=>r.kind==="duty").length+" øvinger • "+selected.filter(r=>r.warnings.length).length+" med avvik";
  $("#saveScheduleBtn").disabled=importBusy||!selected.length||!$("#scheduleWarningsAccepted").checked;
}
function drawImportRows(){
  const container=$("#schedulePreview"); container.replaceChildren();
  for(const row of importRows){
    const card=document.createElement("article");
    if(row.warnings.length)card.classList.add("has-warning");
    const heading=document.createElement("div"); heading.className="row-title";
    const title=document.createElement("strong");title.textContent="Rad "+row.row+" · "+row.monthKey;
    const checkLabel=document.createElement("label");checkLabel.className="check-line";
    const include=document.createElement("input");include.type="checkbox";include.checked=row.include;
    checkLabel.append(include,document.createTextNode("Importer"));
    heading.append(title,checkLabel);card.append(heading);
    include.addEventListener("change",()=>{row.include=include.checked;card.classList.toggle("excluded",!row.include);$("#scheduleWarningsAccepted").checked=false;refreshImportCount();});
    const grid=document.createElement("div");grid.className="two-column-fields";
    function field(label,key,type="text"){
      const wrap=document.createElement("label");wrap.textContent=label;
      const input=document.createElement("input");input.type=type;input.value=row[key];
      input.addEventListener("input",()=>{row[key]=input.value;$("#scheduleWarningsAccepted").checked=false;refreshImportCount();});
      wrap.append(input);return wrap;
    }
    grid.append(field("Dato (kan stå tom for arrangement)","date","date"));
    const kindWrap=document.createElement("label");kindWrap.textContent="Type";
    const kind=document.createElement("select");kind.add(new Option("Øving","duty"));kind.add(new Option("Arrangement / fridag","event"));kind.value=row.kind;
    kind.addEventListener("change",()=>{row.kind=kind.value;$("#scheduleWarningsAccepted").checked=false;refreshImportCount();});
    kindWrap.append(kind);grid.append(kindWrap);card.append(grid);
    card.append(field("Aktivitet","title"),field("Klokkeslett","time"),field("Informasjon (synlig for alle)","details"));
    if(row.warnings.length){const warning=document.createElement("p");warning.className="warning-line";warning.textContent=row.warnings.join(" ");card.append(warning);}
    const assignments=Object.entries(row.assignments).filter(([,v])=>v).map(([k,v])=>assignmentLabels[k]+": "+v);
    if(assignments.length){const names=document.createElement("p");names.className="row-private";names.textContent="Vakter (kun medlemmer): "+assignments.join(" · ");card.append(names);}
    card.hidden=$("#scheduleOnlyWarnings").checked&&!row.warnings.length;
    container.append(card);
  }
  refreshImportCount();
}
function rebuildImportPreview(resetYear=false){
  const section=activeSection(); if(!section)return;
  const suggested=suggestedYear(section);
  if(resetYear)$("#scheduleYear").value=suggested;
  const year=Number($("#scheduleYear").value);
  $("#scheduleYearNote").textContent=suggested!==section.year?
    "Overskriften i Excel sier "+section.year+", men ukedagene passer best med "+suggested+". Kontroller året.":
    "Kontroller at året og semesteret stemmer.";
  $("#scheduleWarningsAccepted").checked=false;
  $("#scheduleImportResult").textContent="";
  if(!Number.isInteger(year)||year<2024||year>2099){importRows=[];$("#schedulePreview").replaceChildren();refreshImportCount();return;}
  importRows=parseSection(section,year);
  drawImportRows();
}
function setImportBusy(busy){
  importBusy=busy;
  for(const id of ["scheduleFile","scheduleSection","scheduleYear","scheduleWarningsAccepted","scheduleOverwriteAssignments","scheduleOnlyWarnings","closeScheduleImportBtn","cancelScheduleImportBtn"])$("#"+id).disabled=busy;
  for(const input of $("#schedulePreview").querySelectorAll("input,select"))input.disabled=busy;
  refreshImportCount();
}
$("#importScheduleBtn").addEventListener("click",()=>{
  if(currentRole!=="admin")return;
  $("#scheduleImportForm").reset(); importSections=[]; importRows=[];
  $("#schedulePreview").replaceChildren(); $("#scheduleOptions").hidden=true;
  $("#scheduleImportResult").textContent=scheduleReadable?"":"Hvis lagring feiler, må Firebase-reglene for terminlisten publiseres.";
  $("#saveScheduleBtn").disabled=true;
  $("#scheduleImportDialog").showModal();
});
for(const id of ["closeScheduleImportBtn","cancelScheduleImportBtn"])$("#"+id).addEventListener("click",()=>{if(!importBusy)$("#scheduleImportDialog").close();});
$("#scheduleImportDialog").addEventListener("cancel",e=>{if(importBusy)e.preventDefault();});
$("#scheduleFile").addEventListener("change",async ()=>{
  const file=$("#scheduleFile").files[0]; importSections=[]; importRows=[];
  $("#scheduleOptions").hidden=true; $("#schedulePreview").replaceChildren();
  $("#scheduleImportResult").textContent=""; refreshImportCount();
  if(!file)return;
  setImportBusy(true);
  try{
    importSections=await readWorkbook(file);
    if(!importSections.length)throw new Error("Fant ingen terminliste i forventet Excel-oppsett. Arket må ha semesteroverskrift og månedsrader som den publiserte terminlisten.");
    $("#scheduleSection").replaceChildren();
    importSections.forEach((section,i)=>$("#scheduleSection").add(new Option(section.label+" ("+section.sheet+")",String(i))));
    // Default to the latest term in the workbook, not the obsolete first sheet.
    let best=0;
    importSections.forEach((s,i)=>{const rank=v=>suggestedYear(v)*2+(v.season==="haust"?1:0);if(rank(s)>=rank(importSections[best]))best=i;});
    $("#scheduleSection").value=String(best);
    $("#scheduleOptions").hidden=false;
    rebuildImportPreview(true);
  } catch(error){$("#scheduleImportResult").textContent=error.message||"Kunne ikke lese Excel-filen.";}
  finally{setImportBusy(false);}
});
$("#scheduleSection").addEventListener("change",()=>rebuildImportPreview(true));
$("#scheduleYear").addEventListener("change",()=>rebuildImportPreview());
$("#scheduleWarningsAccepted").addEventListener("change",refreshImportCount);
$("#scheduleOnlyWarnings").addEventListener("change",()=>{
  const only=$("#scheduleOnlyWarnings").checked;
  [...$("#schedulePreview").children].forEach((card,i)=>card.hidden=only&&!importRows[i].warnings.length);
});
$("#scheduleImportForm").addEventListener("submit",async event=>{
  event.preventDefault();
  if(importBusy||currentRole!=="admin"||!db||!$("#scheduleWarningsAccepted").checked)return;
  if(!scheduleReadable){$("#scheduleImportResult").textContent="Terminlisten i Firebase er ikke tilgjengelig. Publiser de nye Firestore-reglene og last appen på nytt.";return;}
  const section=activeSection(),year=Number($("#scheduleYear").value);
  if(!section||!Number.isInteger(year)||year<2024||year>2099)return;
  const key=seasonKey(year,section.season), today=localDateString(), userId=currentUser?.uid;
  const overwrite=$("#scheduleOverwriteAssignments").checked;
  let selected;
  try{selected=prepareImport(importRows,key,seasonItems(key),today);}
  catch(error){$("#scheduleImportResult").textContent=error.message;return;}
  const previous=seasonItems(key);
  const removed=previous.filter(old=>!selected.items.some(item=>item.id===old.id)).length;
  if(!window.confirm("Vil du importere "+selected.entries.length+" aktiviteter for "+(section.season==="var"?"våren ":"høsten ")+year+"?"+
    (removed?" "+removed+" tidligere oppførte aktiviteter som ikke er med i filen, fjernes fra kommende terminliste. Vaktdokumentene beholdes.":"") +
    (overwrite?" Utfylte Excel-vakter erstatter eksisterende vakter.":" Eksisterende vakter beholdes.")))return;
  setImportBusy(true);$("#scheduleImportResult").textContent="Lagrer terminlisten og vaktene …";
  let committed=false;
  try{
    const result=await runTransaction(db,async transaction=>{
      const scheduleRef=scheduleDocument(key);
      const current=await transaction.get(scheduleRef);
      const latest=current.exists()?sanitizeSchedule(current.data(),key):previous;
      // Recompute against latest data, without deleting historical items or overwriting newer assignments.
      const plan=prepareImport(importRows,key,latest,today);
      // Abort if another admin changed the published list after the preview.
      const fingerprint=items=>JSON.stringify(items.map(({id,kind,date,monthKey,title,time,details})=>[id,kind,date,monthKey,title,time,details]));
      if(fingerprint(latest)!==fingerprint(previous))throw new Error("Terminlisten ble endret mens du arbeidet. Lukk og åpne importen på nytt.");
      const refs=plan.entries.map(({item})=>item.kind==="duty"?dutyDocument(item.date):eventDocument(item.id));
      const snapshots=await Promise.all(refs.map(ref=>transaction.get(ref)));
      const publicList=plan.items.map(({id,kind,date,monthKey,title,time,details})=>({id,kind,date:date||null,monthKey,title,time:time||"",details:details||""}));
      // A single transaction makes the public calendar and private assignments update together.
      transaction.set(scheduleRef,{items:publicList,updatedAt:serverTimestamp()});
      let changed=0;
      plan.entries.forEach(({item,assignments},i)=>{
        const old=snapshots[i].data()||{}, patch={};
        for(const [name,value] of Object.entries(assignments)){
          if(value&&(overwrite||!old[name]))patch[name]=value;
        }
        if(Object.keys(patch).length)changed++;
        if(item.kind==="event"){
          // Replace old event metadata with the confirmed public schedule without erasing private fields.
          Object.assign(patch,{eventId:item.id,date:item.date||"",title:item.title,time:item.time,details:item.details});
        }else if(Object.keys(patch).length)patch.date=item.date;
        if(Object.keys(patch).length)transaction.set(refs[i],{...patch,updatedAt:serverTimestamp(),updatedBy:userId},{merge:true});
      });
      return {publicList, count:plan.entries.length, changed};
    });
    committed=true;
    schedules.set(key,result.publicList);
    duties=mergeDuties(privateRows);render();
    const status=result.count+" aktiviteter importert. Vakter oppdatert på "+result.changed+" aktiviteter.";
    $("#scheduleImportResult").textContent=status;
    try{await loadPrivateData();}catch(error){console.error(error);$("#scheduleImportResult").textContent=status+" Last siden på nytt for å se oppdaterte vakter.";}
    $("#scheduleOptions").hidden=true;importRows=[];$("#scheduleFile").value="";
  }catch(error){
    console.error(error);
    $("#scheduleImportResult").textContent=committed?"Terminlisten er lagret. Last siden på nytt.":error.code==="permission-denied"?
      "Lagring avvist. Kontroller administratorrollen og publiser de nye Firestore-reglene. Ingen data ble endret.":(error.message||"Kunne ikke importere. Ingen data ble endret.");
  }finally{setImportBusy(false);}
});

if (!firebaseReady) {
  $("#loginBtn").disabled = true;
  $("#logoutBtn").hidden = true;
  setAuthStatus("Firebase-konfigurasjonen mangler.", "warning");
  render();
} else {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  listenPublicSchedule();
  onAuthStateChanged(auth, async user => {
    currentUser = user;
    approvedUser = false;
    currentRole = null;
    privateRows = [];
    duties = makeDefaultDuties();
    eventDocs = new Map();
    if(!user && activeView==="import"){activeView="account";history.replaceState(null,"",viewHashes.account);}
    $("#loginBtn").hidden = Boolean(user);
    $("#logoutBtn").hidden = !user;
    render();
    if (!user) {
      setAuthStatus("Logg inn for å se vakter og redigere terminlista.");
      render();
      return;
    }
    try {
      setAuthStatus("Kontrollerer tilgang …");
      await checkMembership(user);
    } catch (error) {
      console.error(error);
      setAuthStatus(`Tilgang kunne ikke bekreftes. UID: ${user.uid}`, "error");
      render();
    }
  });
}


