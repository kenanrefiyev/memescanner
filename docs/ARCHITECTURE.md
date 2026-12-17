# Architecture

```
Renderer (Next.js static export, sandboxed)
   |  window.memescanner.invoke / on      <- electron/preload.ts, the only bridge
Main process (electron/)                  window, tray, credentials, IPC checks
   |  parentPort messages
Backend utility process (backend/)        SQLite, scanner, providers, engine, AI
```

The backend is a separate Electron utility process. If it crashes the window stays open and the main process restarts it
with increasing delays, up to five times. Nothing listens on a network port: the interface is served through the `app://` protocol.

## Modules

| Path | Purpose |
| --- | --- |
| `shared/ipc.ts` | Every allowed request with its zod schema and response type |
| `shared/types.ts` | Domain types. `null` always means "not available" |
| `backend/service.ts` | Wires modules together, answers requests |
| `backend/scanner.ts` | Scan loop: discover, filter, queue, analyze |
| `backend/analyzer.ts` | One address in, one saved analysis out |
| `backend/engine/` | Indicators, filter, decision rules, built-in wording |
| `backend/providers/` | Market, chart and security adapters (`types.ts` has the interfaces) |
| `backend/ai/` | AI providers and the checks on their answers |
| `backend/news/` | RSS feeds, CryptoPanic, public sentiment |
| `backend/paper.ts` | Virtual trading |
| `backend/db.ts` | SQLite (Node's built-in module) and migrations |
| `renderer/` | Interface |

**Replace a data provider:** implement the matching interface from `backend/providers/types.ts` and swap it in the `BackendService` constructor.

**Add a language:** follow the note in `renderer/lib/i18n.ts`. Sentences written by the engine are in `backend/engine/decide.ts` and `narrative.ts`.

## Security

- Context isolation, sandbox and no Node.js in the renderer. Navigation, new windows and permissions are refused.
- The main process checks the sender, channel and payload of every call. Links open only if they are `https:`.
- The content security policy has no `unsafe-inline` or `unsafe-eval` for scripts. Next.js bootstrap scripts are allowed by hash.
- API keys are encrypted with Electron safeStorage (Windows DPAPI). The renderer can set or clear a key but never read it.
- External responses are parsed field by field; text is stripped of markup and control characters. Keys are redacted from logs.
- Electron fuses disable running the app as plain Node.js and enforce archive integrity.
- A single-instance lock prevents two scanners or two database writers.
