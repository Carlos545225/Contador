FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8765

RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-spa \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements-cloud.txt .
RUN pip install --no-cache-dir -r requirements-cloud.txt

COPY polars_engine.py server.py ./
COPY tessdata/ ./tessdata/
COPY extension/ ./extension/

EXPOSE 8765

CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port ${PORT:-8765}"]
