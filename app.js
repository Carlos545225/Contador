const hasPdfJs = typeof pdfjsLib !== "undefined";
const hasXlsx = typeof XLSX !== "undefined";
const hasTesseract = typeof Tesseract !== "undefined";

if (hasPdfJs) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

let studyCounts = new Map();
let processedFiles = [];
let nextFileId = 1;
let selectedFileId = null;
let ocrWorker = null;

const uploadCard = document.getElementById("uploadCard");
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

searchInput.addEventListener("input", renderResultsTable);
btnClear.addEventListener("click", resetAll);
btnExportExcel.addEventListener("click", exportToExcel);
btnClearFileFilter.addEventListener("click", () => {
  selectedFileId = null;
  updateDashboard();
});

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

function setProgress(text, pct) {
  progressText.textContent = text;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  progressPct.textContent = `${clamped}%`;
  progressBar.style.width = `${clamped}%`;
}

function normalizeStudy(str) {
  return (str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[|]/g, "")
    .trim()
    .toUpperCase();
}

async function getOcrWorker() {
  if (!hasTesseract) {
    throw new Error("No se pudo cargar Tesseract.js desde el CDN.");
  }
  if (!ocrWorker) {
    setProgress("Inicializando motor OCR en español...", 5);
    try {
      ocrWorker = await Tesseract.createWorker("spa");
    } catch (err) {
      ocrWorker = null;
      throw err;
    }
  }
  return ocrWorker;
}

async function renderPageForOcr(page) {
  const viewport = page.getViewport({ scale: 2.5 });
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvasContext: ctx, viewport }).promise;

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const boosted = gray > 200 ? 255 : gray < 130 ? 0 : (gray - 130) * 3.6;
    d[i] = d[i + 1] = d[i + 2] = boosted;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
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

async function extractLinesFromPageOcr(page) {
  const worker = await getOcrWorker();
  const canvas = await renderPageForOcr(page);
  const { data } = await worker.recognize(canvas);
  return (data.text || "").split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

async function handlePdfFiles(files) {
  if (!hasPdfJs) {
    alert("No se pudo cargar PDF.js. Verifica tu conexión a internet.");
    return;
  }
  const pdfFiles = Array.from(files).filter(
    (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
  );
  if (pdfFiles.length === 0) return;

  progressCard.classList.remove("hidden");
  const forceOcr = true;

  try {
    for (let fIdx = 0; fIdx < pdfFiles.length; fIdx++) {
      const file = pdfFiles[fIdx];
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;

      let allLines = [];
      let usedNative = 0;
      let usedOcr = 0;

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        const basePct = (fIdx / pdfFiles.length) * 100;
        const pagePct = ((pageNum - 1) / pdf.numPages) * (100 / pdfFiles.length);
        const page = await pdf.getPage(pageNum);

        let lines = [];
        if (!forceOcr) lines = await extractLinesFromPageNative(page);

        const totalChars = lines.join("").length;
        if (forceOcr || totalChars < 40) {
          setProgress(`OCR en ${file.name} — Página ${pageNum}/${pdf.numPages}...`, basePct + pagePct);
          lines = await extractLinesFromPageOcr(page);
          usedOcr++;
        } else {
          setProgress(`Leyendo ${file.name} — Página ${pageNum}/${pdf.numPages}...`, basePct + pagePct);
          usedNative++;
        }
        allLines.push(...lines);
      }

      const engineLabel =
        usedOcr === 0 ? "Texto nativo (PDF.js)"
        : usedNative === 0 ? "OCR (Tesseract.js)"
        : `Híbrido (${usedNative} nativo / ${usedOcr} OCR)`;

      countStudiesFromLines(file.name, allLines, engineLabel);
    }

    setProgress(`Conteo completado (${pdfFiles.length} archivo(s)).`, 100);
    updateDashboard();
  } catch (err) {
    console.error(err);
    setProgress(`Error al procesar PDF: ${err && err.message ? err.message : err}`, 0);
  } finally {
    pdfInput.value = "";
  }
}

function isNoiseLine(candidate) {
  const normalized = normalizeStudy(candidate);
  if (!normalized || normalized.length < 2) return true;
  if (!/[A-Z]{2,}/.test(normalized)) return true;

  return (
    // Encabezados y pies de impresión
    /^REA\s+REG/i.test(normalized) ||
    /WEBLABORATORIO/i.test(normalized) ||
    /IMPRESION\s+DE\s+ORDENES/i.test(normalized) ||
    /^-\s*IMPRESION/i.test(normalized) ||
    /^\d{1,2}\/\d{1,2}\/\d{2,4}\b/.test(normalized) ||
    /^\d{1,2}:\d{2}(\s*[AP]\.?\s*M\.?)?$/i.test(normalized) ||
    /HTTPS?:\/\//i.test(normalized) ||
    /^(PAG(INA)?\.?\s*)?\d+\s*(\/|DE)\s*\d+$/i.test(normalized) ||
    // Metadatos del paciente, orden o institución
    /^(APELLIDO(\s+Y\s+NOMBRE)?|NOMBRE(\s+DEL\s+PACIENTE)?|PACIENTE)\b/.test(normalized) ||
    /^(TIPO\s+Y\s+NUMERO\s+DE\s+DOCUMENTO|DOCUMENTO|IDENTIFICACION|CEDULA|HISTORIA(\s+CLINICA)?)\b/.test(normalized) ||
    /^(ORDEN|SOLICITUD|NUMERO\s+DE\s+ORDEN|FECHA(\s+DE\s+\w+)?|HORA|EDAD|SEXO|GENERO)\b/.test(normalized) ||
    /^(MEDICO|PROFESIONAL|SOLICITANTE|SERVICIO|UBICACION|CAMA|HABITACION|PISO|AREA|SEDE)\b/.test(normalized) ||
    /^(ENTIDAD|EPS|ASEGURADORA|CONVENIO|PLAN|REGIMEN|CONTRATO|NIT|DIRECCION|TELEFONO|CORREO|EMAIL|CIUDAD)\b/.test(normalized) ||
    // Encabezados de resultados / pies de reporte
    /^(RESULTADO(S)?|UNIDAD(ES)?|VALOR(ES)?\s+DE\s+REFERENCIA|RANGO\s+DE\s+REFERENCIA|REFERENCIA)\b/.test(normalized) ||
    /^(OBSERVACION(ES)?|NOTA(S)?|COMENTARIO(S)?|METODO|TECNICA|MUESTRA|TIPO\s+DE\s+MUESTRA)\b/.test(normalized) ||
    /^(VALIDADO|FIRMADO|FIRMA|IMPRESO|GENERADO|REPORTADO|ELABORADO|BACTERIOLOGO|RESPONSABLE)\b/.test(normalized) ||
    // Líneas genéricas "CLAVE: VALOR" (los nombres de procedimientos no llevan formato etiqueta: valor)
    /^[A-Z][A-Z0-9\s/.-]{1,35}:\s*.+$/.test(normalized) ||
    // Solo números, unidades o signos
    /^[\d.,:;/%()+\-–—\s]+$/.test(normalized) ||
    /^[\d.,]+\s*(MG\/DL|G\/DL|MMOL\/L|MEQ\/L|U\/L|UI\/L|NG\/ML|PG\/ML|MCG\/DL|UG\/DL|UMOL\/L|ML|DL|MM|CM|%)$/.test(normalized)
  );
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

    const docMatch = line.match(/Tipo y N[uú]mero de documento:\s*([A-Z0-9-]+)/i);
    if (docMatch && patientDoc === "No identificado") patientDoc = docMatch[1].trim();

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
      const shortEngine = isOcr ? "OCR" : "Nativo";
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

function exportToExcel() {
  if (!hasXlsx) {
    alert("No se pudo cargar SheetJS. Verifica tu conexión a internet.");
    return;
  }
  const activeCounts = getActiveStudyCounts();
  const selected = getSelectedFile();
  const rows = Array.from(activeCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([study, count]) => ({ "Estudio / Procedimiento": study, Cantidad: count }));

  rows.push({
    "Estudio / Procedimiento": "TOTAL GENERAL",
    Cantidad: rows.reduce((sum, r) => sum + r.Cantidad, 0),
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Conteo Laboratorios");

  let exportName = "Conteo_Laboratorios.xlsx";
  if (selected) {
    const rawSuffix =
      selected.patientName && selected.patientName !== "No identificado"
        ? selected.patientName
        : selected.fileName.replace(/\.pdf$/i, "");
    const safeSuffix = normalizeStudy(rawSuffix).replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
    if (safeSuffix) exportName = `Conteo_Laboratorios_${safeSuffix}.xlsx`;
  }
  XLSX.writeFile(wb, exportName);
}

function resetAll() {
  studyCounts.clear();
  processedFiles = [];
  nextFileId = 1;
  selectedFileId = null;
  pdfInput.value = "";
  searchInput.value = "";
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
}
