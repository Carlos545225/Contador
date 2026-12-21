from __future__ import annotations

import io
import os
import shutil
import threading
import time
import unicodedata
from pathlib import Path

import numpy as np
import polars as pl
import pymupdf
import pytesseract
from PIL import Image

BASE_DIR = Path(__file__).resolve().parent
TESSDATA_DIR = BASE_DIR / "tessdata"
SPA_DATA_PATH = TESSDATA_DIR / "spa.traineddata"

LINES_SCHEMA: dict[str, pl.DataType] = {
    "linea_idx": pl.Int64,
    "texto": pl.String,
    "texto_sin_acentos": pl.String,
}

RECORDS_SCHEMA: dict[str, pl.DataType] = {
    "archivo": pl.String,
    "paciente": pl.String,
    "documento": pl.String,
    "estudio": pl.String,
}

FILES_SCHEMA: dict[str, pl.DataType] = {
    "fileName": pl.String,
    "patientName": pl.String,
    "patientDoc": pl.String,
    "ordersCount": pl.Int64,
    "engineLabel": pl.String,
    "studyCount": pl.Int64,
}

NOISE_PATTERN = (
    r"(?i)("
    r"^REA\s+REG"
    r"|WEBLABORATORIO"
    r"|IMPRESION\s+DE\s+ORDENES"
    r"|^-\s*IMPRESION"
    r"|^\d{1,2}/\d{1,2}/\d{2,4}\b"
    r"|^\d{1,2}:\d{2}(\s*[AP]\.?\s*M\.?)?$"
    r"|HTTPS?://"
    r"|^(PAG(INA)?\.?\s*)?\d+\s*(/|DE)\s*\d+$"
    r")"
)


def configure_tesseract() -> str:
    """Locate native tesseract binary (Linux/Docker or Windows) and configure local spa data if present."""
    candidates = [
        shutil.which("tesseract"),
        str(Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Tesseract-OCR" / "tesseract.exe"),
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    ]
    tesseract_cmd = next((c for c in candidates if c and Path(c).is_file()), None)
    if not tesseract_cmd:
        raise FileNotFoundError(
            "No se encontró tesseract en el sistema. Instala Tesseract OCR."
        )
    pytesseract.pytesseract.tesseract_cmd = tesseract_cmd

    if SPA_DATA_PATH.is_file():
        os.environ["TESSDATA_PREFIX"] = str(TESSDATA_DIR)
    return tesseract_cmd


def strip_accents(text: str) -> str:
    normalized = unicodedata.normalize("NFD", text or "")
    return "".join(ch for ch in normalized if unicodedata.category(ch) != "Mn")


def normalize_query(text: str) -> str:
    cleaned = strip_accents(text).replace("|", " ")
    return " ".join(cleaned.split()).strip().upper()


def ocr_pdf_page(page: pymupdf.Page) -> list[str]:
    """Render a PDF page at 2.5x scale, apply grayscale contrast boost, and run Spanish OCR."""
    configure_tesseract()
    pix = page.get_pixmap(matrix=pymupdf.Matrix(2.5, 2.5), alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)

    if pix.n >= 3:
        r = arr[:, :, 0].astype(np.float32)
        g = arr[:, :, 1].astype(np.float32)
        b = arr[:, :, 2].astype(np.float32)
        gray = 0.299 * r + 0.587 * g + 0.114 * b
    else:
        gray = arr[:, :, 0].astype(np.float32)

    boosted = np.where(gray > 200.0, 255.0, np.where(gray < 130.0, 0.0, (gray - 130.0) * 3.6))
    boosted_u8 = np.clip(boosted, 0, 255).astype(np.uint8)
    img = Image.fromarray(boosted_u8, mode="L")

    text = pytesseract.image_to_string(
        img,
        lang="spa",
    )
    return [" ".join(line.split()) for line in text.splitlines() if line.strip()]


class LabPolarsStore:
    """In-memory Polars DataFrame store for extracted laboratory studies and file summaries."""

    def __init__(self) -> None:
        self.records_df: pl.DataFrame = pl.DataFrame(schema=RECORDS_SCHEMA)
        self.files_df: pl.DataFrame = pl.DataFrame(schema=FILES_SCHEMA)

    def reset(self) -> None:
        self.records_df = pl.DataFrame(schema=RECORDS_SCHEMA)
        self.files_df = pl.DataFrame(schema=FILES_SCHEMA)

    def ingest_file_lines(self, file_name: str, raw_lines: list[str], engine_label: str) -> None:
        rows = [
            {
                "linea_idx": idx,
                "texto": line.strip(),
                "texto_sin_acentos": strip_accents(line),
            }
            for idx, line in enumerate(raw_lines)
            if line and line.strip()
        ]
        if not rows:
            summary_df = pl.DataFrame(
                [
                    {
                        "fileName": file_name,
                        "patientName": "No identificado",
                        "patientDoc": "No identificado",
                        "ordersCount": 0,
                        "engineLabel": engine_label,
                        "studyCount": 0,
                    }
                ],
                schema=FILES_SCHEMA,
            )
            self.files_df = pl.concat([self.files_df, summary_df], how="vertical")
            return

        lines_df = pl.DataFrame(rows, schema=LINES_SCHEMA).with_columns(
            pl.col("texto_sin_acentos")
            .str.replace_all(r"\|", "")
            .str.replace_all(r"\s+", " ")
            .str.strip_chars()
            .str.to_uppercase()
            .alias("texto_norm")
        )

        # Extract patient metadata and unique orders via Polars string expressions
        name_series = (
            lines_df.select(
                pl.col("texto")
                .str.extract(r"(?i)Apellido y Nombre:\s*(.+)", 1)
                .drop_nulls()
                .str.strip_chars()
                .alias("paciente")
            )
            .filter(pl.col("paciente").str.len_chars() > 0)["paciente"]
        )
        patient_name = name_series[0] if name_series.len() > 0 else "No identificado"

        doc_series = (
            lines_df.select(
                pl.col("texto")
                .str.extract(r"(?i)Tipo y N[uú]mero de documento:\s*([A-Z0-9-]+)", 1)
                .drop_nulls()
                .str.strip_chars()
                .alias("documento")
            )
            .filter(pl.col("documento").str.len_chars() > 0)["documento"]
        )
        patient_doc = doc_series[0] if doc_series.len() > 0 else "No identificado"

        orders_count = int(
            lines_df.select(
                pl.col("texto")
                .str.extract(r"(?i)^Orden:\s*(\d+)", 1)
                .drop_nulls()
                .n_unique()
                .alias("orders")
            ).item()
        )

        # Drop empty lines and browser/header noise lines before pairing Estudio -> next valid row
        clean_df = lines_df.filter(
            (pl.col("texto_norm").str.len_chars() > 0)
            & (~pl.col("texto_norm").str.contains(NOISE_PATTERN))
        )

        studies_df = (
            clean_df.with_columns(pl.col("texto_norm").shift(-1).alias("candidato"))
            .filter(
                pl.col("texto_norm").str.contains(r"(?i)^ESTUDIO\b[:\s]*$")
                & pl.col("candidato").is_not_null()
                & (~pl.col("candidato").str.contains(r"(?i)^DETERMINACION"))
                & (pl.col("candidato").str.len_chars() >= 2)
            )
            .select(
                pl.lit(file_name).cast(pl.String).alias("archivo"),
                pl.lit(patient_name).cast(pl.String).alias("paciente"),
                pl.lit(patient_doc).cast(pl.String).alias("documento"),
                pl.col("candidato").cast(pl.String).alias("estudio"),
            )
        )

        if studies_df.height > 0:
            self.records_df = pl.concat([self.records_df, studies_df], how="vertical")

        summary_df = pl.DataFrame(
            [
                {
                    "fileName": file_name,
                    "patientName": patient_name,
                    "patientDoc": patient_doc,
                    "ordersCount": orders_count,
                    "engineLabel": engine_label,
                    "studyCount": int(studies_df.height),
                }
            ],
            schema=FILES_SCHEMA,
        )
        self.files_df = pl.concat([self.files_df, summary_df], how="vertical")

    def _consolidated_df(self) -> pl.DataFrame:
        if self.records_df.height == 0:
            return pl.DataFrame(schema={"estudio": pl.String, "cantidad": pl.Int64})
        return (
            self.records_df.group_by("estudio")
            .agg(pl.len().cast(pl.Int64).alias("cantidad"))
            .sort(by=["cantidad", "estudio"], descending=[True, False])
        )

    def get_dashboard_state(self, query: str = "") -> dict:
        has_data = self.files_df.height > 0
        consolidated_df = self._consolidated_df()

        norm_query = normalize_query(query)
        if norm_query and consolidated_df.height > 0:
            filtered_df = consolidated_df.filter(
                pl.col("estudio").str.contains(norm_query, literal=True)
            )
        else:
            filtered_df = consolidated_df

        total_procs = int(self.records_df.height)
        unique_procs = int(consolidated_df.height)
        total_orders = int(self.files_df["ordersCount"].sum()) if has_data else 0
        total_patients = int(self.files_df["patientDoc"].n_unique()) if has_data else 0
        grand_total = int(filtered_df["cantidad"].sum()) if filtered_df.height > 0 else 0

        return {
            "hasData": has_data,
            "engine": "polars",
            "polarsVersion": pl.__version__,
            "kpis": {
                "totalProcs": total_procs,
                "uniqueProcs": unique_procs,
                "totalOrders": total_orders,
                "totalPatients": total_patients,
            },
            "files": self.files_df.to_dicts(),
            "results": filtered_df.to_dicts(),
            "grandTotal": grand_total,
        }

    def export_excel_bytes(self) -> bytes:
        consolidated_df = self._consolidated_df().rename(
            {"estudio": "Estudio / Procedimiento", "cantidad": "Cantidad"}
        )
        total = int(consolidated_df["Cantidad"].sum()) if consolidated_df.height > 0 else 0
        total_row = pl.DataFrame(
            [{"Estudio / Procedimiento": "TOTAL GENERAL", "Cantidad": total}],
            schema={"Estudio / Procedimiento": pl.String, "Cantidad": pl.Int64},
        )
        final_df = pl.concat([consolidated_df, total_row], how="vertical")

        buffer = io.BytesIO()
        final_df.write_excel(
            workbook=buffer,
            worksheet="Conteo Laboratorios",
            autofit=True,
        )
        return buffer.getvalue()


class SessionManager:
    """Thread-safe manager keeping isolated LabPolarsStore instances per user session."""

    def __init__(self, ttl_seconds: int = 7200, max_sessions: int = 200) -> None:
        self._ttl_seconds = ttl_seconds
        self._max_sessions = max_sessions
        self._lock = threading.Lock()
        self._sessions: dict[str, tuple[float, LabPolarsStore]] = {}

    def _prune_locked(self, now: float) -> None:
        expired = [
            sid for sid, (last_seen, _) in self._sessions.items()
            if now - last_seen > self._ttl_seconds
        ]
        for sid in expired:
            del self._sessions[sid]

        if len(self._sessions) > self._max_sessions:
            overflow = len(self._sessions) - self._max_sessions
            oldest = sorted(self._sessions.items(), key=lambda kv: kv[1][0])[:overflow]
            for sid, _ in oldest:
                del self._sessions[sid]

    def get(self, session_id: str) -> LabPolarsStore:
        sid = (session_id or "default").strip()[:128] or "default"
        now = time.monotonic()
        with self._lock:
            self._prune_locked(now)
            entry = self._sessions.get(sid)
            if entry is None:
                store = LabPolarsStore()
                self._sessions[sid] = (now, store)
                return store
            _, store = entry
            self._sessions[sid] = (now, store)
            return store

    def reset(self, session_id: str) -> LabPolarsStore:
        store = self.get(session_id)
        store.reset()
        return store
