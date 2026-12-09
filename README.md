# Loom Video Downloader

A Chromium Manifest V3 extension (`v4.0.17`) for saving Loom screen recordings locally as MP4 files from direct share pages, workspace libraries, and embedded Loom players on external sites.

## How Loom Streams Are Captured

Loom distributes recorded clips across `loom.com/share/<id>` URLs, workspace folders, and `loom.com/embed/<id>` iframes hosted on `*.loomcdn.com` and CloudFront CDNs. Recordings can arrive as direct MP4 files, signed HLS playlists, or DASH manifests—especially when clips have been trimmed or spliced in Loom's editor. This extension queries Loom's session media endpoints inside your authenticated browser context, maps DASH manifests to their signed HLS counterparts when needed, and remuxes segments locally into a single MP4.

### Notable Capabilities

- **Share links, library cards & third-party embeds:** Detects 32-character Loom recording IDs on `www.loom.com/share/...` pages, workspace library grids, and embedded `loom.com/embed/...` iframes on documentation, Notion, or LMS pages.
- **Smart stream fallback (Direct -> HLS -> DASH):** Evaluates `transcoded-url` and `raw-url` responses, preferring progressive MP4 downloads and automatically converting `.mpd` DASH manifests to their signed `/hls/playlist.m3u8` URL so hour-long recordings export cleanly with full audio.
- **Discontinuity-safe local MP4 remuxing:** Runs `serp-stream-engine` (Mediabunny) inside a Chrome offscreen document with IndexedDB segment buffering to keep audio and video synchronized across edited clip boundaries.
- **Inline download queue & quality picker:** Monitor concurrent transfers, pause or cancel queued jobs from the floating in-page tracker, and pick renditions directly inside the toolbar popup.
- **Fair trial reservation:** Unfinished or interrupted transfers automatically release their free-tier slot before completion.

## Repository Layout

```text
.
├── extension/
│   ├── manifest.json                   # MV3 manifest (v4.0.17)
│   ├── background-enhanced.js          # Service worker, Loom API resolver & job queue
│   ├── content-enhanced.js             # Share page, library & embed iframe scanner
│   ├── download-manager/               # Floating in-page queue & progress overlay
│   ├── offscreen.html / offscreen.js   # Offscreen HLS/DASH-to-MP4 remuxer
│   ├── indexed-db.js                   # Local segment buffer store
│   ├── popup.html / popup-enhanced.js  # Toolbar popup, quality selector & OTP login
│   ├── auth/                           # SERP email OTP activation modules
│   └── modules/                        # serp-stream-engine, hls2mp4, dash2mp4, Mediabunny
├── scripts/package-extension.mjs       # Manifest validator & ZIP release packager
├── CHANGELOG.md
└── LICENSE
```

## Loading Unpacked Locally

Compatible with Chrome, Brave, Edge, Arc, Opera, and Vivaldi:

1. Fetch `loom-video-downloader-v4.0.17.zip` from [GitHub Releases](https://github.com/GanjaFarmer/loom-video-downloader/releases), or package directly from this checkout:
   ```bash
   node scripts/package-extension.mjs
   ```
2. Extract the archive into a folder you intend to keep (or point Chromium straight at `extension/`).
3. Visit `chrome://extensions`, toggle **Developer mode**, choose **Load unpacked**, and select that folder.
4. Navigate to any Loom share URL or third-party page containing a Loom iframe, then open the toolbar popup (or use the inline overlay controls once activated) to export your MP4.

## Chrome Permissions Explained

- `downloads` — Writes finished `.mp4` recordings to your browser's local Downloads folder.
- `activeTab`, `tabs`, `scripting`, `webNavigation` — Inspects active Loom tabs, detects SPA navigation between recordings, and mounts the inline progress overlay.
- `offscreen` — Performs local HLS/DASH segment joining and MP4 muxing without blocking foreground tabs.
- `storage` — Stores activation tokens, download queue snapshots, and local preferences.

## Links & Help

- Official product page: [Loom Video Downloader](https://apps.serp.co/loom-video-downloader?via=github)
- Documentation & support: [help.serp.store](https://help.serp.store/en/)

## Usage Notice & Licensing

Built strictly for saving Loom recordings you created or hold explicit permission to archive offline.

- Extension repository source is released under the MIT License — see [LICENSE](./LICENSE).
- Bundled **Mediabunny** (`extension/modules/serp-stream-engine/mediabunny.min.mjs` and `extension/modules/mediabunny/`) is licensed under MPL-2.0 — see [`extension/modules/serp-stream-engine/THIRD_PARTY_NOTICES.txt`](./extension/modules/serp-stream-engine/THIRD_PARTY_NOTICES.txt) and [`extension/modules/serp-stream-engine/mediabunny.LICENSE.txt`](./extension/modules/serp-stream-engine/mediabunny.LICENSE.txt).
