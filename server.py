from __future__ import annotations

import asyncio
import json
import os
import socket
import sys
from pathlib import Path

import polars as pl
import pymupdf
import uvicorn
from fastapi import FastAPI, File, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse

from polars_engine import SessionManager, ocr_pdf_page

BASE_DIR = Path(__file__).resolve().parent
EXT_DIR = BASE_DIR / "extension"

app = FastAPI(title="Contador de Laboratorios — Motor Polars")
sessions = SessionManager(ttl_seconds=7200, max_sessions=200)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_private_network_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


def _resolve_session_id(request: Request, session_id: str | None = None) -> str:
    return (
        request.headers.get("X-Session-Id")
        or session_id
        or "default"
    )


@app.get("/api/health")
def api_health() -> dict:
    return {
        "ok": True,
        "engine": "polars",
        "polarsVersion": pl.__version__,
    }


@app.get("/api/state")
def api_state(
    request: Request,
    q: str = Query(default=""),
    session_id: str | None = Query(default=None),
) -> dict:
    store = sessions.get(_resolve_session_id(request, session_id))
    return store.get_dashboard_state(q)


@app.post("/api/reset")
def api_reset(
    request: Request,
    session_id: str | None = Query(default=None),
) -> dict:
    store = sessions.reset(_resolve_session_id(request, session_id))
    return store.get_dashboard_state()


@app.post("/api/process")
async def api_process(
    request: Request,
    files: list[UploadFile] = File(...),
    session_id: str | None = Query(default=None),
):
    store = sessions.get(_resolve_session_id(request, session_id))
    valid_files: list[tuple[str, bytes]] = []
    for upload in files:
        name = upload.filename or "documento.pdf"
        content_type = (upload.content_type or "").lower()
        if content_type == "application/pdf" or name.lower().endswith(".pdf"):
            data = await upload.read()
            if data:
                valid_files.append((name, data))

    async def event_stream():
        if not valid_files:
            yield json.dumps(
                {"type": "error", "message": "No se recibieron archivos PDF válidos."}
            ) + "\n"
            return

        try:
            total_files = len(valid_files)
            for f_idx, (filename, pdf_bytes) in enumerate(valid_files):
                doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
                try:
                    num_pages = doc.page_count
                    all_lines: list[str] = []

                    for page_idx in range(num_pages):
                        page_num = page_idx + 1
                        base_pct = (f_idx / total_files) * 100.0
                        page_pct = (page_idx / max(num_pages, 1)) * (100.0 / total_files)
                        pct = round(base_pct + page_pct)

                        yield json.dumps(
                            {
                                "type": "progress",
                                "text": f"OCR en {filename} — Página {page_num}/{num_pages}...",
                                "pct": pct,
                            },
                            ensure_ascii=False,
                        ) + "\n"

                        page = doc.load_page(page_idx)
                        page_lines = await asyncio.to_thread(ocr_pdf_page, page)
                        all_lines.extend(page_lines)

                    store.ingest_file_lines(filename, all_lines, "OCR + Polars")
                finally:
                    doc.close()

            yield json.dumps(
                {
                    "type": "done",
                    "text": f"Conteo completado ({total_files} archivo(s)).",
                    "pct": 100,
                    "state": store.get_dashboard_state(),
                },
                ensure_ascii=False,
            ) + "\n"
        except Exception as exc:
            yield json.dumps(
                {"type": "error", "message": str(exc)},
                ensure_ascii=False,
            ) + "\n"

    return StreamingResponse(
        event_stream(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/export")
def api_export(
    request: Request,
    session_id: str | None = Query(default=None),
) -> Response:
    store = sessions.get(_resolve_session_id(request, session_id))
    xlsx_bytes = store.export_excel_bytes()
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="Conteo_Laboratorios.xlsx"'},
    )


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(EXT_DIR / "app.html")


@app.get("/app.html")
def serve_app_html() -> FileResponse:
    return FileResponse(EXT_DIR / "app.html")


@app.get("/app.css")
def serve_app_css() -> FileResponse:
    return FileResponse(EXT_DIR / "app.css")


@app.get("/app.js")
def serve_app_js() -> FileResponse:
    return FileResponse(EXT_DIR / "app.js")


@app.get("/config.js")
def serve_config_js() -> FileResponse:
    return FileResponse(EXT_DIR / "config.js")


def _is_port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex((host, port)) == 0


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8765"))
    host = os.environ.get("HOST", "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1")

    if host == "127.0.0.1" and _is_port_open(host, port):
        sys.exit(0)

    if sys.stdout is None or sys.stderr is None:
        log_path = BASE_DIR / "polars_server.log"
        log_file = open(log_path, "a", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = log_file
        if sys.stderr is None:
            sys.stderr = log_file

    uvicorn.run(app, host=host, port=port, use_colors=False)
