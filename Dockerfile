# syntax=docker/dockerfile:1

FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    PIPX_HOME=/opt/pipx \
    PIPX_BIN_DIR=/usr/local/bin \
    PYTHONUNBUFFERED=1

# ffmpeg for muxing, node for the CLI/engine and as yt-dlp's JS runtime,
# python3 for the native bridge, pipx for yt-dlp and spotDL.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        ffmpeg \
        nodejs \
        python3 \
        python3-venv \
        pipx \
        tini \
    && rm -rf /var/lib/apt/lists/*

RUN pipx install yt-dlp \
    && pipx install spotdl \
    && rm -rf /root/.cache/pip

WORKDIR /app
COPY . /app

COPY docker/stream-save /usr/local/bin/stream-save
RUN chmod +x \
    /usr/local/bin/stream-save \
    /app/bin/stream-save.js \
    /app/scripts/ytdlp-host.py

# Downloads default here; mount a host directory over it.
WORKDIR /downloads
VOLUME ["/downloads"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/stream-save"]
CMD []
