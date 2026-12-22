# Contador de Laboratorios

Aplicación web estática que cuenta automáticamente los procedimientos de laboratorio desde uno o varios PDFs (Impresión de Órdenes) usando PDF.js, OCR con Tesseract.js y exportación a Excel con SheetJS, todo directamente en el navegador.

## Funcionalidades
- Carga múltiple de PDFs por arrastrar y soltar o selector de archivos.
- Lectura con OCR en español forzado en todas las páginas.
- Filtrado estricto para contar únicamente procedimientos de laboratorio (descarta fechas, encabezados de impresión, URLs, numeración de páginas, metadatos y unidades).
- Tarjetas de resumen (procedimientos, estudios únicos, órdenes y pacientes).
- Filtrado por clic en cada paciente/archivo procesado para ver sus estudios individuales en la tabla principal.
- Búsqueda instantánea por nombre de estudio.
- Exportación a Excel (`.xlsx`) del conteo consolidado o del archivo filtrado.

## Uso
Abre `index.html` en cualquier navegador moderno o publica la carpeta directamente con GitHub Pages.
