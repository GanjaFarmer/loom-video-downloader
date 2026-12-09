# Changelog

## v4.0.17

- Manifest V3 release for saving Loom recordings from direct `loom.com/share/` links, library views, and `loom.com/embed/` iframes across third-party sites.
- Migrated local HLS/DASH MP4 assembly to `serp-stream-engine` (Mediabunny) inside an MV3 offscreen document to eliminate A/V drift and discontinuity audio drops on edited recordings.
- Automatically maps Loom DASH (`.mpd`) manifests to their signed HLS (`/hls/playlist.m3u8`) counterpart for reliable long-form exports.
- Accurate trial quota reservation that releases unused slots whenever a download fails before completing.
- Production `LOG_LEVEL` set to `error` and deterministic ZIP packager added (`scripts/package-extension.mjs`).
