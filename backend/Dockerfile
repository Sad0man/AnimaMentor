FROM python:3.13-slim

# Install system dependencies for Manim, FFmpeg, and Cairo
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    ffmpeg \
    libcairo2-dev \
    libpango1.0-dev \
    pkg-config \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code
COPY . .

# Remove .env if accidentally included (secrets via env vars in Cloud Run)
RUN rm -f .env

# Create media directory for Manim renders
RUN mkdir -p /tmp/animamentor_runtime/videos

ENV PORT=8080
EXPOSE 8080

CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port $PORT"]
