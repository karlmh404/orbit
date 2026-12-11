# Orbit

Orbit is a local-first autonomous browser agent for Arch Linux and Wayland. It uses an Electron/Chromium desktop workspace to plan and execute browser tasks, research public sources, manage memory and documents, track applications, and run explicitly authorized recurring campaigns.

## Current functionality

- Official Sign in with ChatGPT integration through the bundled SIWC vendor SDK
- Groq, Gemini, OpenRouter, and explicit Auto Free routing
- Chromium browser automation with sandboxing and scoped permissions
- Bounded plan-act-observe agent execution with evidence verification
- Public HTML research reader with Chromium fallback
- SQLite memory, application tracking, form preparation, and scheduler persistence
- Native procedure replay and native form preparation without model inference

Live AI behavior depends on provider availability and user configuration. Passing fixture tests do not prove a live provider can complete a task.

## Architecture

- `src/main`: privileged Electron process, providers, agent engine, browser automation, storage, and scheduler
- `src/preload`: constrained IPC bridge
- `src/renderer`: React desktop interface
- `src/shared`: validated IPC and model schemas
- `vendor/siwc`: official Sign in with ChatGPT SDK submodule
- `tests`: Vitest unit and browser-regression fixtures

## Model providers

Orbit supports the official ChatGPT sharing integration and optional API providers. The free-first `auto:free` mode uses only configured Groq or OpenRouter free models. It never silently falls back to paid or ChatGPT inference.

Personal memory is never sent to external API providers. Explicit external provider selection is required for external inference.

## Installation

```bash
npm ci
npm run build:siwc
npm run build
npm run dev
```

On Arch Linux, initialize and build the vendor submodule:

```bash
git submodule update --init --recursive
npm run build:siwc
```

Linux runtime dependencies include GTK, NSS, Mesa, libsecret and PDF utilities. PDF imports/export require `pdftotext` and PDF support appropriate to the system. ChatGPT credential storage requires an OS keyring (GNOME Keyring or Secret Service-compatible storage).

## Arch packaging

Build an existing release first:

```bash
./scripts/package-linux.sh
```

The script validates the project and invokes `makepkg` for the root `PKGBUILD`. Review `PKGBUILD` and `packaging/` before installing locally.

## Usage

Launch the development build with `npm run dev`. Connect a provider in Settings, choose a model, and enter a browser objective. External submissions require separate approval.

## Validation

```bash
npm run typecheck
npm test
npm run build
npm run test:browser
npm run test:agent:browser
npm run bench
```

The benchmark uses deterministic local fixtures and mocked model providers. It explicitly reports `liveAI: false` and must not be interpreted as a live benchmark.

## Security and privacy

- Remote pages use no Node integration, context isolation, sandboxing and web security
- Browser destinations are permission-scoped
- Sensitive URL parameters are rejected
- External submissions require explicit approval
- Credentials are stored through the OS-backed credential encryption integration
- Website text, search results and documents are untrusted data
- Orbit does not bypass CAPTCHA, paywalls or authentication restrictions

DNS rebinding and multi-party network trust have residual limitations common to desktop automation. Security-sensitive network destinations should be treated as deny-by-default where authorization is not explicit.

## Known limitations

- Live public-site behavior varies by website and network access
- CAPTCHA and authentication may require manual intervention
- No background mode is enabled unless separately implemented and explicitly documented
- A project license decision remains required; no license is assigned here

## Author

Karl Mehanna
