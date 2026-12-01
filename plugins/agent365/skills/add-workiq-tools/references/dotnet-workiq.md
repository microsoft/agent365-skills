# .NET AgentFramework — WorkIQ MCP Tool Patterns

Reference for the `add-workiq-tools` skill. Workflow is CLI-driven:
`a365 develop list-available` → `a365 develop add-mcp-servers` → wire the MCP tools for each turn.

Official sample:
`https://github.com/microsoft/Agent365-Samples/tree/main/dotnet/agent-framework/sample-agent`

---

## SDK version gate (2.x vs 3.x)

The per-turn MCP lifecycle APIs ship in Agent 365 SDK **3.x** (preview; the stable release is 2.0.0).
Pick the wiring section that matches the version the project resolves for the tooling extension
package (see `SKILL.md` § 4.0):

| Stack | 3.x — per-turn lifecycle | 2.x — current pattern |
|-------|--------------------------|-----------------------|
| Agent Framework | `await using var mcpTools = await GetMcpToolSetAsync(...)` per turn | `GetMcpToolsAsync(...)` per turn; MCP clients aren't disposed |
| Semantic Kernel | per-turn `Kernel.Clone()` + `AddToolServersToAgentAsync`, then `RemoveToolServersAsync(kernel)` in `finally` | `AddToolServersToAgentAsync` once on a shared kernel |
| Azure AI Foundry | No extra call — the extension disposes the MCP clients it creates once the tool definitions are built | — |

3.x packages target `net10.0` only. A project that targets `net8.0` or `net9.0` can't reference them.

Sources (3.x, `main`):
- AF: https://github.com/microsoft/Agent365-dotnet/blob/main/src/Tooling/Extensions/AgentFramework/Services/IMcpToolRegistrationService.cs
- SK: https://github.com/microsoft/Agent365-dotnet/blob/main/src/Tooling/Extensions/SemanticKernel/Services/IMcpToolRegistrationService.cs
- `McpToolSet`: https://github.com/microsoft/Agent365-dotnet/blob/main/src/Tooling/Core/Services/McpToolSet.cs

---

## A365 CLI Commands (the source of truth for ToolingManifest.json)

```bash
# See all available MCP servers in the catalog
a365 develop list-available

# Add selected WorkIQ servers — names MUST match exact mcpServerName from list-available.
# V2 catalog names shown; pull current values from your `a365 develop list-available` output.
a365 develop add-mcp-servers "mcp_MailTools" "mcp_CalendarTools" "mcp_TeamsTools"

# Verify what is now configured
a365 develop list-configured

# Get a dev bearer token for local testing
a365 develop get-token

# Get a raw token (pipe to clipboard or .env)
a365 develop get-token --resource mcp -o raw
```
Token variable naming: `BEARER_TOKEN_<UPPERCASE_SERVER_UNIQUE_NAME>` — e.g. `mcp_CalendarTools` → `BEARER_TOKEN_MCP_CALENDARTOOLS`.

---

## ToolingManifest.json — Written by CLI

`a365 develop add-mcp-servers` writes entries like this (V2 schema):

```json
{
  "mcpServers": [
{
      "mcpServerName": "mcp_MailTools",
      "mcpServerUniqueName": "mcp_MailTools",
      "url": "https://agent365.svc.cloud.microsoft/agents/servers/mcp_MailTools",
      "scope": "Tools.ListInvoke.All",
      "audience": "16b1878d-62c7-4009-aa25-68989d63bbad",
      "publisher": "Microsoft"
    }
  ]
}
```
**Never hand-edit `ToolingManifest.json`** — always use `a365 develop add-mcp-servers`.

---

## Available WorkIQ Capabilities

Run `a365 develop list-available` for the live catalog — these are capability categories, not the exact CLI argument names (V2 names look like `mcp_MailTools`, `mcp_CalendarTools`, etc.).

| Capability | Category |
|---|---|
| Mail | Email |
| Calendar | Calendar |
| Teams | Teams chat |
| SharePoint | Documents |
| OneDrive | File storage |
| Word | Documents |
| User / Presence | Profile / presence |
| Copilot | M365 Copilot |
| Dataverse and Dynamics 365 | Business data |

---

## NuGet Packages

| Package | Purpose | Install |
|---------|---------|---------|
| `Microsoft.Agents.A365.Tooling` | Core MCP tooling runtime | `dotnet add package Microsoft.Agents.A365.Tooling` |
| `Microsoft.Agents.A365.Tooling.Extensions.AgentFramework` | Agent Framework adapter — `IMcpToolRegistrationService.GetMcpToolsAsync` returns `IList<AITool>`; 3.x adds `GetMcpToolSetAsync`, which returns an `McpToolSet` that owns the MCP clients | `dotnet add package Microsoft.Agents.A365.Tooling.Extensions.AgentFramework` |
| `Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel` | Semantic Kernel adapter — `IMcpToolRegistrationService.AddToolServersToAgentAsync` mutates `Kernel`, returns `Task` (void); 3.x adds `RemoveToolServersAsync(kernel)`. **Different API surface from AgentFramework.** | `dotnet add package Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel` |
| `Microsoft.Agents.A365.Tooling.Extensions.AzureAIFoundry` | Azure AI Foundry adapter | `dotnet add package Microsoft.Agents.A365.Tooling.Extensions.AzureAIFoundry` |

`dotnet add package` without `--version` installs the latest stable release (2.x until 3.0.0 is GA).

> **AF vs SK API divergence.** Although both extensions ship an `IMcpToolRegistrationService` interface, they live in different namespaces and have different methods. AF has `GetMcpToolsAsync` / `GetMcpToolSetAsync` (return tools for the caller to attach to an `AIAgent`); SK has `AddToolServersToAgentAsync` (mutates the `Kernel` in place, returns `Task`) and, in 3.x, `RemoveToolServersAsync`. Calling `GetMcpToolsAsync` on the SK service does not compile. Sources:
> - AF: https://github.com/microsoft/Agent365-dotnet/blob/main/src/Tooling/Extensions/AgentFramework/Services/IMcpToolRegistrationService.cs
> - SK: https://github.com/microsoft/Agent365-dotnet/blob/main/src/Tooling/Extensions/SemanticKernel/Services/IMcpToolRegistrationService.cs

Install core + the adapter for your framework. Example for AgentFramework:
```bash
dotnet add package Microsoft.Agents.A365.Tooling
dotnet add package Microsoft.Agents.A365.Tooling.Extensions.AgentFramework
```

---

## Program.cs — Service Registration

Use the two-line `AddSingleton` form — it matches the verified `Agent365-Samples` AF sample and the lifetime aligns with `AgentApplication`'s singleton agent host.

**Recommended (matches the verified sample):**
```csharp
// A365 WorkIQ — added by add-workiq-tools skill
using Microsoft.Agents.A365.Tooling;

builder.Services.AddSingleton<IMcpToolRegistrationService, McpToolRegistrationService>();
builder.Services.AddSingleton<IMcpToolServerConfigurationService, McpToolServerConfigurationService>();
```

**Alternative (one-liner — Scoped lifetimes):**
```csharp
// A365 WorkIQ — added by add-workiq-tools skill
using Microsoft.Agents.A365.Tooling;

// Registers IMcpToolServerConfigurationService + IMcpToolRegistrationService as Scoped.
// SK variant additionally registers an HttpClient.
builder.Services.AddMcpServices();
```

> **Lifetime note:** `AddMcpServices()` uses `Scoped` registrations; the verified AF sample uses `Singleton`. **Prefer `AddSingleton`** because `AgentApplication`'s agent host is itself a Singleton — if it captures a Scoped `IMcpToolRegistrationService`, you hit captive-dependency issues (the agent retains a stale scope when the request finishes). The `AddMcpServices()` Scoped form is reasonable only for long-lived background workers where the consuming service is itself Scoped.

---

## Agent Class — Agent Framework (3.x — per-turn tool set)

Use this section when the project resolves **3.x** of `Microsoft.Agents.A365.Tooling.Extensions.AgentFramework`.

Verified signature (`IMcpToolRegistrationService`, 3.x):
```csharp
Task<McpToolSet> GetMcpToolSetAsync(
    string agentUserId,
    UserAuthorization userAuthorization,
    string authHandlerName,
    ITurnContext turnContext,
    string? authToken = null,
    CancellationToken cancellationToken = default);
```

Each MCP tool calls its server through a client that sends the request headers, including the
`Authorization` token, of the call that created it. Get the tools for each turn, use them for that
turn only, and dispose the `McpToolSet` when the turn ends. Disposing it closes the clients'
connections and ends their MCP sessions; tools from a disposed set can't be invoked.

The `await using` declaration must cover the whole turn, so put it in **`OnMessageAsync`** (or in
the notification handler), not inside a helper that returns the agent. If tools are loaded in a
helper such as `GetClientAgent(...)`, load the tool set in the handler and pass it to the helper:

```csharp
// A365 WorkIQ — added by add-workiq-tools skill
using Microsoft.Agents.A365.Tooling.Extensions.AgentFramework.Services;

// Inside OnMessageAsync (Agent Framework's per-turn handler):

// A365 WorkIQ — added by add-workiq-tools skill
// MCP tools for this turn only. Disposing the tool set at the end of the turn closes the
// MCP connections and ends their sessions. Don't cache these tools across turns or users.
await using var mcpTools = await _toolService.GetMcpToolSetAsync(
    agentId,            // resolved agent identity — from a365.generated.config.json
    UserAuthorization,  // AgentApplication.UserAuthorization (typed instance, NOT a string)
    handlerForMcp,      // string handler name — sample picks OboAuthHandlerName or
                        // AgenticAuthHandlerName based on turnContext.IsAgenticRequest()
    turnContext,        // ITurnContext
    tokenOverride,      // null in production; in dev only used for server discovery —
                        // MCP servers authenticate with BEARER_TOKEN_<SERVER> env vars or OBO
    cancellationToken).ConfigureAwait(false);

// A365 WorkIQ — added by add-workiq-tools skill
var chatOptions = new ChatOptions { Tools = [.. localTools, .. mcpTools] };
// Build the agent for this turn with chatOptions, run it, and send the response —
// all before OnMessageAsync returns.
```

Rules:
- **No tool cache.** Remove any per-conversation or per-user cache of MCP tools (for example a
  `ConcurrentDictionary<string, IList<AITool>>` such as `_agentToolCache`). Cached tools from a
  disposed `McpToolSet` throw when invoked, and tools carry the token of the user who loaded them.
- **Fallback without MCP tools.** If the turn should continue when tool discovery fails (for example
  `SKIP_TOOLING_ON_ERRORS=true` in Development), assign the set inside `try` and dispose it in
  `finally` instead of `await using`:
  ```csharp
  // A365 WorkIQ — added by add-workiq-tools skill
  McpToolSet? mcpTools = null;   // using Microsoft.Agents.A365.Tooling.Services;
  try
  {
      try
      {
          mcpTools = await _toolService.GetMcpToolSetAsync(
              agentId, UserAuthorization, handlerForMcp, turnContext, tokenOverride, cancellationToken);
      }
      catch (Exception ex) when (skipToolingOnErrors)
      {
          _logger?.LogWarning(ex, "MCP tools unavailable; continuing without them");
      }
      var tools = new List<AITool>(localTools);
      if (mcpTools is not null) tools.AddRange(mcpTools);
      var chatOptions = new ChatOptions { Tools = tools };
      // Build and run the agent for this turn.
  }
  finally
  {
      if (mcpTools is not null) await mcpTools.DisposeAsync();
  }
  ```
- `GetMcpToolsAsync` and `AddToolServersToAgent` still exist in 3.x but don't dispose the MCP clients
  they create. Don't use them for per-turn tools.

The SDK resolves tokens automatically (2.0.0 and later):
- **MCP servers** first use the `BEARER_TOKEN_<SERVER_NAME>` / `BEARER_TOKEN` env vars (e.g. `BEARER_TOKEN_MCP_MAILTOOLS`), then fall back to the agentic OBO flow when `UserAuthorization` and `authHandlerName` are supplied. A server with no token is skipped and logged.
- **`authToken`** is used only for MCP server discovery through the tooling gateway — it doesn't authenticate the MCP servers themselves.

---

## Agent Class — GetMcpToolsAsync (Agent Framework, 2.x)

Use this section when the project resolves **2.x** of the extension (the current stable release).

Sample: https://github.com/microsoft/Agent365-Samples/blob/main/dotnet/agent-framework/sample-agent/Agent/MyAgent.cs

The verified sample calls `GetMcpToolsAsync` inside **`OnMessageAsync`** (Agent Framework's newer base method) — **not** `OnMessageActivityAsync` (which earlier revisions of this reference claimed). The call sits inside the `GetClientAgent()` helper invoked per turn:

```csharp
// A365 WorkIQ — added by add-workiq-tools skill
using Microsoft.Agents.A365.Tooling.Extensions.AgentFramework.Services;

// Inside OnMessageAsync (Agent Framework's per-turn handler — sample uses OnMessageAsync,
// not OnMessageActivityAsync):

// A365 WorkIQ — added by add-workiq-tools skill
var a365Tools = await _toolService.GetMcpToolsAsync(
    agentId,            // resolved agent identity — from a365.generated.config.json
    UserAuthorization,  // AgentApplication.UserAuthorization (typed instance, NOT a string)
    handlerForMcp,      // string handler name — sample picks OboAuthHandlerName or
                        // AgenticAuthHandlerName based on turnContext.IsAgenticRequest()
    context             // ITurnContext
    // authToken: optional 5th param — null in production; in dev only used for server discovery
).ConfigureAwait(false);

// A365 WorkIQ — added by add-workiq-tools skill
var chatOptions = new ChatOptions { Tools = [.. a365Tools] };
```

The SDK resolves tokens automatically (2.0.0 and later):
- **MCP servers** first use the `BEARER_TOKEN_<SERVER_NAME>` / `BEARER_TOKEN` env vars (e.g. `BEARER_TOKEN_MCP_MAILTOOLS`), then fall back to the agentic OBO flow when `UserAuthorization` and `authHandlerName` are supplied. A server with no token is skipped and logged.
- **`tokenOverride`** (the `authToken` parameter) is used only for MCP server discovery through the tooling gateway — it doesn't authenticate the MCP servers themselves. Pass it by position or as `authToken:`; there is no parameter named `tokenOverride`.

> **2.x connection lifetime:** `GetMcpToolsAsync` creates an `HttpClient` and MCP client per server on every call and never disposes them, so each turn leaves its MCP connections and sessions open. Upgrade to 3.x and switch to `GetMcpToolSetAsync` (section above) to close them when the turn ends.

---

## Agent Class — AddToolServersToAgentAsync (Semantic Kernel, 3.x — per-turn kernel)

Use this section when the project resolves **3.x** of `Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel`.

Verified signatures (`Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel.Services.IMcpToolRegistrationService`, 3.x):
```csharp
Task AddToolServersToAgentAsync(
    Kernel kernel,
    UserAuthorization userAuthorization,
    string authHandlerName,
    ITurnContext turnContext,
    string? authToken = null);

Task RemoveToolServersAsync(Kernel kernel);
```

Each MCP plugin calls its server with the request headers of the call that added it. Register the
tools for each turn on a kernel used for that turn only — a `Kernel.Clone()` copy of the base
kernel — and remove them when the turn ends. `RemoveToolServersAsync` removes the MCP plugins and
disposes their clients, which closes their connections and ends their MCP sessions. Plugins you
add yourself are kept.

```csharp
// A365 WorkIQ — added by add-workiq-tools skill
using Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel.Services;

// Inside the per-turn message handler (for example OnMessageAsync):

// A365 WorkIQ — added by add-workiq-tools skill
// One kernel per turn: concurrent turns must not share a kernel.
var kernel = _kernel.Clone();
if (TryGetBearerTokenForDevelopment(out var bearerToken))
    await _toolService.AddToolServersToAgentAsync(
        kernel, UserAuthorization, authHandlerName, turnContext, bearerToken);
else
    await _toolService.AddToolServersToAgentAsync(
        kernel, UserAuthorization, authHandlerName, turnContext);
try
{
    // Run the turn with `kernel` (not the shared base kernel).
}
finally
{
    // A365 WorkIQ — added by add-workiq-tools skill
    // Removes the MCP plugins and disposes their clients (closes connections and MCP sessions).
    await _toolService.RemoveToolServersAsync(kernel);
}
```

Rules:
- Never register MCP tools on the shared base kernel (`_kernel` / the DI singleton). A second
  `AddToolServersToAgentAsync` or `RemoveToolServersAsync` call for a kernel that already has one in
  progress throws `InvalidOperationException`.
- Use the MCP functions only through the plugins the service adds. Copies in other plugins or kernels
  fail with `ObjectDisposedException` once their client is disposed.
- If an earlier run wired `AddToolServersToAgentAsync` during agent initialization (2.x pattern), move
  it into the per-turn handler as shown above.

---

## Agent Class — AddToolServersToAgentAsync (Semantic Kernel, 2.x)

Use this section when the project resolves **2.x** of the extension (the current stable release).

Sample: https://github.com/microsoft/Agent365-Samples/blob/main/dotnet/semantic-kernel/sample-agent/Agents/Agent365Agent.cs

> **SK API differs from AF.** SK has **no** `GetMcpToolsAsync` — instead it exposes `AddToolServersToAgentAsync` which **mutates the `Kernel` in place** (returns `Task`, not a tool list). Called during agent initialization (after `Kernel` is built), **not per-message**.

Verified signature (from `Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel.Services.IMcpToolRegistrationService`):
```csharp
Task AddToolServersToAgentAsync(
    Kernel kernel,
    UserAuthorization userAuthorization,
    string authHandlerName,
    ITurnContext turnContext,
    string? authToken = null);
```

Sample call (dev path with bearer; prod path omits the bearer):
```csharp
// A365 WorkIQ — added by add-workiq-tools skill
using Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel.Services;

if (TryGetBearerTokenForDevelopment(out var bearerToken))
    await _toolService.AddToolServersToAgentAsync(
        kernel, userAuthorization, authHandlerName, turnContext, bearerToken);
else
    await _toolService.AddToolServersToAgentAsync(
        kernel, userAuthorization, authHandlerName, turnContext);
```

The Kernel is mutated — no value to capture or reassign. After the call, the Kernel's plugin collection includes the WorkIQ MCP tools.

> **2.x connection lifetime:** in 2.x, `AddToolServersToAgentAsync` never removes the plugins an earlier call added to the same kernel and never disposes their MCP clients, so connections stay open and a reused kernel can keep an earlier call's request headers. Upgrade to 3.x and use the per-turn kernel pattern above.

---

## Agent Class — Azure AI Foundry

The skill installs `Microsoft.Agents.A365.Tooling.Extensions.AzureAIFoundry` and doesn't generate
wiring (no published sample). In 3.x, `AddToolServersToAgent`, `AddToolServersToAgentAsync` and
`GetMcpToolDefinitionsAndResourcesAsync` dispose the MCP clients they create once the tool
definitions and resources are built, so no per-turn cleanup call is needed. When no MCP servers are
found, 3.x sends an empty MCP resource list, so the agent doesn't keep an earlier update's MCP
resources and headers.

---

## launchSettings.json — Dev Profile

```json
{
  "profiles": {
    "WorkIQ Dev": {
      "commandName": "Project",
      "environmentVariables": {
        "ASPNETCORE_ENVIRONMENT": "Development",
        "SKIP_TOOLING_ON_ERRORS": "true",
        "BEARER_TOKEN_MCP_MAILTOOLS": "<from a365 develop get-token>"
      },
      "applicationUrl": "http://localhost:3978"
    }
  }
}
```

Token variable naming: `BEARER_TOKEN_<UPPERCASE_SERVER_NAME_NO_SPACES>`

---

## Permissions Workflow

`a365 develop add-mcp-servers` only writes `ToolingManifest.json`. Permissions are separate:

| Scenario | Command | Who |
|----------|---------|-----|
| Blueprint not yet created | `a365 setup all` (reads manifest automatically) | Developer |
| Blueprint already exists | `a365 setup permissions mcp` | **Global Administrator** |
| V1→V2 migration (remove legacy scopes) | `a365 setup permissions mcp --remove-legacy-scopes` | **Global Administrator** |
| Custom client app | `a365 develop add-permissions` | Developer (needs `Application.ReadWrite.All`) |

The GA must run `a365 setup permissions mcp` from the project directory (where `a365.config.json` lives).

### Permissions per server

All WorkIQ servers use **delegated** scopes — they require an OBO token (signed-in user or Agentic User). The agent code wires `Tools.ListInvoke.All`; the per-server Graph scopes are granted at the Entra app level by `a365 setup permissions mcp`, which reads them from the live catalog. Run `a365 develop list-available` to see the current scopes required per server — we don't reproduce them here because the catalog evolves.

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `GetMcpToolsAsync` returns empty list | Run `a365 develop list-configured` — verify WorkIQ servers are listed |
| `ObjectDisposedException` when an MCP tool is invoked (3.x) | The tool came from a disposed `McpToolSet` or a removed SK plugin — usually a tool cache that outlives the turn. Load tools per turn and remove the cache |
| `InvalidOperationException` from `AddToolServersToAgentAsync` / `RemoveToolServersAsync` (3.x) | Two turns share one kernel. Use a per-turn `Kernel.Clone()` |
| `GetMcpToolSetAsync` / `RemoveToolServersAsync` not found | The project resolves 2.x of the extension. Use the 2.x section, or upgrade to 3.x (`dotnet add package <extension> --prerelease`; requires `net10.0`) |
| Token errors in dev | Run `a365 develop get-token`; set `BEARER_TOKEN_<SERVER>` env var |
| 403 from WorkIQ server at runtime | GA has not run `a365 setup permissions mcp` — share `ToolingManifest.json` with admin |
| `IMcpToolRegistrationService` not resolved | Add both singletons to `builder.Services` before `Build()` |
| Build error after package add | Run `dotnet restore`; check for version conflicts |
