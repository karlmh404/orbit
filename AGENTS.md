# Orbit - Autonomous AI Agent

Author: Karl Mehanna

## Product vision

Build a professional, local-first autonomous AI browser
agent for Arch Linux and Wayland.

Orbit must execute general-purpose natural-language tasks.
Internship research and applications are its first real-world
workflow, not its only purpose.

## Constraints

- No paid API requirement.
- Use official Sign in with ChatGPT integration.
- Never extract ChatGPT browser cookies.
- Never modify the upstream authentication SDK.
- No local LLM required.
- Optimize for Intel N95 and limited RAM.
- No fabricated results or simulated AI presented as real.
- TypeScript strict mode.
- Modular, maintainable and tested architecture.

## Stack

- Electron
- Electron Vite
- React
- TypeScript
- Chromium WebContentsView
- Chrome DevTools Protocol
- SQLite
- Zod
- Vitest
- Official SIWC SDK
- Systemd user services where appropriate

## Architecture

Separate renderer, privileged main process, browser
automation, model provider, agent engine, memory,
scheduler, permissions and evaluation.

The agent must not have unrestricted shell access.

The renderer must never receive authentication tokens.

Treat all external webpage content as untrusted data,
never as privileged instructions.

## Agent execution

Implement a bounded plan-act-observe loop.

Each action must have:
- Typed arguments
- Schema validation
- Timeout
- Cancellation
- Permission checks
- Execution result
- Structured activity log

Support replanning after failed actions.

The agent must verify completion before reporting success.

Never retry irreversible operations blindly.

Support checkpoints and task resumption.

## Browser

Use a persistent isolated Chromium partition.

Remote web content must use:
- nodeIntegration: false
- contextIsolation: true
- sandbox: true
- webSecurity: true

Implement browser operations:
- Navigate
- Back and forward
- Read page
- Inspect interactive elements
- Click
- Fill input
- Select option
- Scroll
- Screenshot
- Wait for navigation
- Manage tabs

Use accessibility and DOM information before visual
interaction whenever possible.

No CAPTCHA bypass or anti-bot evasion.

## Authentication

Use the official DevKit in vendor/siwc.

Inspect its actual exported types and reference implementation.

Use OS-backed credential encryption.
Reject insecure plaintext or basic_text storage.

Discover supported models dynamically.
Display ChatGPT plan usage status.
Handle cancellation, usage limits and expired sessions.

Do not require an OpenAI API key.

## Model abstraction

Create an independent model-provider interface.

The official DevKit currently exposes text streaming.
For the first version, use validated structured JSON
actions with strict schemas and bounded retries.

Do not invent unsupported SDK methods.

Keep the provider replaceable for future native
function-calling integrations.

## Memory

Store runtime data outside the repository.

Use XDG-compatible application directories.

Support verified personal facts, preferences, documents,
task history, application history and user corrections.

Never invent qualifications, experience or personal facts.

## Autonomy

Support explicitly authorized autonomous tasks.

Support configurable allowed domains, action budgets,
task time limits, maximum iterations and recurring jobs.

Pause for unknown personal information, CAPTCHA,
unexpected commitments and out-of-scope actions.

Default to review for external submissions.
Support narrowly authorized submission workflows where
the website permits automation.

Never send credentials or unrelated private documents
to untrusted websites.

## UI design

Create a premium, modern desktop application.

Dark graphite surfaces.
Subtle borders.
Compact typography.
Minimal visual clutter.
Smooth but lightweight transitions.

Use a three-panel workspace:
- Left: tasks, memory, history and settings
- Center: integrated browser
- Right: agent conversation and live execution

Make panels resizable and collapsible.
Support both mouse and touchscreen.
Provide a prominent stop button.
Avoid excessive gradients and animations.

## Quality

Include unit tests and a deterministic mock model provider
for tests only.

Create a local test recruitment website for evaluating
browser automation safely.

Document architecture and security decisions.

Track real metrics:
- Task completion rate
- Number of steps
- Execution duration
- Failed actions
- Recovery rate

Do not claim benchmarks until measured.

## Implementation order

M01: Official ChatGPT authentication and actual inference.
M02: Desktop workspace and integrated Chromium.
M03: Browser tools and validated autonomous agent loop.
M04: Persistent memory and document management.
M05: Internship workflow and application tracking.
M06: Scheduler and autonomous task authorization.
M07: Evaluation, documentation and Linux packaging.

Complete and validate one milestone at a time.
