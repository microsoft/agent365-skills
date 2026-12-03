# Agent 365 Skills — GitHub Copilot Instructions

Skills for instrumenting and registering Microsoft Agent 365 agents. When a user asks for any of the trigger phrases below, follow the corresponding SKILL.md exactly.

---

## Quick reference

| Skill | When to invoke | Delegates to |
|---|---|---|
| `a365-setup` | Entry point — CLI install, Azure prereqs, capability menu | `make-ai-teammate` (AI Teammate path) or `make-a365-agent` (other paths) |
| `make-ai-teammate` | Transform an agent into an AI Teammate (Teams / Copilot publish) | `instrument-observability` (auto), `add-workiq-tools` (offered) |
| `make-a365-agent` | Non-AI-Teammate blueprint provisioning (Register / Observability / WorkIQ paths) | `instrument-observability` (optional), `add-workiq-tools` (optional, skipped for S2S) |
| `add-workiq-tools` | Wire MCP servers (Mail / Calendar / Word / etc.) into the agent | — |
| `instrument-observability` | OTel + A365 tracing exporter wiring | — |
| `a365-code-validator` | A365 observability/MAC Activity validation with optional guided fixes | — |
| `purview-dlp-integration` | Add a Purview DLP gate that blocks sensitive prompts before the LLM | — |
| `test-local` | Launch agent + AgentsPlayground for local smoke test | — |

Skills are designed to be additive, idempotent, and state-aware — re-running is safe.

---

## Task Execution Discipline

When a skill creates a task list, run every task to completion in one turn — do not pause
between phases. Mark each task complete the moment its phase finishes (`TaskUpdate` in
Claude Code, `- [ ]` → `- [x]` in Copilot Chat / CLI). Surface a one-line status update
between phases instead of asking permission.

**Only pause at these explicit interaction points:**
- `a365-setup`: capabilities menu; authMode (non-AI-Teammate only); install confirmations for missing tools; Azure login.
- `make-ai-teammate`: Phase 0B confirm; 0C row-8 sub-question; 9.6 WorkIQ offer; 9.7.1a Reuse/Re-run/Fresh; 9.7.2 Run Target + 9.7.2b hosting.
- `make-a365-agent`: agent name + directory; reuse-blueprint; hosted vs local; observability/WorkIQ offers.
- `add-workiq-tools`: MCP server selection; Word @mention offer (only when `mcp_WordServer` is selected and stack is Node.js LangChain).
- `instrument-observability`: agent kind + auth mode (only if not in cache).
- `a365-code-validator`: after the report, asks whether to apply safe fixes, create a fix plan, or stop.
- `purview-dlp-integration`: DLP policy choice (new / existing / skip); agentic auth handler name and app id/display name only when not discoverable from a365 config.
- `test-local`: confirm before launching.

CLI `Allow / Skip` prompts are the chat client's permission flow — not stopping conditions.
Manual browser steps (Teams Dev Portal, M365 Admin Center, GA consent) are surfaced with
URL + action, then you continue to the next non-blocking phase.

**`.a365-workspace-detection.local.json` MUST exist before any code-edit phase.** Phase 0A
Step 1 triage is responsible for writing this file via `a365-setup` when missing on a
project with code. Phase 0A Step 2 has a hard STOP guard that refuses to proceed without
the file — never invent default cache values; run `a365-setup` to completion first, then
return. The stop-hook validators (`validate-make-ai-teammate.js`,
`validate-instrument-observability.js`, `validate-add-workiq-tools.js`) fail the session
at end if the cache wasn't written, catching cases where the model bypassed the SKILL.md
guard.

**`has_obs` and `has_workiq` are composite signals — entry-point symbol alone is insufficient.**
`has_obs = true` requires entry-point call (`useMicrosoftOpenTelemetry` etc.) AND token
resolver AND handler-side baggage / scope anchor (`BaggageBuilder` / `InvokeAgentScope`).
`has_workiq = true` requires non-empty `ToolingManifest.json` AND the framework's MCP
wiring symbol in agent code AND — on Agent 365 tooling SDK 3.x — the per-turn MCP lifecycle
symbol (`GetMcpToolSetAsync` / `RemoveToolServersAsync` / `closeToolServers` / the Python
cleanup method) AND — for Node.js LangChain + `mcp_WordServer` — the Word
`@mention` wiring (`WpxComment` + `proactive` + `userKeyToConversationId`). Anything less
is `has_obs_partial` / `has_workiq_partial` (read-time only). `make-ai-teammate`
Phase 9.5 / 9.6 must re-enter the sub-skill on partial — not silently skip.
`add-workiq-tools` Phase 4 preserves obs anchors when editing files that overlap with obs
wrapping.

---

## Skill: a365-setup

**Full instructions:** [plugins/agent365/skills/a365-setup/SKILL.md](../plugins/agent365/skills/a365-setup/SKILL.md)

**Trigger phrases:**
- "set up agent 365 for this agent"
- "run a365 setup"
- "onboard this agent to agent 365"
- "register this agent with agent 365"
- "provision this agent with agent 365"
- "add agent 365 to this agent"
- "connect this agent to agent 365"
- "make this agent an a365 agent"
- "make this agent discoverable in Agent 365"
- "create a365 blueprint"
- "start agent 365 setup"

**Summary of what this skill does:**
0. Outputs a mandatory intro message first — describes the 4-step flow (detect → confirm → capabilities → auth mode if non-AI Teammate) so the developer knows what to expect before any commands run
1. Detects agent stack, language, CEA status (`usesTeamsOrCopilot`), existing blueprint (`hasBlueprintConfig` from `a365.config.json` / `a365.generated.config.json`), and the **three primary state flags** (`has_aiteammate_structure`, `has_obs`, `has_workiq`) that drive the 8-row matrix in `make-ai-teammate` Phase 0C. Shows all detections in a single summary message.
   - **Blueprint question:** if `hasBlueprintConfig = 1`, asks the developer whether to reuse the existing blueprint (provide ID, skip `setup all`) or create a fresh one — never assumes
2. Asks **capabilities first** (Register, Observability, WorkIQ, AI Teammate) — capability options are **auto-filtered**: Observability is hidden when `has_obs = true`, WorkIQ is hidden when `has_workiq = true`, the menu collapses to Register + WorkIQ when `(has_aiteammate_structure && has_obs)` (the derived "already-an-AI-Teammate" route). Then asks `authMode` (`obo` or `s2s`) **only if AI Teammate was not selected** AND `(has_aiteammate_structure && has_obs)` is false — AI Teammate always uses `agentic-user` (the agent's own M365 identity), no auth mode question needed. If s2s is selected and WorkIQ was also picked, WorkIQ is dropped with a warning.
   - **CEA auto-route:** if `usesTeamsOrCopilot = 1` (Custom Engine Agent), automatically sets all 4 capabilities (Register, Observability, WorkIQ, AI Teammate) without presenting a menu — CEA agents are always AI Teammates
3. Derives `agentType` from the selection (`isAITeammate = true` → `"ai-teammate"`, else `"system-agent"`); writes `.a365-workspace-detection.local.json` with `agentStack`, `programmingLanguage`, `usesTeamsOrCopilot`, `hasBlueprintConfig`, `has_aiteammate_structure`, `has_obs`, `has_workiq`, `agentType`, `authMode`, `reuseBlueprint`, and `existingBlueprintId`. **`hasAITeammateChanges` is no longer stored — it is derived inline as `has_aiteammate_structure && has_obs` at read sites.** Downstream skills (`instrument-observability`, `add-workiq-tools`, `make-ai-teammate` Phase 0C) read this cache to drive matrix-based routing.
4. Runs a full system prerequisite scan (parallel version checks) and shows a ✅/❌ summary — **only processes sections for ❌ missing or outdated tools; skips ✅ tools entirely (no reinstall, no re-prompt)**. Exception: the a365 CLI is always updated to latest via `dotnet tool update` regardless of ✅/❌ status. Each install is offered with a platform-specific command (Windows: winget, macOS: brew, Linux: apt) and requires user confirmation.
5. Validates Azure CLI login using `az login --allow-no-subscriptions` (plain `az login` fails for accounts with no Azure subscription) and validates Entra ID roles
6. Delegates to `make-ai-teammate` for the AI Teammate path, or to `make-a365-agent` for all other paths — passes `reuseBlueprint` and `existingBlueprintId` when the developer chose to reuse an existing blueprint

**This skill does NOT:** run `a365 setup all` itself — it delegates that to `make-ai-teammate` or `make-a365-agent`.

---

## Skill: make-ai-teammate

**Full instructions:** [plugins/agent365/skills/make-ai-teammate/SKILL.md](../plugins/agent365/skills/make-ai-teammate/SKILL.md)

**Trigger phrases:**
- "make this agent an ai teammate"
- "transform this agent into an ai teammate"
- "publish this agent to teams"
- "make this agent available in microsoft teams"
- "publish this agent to microsoft copilot"
- "add teams support to this agent"
- "set up ai teammate hosting for this agent"
- "convert this agent to a teams agent"
- "make this agent work with microsoft 365"

**Summary of what this skill does:**
1. Detects the agent language/framework across all supported stacks: .NET (AgentFramework, Semantic Kernel), Node.js (LangChain, OpenAI Agents SDK, Claude SDK, Semantic Kernel, Google ADK), Python (AgentFramework, LangChain, OpenAI, Claude, Semantic Kernel, Google ADK). If no agent is found in the folder, offers to clone a sample agent from Agent365-Samples and continues from there.
2. Adds the hosting layer — Express + CloudAdapter (Node.js), ASP.NET Core (.NET), or aiohttp (Python)
3. Creates the AgentApplication subclass with message routing, typing indicators, and email notification handling
4. Updates required environment variables. **Does NOT create `ToolingManifest.json`** — that file is owned by `add-workiq-tools`, which writes it via `a365 develop add-mcp-servers` using the live catalog from `a365 develop list-available` (keeps `url`, `audience`, `scope` authoritative; pre-populating here would silently bypass the WorkIQ offer at Phase 9.6).
5. Runs `a365 setup all --aiteammate --m365` — creates the Blueprint and Agentic User identity in Entra ID, and registers the agent in the M365 admin center. `--m365` is **always passed** for AI Teammate; no user question.
6. **State-matrix routing (Phase 0C):** detects three primary skill-state flags — `has_obs`, `has_workiq`, `disk_blueprint_present` — and routes through an **8-row matrix**. Skip-gates: Phase 9.5 (Observability) is skipped if `has_obs = true`; Phase 9.6 (WorkIQ) is skipped if `has_workiq = true`. **Phase 9.7.1a is the verification gate for the blueprint dimension** — `disk_blueprint_present` (derived from disk at read-time) is advisory only; the user is always asked explicitly (**Reuse / Re-run / Fresh**) before any skip/reuse decision (handles cases where disk lies about tenant state). Row 8 (T/T/T) shows an additional Phase 0C sub-question: **Re-publish** or **Verify only**. The skill is idempotent — re-run safely and it will skip whatever's already wired.

7. **Run Target + Publish pipeline.** Phase 9.7.2 asks **Prod vs Local** (remembered in `.a365-workspace-detection.local.json` with confirm-on-rerun).

   For `runTarget = "prod"`:
   - **Phase 9.7.2b — Hosting:** *dev tunnel* (devtunnel exposes localhost for in-Teams testing) or *cloud endpoint* (Azure App Service / Container Apps / Functions; AWS App Runner / Lambda + API Gateway / ECS; Google Cloud Run / App Engine / Cloud Functions). Stored as `chosenEndpoint`.
   - **Phase 9.7.2c — Endpoint reconciliation (MANDATORY for prod):** `a365 setup blueprint --update-endpoint <chosenEndpoint> --m365` run **unconditionally** — NOT gated on a diff against the blueprint's `messagingEndpoint` (that disk value can be stale: dev-tunnel rotation, non-persisted Teams Graph re-registration, reused blueprint). Skipped only for `runTarget = local` or an empty `chosenEndpoint`. `--m365` is required — without it the CLI silently skips the Teams Graph re-registration.
   - **Phase 9.7.2d — Env validation:** confirms agentic-auth + LLM + observability vars in `.env` / `appsettings.json`; verifies `a365.generated.config.json` has `completed: true` + non-empty `resourceConsents` (else surfaces the GA-consent PowerShell handoff); reminds the user that cloud env vars must be set at the platform level (`az webapp config appsettings set` / `eb setenv` / `gcloud run services update --set-env-vars`), not just locally.
   - **Verify manifest** (read-only, never hand-edit — re-run `a365 setup all --aiteammate` on validation errors). CLI owns the v1.22+ schema, `bots[0].botId`, `webApplicationInfo.id`, `copilotAgents.customEngineAgents`, `validDomains`.
   - **`a365 publish`** packages into `manifest.zip` (or `appPackage.zip` for Teams Toolkit). Does NOT upload — M365 Admin Center upload is always manual. Does NOT touch the bot endpoint.
   - **Verify step (a) — Teams Dev Portal** at `https://dev.teams.microsoft.com/tools/agent-blueprint/<agentBlueprintId>/configuration`: Agent Type = API Based, Notification URL = the reconciled `messagingEndpoint`. The Notification URL is auto-registered by `--update-endpoint --m365` (Teams Graph proxy) on supported tenants — verify it; manual fallback only when the CLI reports automated registration isn't available for the tenant. Required for Teams to deliver messages.
   - **Manual step (b) — Instance request** from Teams Apps + admin approval at admin.cloud.microsoft.

   For `runTarget = "local"`: agent runs at `http://localhost:3978/api/messages` (Node.js/Python default). All publish / Dev-Portal / MAC-upload / instance steps are skipped — routes directly to AgentsPlayground. Phase 9.7.2d still runs to confirm AgentsPlayground is installed and `.m365agentsplayground.yml` is present.

   **Microsoft Learn refs:** [create-instance](https://learn.microsoft.com/en-us/microsoft-agent-365/developer/create-instance) · [testing](https://learn.microsoft.com/en-us/microsoft-agent-365/developer/testing) · [test-with-devtunnels](https://learn.microsoft.com/en-us/microsoft-agent-365/developer/test-with-devtunnels) · [deploy-agent-azure](https://learn.microsoft.com/en-us/microsoft-agent-365/developer/deploy-agent-azure) · [aws](https://learn.microsoft.com/en-us/microsoft-agent-365/developer/deploy-agent-aws) · [gcp](https://learn.microsoft.com/en-us/microsoft-agent-365/developer/deploy-agent-gcp).
8. Runs `instrument-observability` automatically when `has_obs = false` — part of the AI Teammate package. **Skipped when `has_obs = true`** (already wired).
9. Offers `add-workiq-tools` as optional when `has_workiq = false` — asks the user; can be run later via `/agent365:add-workiq-tools`. **Skipped when `has_workiq = true`** (already wired).

**Reference patterns:**
- Node.js: [plugins/agent365/skills/make-ai-teammate/references/nodejs-ai-teammate.md](../plugins/agent365/skills/make-ai-teammate/references/nodejs-ai-teammate.md)
- Node.js notifications: [plugins/agent365/skills/make-ai-teammate/references/nodejs-notifications.md](../plugins/agent365/skills/make-ai-teammate/references/nodejs-notifications.md)
- .NET: [plugins/agent365/skills/make-ai-teammate/references/dotnet-ai-teammate.md](../plugins/agent365/skills/make-ai-teammate/references/dotnet-ai-teammate.md)
- Python: [plugins/agent365/skills/make-ai-teammate/references/python-ai-teammate.md](../plugins/agent365/skills/make-ai-teammate/references/python-ai-teammate.md)

---

## Skill: make-a365-agent

**Full instructions:** [plugins/agent365/skills/make-a365-agent/SKILL.md](../plugins/agent365/skills/make-a365-agent/SKILL.md)

**Trigger phrases:**
- "provision this agent with agent 365"
- "register this agent"
- "make this agent findable in the Agent 365 catalog"
- "Registration setup for this agent"
- "make this a custom engine agent"
- "run a365 setup all"
- "create a365 blueprint for this agent"
- "set up this agent for observability only"

**Summary of what this skill does:**
0. Checks for an existing blueprint config (`a365.config.json` / `a365.generated.config.json`) **before collecting any inputs** — if found, asks the developer whether to reuse the existing blueprint (skips `a365 setup all`) or create a fresh one
1. Collects agent name (supports `default` → `developer` fallback; passes name verbatim — no case normalization) and project directory; asks whether the agent is cloud-hosted or local/dev-tunnel (guides through `devtunnel create/host` if local)
2. Shows a dry-run preview of all `a365` operations before applying anything
3. Runs `a365 setup all` — creates the Blueprint and Entra ID permissions (add `--m365` for CEA agents; run `a365 setup permissions bot` after for Messaging Bot API grants). Supports `--authmode obo|s2s` for non-AI Teammate agents to control permission grant type; **never passes `--authmode` with `--aiteammate`** (AI Teammate uses the Agentic User identity — agent's own M365 identity, not the caller's token; `--authmode` flag not supported with `--aiteammate`). Skipped entirely when `reuseBlueprint = true`. Handles WAM prompts — if a native sign-in dialog appears, instructs user to complete it without killing the process. Auto-falls back to device code flow if blocked by Conditional Access Policy.
4. After setup, always offers `instrument-observability` as an optional add-on; offers `add-workiq-tools` only when `authMode ≠ s2s` — WorkIQ is silently skipped for S2S agents (requires a user token)
5. No Observability API permission is needed: newer `a365 setup all` versions skip `Agent365.Observability.OtelWrite` for blueprint agents and exit 1 when registration fails or cannot be verified; older versions may still grant OtelWrite (harmless) and may exit 0 after a failed registration, so check setup output and rerun `a365 setup all --agent-registration-only` if needed. Telemetry is exported over the S2S route with an app-only token, and the route authorizes the registered agent instance. Other permission grants (Graph, Bot API, custom resources) require Global Administrator consent — `a365 setup all` automatically prints next-steps (typically a PowerShell script) when the developer is not a GA. There is no separate `setup admin` subcommand; the skill displays the printed script verbatim so the user can hand it to a Global Admin

**Normally delegated to from `a365-setup`** after CLI and Azure prerequisites are confirmed. Can also be invoked directly.

---

## Skill: add-workiq-tools

**Full instructions:** [plugins/agent365/skills/add-workiq-tools/SKILL.md](../plugins/agent365/skills/add-workiq-tools/SKILL.md)

**Trigger phrases:**
- "add workiq tools"
- "add a365 tools"
- "add work intelligence tools"
- "add microsoft 365 tools"
- "wire up workiq"
- "add MCP servers to this agent"
- "add work iq mail"
- "add work iq calendar"

**Summary of what this skill does:**
1. Loads detection cache (`agentStack`, `programmingLanguage`, `usesTeamsOrCopilot`, `agentType`, `authMode`); asks agent kind + auth mode if not cached; writes `agentType`+`authMode` back to `.a365-workspace-detection.local.json` so subsequent skills skip re-asking.
   - **S2S block:** if `authMode = s2s`, the skill exits immediately — WorkIQ is not available for S2S agents (requires a delegated OBO token at runtime). "Autonomous" agents can run on either OBO or S2S; this block applies specifically to S2S, not to "autonomous" as a whole.
   - **Framework support guard (Phase 0B):** verified against Agent365-{dotnet,python,nodejs}. Hard-stops on `(programmingLanguage, agentStack)` pairs that have no Microsoft-published adapter — see support matrix below. Hard-stop fires **before** any CLI command runs and ends the session with a message pointing at supported framework alternatives.
2. Displays a visible TODO checklist to the user **before** Phase 1 (Claude Code uses `TaskCreate`; Copilot / Copilot CLI must emit a markdown checklist — `- [ ] Detect agent type…` — and update items to `- [x]` as phases complete).
3. Runs `a365 develop list-available` to show the MCP server catalog.
4. Adds selected servers via `a365 develop add-mcp-servers` (updates `ToolingManifest.json`).
5. **Phase 4 is framework-aware** — branches on the cached `agentStack` into 11 sub-sections (§4.1 .NET Agent Framework, §4.2 .NET Semantic Kernel, §4.3 .NET Azure AI Foundry best-effort, §4.4 Node.js LangChain, §4.5 Node.js OpenAI, §4.6 Node.js Claude SDK, §4.7 Python Agent Framework, §4.8 Python OpenAI, §4.9 Python Google ADK, §4.10 Python Semantic Kernel best-effort, §4.11 Python Azure AI Foundry best-effort). The wiring symbol differs per stack: .NET AF uses `GetMcpToolsAsync`; .NET SK uses `AddToolServersToAgentAsync` (different namespace, mutates `Kernel`, void return); Node.js LangChain captures the returned new agent; Node.js OpenAI/Claude mutate in place; Python all use `add_tool_servers_to_agent` but with different kwargs (`turn_context=` for AF, `context=` for OpenAI/SK/ADK). **Do not cross-paste between sections** — kwarg name and parameter shape vary.
   - **§4.0 version gate:** each branch checks the installed (or declared) version of the tooling extension package. **Stable 3.x** (not previews) → per-turn MCP lifecycle: .NET AF `await using var mcpTools = await GetMcpToolSetAsync(...)`; .NET SK per-turn `Kernel.Clone()` + `RemoveToolServersAsync(kernel)` in `finally`; Node.js OpenAI / LangChain build the agent per turn and call `closeToolServers(agent)` in `finally` (Claude builds options per turn, no close call); Python creates a `McpToolRegistrationService` per turn and calls `cleanup()` (AF, Google ADK) / `cleanup_all_servers()` (OpenAI) in `finally`. Azure AI Foundry needs no extra call. **2.x** → the earlier pattern, plus a summary note about connection lifetime. Python SK is retired from v3: stop at Phase 0B for fresh or v3 projects and recommend Agent Framework, not a connector upgrade.
6. **Phase 4.5 — Optional Word @mention handling (gated)** (fires only when `mcp_WordServer` is in the selected servers AND `programmingLanguage = NodeJS && agentStack = LangChain`): asks via `AskUserQuestion` whether the AI Teammate should notify and reply when someone `@mentions` it on a Word comment. **Both gates run explicitly** — gate 1 reads the cache, gate 2 greps `ToolingManifest.json` for `mcp_WordServer`. If both pass, the offer fires; otherwise the phase task is marked complete with an N/A note. If yes, wires `proactive: {}` on the `AgentApplication`, a per-user conversation index, and a `NotificationType.WpxComment` handler that reads the document, posts a reply on the same comment thread, and DMs the user in Teams. Pattern is best-effort (no Microsoft Node.js sample published yet) — see [nodejs-workiq.md](../plugins/agent365/skills/add-workiq-tools/references/nodejs-workiq.md) "Word @mention notification handling (BEST-EFFORT)".
7. Guides the permissions handoff to the Global Administrator (`a365 setup permissions mcp`; supports V1/V2 mixed manifests, use `--remove-legacy-scopes` for V2 migration).

**Verified support matrix:**

| Lang | Stack | Status |
|------|-------|--------|
| .NET | Agent Framework, Semantic Kernel | ✅ Supported (verified samples) |
| .NET | Azure AI Foundry | ✅ Package; best-effort wiring (no published sample) |
| Node.js | LangChain, OpenAI Agents SDK, Claude SDK | ✅ Supported (verified samples) |
| Node.js | Semantic Kernel, Google ADK | ❌ Hard-stop — no Microsoft package |
| Python | Agent Framework, OpenAI Agents SDK, Google ADK | ✅ Supported (verified samples) |
| Python | Azure AI Foundry | ✅ Package; best-effort wiring (no published sample) |
| Python | Semantic Kernel | Existing 2.x connector only; no v3 wheel. Migrate to Agent Framework for v3. |
| Python | LangChain | ❌ Hard-stop — no package, no sample |
| Python | Claude SDK, CrewAI | ❌ Hard-stop in this skill — samples ship a local DIY `mcp_tool_registration_service.py` scaffold (~165–600 lines), out of scope |

**Prerequisite:** `a365-setup` must be run first. Reads `.a365-workspace-detection.local.json` to skip re-detection.

**Generated code marker conventions:**
- Verified branches: `// A365 WorkIQ — added by add-workiq-tools skill` (.NET / Node.js) or `# A365 WorkIQ — added by add-workiq-tools skill` (Python)
- Best-effort branches (Python SK, Python/.NET Azure AI Foundry): `// A365 WorkIQ — best-effort wiring (verify against SDK source before production)` (or `#` prefix for Python)

**Reference patterns:**
- .NET: [plugins/agent365/skills/add-workiq-tools/references/dotnet-workiq.md](../plugins/agent365/skills/add-workiq-tools/references/dotnet-workiq.md)
- Node.js: [plugins/agent365/skills/add-workiq-tools/references/nodejs-workiq.md](../plugins/agent365/skills/add-workiq-tools/references/nodejs-workiq.md)
- Python: [plugins/agent365/skills/add-workiq-tools/references/python-workiq.md](../plugins/agent365/skills/add-workiq-tools/references/python-workiq.md)

---

## Skill: instrument-observability

**Full instructions:** [plugins/agent365/skills/instrument-observability/SKILL.md](../plugins/agent365/skills/instrument-observability/SKILL.md)

**Trigger phrases:**
- "instrument observability for this agent"
- "add a365 observability"
- "add observability"
- "enable tracing"
- "add otel"
- "instrument agent"
- "add telemetry"
- "observe this agent"
- "set up observability"
- "add tracing"
- "emit traces"
- "instrument for defender"
- "instrument traces"
- "add a365 traces"
- "wire up observability"
- "make my agent a365 compliant"
- "make this agent a365 compliant"
- "make this agent a365 ready"
- "prepare agent for a365"

**Summary of what this skill does:**
1. Loads detection cache; asks a two-stage question (agent kind + auth mode) if not already cached; writes `agentType`+`authMode` back to `.a365-workspace-detection.local.json` so `add-workiq-tools` and future runs skip re-asking
2. Installs the observability packages: unified distros for all paths — `Microsoft.OpenTelemetry` for .NET, `@microsoft/opentelemetry` for Node.js, `microsoft-opentelemetry` for Python. Legacy individual packages (`Microsoft.Agents.A365.Observability.*`, `@microsoft/agents-a365-*`, `microsoft-agents-a365-observability-*`) still accepted by the validator but no longer generated.
3. **Telemetry always uses the S2S route with an app-only token (every auth mode).** The S2S route rejects delegated (`scp`) tokens, so OBO / Agentic User tokens are used only for workload calls (MCP / Graph). No OBS permission or admin consent is needed for registered blueprint agent instances or for AI Teammates, which the route authorizes by their Blueprint's registration (subject to service policy). **OBO path** (`obo` / `agentic-user`, including AI Teammate): writes an app-only token resolver that reuses the hosting connection's blueprint credential (FMI assertion for the turn's agent identity, then agent-identity `client_credentials` for the OBS scope). The files are `Observability/AgentAppTokenResolver.cs` wired as `o.Agent365.TokenResolver`, `observability/app-token-resolver.ts` as `tokenResolver`, or `observability/app_token_resolver.py` whose `OBS_TOKENS.resolve` is `a365_token_resolver`, with a per-turn `OBS_TOKENS.prefetch(...)`. It sets the S2S route flag (`o.Agent365.UseS2SEndpoint = true` on `Microsoft.OpenTelemetry` 1.0.3+, `useS2SEndpoint: true`, `a365_use_s2s_endpoint=True`). There is **no** per-turn `RegisterObservability(..., AgenticTokenStruct)` / `refreshObservabilityToken(...)` / `exchange_token(...)` for telemetry; legacy wiring like that is migrated. Also requires `.UseOpenTelemetry()` on the `IChatClient` so the AI SDK emits `gen_ai` spans for `InvokeAgentScope` to anchor. .NET agent id: `Activity.GetAgenticInstanceId()` for agentic turns; other turns fall back to the provisioned agent identity in `Agent365Observability:AgentId` (never the blueprint). Observability is gracefully skipped when no real (agent, tenant) tuple exists — avoids polluting traces with `Guid.Empty`-grouped orphan spans the exporter cannot authenticate.
4. **S2S path (all languages)**: Creates a scaffold token-service file that acquires/refreshes the Observability API token (`api://9b975845-388f-4429-889e-eab1ef63949c/.default`) via MSAL with FMI path support every 50 min.
   - **.NET**: creates `Observability/ObservabilityServiceExtensions.cs` + `Observability/ObservabilityTokenService.cs`; uses MSAL `ConfidentialClientApplicationBuilder` with `.WithFmiPath()` for FMI 3-hop chain; wires `UseMicrosoftOpenTelemetry()` (with `o.Agent365.UseS2SEndpoint = true` — `o.Agent365.Exporter.UseS2SEndpoint` on 1.0.2 and earlier) + `AddAgent365Observability()`; in the message handler uses `new BaggageBuilder().FromTurnContext(turnContext).Build()` (separate `using var`) and `InvokeAgentScope.Start(request, new InvokeAgentScopeDetails(endpoint: new Uri(...)), agentDetails, callerDetails)` (separate `using var`) — **NOT chained; `FromTurnContext()` is a `BaggageBuilder` extension only**; `CallerDetails` with blueprint sponsor identity is **required** for S2S traces to appear
   - **Node.js** (`@microsoft/opentelemetry` 1.0 GA): creates `observability/observability-token-service.ts` (exports `startTokenService()`) + `observability/token-cache.ts` (exports `tokenResolver`); for client-secret Hop 1+2 uses direct HTTP POST with `fmi_path` form parameter (MSAL Node.js doesn't serialize `fmiPath`), MSAL for Hop 3; calls `useMicrosoftOpenTelemetry({ a365: { enabled: true, enableObservabilityExporter: true, useS2SEndpoint: true, tokenResolver } })` — `useS2SEndpoint` is a first-class option in 1.0+; do NOT use the old hand-rolled `spanProcessors` workaround
   - **Python** (`microsoft-opentelemetry` 1.1 GA): creates `observability/observability_token_service.py` + `observability/token_cache.py`; for client-secret Hop 1+2 uses direct HTTP POST with `fmi_path` form parameter (MSAL Python doesn't serialize `fmi_path`), MSAL for Hop 3; calls `use_microsoft_opentelemetry(enable_a365=True, a365_enable_observability_exporter=True, a365_use_s2s_endpoint=True, a365_token_resolver=...)`
5. Updates `appsettings.json` (for .NET) with `Agent365Observability` section; S2S adds `ClientId`, `ClientSecret`, and `UseManagedIdentity: true`; creates `appsettings.Development.json` with exporter disabled. Note: `a365 setup all` (CLI 1.1+) auto-writes placeholder sections — skill checks for existing placeholders before creating from scratch.
6. **Stamps verbose-logging env pair** into `.env` (Node.js/Python — commented-out by default with "uncomment to debug" guidance): `OTEL_LOG_LEVEL=INFO` (OTel SDK internal logger) AND `A365_OBSERVABILITY_LOG_LEVEL=info|warn|error` (A365 exporter logger). Both required together — the exporter uses a wrapped logger that defaults to silent, so `OTEL_LOG_LEVEL` alone shows nothing.
7. **Canonical Node.js scope-wrapping pattern (required for spans to reach MAC):** the message handler builds an outer `BaggageBuilderUtils.fromTurnContext(new BaggageBuilder(), turnContext as any).build()` baggage scope, then runs `InvokeAgentScope.start(...)` and `InferenceScope.start(...)` INSIDE `baggageScope.run(async () => { ... })`. No per-turn token step: the app-only `tokenResolver` acquires and caches the export token on demand. Without this exact wrapping, spans get filtered as `Partitioned into 0 identity groups (N spans skipped)` and are not exported — the #1 first-run failure mode. Node.js also requires BOTH `a365.enabled: true` AND `a365.enableObservabilityExporter: true` in the `useMicrosoftOpenTelemetry` call (or env `ENABLE_A365_OBSERVABILITY_EXPORTER=true`) — `enabled: true` alone enriches spans but never exports them — plus `a365.useS2SEndpoint: true`.
8. **Phase 8.5 — First-run smoke test (Node.js / Python).** After build validation, starts the agent for ~30s in background with verbose envs enabled and greps `.a365-smoketest.log` for `export-group succeeded` / `exported successfully`. Pass/fail visible immediately rather than discovered via MAC 90 min later. .NET skipped — its own boot-time logging covers verification.
9. **Final summary calls out MAC visibility expectations:** 15-90 min indexing lag from first export to spans surfacing in `admin.cloud.microsoft → Advanced Hunting → CloudAppEvents`; instance-approval prerequisite; KQL filter MUST use the runtime AUID (`recipient.agenticAppId`), NOT the blueprint id (which `a365 setup all` stamps into `.env` as `agent365Observability__agentId` for AI Teammates); blueprint agents have no OBS permission/consent step — a 403 `insufficient_scope` means the instance isn't registered (`a365 setup all --agent-registration-only`); AI Teammates have none either (authorized by their Blueprint's registration), and on a 403 a Global Administrator grants the `OtelWrite` application role on the Blueprint.
10. Validates the build passes

**Auth mode note:** Telemetry never goes through the auth handler — every `authMode` exports over the S2S route with an app-only token. The auth handler is for workload calls (MCP / Graph): for .NET OBO, `authHandlerName` comes from config (`AgentApplication:AgenticAuthHandlerName`), not hardcoded; for Node.js OBO, `agentApplication.authorization` (the auth object, not a string) is used by the tooling calls; for Python OBO, `auth_handler_id=self.auth_handler_name` (from config) — never hardcode `"AGENTIC"`. Agent IDs are resolved dynamically from TurnContext (`agenticAppId` / `agentic_app_id`); only non-agentic turns of non-AI-Teammate agents fall back to the provisioned agent identity in config. S2S is supported for .NET, Node.js, and Python.

**Prerequisite:** `a365-setup` must be run first. Reads `.a365-workspace-detection.local.json` to skip re-detection.

**Reference patterns:**
- .NET: [plugins/agent365/skills/instrument-observability/references/dotnet-observability.md](../plugins/agent365/skills/instrument-observability/references/dotnet-observability.md)
- Node.js: [plugins/agent365/skills/instrument-observability/references/nodejs-observability.md](../plugins/agent365/skills/instrument-observability/references/nodejs-observability.md)
- Python: [plugins/agent365/skills/instrument-observability/references/python-observability.md](../plugins/agent365/skills/instrument-observability/references/python-observability.md)

---

## Skill: a365-code-validator

**Full instructions:** [plugins/agent365/skills/a365-code-validator/SKILL.md](../plugins/agent365/skills/a365-code-validator/SKILL.md)

**Trigger phrases:**
- "validate a365 code"
- "run a365 code validator"
- "check a365 observability code"
- "debug a365 activity missing"
- "debug MAC activity for this agent"
- "validate Agent 365 telemetry"
- "check why Agent Activity is empty"
- "check A365 exporter flags"
- "validate gen_ai agent id"
- "check A365 span types"

**Summary of what this skill does:**
1. Performs report-first static validation of an existing agent project.
2. Checks exporter activation (`ENABLE_A365_OBSERVABILITY_EXPORTER` / `EnableAgent365Exporter`, Node `enableObservabilityExporter`, Python `a365_enable_observability_exporter`, .NET `EnableAgent365Exporter`).
3. Checks identity binding: runtime Agent Identity / Source Agent ID must be used for `/agents/{agentId}` and `gen_ai.agent.id`; Blueprint ID belongs only in `microsoft.a365.agent.blueprint.id`.
4. Checks semantic span coverage: `invoke_agent`, `chat`, `execute_tool`, and `output_messages` (or framework scopes that produce them).
5. Checks that telemetry uses the S2S route with an app-only token in every auth mode and token resolver signals; flags delegated telemetry (missing S2S route flag, or OBO / Agentic User tokens fed to the exporter) and unregistered blueprint agent instances.
6. When an existing target-tenant login is available, runs read-only `a365 query-entra blueprint-scopes` and `a365 query-entra inheritance` checks to verify the live Blueprint ID, actual grants, and effective permission inheritance.
7. Produces a report with blockers, risky findings, and customer-safe runtime verification guidance using SDK logs, direct OTel `partialSuccess`, and public Defender `CloudAppEvents` queries.

**This skill does NOT:** provision resources, install packages, mutate Graph, grant Blueprint permissions, run `a365 setup`, or run `a365 publish`. It does not modify source code unless the user explicitly chooses to apply safe fixes after the report.

**Reference checklist:**
- [plugins/agent365/skills/a365-code-validator/references/validation-checklist.md](../plugins/agent365/skills/a365-code-validator/references/validation-checklist.md)

---

## Skill: purview-dlp-integration

**Full instructions:** [plugins/agent365/skills/purview-dlp-integration/SKILL.md](../plugins/agent365/skills/purview-dlp-integration/SKILL.md)

**Trigger phrases:**
- "add purview dlp to my agent"
- "add data loss prevention to my a365 agent"
- "block credit cards / ssns / pii before my agent's llm sees them"
- "enforce compliance / audit on agent prompts and responses"
- "wire a dlp gate into my agent code"
- "call the graph processContent api from my agent"
- "add purview blocking to my node.js / python / .net agent"

**Summary of what this skill does:**
1. Auto-discovers app (client) id, display name, blueprint id, tenant id, and current Graph scopes from `a365.config.json` + `a365.generated.config.json`; asks the customer only for what's missing (DLP policy choice, sensitive info type, admin UPN, agentic auth handler name).
2. Detects the language and authentication: delegated Node.js uses `assets/purview.ts`, Python uses `assets/purview.py`, and .NET uses `assets/purview.cs` (best-effort port). Node.js client-secret FMI S2S uses `assets/purview-s2s.ts`; do not switch managed-identity-only agents to it.
3. Copies ONE generic, env-driven guard file into the agent source (no edits needed).
4. Wires an **INPUT gate** before the LLM and optional **output auditing** before the reply. The supplied policy blocks `UploadText`, not sensitive responses; a failed audit withholds the reply in fail-closed mode. Delegated guards use the agent's own auth handler at `/me`; S2S uses the agent identity FMI token at `/users/{sponsor}/...`. Python's snippet returns text for its caller to send; host callbacks must send block/withhold activities explicitly.
5. Adds missing env keys without duplicating existing values: Node.js/Python use `.env`; .NET uses the process environment or selected `launchSettings.json` profile. Delegated guards auto-read IDs from a365 config; S2S requires the existing canonical `AGENT365_*` credentials and `PURVIEW_SPONSOR_USER_ID`.
6. Delegated: `scripts/Grant-DelegatedGraphScope.ps1` **appends** `Content.Process.User`. Node.js S2S: `scripts/Grant-ContentProcessAppRole.ps1` grants `Content.Process.All` to the agent identity SP. Never run `az ad app permission admin-consent` on the blueprint app.
7. **DLP policy choice (new / existing / skip):** creates a dedicated AI-app policy via `scripts/New-AiAppDlpPolicy.ps1` (Applications / Managed-cloud-apps location, `RestrictAccess=Block` on `UploadText`, `EnforcementPlanes=Application`), reuses an existing one (`-ListExisting`), or skips (guard stays wired but logs `allowed … 0 policyAction(s)` until a matching policy exists).
8. Verifies via the `[purview] uploadText -> BLOCKED (… errors=0)` log — not `DistributionStatus` (reads `Pending` even for live policies). Confirms tenant prerequisites (pay-as-you-go billing + DSPM-for-AI onboarding).

**Non-negotiable constraints:** agentic delegated token + `/me`, or agent identity FMI token + `/users/{sponsor}/...` for Node.js S2S (never a blueprint app-only token); `contentEntry.name` always set + `processingErrors` fail-closed by default; dedicated AI-app policy; input blocking, output audit only; never `admin-consent` the blueprint app; trust the `[purview]` log, not `DistributionStatus`.

**This skill does NOT:** provision the blueprint, run `a365 setup`, install SDK / MSAL / Graph packages (the guard uses the agent's own auth handler + a plain HTTPS POST), or enable tenant billing / DSPM — it surfaces those as manual admin steps.

**Prerequisite:** supported agentic delegated hosting or Node.js client-secret FMI authentication. Manual IDs replace config auto-discovery, not missing authentication. Stop before editing a plain bot without a supported path and route to `a365-setup`.

**Reference patterns:**
- Guards + wiring: [plugins/agent365/skills/purview-dlp-integration/assets/purview.ts](../plugins/agent365/skills/purview-dlp-integration/assets/purview.ts) · [purview.py](../plugins/agent365/skills/purview-dlp-integration/assets/purview.py) · [purview.cs](../plugins/agent365/skills/purview-dlp-integration/assets/purview.cs) · [purview-s2s.ts](../plugins/agent365/skills/purview-dlp-integration/assets/purview-s2s.ts)
- Portal / tenant enablement: [plugins/agent365/skills/purview-dlp-integration/references/purview-portal-guide.md](../plugins/agent365/skills/purview-dlp-integration/references/purview-portal-guide.md)
- Troubleshooting: [plugins/agent365/skills/purview-dlp-integration/references/troubleshooting.md](../plugins/agent365/skills/purview-dlp-integration/references/troubleshooting.md)

---

## Skill: test-local

**Full instructions:** [plugins/agent365/skills/test-local/SKILL.md](../plugins/agent365/skills/test-local/SKILL.md)

**Trigger phrases:**
- "test this agent locally"
- "run my agent locally"
- "open agentsplayground"
- "launch agentsplayground"
- "start a local test session"
- "debug this agent locally"
- "test my agent without deploying to teams"
- "spin up a local test"

**Summary of what this skill does:**
1. Detects agent language (.NET → port 5000, Node.js/Python → port 3978); detects Python command (`python3` on macOS/Linux, `python` on Windows)
2. Checks `agentsplayground` CLI is installed — installs automatically if missing
3. Checks language-specific build tools are present; offers to install any that are missing with platform-specific commands (Windows: winget, macOS: brew, Linux: apt)
4. Builds the agent to confirm there are no compile errors
5. Asks the user before launching — either starts the agent + AgentsPlayground automatically, or shows the commands to run manually in two terminals
6. Guides a local test: what to send, what terminal logs to watch for (observability span lines if instrumented), how to stop (`Ctrl+C`)

**Works for any AI Teammate stack:** AgentsPlayground connects to `/api/messages` over HTTP — the LLM framework on the server is invisible to it.

---

## Agent Detection

When identifying the agent type, follow the heuristics in:
[plugins/agent365/shared/agent-detection.md](../plugins/agent365/shared/agent-detection.md)

Key rules:
- `.csproj` referencing `Microsoft.Agent.*` or `Microsoft.Agents.*` → **.NET AgentFramework**
- `package.json` referencing `@langchain/*` → **Node.js LangChain**
- `package.json` referencing `openai-agents` → **Node.js OpenAI Agents SDK**
- `package.json` referencing `@anthropic-ai/claude-agent-sdk` (current) or `@anthropic-ai/sdk` (legacy) → **Node.js Claude SDK**
- `.py` files + `pyproject.toml` or `requirements.txt` referencing `microsoft-agents-*` → **Python AgentFramework**
- `.py` files + `langchain` in requirements → **Python LangChain**

---

## Code Conventions

All code added by observability instrumentation must be marked with the language-appropriate comment form:
- C# / JavaScript / TypeScript: `// A365 Observability — best-effort instrumentation (verify against official sample)`
- Python: `# A365 Observability — best-effort instrumentation (verify against official sample)`

**Observability API correctness rules (do not deviate):**
- Node.js `AgentDetails`: field is `agentAUID` (uppercase UID) — `agentAuid` causes a TypeScript compile error
- Node.js + Python: `@microsoft/opentelemetry` (Node 1.0 GA) and `microsoft-opentelemetry` (Python 1.1 GA) are the unified packages — install latest stable. Both require **two flags** to actually export: `enabled: true` + `enableObservabilityExporter: true` (Node.js) or `enable_a365=True` + `a365_enable_observability_exporter=True` (Python). Auto-instrumentation for OpenAI/LangChain/Semantic Kernel/AgentFramework is ON by default — do NOT call manual `*Instrumentor().instrument()`.
- Python install: use `pip3 install ... 2>/dev/null || pip install ...` for cross-platform (pip3 on macOS/Linux, fall back to pip on Windows). No `--pre` flag needed — packages are GA.
- .NET S2S: `FromTurnContext()` is only on `BaggageBuilder` — never chain it on `InvokeAgentScope.Start()`
- .NET S2S: `InvokeAgentScopeDetails` has no parameterless constructor — always pass `endpoint: new Uri(...)`
- All languages, every auth mode: select the S2S route (`o.Agent365.UseS2SEndpoint = true` on `Microsoft.OpenTelemetry` 1.0.3+ — `o.Agent365.Exporter.*` on 1.0.2 and earlier; `useS2SEndpoint: true`; `a365_use_s2s_endpoint=True`) and pass an app-only token resolver. Never register or refresh a delegated telemetry token (`RegisterObservability(..., AgenticTokenStruct, ...)`, `refreshObservabilityToken(...)`, `exchange_token(...)` for the observability scope)

All code added by WorkIQ wiring must be marked with the language-appropriate comment form:
- C# / JavaScript / TypeScript: `// A365 WorkIQ — added by add-workiq-tools skill`
- Python: `# A365 WorkIQ — added by add-workiq-tools skill`

All best-effort DLP wiring added by `purview-dlp-integration` (notably the .NET port) is marked:
- C# / JavaScript / TypeScript: `// A365 DLP — best-effort wiring (verify against SDK source before production)`
- Python: `# A365 DLP — best-effort wiring (verify against SDK source before production)`

The Purview guard files themselves (`purview.ts` / `purview.py` / `purview.cs`) are copied in verbatim — generic and env-driven, no edits needed.

Skills are **additive and idempotent** — never delete or restructure existing agent code.

## Skill Dependency Chain

```
a365-setup  →  make-ai-teammate    (AI Teammate path)
            →  make-a365-agent     (Registration / Observability / WorkIQ paths)

make-ai-teammate  →  instrument-observability  (automatic — part of AI Teammate package)
                  →  add-workiq-tools          (optional — offered at Phase 9.6)

make-a365-agent   →  instrument-observability  (Optional — always offered)
                  →  add-workiq-tools          (Optional — skipped when authMode = s2s)

purview-dlp-integration  (additive — run after the agent has a blueprint; independent of observability / WorkIQ)

test-local  (no prerequisite — works after any step)
```
