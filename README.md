# Callman

A desktop HTTP API client (Postman-style) built with Tauri 2, React and Rust.

- Request engine: libcurl (`curl` crate) with per-phase timing (DNS, TCP, TLS, TTFB, download)
- Storage: SQLite (`rusqlite`, bundled) in the app data directory
- UI: React 19, Tailwind CSS 4, Zustand, CodeMirror 6

## Development

Requires Node 22+ and a Rust toolchain (`rustup`).

```bash
npm install
npm run tauri dev        # run the desktop app with hot reload
cd src-tauri && cargo test   # backend tests
npm run build            # type-check and build the frontend
```

## Roadmap

| Milestone | Scope |
|---|---|
| M0 | Project scaffold (Tauri + React + SQLite) |
| M1 | Request engine, request editor, response viewer, timing, history |
| M2 | Collections and folders, environments and variables, cookie jar, cURL / Postman import |
| M3 | Collection runner (sequential / parallel, iterations, chaining, assertions) |
| M4 | Scheduler (cron) and run history |
| M5 | Performance dashboards (percentiles, trends, run comparison, export) |
| M6 | Load-test mode, command palette, polish, packaging |
