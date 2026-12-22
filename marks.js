/* ==================================================
   MARKS ANALYSIS  (Combined Mathematics, Physics, Chemistry)
   - Each exam is entered in parts: MCQ, Structured, Essay
   - Storage: Supabase first, local fallback (per user)
   - Dashboard: filters, stats cards, charts, results table
   Uses from app.js: $, supabaseClient, currentUser, currentView,
   showOverlay, hideOverlay, showToast, escapeHtml, formatDateReadable, toDateKey
================================================== */

const MARKS_SUBJECTS = ["Combined Mathematics", "Physics", "Chemistry"];
const MARKS_PARTS = [
  { key: "mcq", label: "MCQ" },
  { key: "structured", label: "Structured" },
  { key: "essay", label: "Essay" },
];
const MARKS_PAPER_TYPES = ["MCQ", "Structured", "Essay", "Full Paper"];
const MARKS_LOCAL_KEY = "study_marks_v1";
const MARKS_MAX_TOTAL = 1000;   // per part
const MARKS_TABLE_ROWS = 25;

/* ==================================================
   SMALL UI HELPERS (cards, panels, chart drawing)
================================================== */

const marksCharts = {};
const marksCss = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

function marksCard(label, value, sub, cls = "") {
  return `<div class="an-card ${cls}"><span class="an-label">${label}</span><strong class="an-value">${value}</strong><span class="an-sub">${sub || ""}</span></div>`;
}

function marksPanel(title, body, extra = "") {
  return `<section class="panel an-panel ${extra}"><h2 class="panel-title">${title}</h2>${body}</section>`;
}

function marksChartBox(id, ok) {
  return ok ? `<div class="an-chart"><canvas id="${id}"></canvas></div>` : '<p class="an-empty">Not enough data yet</p>';
}

function marksDraw(id, cfg) {
  const el = $(id);
  if (!el) return;
  if (typeof Chart === "undefined") { el.parentElement.innerHTML = '<p class="an-empty">Charts unavailable (Chart.js did not load).</p>'; return; }
  const ink = marksCss("--ink-3"), line = marksCss("--line");
  cfg.options = { responsive: true, maintainAspectRatio: false, ...(cfg.options || {}) };
  cfg.options.plugins = { legend: { display: (cfg.data.datasets || []).length > 1, labels: { color: marksCss("--ink-2"), boxWidth: 12 } }, ...(cfg.options.plugins || {}) };
  const sc = cfg.options.scales || {};
  Object.keys(sc).forEach((k) => { sc[k].ticks = { color: ink, ...(sc[k].ticks || {}) }; sc[k].grid = { color: line, ...(sc[k].grid || {}) }; });
  marksCharts[id] = new Chart(el, cfg);
}

const marksState = {
  list: [],            // saved results
  status: "idle",      // idle | loading | ready | error
  error: "",
  loadedFor: null,     // user id the list was loaded for
  editingId: null,
  pendingDeleteId: null,
  saving: false,
  filters: { subject: "all", from: "", to: "" },
};

/* ==================================================
   PURE LOGIC (no DOM)
================================================== */

function marksPercent(obtained, total) {
  const o = Number(obtained);
  const t = Number(total);
  if (!Number.isFinite(o) || !Number.isFinite(t) || t <= 0 || o < 0 || o > t) return null;
  return (o / t) * 100;
}

function marksFormatPct(p) {
  return p == null ? "—" : `${p.toFixed(1)}%`;
}

function marksFormatNum(n) {
  return String(Number(Number(n).toFixed(2)));
}

function marksNewId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function marksIsRealDate(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Returns { value } for valid input, or { error }.
// input.parts = { mcq: {o, t}, structured: {o, t}, essay: {o, t} } with raw strings.
function marksValidate(input, todayKey) {
  const examName = String(input.examName ?? "").trim();
  if (!examName) return { error: "Enter an exam name." };
  if (examName.length > 80) return { error: "Exam name must be 80 characters or fewer." };

  const examDate = String(input.examDate ?? "");
  if (!marksIsRealDate(examDate)) return { error: "Choose a valid exam date." };
  if (todayKey && examDate > todayKey) return { error: "Exam date can't be in the future." };

  if (!MARKS_SUBJECTS.includes(input.subject)) return { error: "Choose a subject." };

  const round2 = (n) => Math.round(n * 100) / 100;
  const parts = { mcq: null, structured: null, essay: null };
  let obtained = 0;
  let total = 0;
  let count = 0;

  for (const p of MARKS_PARTS) {
    const raw = (input.parts && input.parts[p.key]) || {};
    const rawO = String(raw.o ?? "").trim();
    const rawT = String(raw.t ?? "").trim();
    if (rawO === "" && rawT === "") continue;
    if (rawO === "" || rawT === "") return { error: `${p.label}: enter both marks obtained and total marks, or leave both empty.` };
    const o = Number(rawO);
    const t = Number(rawT);
    if (!Number.isFinite(o) || !Number.isFinite(t)) return { error: `${p.label}: marks must be numbers.` };
    if (t <= 0) return { error: `${p.label}: total marks must be greater than 0.` };
    if (t > MARKS_MAX_TOTAL) return { error: `${p.label}: total marks can't be more than ${MARKS_MAX_TOTAL}.` };
    if (o < 0) return { error: `${p.label}: marks obtained can't be negative.` };
    if (o > t) return { error: `${p.label}: marks obtained can't be more than the total marks.` };
    parts[p.key] = { o: round2(o), t: round2(t) };
    obtained += parts[p.key].o;
    total += parts[p.key].t;
    count += 1;
  }
  if (count === 0) return { error: "Enter marks for at least one part (MCQ, Structured or Essay)." };

  const notes = String(input.notes ?? "").trim();
  if (notes.length > 300) return { error: "Notes must be 300 characters or fewer." };

  const onlyPart = MARKS_PARTS.find((p) => parts[p.key]);
  const paperType = count === 1 ? onlyPart.label : "Full Paper";
  return { value: { examName, examDate, subject: input.subject, paperType, parts, obtained: round2(obtained), total: round2(total), notes } };
}

function marksSort(list) {
  return list.slice().sort((a, b) => {
    if (a.examDate !== b.examDate) return a.examDate < b.examDate ? 1 : -1;
    return String(b.createdAt || "") < String(a.createdAt || "") ? -1 : 1;
  });
}

function marksFromRow(r) {
  const part = (o, t) => (o == null || t == null ? null : { o: Number(o), t: Number(t) });
  return {
    id: r.id,
    examName: r.exam_name,
    examDate: r.exam_date,
    subject: r.subject,
    paperType: r.paper_type,
    obtained: Number(r.marks_obtained),
    total: Number(r.total_marks),
    parts: {
      mcq: part(r.mcq_obtained, r.mcq_total),
      structured: part(r.structured_obtained, r.structured_total),
      essay: part(r.essay_obtained, r.essay_total),
    },
    notes: r.notes || "",
    createdAt: r.created_at || "",
  };
}

function marksToRow(m) {
  const p = m.parts || {};
  return {
    id: m.id,
    user_id: currentUser.id,
    exam_name: m.examName,
    exam_date: m.examDate,
    subject: m.subject,
    paper_type: m.paperType,
    marks_obtained: m.obtained,
    total_marks: m.total,
    mcq_obtained: p.mcq ? p.mcq.o : null,
    mcq_total: p.mcq ? p.mcq.t : null,
    structured_obtained: p.structured ? p.structured.o : null,
    structured_total: p.structured ? p.structured.t : null,
    essay_obtained: p.essay ? p.essay.o : null,
    essay_total: p.essay ? p.essay.t : null,
    notes: m.notes || null,
    updated_at: new Date().toISOString(),
  };
}

function marksErrorText(err) {
  const msg = String((err && err.message) || "");
  if ((err && err.code === "42P01") || /relation .*marks|Could not find the table/i.test(msg)) {
    return "The marks table isn't set up in Supabase yet. Run the marks SQL in the Supabase SQL Editor, then press Retry.";
  }
  if ((err && err.code === "42703") || /column .* does not exist|schema cache/i.test(msg)) {
    return "The marks table is missing the MCQ / Structured / Essay columns. Run the part-marks SQL in the Supabase SQL Editor, then press Retry.";
  }
  return "Couldn't reach Supabase. Showing the results saved on this device.";
}

/* ---------- analytics (pure) ---------- */

const marksPct = (m) => marksPercent(m.obtained, m.total);
const marksPartPct = (m, key) => (m.parts && m.parts[key] ? marksPercent(m.parts[key].o, m.parts[key].t) : null);
const marksMean = (nums) => (nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : null);

function marksFilterList(list, f) {
  return list.filter((m) => {
    if (f.subject && f.subject !== "all" && m.subject !== f.subject) return false;
    if (f.from && m.examDate < f.from) return false;
    if (f.to && m.examDate > f.to) return false;
    return true;
  });
}

// Dashboard numbers from the (already filtered) list. Returns null when empty.
function marksSummary(list) {
  if (!list.length) return null;
  const withPct = list.map((m) => ({ m, p: marksPct(m) })).filter((x) => x.p != null);
  if (!withPct.length) return null;
  const newest = (a, b) => (a.m.examDate !== b.m.examDate ? (a.m.examDate > b.m.examDate ? -1 : 1) : (String(a.m.createdAt) > String(b.m.createdAt) ? -1 : 1));
  const byDate = withPct.slice().sort(newest);
  const highest = withPct.slice().sort((a, b) => (b.p - a.p) || newest(a, b))[0];
  const lowest = withPct.slice().sort((a, b) => (a.p - b.p) || newest(a, b))[0];
  const subjects = {};
  MARKS_SUBJECTS.forEach((s) => {
    const own = withPct.filter((x) => x.m.subject === s);
    subjects[s] = { count: own.length, avg: marksMean(own.map((x) => x.p)) };
  });
  return {
    count: withPct.length,
    avg: marksMean(withPct.map((x) => x.p)),
    latest: byDate[0],
    highest,
    lowest,
    subjects,
  };
}

// Average % per part, per subject (null when that part was never entered).
function marksPartStats(list) {
  const out = {};
  MARKS_SUBJECTS.forEach((s) => {
    out[s] = {};
    MARKS_PARTS.forEach((p) => {
      const vals = list.filter((m) => m.subject === s).map((m) => marksPartPct(m, p.key)).filter((v) => v != null);
      out[s][p.key] = vals.length ? { avg: marksMean(vals), count: vals.length } : null;
    });
  });
  return out;
}

/* ==================================================
   LOCAL STORAGE (per user)
================================================== */

function marksLocalKey() {
  return `${MARKS_LOCAL_KEY}:${currentUser ? currentUser.id : "local"}`;
}

function marksReadLocal() {
  try {
    const a = JSON.parse(localStorage.getItem(marksLocalKey()));
    if (!Array.isArray(a)) return [];
    return a
      .filter((r) => r && typeof r.id === "string" && marksPercent(r.obtained, r.total) != null)
      .map((r) => ({ ...r, parts: r.parts || { mcq: null, structured: null, essay: null } }));
  } catch (err) {
    return [];
  }
}

function marksWriteLocal(list) {
  try { localStorage.setItem(marksLocalKey(), JSON.stringify(list)); } catch (err) { /* private mode */ }
}

/* ==================================================
   DATA ACCESS (Supabase first, local fallback)
================================================== */

async function loadMarks() {
  if (!currentUser) return;
  const uid = currentUser.id;
  marksState.status = "loading";
  marksState.error = "";
  renderMarks();

  const local = marksReadLocal();
  const pending = local.filter((m) => m.pending);

  try {
    if (pending.length) {
      const { error: upErr } = await supabaseClient.from("marks").upsert(pending.map(marksToRow), { onConflict: "id" });
      if (upErr) throw upErr;
    }
    const { data, error } = await supabaseClient
      .from("marks").select("*").eq("user_id", uid).order("exam_date", { ascending: false });
    if (error) throw error;
    if (!currentUser || currentUser.id !== uid) return;
    marksState.list = marksSort(data.map(marksFromRow));
    marksState.status = "ready";
    marksWriteLocal(marksState.list);
  } catch (err) {
    console.error("Marks load failed:", err);
    if (!currentUser || currentUser.id !== uid) return;
    marksState.list = marksSort(local);
    marksState.status = "error";
    marksState.error = marksErrorText(err);
  }
  marksState.loadedFor = uid;
  renderMarks();
}

async function marksSave(value, editingId) {
  const existing = editingId ? marksState.list.find((m) => m.id === editingId) : null;
  const record = { ...value, id: editingId || marksNewId(), createdAt: existing ? existing.createdAt : new Date().toISOString() };
  let synced = true;
  try {
    const { error } = await supabaseClient.from("marks").upsert(marksToRow(record), { onConflict: "id" });
    if (error) throw error;
  } catch (err) {
    console.error("Marks save to cloud failed:", err);
    synced = false;
    record.pending = true; // kept on this device, synced on the next successful load
  }
  marksState.list = marksSort([record, ...marksState.list.filter((m) => m.id !== record.id)]);
  marksWriteLocal(marksState.list);
  return { synced, record };
}

async function marksDelete(id) {
  const rec = marksState.list.find((m) => m.id === id);
  if (!rec) return true;
  if (!rec.pending) {
    try {
      const { error } = await supabaseClient.from("marks").delete().eq("id", id).eq("user_id", currentUser.id);
      if (error) throw error;
    } catch (err) {
      console.error("Marks delete failed:", err);
      return false;
    }
  }
  marksState.list = marksState.list.filter((m) => m.id !== id);
  marksWriteLocal(marksState.list);
  return true;
}

/* ==================================================
   RENDERING
================================================== */

function marksSubjectClass(subject) {
  return { "Combined Mathematics": "marks-subj-maths", Physics: "marks-subj-phys", Chemistry: "marks-subj-chem" }[subject] || "";
}

function marksSubjectColor(subject) {
  return marksCss({ "Combined Mathematics": "--maths", Physics: "--phys", Chemistry: "--chem" }[subject] || "--other");
}

function marksDestroyCharts() {
  Object.keys(marksCharts).forEach((k) => {
    if (k.indexOf("mk-") !== 0) return;
    try { marksCharts[k].destroy(); } catch (err) { /* already gone */ }
    delete marksCharts[k];
  });
}

function marksFiltersHTML(f) {
  const subjOpts = ["all", ...MARKS_SUBJECTS].map((s) => `<option value="${escapeHtml(s)}"${f.subject === s ? " selected" : ""}>${s === "all" ? "All subjects" : escapeHtml(s)}</option>`).join("");
  const active = f.subject !== "all" || f.from || f.to;
  return `<div class="an-filters">
    <label class="field"><span>Subject</span><select id="marks-f-subject" class="input">${subjOpts}</select></label>
    <label class="field"><span>From</span><input type="date" id="marks-f-from" class="input" value="${escapeHtml(f.from)}" /></label>
    <label class="field"><span>To</span><input type="date" id="marks-f-to" class="input" value="${escapeHtml(f.to)}" /></label>
    ${active ? `<button type="button" class="btn btn-secondary" data-marks-act="clear-filters">Clear filters</button>` : ""}
  </div>`;
}

function marksResultCard(label, entry, withName = true) {
  if (!entry) return marksCard(label, "—", "");
  const sub = `${escapeHtml(entry.m.examName)} · ${escapeHtml(entry.m.subject)} · ${escapeHtml(formatDateReadable(entry.m.examDate))}`;
  return marksCard(label, marksFormatPct(entry.p), withName ? sub : "");
}

function marksTableHTML(list) {
  const shown = list.slice(0, MARKS_TABLE_ROWS);
  const partCell = (m, key) => {
    const p = m.parts && m.parts[key];
    return p ? `${marksFormatNum(p.o)} / ${marksFormatNum(p.t)}` : "—";
  };
  const rows = shown.map((m) => `<tr>
      <td>${escapeHtml(formatDateReadable(m.examDate))}</td>
      <td><strong>${escapeHtml(m.examName)}</strong>${m.pending ? ` <span class="marks-pending">Not synced</span>` : ""}${m.notes ? `<span class="marks-note">${escapeHtml(m.notes)}</span>` : ""}</td>
      <td><span class="marks-subject ${marksSubjectClass(m.subject)}">${escapeHtml(m.subject)}</span></td>
      <td class="marks-num">${partCell(m, "mcq")}</td>
      <td class="marks-num">${partCell(m, "structured")}</td>
      <td class="marks-num">${partCell(m, "essay")}</td>
      <td class="marks-num">${marksFormatNum(m.obtained)} / ${marksFormatNum(m.total)}</td>
      <td class="marks-num marks-pct">${marksFormatPct(marksPct(m))}</td>
      <td class="marks-actions">
        <button type="button" class="icon-btn" data-marks-act="edit" data-id="${escapeHtml(m.id)}" aria-label="Edit ${escapeHtml(m.examName)}"><i class="fa-solid fa-pen"></i></button>
        <button type="button" class="icon-btn is-danger" data-marks-act="delete" data-id="${escapeHtml(m.id)}" aria-label="Delete ${escapeHtml(m.examName)}"><i class="fa-solid fa-trash"></i></button>
      </td>
    </tr>`).join("");
  const more = list.length > shown.length ? `<p class="an-sub marks-more">Showing the latest ${shown.length} of ${list.length}. Use the filters to narrow the list.</p>` : "";
  return marksPanel(`Recent exam results <span class="marks-count">${list.length}</span>`, `<div class="marks-table-wrap">
      <table class="marks-table">
        <thead><tr><th>Date</th><th>Exam</th><th>Subject</th><th class="marks-num">MCQ</th><th class="marks-num">Structured</th><th class="marks-num">Essay</th><th class="marks-num">Total</th><th class="marks-num">%</th><th><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>${more}`);
}

function renderMarks() {
  const root = $("marks-root");
  if (!root) return;
  const s = marksState;
  marksDestroyCharts();

  if (s.status === "idle" || s.status === "loading") {
    root.innerHTML = `<div class="marks-state" role="status"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Loading your results…</div>`;
    return;
  }

  let html = "";
  const pendingCount = s.list.filter((m) => m.pending).length;
  if (s.status === "error") {
    html += `<div class="marks-banner is-error" role="alert"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><span>${escapeHtml(s.error)}</span><button type="button" class="btn btn-secondary" data-marks-act="retry">Retry</button></div>`;
  } else if (pendingCount) {
    html += `<div class="marks-banner is-warn" role="status"><i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i><span>${pendingCount} ${pendingCount === 1 ? "result is" : "results are"} saved on this device only. ${pendingCount === 1 ? "It" : "They"} will sync when Supabase is reachable.</span><button type="button" class="btn btn-secondary" data-marks-act="retry">Sync now</button></div>`;
  }

  if (!s.list.length) {
    html += `<div class="empty-state panel">
      <i class="fa-solid fa-square-poll-vertical empty-icon" aria-hidden="true"></i>
      <h2>No exam results yet</h2>
      <p>Add your first result to see your marks and graphs here.</p>
      <button type="button" class="btn btn-primary" data-marks-act="add"><i class="fa-solid fa-plus"></i> Add result</button>
    </div>`;
    root.innerHTML = html;
    return;
  }

  const f = s.filters;
  html += marksFiltersHTML(f);

  if (f.from && f.to && f.from > f.to) {
    html += `<p class="an-note">The “From” date is after the “To” date. Change one of them to see results.</p>`;
    root.innerHTML = html;
    return;
  }

  const list = marksSort(marksFilterList(s.list, f));
  const sum = marksSummary(list);
  if (!sum) {
    html += `<div class="empty-state panel"><i class="fa-solid fa-filter empty-icon" aria-hidden="true"></i><h2>No results match these filters</h2><p>Try a different subject or date range.</p><button type="button" class="btn btn-secondary" data-marks-act="clear-filters">Clear filters</button></div>`;
    root.innerHTML = html;
    return;
  }

  // Stats cards
  html += `<div class="an-cards">
    ${marksCard("Overall average", marksFormatPct(sum.avg), `across ${sum.count} ${sum.count === 1 ? "exam" : "exams"}`)}
    ${marksResultCard("Latest result", sum.latest)}
    ${marksResultCard("Highest result", sum.highest)}
    ${marksResultCard("Lowest result", sum.lowest)}
    ${marksCard("Exams completed", String(sum.count), "in the selected range")}
  </div>`;

  // Subject-wise performance
  const subjCards = MARKS_SUBJECTS.map((subj) => {
    const x = sum.subjects[subj];
    return marksCard(escapeHtml(subj), x.count ? marksFormatPct(x.avg) : "—", x.count ? `${x.count} ${x.count === 1 ? "exam" : "exams"} · average` : "No results");
  }).join("");
  html += marksPanel("Subject-wise performance", `<div class="an-cards">${subjCards}</div>`);

  // Charts
  const subjectsWithData = MARKS_SUBJECTS.filter((x) => sum.subjects[x].count);
  const partStats = marksPartStats(list);
  const hasParts = MARKS_SUBJECTS.some((x) => MARKS_PARTS.some((p) => partStats[x][p.key]));
  const dates = Array.from(new Set(list.map((m) => m.examDate))).sort();

  html += `<div class="an-cols">
    ${marksPanel("Subject comparison", marksChartBox("mk-subject", true))}
    ${marksPanel("Performance by part", hasParts ? marksChartBox("mk-parts", true) : `<p class="an-empty">No MCQ / Structured / Essay marks entered in this range.</p>`)}
  </div>`;
  html += marksPanel("Exam performance history", marksChartBox("mk-history", true));
  html += `<div class="an-cols">${MARKS_SUBJECTS.map((subj) => {
    const has = sum.subjects[subj].count > 0;
    return marksPanel(escapeHtml(subj), has ? marksChartBox(`mk-subj-${MARKS_SUBJECTS.indexOf(subj)}`, true) : `<p class="an-empty">No results in this range.</p>`);
  }).join("")}</div>`;

  // Table
  html += marksTableHTML(list);
  root.innerHTML = html;

  /* ---- draw charts (after the canvases exist) ---- */
  const pctTick = (v) => `${v}%`;
  const pctTip = (c) => `${c.dataset.label}: ${c.parsed.y == null ? "—" : c.parsed.y.toFixed(1) + "%"}`;
  const yScale = { min: 0, max: 100, ticks: { callback: pctTick } };
  const tooltip = { callbacks: { label: pctTip } };

  marksDraw("mk-subject", {
    type: "bar",
    data: {
      labels: subjectsWithData,
      datasets: [{ label: "Average", data: subjectsWithData.map((x) => sum.subjects[x].avg), backgroundColor: subjectsWithData.map(marksSubjectColor), borderRadius: 8, maxBarThickness: 56 }],
    },
    options: { scales: { y: yScale, x: { grid: { display: false } } }, plugins: { legend: { display: false }, tooltip } },
  });

  if (hasParts) {
    marksDraw("mk-parts", {
      type: "bar",
      data: {
        labels: MARKS_PARTS.map((p) => p.label),
        datasets: subjectsWithData.map((subj) => ({
          label: subj,
          data: MARKS_PARTS.map((p) => (partStats[subj][p.key] ? partStats[subj][p.key].avg : null)),
          backgroundColor: marksSubjectColor(subj),
          borderRadius: 6,
          maxBarThickness: 34,
        })),
      },
      options: { scales: { y: yScale, x: { grid: { display: false } } }, plugins: { tooltip } },
    });
  }

  marksDraw("mk-history", {
    type: "line",
    data: {
      labels: dates.map((d) => formatDateReadable(d)),
      datasets: subjectsWithData.map((subj) => ({
        label: subj,
        data: dates.map((d) => {
          const v = list.filter((m) => m.subject === subj && m.examDate === d).map(marksPct).filter((x) => x != null);
          return v.length ? marksMean(v) : null;
        }),
        borderColor: marksSubjectColor(subj),
        backgroundColor: marksSubjectColor(subj),
        tension: 0.3,
        spanGaps: true,
        pointRadius: 4,
        pointHoverRadius: 6,
        borderWidth: 2.5,
      })),
    },
    options: { scales: { y: yScale }, plugins: { tooltip }, interaction: { mode: "index", intersect: false } },
  });

  const partStyle = { mcq: { dash: [], css: "--ink-2" }, structured: { dash: [6, 4], css: "--ink-3" }, essay: { dash: [2, 3], css: "--line-strong" } };
  MARKS_SUBJECTS.forEach((subj, i) => {
    if (!sum.subjects[subj].count) return;
    const own = list.filter((m) => m.subject === subj).slice().sort((a, b) => (a.examDate < b.examDate ? -1 : a.examDate > b.examDate ? 1 : String(a.createdAt) < String(b.createdAt) ? -1 : 1));
    const datasets = [{
      label: "Overall",
      data: own.map(marksPct),
      borderColor: marksSubjectColor(subj),
      backgroundColor: marksSubjectColor(subj),
      tension: 0.3, spanGaps: true, pointRadius: 4, borderWidth: 3,
    }];
    MARKS_PARTS.forEach((p) => {
      if (!own.some((m) => marksPartPct(m, p.key) != null)) return;
      datasets.push({
        label: p.label,
        data: own.map((m) => marksPartPct(m, p.key)),
        borderColor: marksCss(partStyle[p.key].css),
        backgroundColor: marksCss(partStyle[p.key].css),
        borderDash: partStyle[p.key].dash,
        tension: 0.3, spanGaps: true, pointRadius: 3, borderWidth: 2,
      });
    });
    marksDraw(`mk-subj-${i}`, {
      type: "line",
      data: { labels: own.map((m) => formatDateReadable(m.examDate)), datasets },
      options: { scales: { y: yScale }, plugins: { tooltip }, interaction: { mode: "index", intersect: false } },
    });
  });
}

/* ==================================================
   FORM (add / edit)
================================================== */

function marksFormError(message) {
  const el = $("marks-form-error");
  el.textContent = message || "";
  el.hidden = !message;
}

function marksReadParts() {
  const parts = {};
  MARKS_PARTS.forEach((p) => { parts[p.key] = { o: $(`marks-${p.key}-o`).value, t: $(`marks-${p.key}-t`).value }; });
  return parts;
}

function updateMarksPreview() {
  let o = 0, t = 0, any = false;
  const parts = marksReadParts();
  MARKS_PARTS.forEach((p) => {
    const raw = parts[p.key];
    if (String(raw.o).trim() === "" || String(raw.t).trim() === "") return;
    const po = Number(raw.o), pt = Number(raw.t);
    if (marksPercent(po, pt) == null) return;
    o += po; t += pt; any = true;
  });
  $("marks-pct-preview").textContent = any ? `${marksFormatNum(o)} / ${marksFormatNum(t)} = ${marksFormatPct(marksPercent(o, t))}` : "—";
}

function openMarksModal(id = null) {
  const m = id ? marksState.list.find((x) => x.id === id) : null;
  marksState.editingId = m ? m.id : null;
  const today = toDateKey(new Date());
  $("marks-modal-title").textContent = m ? "Edit exam result" : "Add exam result";
  $("marks-save-btn").textContent = m ? "Save changes" : "Save result";
  $("marks-name").value = m ? m.examName : "";
  $("marks-date").max = today;
  $("marks-date").value = m ? m.examDate : today;
  $("marks-subject").value = m ? m.subject : MARKS_SUBJECTS[0];
  MARKS_PARTS.forEach((p) => {
    const part = m && m.parts ? m.parts[p.key] : null;
    $(`marks-${p.key}-o`).value = part ? marksFormatNum(part.o) : "";
    $(`marks-${p.key}-t`).value = part ? marksFormatNum(part.t) : "";
  });
  $("marks-notes").value = m ? m.notes : "";
  marksFormError(m && !MARKS_PARTS.some((p) => m.parts && m.parts[p.key])
    ? "This older result has no part breakdown. Enter its MCQ, Structured and/or Essay marks to save it."
    : "");
  updateMarksPreview();
  showOverlay($("marks-modal"), "#marks-name");
}

async function onMarksSubmit(e) {
  e.preventDefault();
  if (marksState.saving) return;
  const result = marksValidate({
    examName: $("marks-name").value,
    examDate: $("marks-date").value,
    subject: $("marks-subject").value,
    parts: marksReadParts(),
    notes: $("marks-notes").value,
  }, toDateKey(new Date()));
  if (result.error) { marksFormError(result.error); return; }

  marksState.saving = true;
  $("marks-save-btn").disabled = true;
  const wasEditing = !!marksState.editingId;
  const { synced } = await marksSave(result.value, marksState.editingId);
  marksState.saving = false;
  $("marks-save-btn").disabled = false;

  hideOverlay($("marks-modal"));
  marksState.editingId = null;
  if (marksState.status !== "error") marksState.status = "ready";
  renderMarks();
  if (synced) showToast(wasEditing ? "Result updated" : "Result saved");
  else showToast("Saved on this device only. It will sync when Supabase is reachable.", "error");
}

/* ==================================================
   DELETE
================================================== */

function openMarksDelete(id) {
  const m = marksState.list.find((x) => x.id === id);
  if (!m) return;
  marksState.pendingDeleteId = id;
  $("marks-delete-text").textContent = `“${m.examName}” (${m.subject}, ${marksFormatNum(m.obtained)} / ${marksFormatNum(m.total)}) will be removed. This can't be undone.`;
  showOverlay($("marks-delete-modal"), "#marks-delete-cancel");
}

async function confirmMarksDelete() {
  const id = marksState.pendingDeleteId;
  if (!id) return;
  const btn = $("marks-delete-confirm");
  btn.disabled = true;
  const ok = await marksDelete(id);
  btn.disabled = false;
  hideOverlay($("marks-delete-modal"));
  marksState.pendingDeleteId = null;
  renderMarks();
  if (ok) showToast("Result deleted");
  else showToast("Couldn't delete the result. Check your connection and try again.", "error");
}

/* ==================================================
   HOOKS USED BY app.js
================================================== */

function renderMarksView() {
  if (!currentUser) { renderMarks(); return; }
  if (marksState.loadedFor !== currentUser.id && marksState.status !== "loading") loadMarks();
  else renderMarks();
}

function onMarksAuth() {
  marksState.loadedFor = null;
  marksState.status = "idle";
  marksState.list = [];
  if (currentView === "marks") renderMarksView();
}

function resetMarks() {
  Object.assign(marksState, { list: [], status: "idle", error: "", loadedFor: null, editingId: null, pendingDeleteId: null, saving: false, filters: { subject: "all", from: "", to: "" } });
  renderMarks();
}

function closeMarksModals() {
  hideOverlay($("marks-modal"));
  hideOverlay($("marks-delete-modal"));
  marksState.editingId = null;
  marksState.pendingDeleteId = null;
}

function initMarksUI() {
  $("marks-add-btn").addEventListener("click", () => openMarksModal());
  const root = $("marks-root");
  root.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-marks-act]");
    if (!btn) return;
    const act = btn.dataset.marksAct;
    if (act === "add") openMarksModal();
    else if (act === "edit") openMarksModal(btn.dataset.id);
    else if (act === "delete") openMarksDelete(btn.dataset.id);
    else if (act === "retry") loadMarks();
    else if (act === "clear-filters") { marksState.filters = { subject: "all", from: "", to: "" }; renderMarks(); }
  });
  root.addEventListener("change", (e) => {
    const id = e.target.id;
    if (id === "marks-f-subject") marksState.filters.subject = e.target.value;
    else if (id === "marks-f-from") marksState.filters.from = e.target.value;
    else if (id === "marks-f-to") marksState.filters.to = e.target.value;
    else return;
    renderMarks();
  });
  $("marks-form").addEventListener("submit", onMarksSubmit);
  MARKS_PARTS.forEach((p) => {
    $(`marks-${p.key}-o`).addEventListener("input", updateMarksPreview);
    $(`marks-${p.key}-t`).addEventListener("input", updateMarksPreview);
  });
  $("marks-modal-close").addEventListener("click", () => hideOverlay($("marks-modal")));
  $("marks-cancel-btn").addEventListener("click", () => hideOverlay($("marks-modal")));
  $("marks-delete-close").addEventListener("click", () => hideOverlay($("marks-delete-modal")));
  $("marks-delete-cancel").addEventListener("click", () => hideOverlay($("marks-delete-modal")));
  $("marks-delete-confirm").addEventListener("click", confirmMarksDelete);
  renderMarks();
}

if (!globalThis.__MARKS_TEST__) initMarksUI();
