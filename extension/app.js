const API_BASE =
  location.protocol === "http:" || location.protocol === "https:"
    ? location.origin
    : String(window.CONTADOR_LABS_API_BASE || "http://127.0.0.1:8765").replace(
        /\/$/,
        ""
      );

const SESSION_STORAGE_KEY = "contador_labs_session_id";

function getSessionId() {
  try {
    let id = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!id) {
      id =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(SESSION_STORAGE_KEY, id);
    }
    return id;
  } catch (_err) {
    if (!window.__contadorLabsSessionId) {
      window.__contadorLabsSessionId = `sess-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
    }
    return window.__contadorLabsSessionId;
  }
}

function apiHeaders(extra = {}) {
  return {
    "X-Session-Id": getSessionId(),
    ...extra,
  };
}

const uploadCard = document.getElementById("uploadCard");
const dropzone = document.getElementById("dropzone");
const pdfInput = document.getElementById("pdfInput");
const btnSelectPdf = document.getElementById("btnSelectPdf");
const progressCard = document.getElementById("progressCard");
const progressText = document.getElementById("progressText");
const progressPct = document.getElementById("progressPct");
const progressBar = document.getElementById("progressBar");
const kpiSection = document.getElementById("kpiSection");
const patientsCard = document.getElementById("patientsCard");
const patientsList = document.getElementById("patientsList");
const resultsCard = document.getElementById("resultsCard");
const searchInput = document.getElementById("searchInput");
const btnClear = document.getElementById("btnClear");
const btnExportExcel = document.getElementById("btnExportExcel");

let searchTimer = null;

btnSelectPdf.addEventListener("click", () => pdfInput.click());
pdfInput.addEventListener("change", (e) => handlePdfFiles(e.target.files));

dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  handlePdfFiles(e.dataTransfer.files);
});

searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshStateFromServer, 100);
});
btnClear.addEventListener("click", resetAll);
btnExportExcel.addEventListener("click", exportToExcel);

const isDrawer =
  new URLSearchParams(location.search).get("mode") === "drawer" ||
  window.self !== window.top;

if (isDrawer) {
  const btnToggleWidth = document.getElementById("btnToggleWidth");
  const btnCloseDrawer = document.getElementById("btnCloseDrawer");

  if (btnToggleWidth) {
    btnToggleWidth.classList.remove("hidden");
    btnToggleWidth.addEventListener("click", () => {
      window.parent.postMessage({ type: "CONTADOR_LABS_TOGGLE_WIDTH" }, "*");
    });
  }

  if (btnCloseDrawer) {
    btnCloseDrawer.classList.remove("hidden");
    btnCloseDrawer.addEventListener("click", () => {
      window.parent.postMessage({ type: "CONTADOR_LABS_CLOSE" }, "*");
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      window.parent.postMessage({ type: "CONTADOR_LABS_CLOSE" }, "*");
    }
  });

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.type !== "CONTADOR_LABS_WIDTH_STATE" || !btnToggleWidth) return;
    btnToggleWidth.dataset.wide = data.wide ? "true" : "false";
    btnToggleWidth.title = data.wide ? "Reducir panel" : "Ampliar panel";
    btnToggleWidth.setAttribute(
      "aria-label",
      data.wide ? "Reducir panel" : "Ampliar panel"
    );
  });
}

function setProgress(text, pct) {
  progressText.textContent = text;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  progressPct.textContent = `${clamped}%`;
  progressBar.style.width = `${clamped}%`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showOfflineError() {
  progressCard.classList.remove("hidden");
  setProgress(
    `No se pudo conectar con el servidor Polars (${API_BASE}).`,
    0
  );
}

async function refreshStateFromServer() {
  try {
    const q = encodeURIComponent(searchInput.value || "");
    const res = await fetch(`${API_BASE}/api/state?q=${q}`, {
      headers: apiHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const state = await res.json();
    renderDashboard(state);
  } catch (_err) {
    showOfflineError();
  }
}

async function handlePdfFiles(files) {
  const pdfFiles = Array.from(files).filter(
    (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
  );
  if (pdfFiles.length === 0) return;

  progressCard.classList.remove("hidden");
  setProgress("Conectando con motor Polars...", 3);

  const formData = new FormData();
  for (const file of pdfFiles) {
    formData.append("files", file, file.name);
  }

  try {
    const response = await fetch(`${API_BASE}/api/process`, {
      method: "POST",
      headers: apiHeaders(),
      body: formData,
    });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const msg = JSON.parse(trimmed);
        if (msg.type === "progress") {
          setProgress(msg.text, msg.pct);
        } else if (msg.type === "done") {
          setProgress(msg.text, msg.pct ?? 100);
          renderDashboard(msg.state);
        } else if (msg.type === "error") {
          setProgress(`Error al procesar PDF: ${msg.message}`, 0);
        }
      }
    }

    const tail = buffer.trim();
    if (tail) {
      const msg = JSON.parse(tail);
      if (msg.type === "done") {
        setProgress(msg.text, msg.pct ?? 100);
        renderDashboard(msg.state);
      } else if (msg.type === "error") {
        setProgress(`Error al procesar PDF: ${msg.message}`, 0);
      }
    }
  } catch (err) {
    console.error(err);
    showOfflineError();
  } finally {
    pdfInput.value = "";
  }
}

function renderDashboard(state) {
  const hasData = Boolean(state && state.hasData);
  uploadCard.classList.toggle("compact", hasData);
  kpiSection.classList.toggle("hidden", !hasData);
  patientsCard.classList.toggle("hidden", !hasData);
  resultsCard.classList.toggle("hidden", !hasData);

  if (!hasData) {
    patientsList.innerHTML = "";
    document.querySelector("#resultsTable tbody").innerHTML = "";
    document.getElementById("tableGrandTotal").textContent = "0";
    document.getElementById("kpiTotalProcs").textContent = "0";
    document.getElementById("kpiUniqueProcs").textContent = "0";
    document.getElementById("kpiTotalOrders").textContent = "0";
    document.getElementById("kpiTotalPatients").textContent = "0";
    return;
  }

  const kpis = state.kpis || {};
  document.getElementById("kpiTotalProcs").textContent = kpis.totalProcs ?? 0;
  document.getElementById("kpiUniqueProcs").textContent = kpis.uniqueProcs ?? 0;
  document.getElementById("kpiTotalOrders").textContent = kpis.totalOrders ?? 0;
  document.getElementById("kpiTotalPatients").textContent = kpis.totalPatients ?? 0;

  const files = Array.isArray(state.files) ? state.files : [];
  patientsList.innerHTML = files
    .map((f) => {
      const isOcr = String(f.engineLabel || "").includes("OCR");
      const shortEngine = isOcr ? "OCR" : "Nativo";
      const studyWord = f.studyCount === 1 ? "estudio" : "estudios";
      const orderWord = f.ordersCount === 1 ? "orden" : "órdenes";
      const safeName = escapeHtml(f.patientName);
      const safeDoc = escapeHtml(f.patientDoc);
      const safeFile = escapeHtml(f.fileName);
      return `
      <div class="patient-item">
        <div class="patient-top">
          <div class="patient-name">${safeName}</div>
          <span class="patient-total">${f.studyCount} ${studyWord}</span>
        </div>
        <div class="patient-meta">
          <span>Doc: ${safeDoc}</span>
          <span class="patient-dot">·</span>
          <span>${f.ordersCount} ${orderWord}</span>
          <span class="patient-dot">·</span>
          <span class="tag ${isOcr ? "tag-warn" : "tag-ok"}" title="${escapeHtml(f.engineLabel)}">${shortEngine}</span>
        </div>
        <div class="patient-file" title="${safeFile}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
          </svg>
          <span>${safeFile}</span>
        </div>
      </div>`;
    })
    .join("");

  const results = Array.isArray(state.results) ? state.results : [];
  document.querySelector("#resultsTable tbody").innerHTML = results
    .map(
      (row, idx) => `
      <tr>
        <td class="col-index">${idx + 1}</td>
        <td class="col-study">${escapeHtml(row.estudio)}</td>
        <td class="text-right"><span class="count-pill">${row.cantidad}</span></td>
      </tr>`
    )
    .join("");

  document.getElementById("tableGrandTotal").textContent = state.grandTotal ?? 0;
}

async function exportToExcel() {
  try {
    const res = await fetch(`${API_BASE}/api/export`, {
      headers: apiHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Conteo_Laboratorios.xlsx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error(err);
    showOfflineError();
  }
}

async function resetAll() {
  pdfInput.value = "";
  searchInput.value = "";
  progressCard.classList.add("hidden");
  try {
    const res = await fetch(`${API_BASE}/api/reset`, {
      method: "POST",
      headers: apiHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const state = await res.json();
    renderDashboard(state);
  } catch (err) {
    console.error(err);
    renderDashboard({ hasData: false });
    showOfflineError();
  }
}

(async function init() {
  try {
    const res = await fetch(`${API_BASE}/api/state`, {
      headers: apiHeaders(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const state = await res.json();
    if (state.hasData) {
      renderDashboard(state);
    }
  } catch (_err) {
    showOfflineError();
  }
})();
