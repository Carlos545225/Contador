# Contador de Laboratorios Clínicos — Extensión + Motor Python / Polars

Estructura del proyecto:
- `extension/`: carpeta limpia y autocontenida de la extensión Chrome/Edge (lista para cargar descomprimida o subir a Chrome Web Store).
- `polars_engine.py` y `server.py`: backend multiusuario con **Python + Polars (`polars.DataFrame`)**, FastAPI, PyMuPDF y Tesseract OCR en español.
- `Dockerfile`, `render.yaml`, `requirements-cloud.txt`: despliegue en la nube con HTTPS (Render, Railway, Cloud Run, etc.).

## Opción A — Publicar para cualquier persona (recomendado)
1. **Despliega el backend con HTTPS** (por ejemplo en Render):
   - Sube este repositorio a GitHub y crea un Blueprint / Web Service con Docker (`render.yaml` ya está listo con `healthCheckPath: /api/health`).
   - Copia la URL HTTPS asignada (ej. `https://contador-labs-polars.onrender.com`).
2. **Apunta la extensión a tu URL HTTPS**:
   - Edita `extension/config.js` y cambia `window.CONTADOR_LABS_API_BASE` por tu URL HTTPS.
   - En `extension/manifest.json`, cambia `"host_permissions"` a únicamente `["https://tu-dominio.onrender.com/*"]` (recomendado antes de publicar en Chrome Web Store).
3. **Empaqueta y comparte / publica**:
   - Ejecuta `empaquetar_extension.bat` para generar `contador-laboratorios-extension.zip`.
   - Sube `contador-laboratorios-extension.zip` al Chrome Web Store Developer Dashboard (o compártelo para que cualquiera lo cargue en `chrome://extensions/` → **Cargar descomprimida**).
   - Cada usuario tiene su propia sesión aislada automáticamente (`X-Session-Id`).

## Opción B — Uso local siempre activo en este PC
- El motor local ya está configurado para arrancar oculto al iniciar Windows (`ContadorLabsPolars.lnk` → `iniciar_polars_oculto.vbs`).
- En `chrome://extensions/` → **Cargar descomprimida** selecciona la carpeta `extension/` (sin `.venv/`).
- Detener manualmente: `detener_polars.bat`. Logs: `polars_server.log`.
- También accesible en `http://127.0.0.1:8765/`.
