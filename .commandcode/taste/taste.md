# Taste

- Cares deeply about UI/UX polish and treats visual breakage as a bug: expects layouts to look modern and to hold up across different states, sizes, and occasions (e.g. option panels must not overlap/obscure the buttons they belong to). Confidence: 0.9
- Prefers one consolidated decision per detected media source (e.g. a single card with a real quality list) over one card/entry per raw URL it sees; duplicate entries for the same asset are treated as a bug. Confidence: 0.75
- Wants granular, continuously visible progress feedback for long-running operations — live queue/history, phase-by-phase status ("decrypting", "assembling"), and ffmpeg-style elapsed/total time readouts — rather than a silent jump from start to "done"; this includes an immediate acknowledgement line as soon as the user confirms, so there is no silent gap before the first progress event. Confidence: 0.85
- Prefers pragmatic, working pipelines built on existing tools/CLIs (spotDL, yt-dlp, ffmpeg) over limited-but-compliant approaches, and expects the resulting artifacts to carry rich metadata (cover art, titles, tags) rather than bare files. Confidence: 0.6
- Wants business logic extracted into a single platform-neutral core shared by every client (extension, CLI/TUI, and future web server) rather than duplicated per frontend, so new frontends are thin adapters over the same engine. Confidence: 0.7
