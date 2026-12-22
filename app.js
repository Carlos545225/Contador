const hasPdfJs = typeof pdfjsLib !== "undefined";
const hasExcelJs = typeof ExcelJS !== "undefined";
const hasTesseract = typeof Tesseract !== "undefined";

const DEFAULT_TITLE = "Contador de Laboratorios";
const STORAGE_KEY = "contador_labs_state_v1";
const OCR_LANG_PATH = "https://tessdata.projectnaptha.com/4.0.0_fast";

if (hasPdfJs) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

let studyCounts = new Map();
let processedFiles = [];
let nextFileId = 1;
let selectedFileId = null;

let ocrScheduler = null;
let ocrWorkers = [];
let ocrInitPromise = null;

let pendingQueue = [];
let isProcessing = false;
let batchTotalFiles = 0;
let batchCompletedFiles = 0;

let keepAliveWorker = null;
let keepAliveBlobUrl = null;
let releaseWakeLock = null;

let pipWindow = null;
let lastProgressText = "Listo para analizar órdenes en PDF.";
let lastProgressPct = 0;

const uploadCard = document.getElementById("uploadCard");
const btnMiniWindow = document.getElementById("btnMiniWindow");
const miniBtnLabel = document.getElementById("miniBtnLabel");
const btnPopoutProgress = document.getElementById("btnPopoutProgress");
const btnNotifications = document.getElementById("btnNotifications");
const notifBtnLabel = document.getElementById("notifBtnLabel");
const dropzone = document.getElementById("dropzone");
const pdfInput = document.getElementById("pdfInput");
const btnSelectPdf = document.getElementById("btnSelectPdf");
const progressCard = document.getElementById("progressCard");
const progressText = document.getElementById("progressText");
const progressPct = document.getElementById("progressPct");
const progressBar = document.getElementById("progressBar");
const kpiSection = document.getElementById("kpiSection");
const workspaceGrid = document.getElementById("workspaceGrid");
const patientsCard = document.getElementById("patientsCard");
const patientsFilterHint = document.getElementById("patientsFilterHint");
const patientsList = document.getElementById("patientsList");
const resultsCard = document.getElementById("resultsCard");
const activeFileFilter = document.getElementById("activeFileFilter");
const activeFileFilterText = document.getElementById("activeFileFilterText");
const btnClearFileFilter = document.getElementById("btnClearFileFilter");
const searchInput = document.getElementById("searchInput");
const btnClear = document.getElementById("btnClear");
const btnExportExcel = document.getElementById("btnExportExcel");

btnSelectPdf.addEventListener("click", () => {
  pdfInput.click();
  if (supportsDocPiP && (!pipWindow || pipWindow.closed)) {
    openMiniWindow({ silent: true, toggle: false });
  }
});
pdfInput.addEventListener("change", (e) => {
  handlePdfFiles(e.target.files);
  pdfInput.value = "";
});

dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  const dropped = Array.from(e.dataTransfer.files || []);
  const hasPdf = dropped.some(
    (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
  );
  if (hasPdf && supportsDocPiP && (!pipWindow || pipWindow.closed)) {
    openMiniWindow({ silent: true, toggle: false });
  }
  handlePdfFiles(dropped);
});

searchInput.addEventListener("input", renderResultsTable);
btnClear.addEventListener("click", resetAll);
btnExportExcel.addEventListener("click", exportToExcel);
btnClearFileFilter.addEventListener("click", () => {
  selectedFileId = null;
  updateDashboard();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (isProcessing && supportsDocPiP && (!pipWindow || pipWindow.closed)) {
      openMiniWindow({ silent: true, toggle: false });
    }
  } else if (!isProcessing) {
    document.title = DEFAULT_TITLE;
  }
});

const supportsNotifications = typeof window !== "undefined" && "Notification" in window;

function updateNotificationButton() {
  if (!btnNotifications || !notifBtnLabel) return;
  if (!supportsNotifications) {
    btnNotifications.classList.add("hidden");
    return;
  }
  btnNotifications.classList.remove("hidden");
  const perm = Notification.permission;
  btnNotifications.dataset.state = perm;
  if (perm === "granted") {
    notifBtnLabel.textContent = "Avisos activos";
    btnNotifications.title = "Las notificaciones están activas. Clic para probar.";
  } else if (perm === "denied") {
    notifBtnLabel.textContent = "Avisos bloqueados";
    btnNotifications.title = "Notificaciones bloqueadas en el navegador. Actívalas desde el candado de la barra de direcciones.";
  } else {
    notifBtnLabel.textContent = "Activar avisos";
    btnNotifications.title = "Recibe una notificación cuando termine el análisis.";
  }
}

async function requestNotificationPermission(showTestOnGranted = false) {
  if (!supportsNotifications) return "unsupported";
  if (Notification.permission === "granted") {
    if (showTestOnGranted) {
      try {
        const n = new Notification(DEFAULT_TITLE, {
          body: "Notificaciones activas. Te avisaremos al terminar cada análisis.",
          icon: "favicon.svg",
          tag: "contador-labs-test",
        });
        n.onclick = () => {
          window.focus();
          n.close();
        };
      } catch (_err) {
        // Ignorar si el navegador bloquea la notificación
      }
    }
    return "granted";
  }
  if (Notification.permission === "denied") {
    updateNotificationButton();
    return "denied";
  }
  try {
    const result = await Notification.requestPermission();
    updateNotificationButton();
    if (result === "granted" && showTestOnGranted) {
      try {
        const n = new Notification(DEFAULT_TITLE, {
          body: "Listo. Te avisaremos cuando finalice el análisis de tus PDFs.",
          icon: "favicon.svg",
          tag: "contador-labs-test",
        });
        n.onclick = () => {
          window.focus();
          n.close();
        };
      } catch (_err) {
        // Ignorar
      }
    }
    return result;
  } catch (_err) {
    return "default";
  }
}

function playCompletionChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 587.33, start: 0, dur: 0.14 },
      { freq: 880.0, start: 0.12, dur: 0.24 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.08, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
    setTimeout(() => {
      try {
        ctx.close();
      } catch (_e) {}
    }, 600);
  } catch (_err) {
    // Ignorar si AudioContext está bloqueado
  }
}

function notifyAnalysisComplete(doneCount, hadError) {
  if (doneCount <= 0) return;

  playCompletionChime();

  if (!supportsNotifications || Notification.permission !== "granted") {
    return;
  }

  const totalProcs = Array.from(studyCounts.values()).reduce((sum, n) => sum + n, 0);
  const fileWord = doneCount === 1 ? "archivo" : "archivos";
  const title = hadError
    ? "Análisis completado con advertencias"
    : "Análisis de laboratorios listo";
  const body =
    hadError
      ? `Se procesaron ${doneCount} ${fileWord}. Total acumulado: ${totalProcs} procedimientos.`
      : `${doneCount} ${fileWord} procesados · ${totalProcs} procedimientos en total.`;

  try {
    const n = new Notification(title, {
      body,
      icon: "favicon.svg",
      tag: "contador-labs-done",
      renotify: true,
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch (_err) {
    // Ignorar si el sistema no permite crear notificaciones desde este contexto
  }
}

if (btnNotifications) {
  btnNotifications.addEventListener("click", () => {
    requestNotificationPermission(true);
  });
}

const supportsDocPiP =
  typeof window !== "undefined" &&
  "documentPictureInPicture" in window &&
  typeof window.documentPictureInPicture.requestWindow === "function";

function updateMiniWindowButton() {
  const isOpen = Boolean(pipWindow && !pipWindow.closed);
  if (btnMiniWindow) {
    btnMiniWindow.dataset.active = isOpen ? "true" : "false";
    btnMiniWindow.title = isOpen
      ? "Cerrar ventana flotante"
      : "Abrir ventana flotante siempre visible";
  }
  if (miniBtnLabel) {
    miniBtnLabel.textContent = isOpen ? "Cerrar flotante" : "Ventana flotante";
  }
}

function buildMiniWindowMarkup(doc) {
  doc.title = DEFAULT_TITLE;
  const style = doc.createElement("style");
  style.textContent = `
    :root {
      --bg: #f6f6f3;
      --surface: #ffffff;
      --border: #e6e6e1;
      --border-strong: #d4d4cc;
      --text: #18181b;
      --muted: #66666e;
      --accent: #0d6e6e;
      --accent-soft: #edf6f5;
      --excel: #157347;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: "Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
      background: var(--bg);
      color: var(--text);
      padding: 10px;
      height: 100vh;
      display: flex;
      flex-direction: column;
      gap: 9px;
      -webkit-font-smoothing: antialiased;
      overflow: hidden;
    }
    .mini-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .mini-brand {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .mini-mark {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      background: var(--accent-soft);
      color: var(--accent);
      border: 1px solid rgba(13, 110, 110, 0.16);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .mini-title {
      font-size: 0.82rem;
      font-weight: 650;
      letter-spacing: -0.015em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mini-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 0.69rem;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--muted);
      flex-shrink: 0;
    }
    .mini-pill[data-state="running"] {
      background: var(--accent-soft);
      border-color: rgba(13, 110, 110, 0.25);
      color: var(--accent);
    }
    .mini-pill[data-state="done"] {
      background: #e7f4f2;
      border-color: rgba(11, 93, 86, 0.22);
      color: #0b5d56;
    }
    .mini-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
    }
    .mini-pill[data-state="running"] .mini-dot {
      animation: pulse 1.2s ease-in-out infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.8); }
    }
    .mini-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 9px 10px;
    }
    .mini-progress-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
      font-size: 0.74rem;
    }
    .mini-progress-text {
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .mini-pct {
      font-weight: 700;
      color: var(--accent);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .mini-bar-bg {
      width: 100%;
      height: 5px;
      border-radius: 999px;
      background: #eaeae4;
      overflow: hidden;
    }
    .mini-bar-fill {
      height: 100%;
      width: 0%;
      border-radius: 999px;
      background: var(--accent);
      transition: width 0.2s ease;
    }
    .mini-kpis {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 9px;
      overflow: hidden;
    }
    .mini-kpi {
      padding: 7px 8px;
      border-right: 1px solid var(--border);
      min-width: 0;
    }
    .mini-kpi:last-child { border-right: none; }
    .mini-kpi span {
      display: block;
      font-size: 0.63rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
      margin-bottom: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mini-kpi strong {
      font-size: 1.08rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: var(--text);
      line-height: 1.1;
    }
    .mini-kpi.accent strong { color: var(--accent); }
    .mini-actions {
      margin-top: auto;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 7px;
    }
    .mini-btn {
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--text);
      border-radius: 7px;
      padding: 7px 10px;
      font-family: inherit;
      font-size: 0.76rem;
      font-weight: 600;
      cursor: pointer;
    }
    .mini-btn:hover:not(:disabled) { background: #fafaf8; }
    .mini-btn:disabled { opacity: 0.48; cursor: not-allowed; }
    .mini-btn-excel {
      background: var(--excel);
      border-color: transparent;
      color: #fff;
    }
    .mini-btn-excel:hover:not(:disabled) { background: #115c39; }
  `;
  doc.head.innerHTML = "";
  doc.head.appendChild(style);

  doc.body.innerHTML = `
    <div class="mini-head">
      <div class="mini-brand">
        <span class="mini-mark" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 3h6l1 2h3a1 1 0 0 1 1 1v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1h3l1-2Z"/>
            <path d="M9 12h6"/>
            <path d="M9 16h4"/>
            <path d="m9 8 1 1 2-2"/>
          </svg>
        </span>
        <span class="mini-title">Contador Labs</span>
      </div>
      <span class="mini-pill" id="miniStatusPill" data-state="idle">
        <span class="mini-dot"></span>
        <span id="miniStatusText">En espera</span>
      </span>
    </div>

    <div class="mini-card">
      <div class="mini-progress-row">
        <span class="mini-progress-text" id="miniProgressText">Listo para analizar órdenes en PDF.</span>
        <span class="mini-pct" id="miniProgressPct">0%</span>
      </div>
      <div class="mini-bar-bg">
        <div class="mini-bar-fill" id="miniProgressBar"></div>
      </div>
    </div>

    <div class="mini-kpis">
      <div class="mini-kpi accent">
        <span>Procedimientos</span>
        <strong id="miniKpiProcs">0</strong>
      </div>
      <div class="mini-kpi">
        <span>Estudios</span>
        <strong id="miniKpiUnique">0</strong>
      </div>
      <div class="mini-kpi">
        <span>Archivos</span>
        <strong id="miniKpiFiles">0</strong>
      </div>
    </div>

    <div class="mini-actions">
      <button type="button" class="mini-btn mini-btn-excel" id="miniBtnExcel" disabled>Excel</button>
      <button type="button" class="mini-btn" id="miniBtnFocus">Abrir panel</button>
    </div>
  `;

  const miniBtnExcel = doc.getElementById("miniBtnExcel");
  const miniBtnFocus = doc.getElementById("miniBtnFocus");

  if (miniBtnExcel) {
    miniBtnExcel.addEventListener("click", () => exportToExcel());
  }
  if (miniBtnFocus) {
    miniBtnFocus.addEventListener("click", () => {
      window.focus();
      if (pipWindow && !pipWindow.closed) {
        pipWindow.close();
      }
    });
  }
}

function syncMiniWindow() {
  if (!pipWindow || pipWindow.closed) return;
  const doc = pipWindow.document;
  if (!doc) return;

  const pill = doc.getElementById("miniStatusPill");
  const statusText = doc.getElementById("miniStatusText");
  const pText = doc.getElementById("miniProgressText");
  const pPct = doc.getElementById("miniProgressPct");
  const pBar = doc.getElementById("miniProgressBar");
  const kProcs = doc.getElementById("miniKpiProcs");
  const kUnique = doc.getElementById("miniKpiUnique");
  const kFiles = doc.getElementById("miniKpiFiles");
  const btnExcel = doc.getElementById("miniBtnExcel");

  const hasData = processedFiles.length > 0;
  const totalProcs = Array.from(studyCounts.values()).reduce((sum, n) => sum + n, 0);

  if (pill && statusText) {
    if (isProcessing) {
      pill.dataset.state = "running";
      statusText.textContent = "Analizando";
    } else if (hasData) {
      pill.dataset.state = "done";
      statusText.textContent = "Listo";
    } else {
      pill.dataset.state = "idle";
      statusText.textContent = "En espera";
    }
  }
  if (pText) {
    pText.textContent = lastProgressText;
    pText.title = lastProgressText;
  }
  if (pPct) pPct.textContent = `${lastProgressPct}%`;
  if (pBar) pBar.style.width = `${lastProgressPct}%`;
  if (kProcs) kProcs.textContent = String(totalProcs);
  if (kUnique) kUnique.textContent = String(studyCounts.size);
  if (kFiles) kFiles.textContent = String(processedFiles.length);
  if (btnExcel) btnExcel.disabled = !hasData;
}

async function openMiniWindow(options = {}) {
  const { silent = false, toggle = true } = options;

  if (pipWindow && !pipWindow.closed) {
    if (toggle) {
      pipWindow.close();
    } else {
      syncMiniWindow();
    }
    return;
  }

  try {
    if (supportsDocPiP) {
      pipWindow = await window.documentPictureInPicture.requestWindow({
        width: 340,
        height: 245,
      });
    } else if (!silent) {
      pipWindow = window.open("", "contador-labs-mini", "popup,width=340,height=255");
    } else {
      return;
    }
  } catch (err) {
    if (!silent) {
      console.error("No se pudo abrir la ventana flotante:", err);
    }
    pipWindow = null;
  }

  if (!pipWindow) {
    if (!silent) {
      alert("Tu navegador bloqueó la ventana flotante. Permite ventanas emergentes o usa Chrome/Edge actualizado.");
    }
    updateMiniWindowButton();
    return;
  }

  buildMiniWindowMarkup(pipWindow.document);
  const onClose = () => {
    pipWindow = null;
    updateMiniWindowButton();
  };
  pipWindow.addEventListener("pagehide", onClose);
  pipWindow.addEventListener("unload", onClose);

  updateMiniWindowButton();
  syncMiniWindow();
}

if (btnMiniWindow) {
  btnMiniWindow.addEventListener("click", () => openMiniWindow({ silent: false, toggle: true }));
}
if (btnPopoutProgress) {
  btnPopoutProgress.addEventListener("click", () => openMiniWindow({ silent: false, toggle: true }));
}

// Auto Picture-in-Picture (Chrome/Edge)
if (
  supportsDocPiP &&
  typeof navigator !== "undefined" &&
  "mediaSession" in navigator &&
  typeof navigator.mediaSession.setActionHandler === "function"
) {
  try {
    navigator.mediaSession.setActionHandler("enterpictureinpicture", () => {
      openMiniWindow({ silent: true, toggle: false });
    });
  } catch (_err) {
    // Algunos navegadores no soportan la acción enterpictureinpicture
  }
}

function toggleFileSelection(target) {
  const item = target.closest(".patient-item[data-file-id]");
  if (!item || !patientsList.contains(item)) return;
  const id = Number(item.dataset.fileId);
  if (!Number.isFinite(id)) return;
  selectedFileId = selectedFileId === id ? null : id;
  updateDashboard();
}

patientsList.addEventListener("click", (e) => toggleFileSelection(e.target));
patientsList.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    const item = e.target.closest(".patient-item[data-file-id]");
    if (!item) return;
    e.preventDefault();
    toggleFileSelection(item);
  }
});

function setProgress(text, pct, updateTitle = true) {
  lastProgressText = text;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  lastProgressPct = clamped;
  progressText.textContent = text;
  progressPct.textContent = `${clamped}%`;
  progressBar.style.width = `${clamped}%`;
  if (updateTitle && isProcessing) {
    document.title = `(${clamped}%) ${DEFAULT_TITLE}`;
  }
  syncMiniWindow();
}

function normalizeStudy(str) {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[|]/g, "")
    .trim()
    .replace(/[.,;:]+$/g, "")
    .trim()
    .toUpperCase();
}

function isNoiseLine(candidate) {
  const normalized = normalizeStudy(candidate);
  if (!normalized || normalized.length < 2) return true;
  if (!/[A-Z]{2,}/.test(normalized)) return true;

  return (
    // Encabezados y pies de impresión (incluye URLs con IP/puerto/CGI)
    /^REA\s+REG/i.test(normalized) ||
    /WEBLABORATORIO/i.test(normalized) ||
    /IMPRESION\s+DE\s+ORDENES/i.test(normalized) ||
    /^-\s*IMPRESION/i.test(normalized) ||
    /^\d{1,2}\/\d{1,2}\/\d{2,4}\b/.test(normalized) ||
    /^\d{1,2}:\d{2}(\s*[AP]\.?\s*M\.?)?$/i.test(normalized) ||
    /HTTPS?:\/\//i.test(normalized) ||
    /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/.test(normalized) ||
    /\/CGI\//.test(normalized) ||
    /IMPRESION\.CGI/.test(normalized) ||
    /^(PAG(INA)?\.?\s*)?\d+\s*(\/|DE)\s*\d+$/i.test(normalized) ||
    /^ESTUDIO(S)?\b[:\s]*$/.test(normalized) ||
    /^INFORME\s+DE\s+PROCEDIMIENTOS\b/.test(normalized) ||
    /^NRO\.?\s+EXTERNO\b/.test(normalized) ||
    /^TIPO\s*\/\s*ORIGEN\b/.test(normalized) ||
    /^USUARIO\s*:/.test(normalized) ||
    // Metadatos del paciente, orden o institución
    /^(APELLIDO(\s+Y\s+NOMBRE)?|NOMBRE(\s+DEL\s+PACIENTE)?|PACIENTE)\b/.test(normalized) ||
    /^(TIPO\s+Y\s+NUMERO\s+DE\s+DOCUMENTO|DOCUMENTO|IDENTIFICACION|CEDULA|HISTORIA(\s+CLINICA)?)\b/.test(normalized) ||
    /^(ORDEN|SOLICITUD|NUMERO\s+DE\s+ORDEN|FECHA(\s+DE\s+\w+)?|HORA|EDAD|SEXO|GENERO)\b/.test(normalized) ||
    /^(MEDICO|PROFESIONAL|SOLICITANTE|SERVICIO|UBICACION|CAMA|HABITACION|PISO|AREA|SEDE)\b/.test(normalized) ||
    /^(ENTIDAD|EPS|ASEGURADORA|CONVENIO|PLAN|REGIMEN|CONTRATO|NIT|DIRECCION|TELEFONO|CORREO|EMAIL|CIUDAD)\b/.test(normalized) ||
    // Encabezados de resultados / firmas / pies de reporte
    /^(RESULTADO(S)?|UNIDAD(ES)?|VALOR(ES)?\s+DE\s+REFERENCIA|RANGO\s+DE\s+REFERENCIA|REFERENCIA)\b/.test(normalized) ||
    /^(OBSERVACION(ES)?|NOTA(S)?|COMENTARIO(S)?|METODO|TECNICA|MUESTRA|TIPO\s+DE\s+MUESTRA)\b/.test(normalized) ||
    /^(VALIDADO|FIRMADO|FIRMA|IMPRESO|GENERADO|REPORTADO|ELABORADO|BACTERIOLOGO|RESPONSABLE)\b/.test(normalized) ||
    /BACTERI.{0,2}LOG/.test(normalized) ||
    /\bANALISTA\s+DE\b/.test(normalized) ||
    /\bREA\s+REG\b/.test(normalized) ||
    /\bUNIVERSIDAD\b/.test(normalized) ||
    /\bREG[.:]?\s*\d{3,}\b/.test(normalized) ||
    // Líneas genéricas "CLAVE: VALOR" (los nombres de procedimientos no llevan formato etiqueta: valor)
    /^[A-Z][A-Z0-9\s/.-]{1,35}:\s*.+$/.test(normalized) ||
    // Solo números, unidades o signos
    /^[\d.,:;/%()+\-–—\s]+$/.test(normalized) ||
    /^[\d.,]+\s*(MG\/DL|G\/DL|MMOL\/L|MEQ\/L|U\/L|UI\/L|NG\/ML|PG\/ML|MCG\/DL|UG\/DL|UMOL\/L|ML|DL|MM|CM|%)$/.test(normalized)
  );
}

function hasUsefulNativeLabText(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return false;
  let nonNoiseChars = 0;

  for (const raw of lines) {
    const line = (raw || "").trim();
    if (!line) continue;
    const norm = normalizeStudy(line);
    if (
      /^ESTUDIO\b/.test(norm) ||
      /^DETERMINACION\b/.test(norm) ||
      /APELLIDO Y NOMBRE:/.test(norm) ||
      /^ORDEN:\s*\d+/.test(norm)
    ) {
      return true;
    }
    if (!isNoiseLine(line)) {
      nonNoiseChars += norm.length;
      if (nonNoiseChars >= 80) return true;
    }
  }

  return false;
}

async function ensureOcrPool(neededPages) {
  if (!hasTesseract) {
    throw new Error("No se pudo cargar Tesseract.js desde el CDN.");
  }

  const maxWorkers = Math.max(1, Math.min(navigator.hardwareConcurrency || 2, 4));
  const targetWorkers = Math.min(maxWorkers, Math.max(1, neededPages));

  if (!ocrScheduler) {
    ocrScheduler = Tesseract.createScheduler();
  }

  if (ocrWorkers.length >= targetWorkers) {
    return ocrScheduler;
  }

  if (ocrInitPromise) {
    await ocrInitPromise;
    if (ocrWorkers.length >= targetWorkers) return ocrScheduler;
  }

  const missing = targetWorkers - ocrWorkers.length;
  ocrInitPromise = (async () => {
    try {
      const created = await Promise.all(
        Array.from({ length: missing }, () =>
          Tesseract.createWorker("spa", 1, { langPath: OCR_LANG_PATH })
        )
      );
      for (const w of created) {
        ocrScheduler.addWorker(w);
        ocrWorkers.push(w);
      }
    } catch (err) {
      await terminateOcrPool();
      throw err;
    } finally {
      ocrInitPromise = null;
    }
  })();

  await ocrInitPromise;
  return ocrScheduler;
}

async function terminateOcrPool() {
  const prevScheduler = ocrScheduler;
  const prevWorkers = ocrWorkers;
  ocrScheduler = null;
  ocrWorkers = [];
  ocrInitPromise = null;

  try {
    if (prevScheduler) {
      await prevScheduler.terminate();
    } else if (prevWorkers.length > 0) {
      await Promise.all(prevWorkers.map((w) => w.terminate()));
    }
  } catch (_err) {
    // Ignorar errores al liberar workers
  }
}

function startBackgroundKeepAlive() {
  // 1. Web Locks API: evita que Chrome/Edge congele o descarte la pestaña mientras analiza
  if (!releaseWakeLock && typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
    try {
      navigator.locks
        .request("contador-labs-processing", { mode: "exclusive" }, () => {
          return new Promise((resolve) => {
            releaseWakeLock = resolve;
          });
        })
        .catch(() => {
          releaseWakeLock = null;
        });
    } catch (_err) {
      releaseWakeLock = null;
    }
  }

  // 2. Keep-alive Web Worker: mantiene activo el ciclo de eventos en segundo plano
  if (!keepAliveWorker && typeof Worker !== "undefined" && typeof Blob !== "undefined") {
    try {
      const code = "const t = setInterval(() => postMessage(1), 1000); onmessage = () => { clearInterval(t); close(); };";
      keepAliveBlobUrl = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
      keepAliveWorker = new Worker(keepAliveBlobUrl);
      keepAliveWorker.onmessage = () => {};
    } catch (_err) {
      keepAliveWorker = null;
      if (keepAliveBlobUrl) {
        URL.revokeObjectURL(keepAliveBlobUrl);
        keepAliveBlobUrl = null;
      }
    }
  }
}

function stopBackgroundKeepAlive() {
  if (releaseWakeLock) {
    const resolve = releaseWakeLock;
    releaseWakeLock = null;
    resolve();
  }
  if (keepAliveWorker) {
    try {
      keepAliveWorker.postMessage("stop");
      keepAliveWorker.terminate();
    } catch (_err) {}
    keepAliveWorker = null;
  }
  if (keepAliveBlobUrl) {
    try {
      URL.revokeObjectURL(keepAliveBlobUrl);
    } catch (_err) {}
    keepAliveBlobUrl = null;
  }
}

function canvasToPngBlob(canvas) {
  if (typeof canvas.convertToBlob === "function") {
    return canvas.convertToBlob({ type: "image/png" });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("No se pudo generar la imagen de la página para OCR."));
    }, "image/png");
  });
}

async function renderPageForOcr(page) {
  const viewport = page.getViewport({ scale: 2.0 });
  const width = Math.ceil(viewport.width);
  const height = Math.ceil(viewport.height);

  let canvas = null;
  let ctx = null;
  const useOffscreen = typeof OffscreenCanvas !== "undefined";

  if (useOffscreen) {
    try {
      canvas = new OffscreenCanvas(width, height);
      ctx = canvas.getContext("2d", { willReadFrequently: true });
      await page.render({ canvasContext: ctx, viewport }).promise;
    } catch (_err) {
      canvas = null;
      ctx = null;
    }
  }

  if (!canvas || !ctx) {
    canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    ctx = canvas.getContext("2d", { willReadFrequently: true });
    await page.render({ canvasContext: ctx, viewport }).promise;
  }

  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const boosted = gray > 200 ? 255 : gray < 130 ? 0 : (gray - 130) * 3.6;
    d[i] = d[i + 1] = d[i + 2] = boosted;
  }
  ctx.putImageData(imgData, 0, 0);

  const blob = await canvasToPngBlob(canvas);
  canvas.width = 0;
  canvas.height = 0;
  return blob;
}

async function extractLinesFromPageNative(page) {
  const content = await page.getTextContent();
  const rows = new Map();
  for (const item of content.items) {
    const y = Math.round(item.transform[5] / 3) * 3;
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push({ x: item.transform[4], text: item.str });
  }
  return Array.from(rows.keys())
    .sort((a, b) => b - a)
    .map((y) =>
      rows.get(y).sort((a, b) => a.x - b.x).map((t) => t.text).join(" ").replace(/\s+/g, " ").trim()
    )
    .filter(Boolean);
}

function splitOcrText(text) {
  return (text || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function handlePdfFiles(files) {
  if (!hasPdfJs) {
    alert("No se pudo cargar PDF.js. Verifica tu conexión a internet.");
    return;
  }
  const pdfFiles = Array.from(files).filter(
    (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
  );
  if (pdfFiles.length === 0) return;

  pendingQueue.push(...pdfFiles);
  batchTotalFiles += pdfFiles.length;
  progressCard.classList.remove("hidden");

  if (!isProcessing) {
    processQueue();
  }
}

async function processSingleFile(file, fileIndex, totalFiles) {
  const basePct = (fileIndex / totalFiles) * 100;
  const fileSpan = 100 / totalFiles;
  const fileTag = totalFiles > 1 ? `[${fileIndex + 1}/${totalFiles}] ` : "";

  setProgress(`${fileTag}Analizando ${file.name}...`, basePct + fileSpan * 0.05);

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const numPages = pdf.numPages;

  const pageLines = new Array(numPages);
  const ocrPageNums = [];
  let usedNative = 0;

  // Fase 1: Lectura nativa ultrarrápida (100% exacta en PDFs digitales)
  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const nativeLines = await extractLinesFromPageNative(page);
    if (hasUsefulNativeLabText(nativeLines)) {
      pageLines[pageNum - 1] = nativeLines;
      usedNative++;
    } else {
      ocrPageNums.push(pageNum);
    }
    const scanPct = basePct + (pageNum / numPages) * (fileSpan * 0.25);
    setProgress(`${fileTag}Leyendo ${file.name} (${pageNum}/${numPages})...`, scanPct);
  }

  let usedOcr = 0;

  // Fase 2: OCR paralelo en segundo plano con pipeline acotado (OffscreenCanvas -> Blob PNG)
  if (ocrPageNums.length > 0) {
    setProgress(
      `${fileTag}Iniciando OCR paralelo para ${ocrPageNums.length} pág. de ${file.name}...`,
      basePct + fileSpan * 0.3
    );
    const scheduler = await ensureOcrPool(ocrPageNums.length);
    const concurrency = Math.max(1, Math.min(ocrWorkers.length || 1, ocrPageNums.length));
    let nextIdx = 0;
    let ocrDone = 0;

    async function runSlot() {
      while (true) {
        const myIdx = nextIdx++;
        if (myIdx >= ocrPageNums.length) break;
        const pageNum = ocrPageNums[myIdx];
        const page = await pdf.getPage(pageNum);
        const imageBlob = await renderPageForOcr(page);
        const { data } = await scheduler.addJob("recognize", imageBlob);
        pageLines[pageNum - 1] = splitOcrText(data.text);
        ocrDone++;
        const ocrPct = basePct + fileSpan * (0.3 + (ocrDone / ocrPageNums.length) * 0.65);
        setProgress(
          `${fileTag}OCR ${ocrDone}/${ocrPageNums.length} — ${file.name}...`,
          ocrPct
        );
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => runSlot()));
    usedOcr = ocrPageNums.length;
  }

  const allLines = [];
  for (const lines of pageLines) {
    if (lines) allLines.push(...lines);
  }

  const engineLabel =
    usedOcr === 0 ? "Texto nativo (PDF.js)"
    : usedNative === 0 ? "OCR paralelo (Tesseract.js)"
    : `Híbrido (${usedNative} nativo / ${usedOcr} OCR)`;

  countStudiesFromLines(file.name, allLines, engineLabel);
  saveState();
  updateDashboard();
}

async function processQueue() {
  isProcessing = true;
  startBackgroundKeepAlive();
  let hadError = false;
  let lastErrorMsg = "";

  try {
    while (pendingQueue.length > 0) {
      const file = pendingQueue.shift();
      try {
        await processSingleFile(file, batchCompletedFiles, batchTotalFiles);
      } catch (err) {
        hadError = true;
        lastErrorMsg = err && err.message ? err.message : String(err);
        console.error(`Error procesando ${file.name}:`, err);
      }
      batchCompletedFiles++;
    }
  } finally {
    const doneCount = batchCompletedFiles;
    isProcessing = false;
    batchTotalFiles = 0;
    batchCompletedFiles = 0;
    stopBackgroundKeepAlive();

    if (hadError && doneCount === 1) {
      setProgress(`Error al procesar PDF: ${lastErrorMsg}`, 0, false);
      document.title = DEFAULT_TITLE;
    } else if (hadError) {
      setProgress(`Completado con advertencias (${doneCount} archivo(s)).`, 100, false);
      document.title = document.hidden ? `✓ Listo · ${DEFAULT_TITLE}` : DEFAULT_TITLE;
      notifyAnalysisComplete(doneCount, true);
    } else {
      setProgress(`Conteo completado (${doneCount} archivo(s)).`, 100, false);
      document.title = document.hidden ? `✓ Listo · ${DEFAULT_TITLE}` : DEFAULT_TITLE;
      notifyAnalysisComplete(doneCount, false);
    }
    syncMiniWindow();
  }
}

function countStudiesFromLines(fileName, lines, engineLabel) {
  let patientName = "No identificado";
  let patientDoc = "No identificado";
  const orders = new Set();
  const fileStudyCounts = new Map();
  let fileStudyCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nameMatch = line.match(/Apellido y Nombre:\s*(.+)/i);
    if (nameMatch && patientName === "No identificado") patientName = nameMatch[1].trim();

    const docMatch = line.match(/Tipo y N[uú]mero de documento:\s*([A-Z]{1,4}\s*[-:]?\s*\d[\d.\-]*|[A-Z0-9-]+)/i);
    if (docMatch && patientDoc === "No identificado") {
      patientDoc = docMatch[1].replace(/\s+/g, " ").trim();
    }

    const orderMatch = line.match(/^Orden:\s*(\d+)/i);
    if (orderMatch) orders.add(orderMatch[1]);

    if (/^Estudio\b[:\s]*$/i.test(line)) {
      let j = i + 1;
      while (j < lines.length) {
        const candidate = lines[j].trim();
        if (/^Determinaci[oó]n/i.test(normalizeStudy(candidate))) break;
        if (isNoiseLine(candidate)) {
          j++;
          continue;
        }

        const cleanName = normalizeStudy(candidate);
        if (cleanName.length >= 2) {
          studyCounts.set(cleanName, (studyCounts.get(cleanName) || 0) + 1);
          fileStudyCounts.set(cleanName, (fileStudyCounts.get(cleanName) || 0) + 1);
          fileStudyCount++;
        }
        break;
      }
      i = j;
    }
  }

  processedFiles.push({
    id: nextFileId++,
    fileName,
    patientName,
    patientDoc,
    ordersCount: orders.size,
    engineLabel,
    studyCount: fileStudyCount,
    studyCounts: fileStudyCounts,
  });
}

function serializeState(files) {
  return JSON.stringify({
    version: 1,
    files: files.map((f) => ({
      id: f.id,
      fileName: f.fileName,
      patientName: f.patientName,
      patientDoc: f.patientDoc,
      ordersCount: f.ordersCount,
      engineLabel: f.engineLabel,
      studyCount: f.studyCount,
      studyCounts: Array.from(f.studyCounts.entries()),
    })),
  });
}

function deserializeState(raw) {
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.files)) return null;

  const restoredFiles = [];
  const restoredCounts = new Map();
  let maxId = 0;

  for (const f of parsed.files) {
    const fileMap = new Map();
    let cleanStudyTotal = 0;
    for (const [study, count] of (Array.isArray(f.studyCounts) ? f.studyCounts : [])) {
      const n = Number(count) || 0;
      const cleanName = normalizeStudy(study);
      if (n <= 0 || isNoiseLine(cleanName)) continue;
      fileMap.set(cleanName, (fileMap.get(cleanName) || 0) + n);
      restoredCounts.set(cleanName, (restoredCounts.get(cleanName) || 0) + n);
      cleanStudyTotal += n;
    }
    const id = Number(f.id) || maxId + 1;
    if (id > maxId) maxId = id;
    restoredFiles.push({
      id,
      fileName: String(f.fileName || "archivo.pdf"),
      patientName: String(f.patientName || "No identificado"),
      patientDoc: String(f.patientDoc || "No identificado"),
      ordersCount: Number(f.ordersCount) || 0,
      engineLabel: String(f.engineLabel || "Desconocido"),
      studyCount: cleanStudyTotal,
      studyCounts: fileMap,
    });
  }

  return {
    files: restoredFiles,
    studyCounts: restoredCounts,
    nextFileId: maxId + 1,
  };
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, serializeState(processedFiles));
  } catch (_err) {
    // Almacenamiento lleno o no disponible
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const restored = deserializeState(raw);
    if (!restored || restored.files.length === 0) return;

    processedFiles = restored.files;
    studyCounts = restored.studyCounts;
    nextFileId = restored.nextFileId;
    selectedFileId = null;
    updateDashboard();
  } catch (_err) {
    // Ignorar estado corrupto en localStorage
  }
}

function getSelectedFile() {
  if (selectedFileId === null) return null;
  return processedFiles.find((f) => f.id === selectedFileId) || null;
}

function getActiveStudyCounts() {
  const selected = getSelectedFile();
  return selected ? selected.studyCounts : studyCounts;
}

function renderFilterBanner() {
  const selected = getSelectedFile();
  if (!selected) {
    activeFileFilter.classList.add("hidden");
    activeFileFilterText.textContent = "";
    activeFileFilterText.removeAttribute("title");
    return;
  }
  const label =
    selected.patientName && selected.patientName !== "No identificado"
      ? `${selected.patientName} (${selected.fileName})`
      : selected.fileName;
  activeFileFilterText.textContent = `Filtrado: ${label}`;
  activeFileFilterText.title = label;
  activeFileFilter.classList.remove("hidden");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function updateDashboard() {
  const hasData = processedFiles.length > 0;
  if (selectedFileId !== null && !getSelectedFile()) {
    selectedFileId = null;
  }

  uploadCard.classList.toggle("compact", hasData);
  kpiSection.classList.toggle("hidden", !hasData);
  workspaceGrid.classList.toggle("hidden", !hasData);
  patientsCard.classList.toggle("hidden", !hasData);
  resultsCard.classList.toggle("hidden", !hasData);
  patientsFilterHint.classList.toggle("hidden", processedFiles.length <= 1);

  const totalProcs = Array.from(studyCounts.values()).reduce((sum, n) => sum + n, 0);
  const totalOrders = processedFiles.reduce((sum, f) => sum + f.ordersCount, 0);
  const uniquePatients = new Set(processedFiles.map((f) => f.patientDoc)).size;

  document.getElementById("kpiTotalProcs").textContent = totalProcs;
  document.getElementById("kpiUniqueProcs").textContent = studyCounts.size;
  document.getElementById("kpiTotalOrders").textContent = totalOrders;
  document.getElementById("kpiTotalPatients").textContent = uniquePatients;

  patientsList.innerHTML = processedFiles
    .map((f) => {
      const isSelected = f.id === selectedFileId;
      const isOcr = f.engineLabel.includes("OCR");
      const shortEngine = f.engineLabel.includes("Híbrido")
        ? "Híbrido"
        : isOcr
        ? "OCR"
        : "Nativo";
      const studyWord = f.studyCount === 1 ? "estudio" : "estudios";
      const orderWord = f.ordersCount === 1 ? "orden" : "órdenes";
      const safeName = escapeHtml(f.patientName);
      const safeDoc = escapeHtml(f.patientDoc);
      const safeFile = escapeHtml(f.fileName);
      return `
      <div class="patient-item${isSelected ? " active" : ""}" data-file-id="${f.id}" role="button" tabindex="0" aria-pressed="${isSelected}" title="${isSelected ? "Clic para quitar filtro" : "Clic para filtrar la tabla principal"}">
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

  renderFilterBanner();
  renderResultsTable();
  syncMiniWindow();
}

function renderResultsTable() {
  const query = normalizeStudy(searchInput.value);
  const activeCounts = getActiveStudyCounts();
  const rows = Array.from(activeCounts.entries())
    .filter(([study]) => !query || study.includes(query))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  document.querySelector("#resultsTable tbody").innerHTML = rows
    .map(
      ([study, count], idx) => `
      <tr>
        <td class="col-index">${idx + 1}</td>
        <td class="col-study">${escapeHtml(study)}</td>
        <td class="text-right"><span class="count-pill">${count}</span></td>
      </tr>`
    )
    .join("");

  document.getElementById("tableGrandTotal").textContent = rows.reduce((sum, [, count]) => sum + count, 0);
}

async function exportToExcel() {
  if (!hasExcelJs) {
    alert("No se pudo cargar el generador de reportes Excel. Verifica tu conexión a internet.");
    return;
  }

  const activeCounts = getActiveStudyCounts();
  const selected = getSelectedFile();
  const targetFiles = selected ? [selected] : processedFiles;
  const rows = Array.from(activeCounts.entries()).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
  );

  if (rows.length === 0 && targetFiles.length === 0) {
    alert("No hay datos para exportar.");
    return;
  }

  try {
    const wb = new ExcelJS.Workbook();
    wb.creator = "Contador de Laboratorios";
    wb.created = new Date();

    const FONT_NAME = "Segoe UI";
    const C_TEAL = "FF0D6E6E";
    const C_TEAL_SOFT = "FFEDF6F5";
    const C_DARK = "FF18181B";
    const C_TEXT = "FF18181B";
    const C_MUTED = "FF66666E";
    const C_WHITE = "FFFFFFFF";
    const C_ZEBRA = "FFF7F7F4";
    const C_SUBTLE = "FFFAFAF8";
    const C_BORDER = "FFE5E5E0";
    const C_BORDER_STRONG = "FFD0D0C8";

    const thinBorder = {
      top: { style: "thin", color: { argb: C_BORDER } },
      bottom: { style: "thin", color: { argb: C_BORDER } },
      left: { style: "thin", color: { argb: C_BORDER } },
      right: { style: "thin", color: { argb: C_BORDER } },
    };

    const now = new Date();
    const fechaTexto = now.toLocaleString("es-CO", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });

    const scopeLabel = selected
      ? `Filtro: ${selected.patientName && selected.patientName !== "No identificado" ? selected.patientName : selected.fileName} (${selected.fileName})`
      : `Alcance: Todos los archivos procesados (${targetFiles.length})`;

    const totalProcs = rows.reduce((sum, [, count]) => sum + count, 0);
    const totalUnique = rows.length;
    const totalOrders = targetFiles.reduce((sum, f) => sum + f.ordersCount, 0);
    const totalPatients = new Set(targetFiles.map((f) => f.patientDoc)).size;

    // ─── Hoja 1: Conteo Laboratorios ─────────────────────────────────────────
    const ws = wb.addWorksheet("Conteo Laboratorios", {
      views: [{ state: "frozen", ySplit: 6 }],
      pageSetup: {
        paperSize: 9,
        orientation: "portrait",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
      },
    });

    ws.columns = [
      { key: "idx", width: 8 },
      { key: "study", width: 54 },
      { key: "qty", width: 14 },
      { key: "pct", width: 15 },
    ];

    // Banner principal
    ws.mergeCells("A1:D1");
    const titleCell = ws.getCell("A1");
    titleCell.value = "REPORTE DE PROCEDIMIENTOS DE LABORATORIO";
    titleCell.font = { name: FONT_NAME, size: 14, bold: true, color: { argb: C_WHITE } };
    titleCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TEAL } };
    titleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(1).height = 34;

    // Subtítulo con fecha y alcance
    ws.mergeCells("A2:D2");
    const subCell = ws.getCell("A2");
    subCell.value = `Generado: ${fechaTexto}  |  ${scopeLabel}`;
    subCell.font = { name: FONT_NAME, size: 9.5, italic: false, color: { argb: C_TEAL } };
    subCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TEAL_SOFT } };
    subCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(2).height = 22;

    ws.getRow(3).height = 8;

    // Resumen KPI
    ws.mergeCells("A4:B4");
    const kpiLeft = ws.getCell("A4");
    kpiLeft.value = `Total procedimientos: ${totalProcs}   ·   Estudios únicos: ${totalUnique}`;
    kpiLeft.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: C_TEXT } };
    kpiLeft.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SUBTLE } };
    kpiLeft.alignment = { vertical: "middle", horizontal: "left", indent: 1 };

    ws.mergeCells("C4:D4");
    const kpiRight = ws.getCell("C4");
    kpiRight.value = `Órdenes: ${totalOrders}   ·   Pacientes: ${totalPatients}`;
    kpiRight.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: C_MUTED } };
    kpiRight.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SUBTLE } };
    kpiRight.alignment = { vertical: "middle", horizontal: "right" };

    for (let col = 1; col <= 4; col++) {
      ws.getCell(4, col).border = {
        top: { style: "thin", color: { argb: C_BORDER_STRONG } },
        bottom: { style: "thin", color: { argb: C_BORDER_STRONG } },
        left: col === 1 ? { style: "thin", color: { argb: C_BORDER_STRONG } } : undefined,
        right: col === 4 ? { style: "thin", color: { argb: C_BORDER_STRONG } } : undefined,
      };
    }
    ws.getRow(4).height = 24;

    ws.getRow(5).height = 8;

    // Encabezado de tabla
    const headerRow = ws.getRow(6);
    headerRow.values = ["#", "ESTUDIO / PROCEDIMIENTO", "CANTIDAD", "% DEL TOTAL"];
    headerRow.height = 24;
    headerRow.eachCell((cell, colNumber) => {
      cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: C_WHITE } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_DARK } };
      cell.alignment = {
        vertical: "middle",
        horizontal: colNumber === 2 ? "left" : colNumber === 1 ? "center" : "right",
        indent: colNumber === 2 ? 1 : 0,
      };
      cell.border = thinBorder;
    });

    const firstDataRow = 7;
    const totalRowIdx = firstDataRow + rows.length;

    rows.forEach(([study, count], i) => {
      const rIdx = firstDataRow + i;
      const row = ws.getRow(rIdx);
      const isZebra = i % 2 === 1;
      row.values = [
        i + 1,
        study,
        count,
        { formula: `IF($C$${totalRowIdx}=0,0,C${rIdx}/$C$${totalRowIdx})` },
      ];
      row.height = 21;
      row.eachCell((cell, colNumber) => {
        cell.font = {
          name: FONT_NAME,
          size: 9.5,
          bold: colNumber === 3,
          color: { argb: colNumber === 1 ? C_MUTED : C_TEXT },
        };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: isZebra ? C_ZEBRA : C_WHITE },
        };
        cell.border = thinBorder;
        if (colNumber === 1) {
          cell.alignment = { vertical: "middle", horizontal: "center" };
        } else if (colNumber === 2) {
          cell.alignment = { vertical: "middle", horizontal: "left", indent: 1, wrapText: true };
        } else if (colNumber === 3) {
          cell.alignment = { vertical: "middle", horizontal: "right" };
          cell.numFmt = "#,##0";
        } else if (colNumber === 4) {
          cell.alignment = { vertical: "middle", horizontal: "right" };
          cell.numFmt = "0.0%";
        }
      });
    });

    // AutoFilter sobre el encabezado y datos
    ws.autoFilter = {
      from: { row: 6, column: 1 },
      to: { row: Math.max(6, totalRowIdx - 1), column: 4 },
    };

    // Fila de TOTAL GENERAL
    ws.mergeCells(`A${totalRowIdx}:B${totalRowIdx}`);
    const totalRow = ws.getRow(totalRowIdx);
    totalRow.height = 26;
    const totalLabelCell = ws.getCell(`A${totalRowIdx}`);
    totalLabelCell.value = "TOTAL GENERAL";
    totalLabelCell.alignment = { vertical: "middle", horizontal: "right" };

    const totalQtyCell = ws.getCell(`C${totalRowIdx}`);
    totalQtyCell.value =
      rows.length > 0
        ? { formula: `SUM(C${firstDataRow}:C${totalRowIdx - 1})` }
        : 0;
    totalQtyCell.numFmt = "#,##0";
    totalQtyCell.alignment = { vertical: "middle", horizontal: "right" };

    const totalPctCell = ws.getCell(`D${totalRowIdx}`);
    totalPctCell.value = { formula: `IF(C${totalRowIdx}=0,0,1)` };
    totalPctCell.numFmt = "0.0%";
    totalPctCell.alignment = { vertical: "middle", horizontal: "right" };

    for (let col = 1; col <= 4; col++) {
      const c = ws.getCell(totalRowIdx, col);
      c.font = { name: FONT_NAME, size: 10, bold: true, color: { argb: C_TEAL } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TEAL_SOFT } };
      c.border = {
        top: { style: "medium", color: { argb: C_TEAL } },
        bottom: { style: "medium", color: { argb: C_TEAL } },
        left: col === 1 ? { style: "thin", color: { argb: C_BORDER } } : undefined,
        right: col === 4 ? { style: "thin", color: { argb: C_BORDER } } : undefined,
      };
    }

    // ─── Hoja 2: Pacientes y Archivos ────────────────────────────────────────
    const wsPatients = wb.addWorksheet("Pacientes y Archivos", {
      views: [{ state: "frozen", ySplit: 3 }],
      pageSetup: {
        paperSize: 9,
        orientation: "landscape",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
      },
    });

    wsPatients.columns = [
      { key: "file", width: 32 },
      { key: "patient", width: 34 },
      { key: "doc", width: 20 },
      { key: "orders", width: 12 },
      { key: "engine", width: 26 },
      { key: "studies", width: 15 },
    ];

    wsPatients.mergeCells("A1:F1");
    const pTitle = wsPatients.getCell("A1");
    pTitle.value = "PACIENTES Y ARCHIVOS PROCESADOS";
    pTitle.font = { name: FONT_NAME, size: 13, bold: true, color: { argb: C_WHITE } };
    pTitle.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TEAL } };
    pTitle.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    wsPatients.getRow(1).height = 32;

    wsPatients.getRow(2).height = 8;

    const pHeader = wsPatients.getRow(3);
    pHeader.values = ["ARCHIVO", "PACIENTE", "DOCUMENTO", "ÓRDENES", "MOTOR DE LECTURA", "TOTAL ESTUDIOS"];
    pHeader.height = 24;
    pHeader.eachCell((cell, colNumber) => {
      cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: C_WHITE } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_DARK } };
      cell.alignment = {
        vertical: "middle",
        horizontal: colNumber === 4 || colNumber === 6 ? "right" : "left",
        indent: colNumber <= 3 || colNumber === 5 ? 1 : 0,
      };
      cell.border = thinBorder;
    });

    const pFirstDataRow = 4;
    const pTotalRowIdx = pFirstDataRow + targetFiles.length;

    targetFiles.forEach((f, i) => {
      const rIdx = pFirstDataRow + i;
      const row = wsPatients.getRow(rIdx);
      const isZebra = i % 2 === 1;
      row.values = [f.fileName, f.patientName, f.patientDoc, f.ordersCount, f.engineLabel, f.studyCount];
      row.height = 21;
      row.eachCell((cell, colNumber) => {
        cell.font = {
          name: FONT_NAME,
          size: 9.5,
          bold: colNumber === 6,
          color: { argb: C_TEXT },
        };
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: isZebra ? C_ZEBRA : C_WHITE },
        };
        cell.border = thinBorder;
        if (colNumber === 4 || colNumber === 6) {
          cell.alignment = { vertical: "middle", horizontal: "right" };
          cell.numFmt = "#,##0";
        } else {
          cell.alignment = { vertical: "middle", horizontal: "left", indent: 1, wrapText: true };
        }
      });
    });

    wsPatients.autoFilter = {
      from: { row: 3, column: 1 },
      to: { row: Math.max(3, pTotalRowIdx - 1), column: 6 },
    };

    wsPatients.mergeCells(`A${pTotalRowIdx}:C${pTotalRowIdx}`);
    const pTotalRow = wsPatients.getRow(pTotalRowIdx);
    pTotalRow.height = 26;
    wsPatients.getCell(`A${pTotalRowIdx}`).value = "TOTALES";
    wsPatients.getCell(`A${pTotalRowIdx}`).alignment = { vertical: "middle", horizontal: "right" };

    const pOrdersTotal = wsPatients.getCell(`D${pTotalRowIdx}`);
    pOrdersTotal.value =
      targetFiles.length > 0
        ? { formula: `SUM(D${pFirstDataRow}:D${pTotalRowIdx - 1})` }
        : 0;
    pOrdersTotal.numFmt = "#,##0";
    pOrdersTotal.alignment = { vertical: "middle", horizontal: "right" };

    wsPatients.getCell(`E${pTotalRowIdx}`).value = "";

    const pStudiesTotal = wsPatients.getCell(`F${pTotalRowIdx}`);
    pStudiesTotal.value =
      targetFiles.length > 0
        ? { formula: `SUM(F${pFirstDataRow}:F${pTotalRowIdx - 1})` }
        : 0;
    pStudiesTotal.numFmt = "#,##0";
    pStudiesTotal.alignment = { vertical: "middle", horizontal: "right" };

    for (let col = 1; col <= 6; col++) {
      const c = wsPatients.getCell(pTotalRowIdx, col);
      c.font = { name: FONT_NAME, size: 10, bold: true, color: { argb: C_TEAL } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TEAL_SOFT } };
      c.border = {
        top: { style: "medium", color: { argb: C_TEAL } },
        bottom: { style: "medium", color: { argb: C_TEAL } },
        left: col === 1 ? { style: "thin", color: { argb: C_BORDER } } : undefined,
        right: col === 6 ? { style: "thin", color: { argb: C_BORDER } } : undefined,
      };
    }

    let exportName = "Conteo_Laboratorios.xlsx";
    if (selected) {
      const rawSuffix =
        selected.patientName && selected.patientName !== "No identificado"
          ? selected.patientName
          : selected.fileName.replace(/\.pdf$/i, "");
      const safeSuffix = normalizeStudy(rawSuffix)
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 40);
      if (safeSuffix) exportName = `Conteo_Laboratorios_${safeSuffix}.xlsx`;
    }

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    console.error("Error exportando Excel:", err);
    alert(`No se pudo generar el reporte Excel: ${err && err.message ? err.message : err}`);
  }
}

function resetAll() {
  studyCounts.clear();
  processedFiles = [];
  nextFileId = 1;
  selectedFileId = null;
  pendingQueue = [];
  if (!isProcessing) {
    stopBackgroundKeepAlive();
  }
  lastProgressText = "Listo para analizar órdenes en PDF.";
  lastProgressPct = 0;
  pdfInput.value = "";
  searchInput.value = "";
  document.title = DEFAULT_TITLE;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (_err) {
    // Ignorar errores de localStorage
  }
  uploadCard.classList.remove("compact");
  patientsList.innerHTML = "";
  activeFileFilter.classList.add("hidden");
  activeFileFilterText.textContent = "";
  activeFileFilterText.removeAttribute("title");
  patientsFilterHint.classList.add("hidden");
  progressCard.classList.add("hidden");
  kpiSection.classList.add("hidden");
  workspaceGrid.classList.add("hidden");
  patientsCard.classList.add("hidden");
  resultsCard.classList.add("hidden");
  syncMiniWindow();
}

updateNotificationButton();
updateMiniWindowButton();
loadState();
