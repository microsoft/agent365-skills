# Node.js — WorkIQ MCP Tool Patterns

Reference for the `add-workiq-tools` skill. Workflow is CLI-driven:
`a365 develop list-available` → `a365 develop add-mcp-servers` → wire `McpToolRegistrationService`.

Microsoft publishes three Node.js extensions: **LangChain**, **OpenAI Agents SDK**, **Claude SDK**. No Semantic Kernel or Google ADK packages exist for Node.js — those stacks are unsupported by this skill.

Official samples:
- LangChain: https://github.com/microsoft/Agent365-Samples/tree/main/nodejs/langchain/sample-agent
- OpenAI: https://github.com/microsoft/Agent365-Samples/tree/main/nodejs/openai/sample-agent
- Claude: https://github.com/microsoft/Agent365-Samples/tree/main/nodejs/claude/sample-agent

---

## SDK version gate (2.x vs 3.x)

The per-turn MCP lifecycle API (`closeToolServers`) ships in Agent 365 SDK **3.x** (preview on the
npm `next` tag; the `latest` tag is 2.x). Pick the wiring section that matches the installed version
of the extension package (see `SKILL.md` § 4.0 — read `node_modules/<package>/package.json`, or the
range in `package.json`):

| Stack | 3.x — per-turn lifecycle | 2.x — current pattern |
|-------|--------------------------|-----------------------|
| LangChain | Build the agent per turn, use the returned agent for that turn only, `closeToolServers(agent)` in `finally` | Build per turn; the MCP client behind the returned agent can't be closed |
| OpenAI | Build the agent per turn, `closeToolServers(agent)` in `finally` | Build per turn; a reused agent accumulates servers |
| Claude | Build the options per turn; no close call (the extension closes the connection it uses to list tools) | Build per turn; a reused options object accumulates servers |

In 3.x, each `addToolServersToAgent` call first removes what an earlier call added to the same agent
or options, so a reused agent no longer keeps an earlier turn's request headers. Turns that run at
the same time still must not share an agent or options object.

Sources (3.x, `main`):
- OpenAI: https://github.com/microsoft/Agent365-nodejs/blob/main/packages/agents-a365-tooling-extensions-openai/docs/design.md
- LangChain: https://github.com/microsoft/Agent365-nodejs/blob/main/packages/agents-a365-tooling-extensions-langchain/docs/design.md
- Claude: https://github.com/microsoft/Agent365-nodejs/blob/main/packages/agents-a365-tooling-extensions-claude/docs/design.md

---

## A365 CLI Commands (the source of truth for ToolingManifest.json)

```bash
# See all available MCP servers in the catalog
a365 develop list-available

# Add selected WorkIQ servers — names MUST match exact mcpServerName from list-available.
# V2 catalog names shown; pull current values from your `a365 develop list-available` output.
a365 develop add-mcp-servers "mcp_MailTools" "mcp_TeamsTools" "mcp_CalendarTools"

# Verify what is now configured
a365 develop list-configured

# Get a dev bearer token for local testing (interactive browser auth)
a365 develop get-token

# Get a raw token string
a365 develop get-token --resource mcp -o raw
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

## npm Packages

| Package | Purpose | Install |
|---------|---------|---------|
| `@microsoft/agents-a365-tooling` | Core MCP tooling runtime | `npm install @microsoft/agents-a365-tooling` |
| `@microsoft/agents-a365-tooling-extensions-langchain` | LangChain adapter — `addToolServersToAgent` returns a **new** `ReactAgent`; caller MUST capture. 3.x adds `closeToolServers(agent)` | `npm install @microsoft/agents-a365-tooling-extensions-langchain` |
| `@microsoft/agents-a365-tooling-extensions-openai` | OpenAI Agents SDK adapter — `addToolServersToAgent` **mutates `agent.mcpServers` in place**; return ignored. 3.x adds `closeToolServers(agent)` | `npm install @microsoft/agents-a365-tooling-extensions-openai` |
| `@microsoft/agents-a365-tooling-extensions-claude` | Claude SDK adapter — `addToolServersToAgent` first param is `Options` from `@anthropic-ai/claude-agent-sdk`; **mutates `agentOptions.allowedTools` and `.mcpServers`**, returns `Promise<void>`. No `closeToolServers` | `npm install @microsoft/agents-a365-tooling-extensions-claude` |

`npm install <package>` resolves the `latest` dist-tag (2.x until 3.0.0 is GA). 3.x previews are on
`next`: `npm install <package>@next`. Keep every `@microsoft/agents-a365-*` package on the same major.

> **Return-value semantics differ per framework.**
> - **LangChain** returns a NEW agent (tools are immutable on `createAgent`). Caller **must** reassign: `agentWithTools = await toolService.addToolServersToAgent(...)`. Ignoring the return = no tools attached.
> - **OpenAI** mutates `agent.mcpServers` in place and returns the same agent. Reassigning is harmless but unnecessary.
> - **Claude** mutates `agentOptions.allowedTools` and `agentOptions.mcpServers` in place; return type is `Promise<void>`. Cross-pasting LangChain's "capture return" pattern into Claude will write `void` into the variable.

**Frameworks without a Microsoft Node.js extension** (this skill hard-stops for these):
- Semantic Kernel — no package
- Google ADK — no package

Install core + the adapter for your framework. Example for LangChain:
```bash
npm install @microsoft/agents-a365-tooling @microsoft/agents-a365-tooling-extensions-langchain
```

---

## LangChain — Wiring (3.x — per-turn lifecycle)

Use this section when the project resolves **3.x** of `@microsoft/agents-a365-tooling-extensions-langchain`.

Verified signatures (3.x):
```typescript
async addToolServersToAgent(
  agent: ReactAgent,
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
  authToken: string,
): Promise<ReactAgent>                       // NEW agent with the MCP tools

async closeToolServers(agent: ReactAgent): Promise<void>   // agent returned above
```

Build the agent for each turn, use the returned agent for that turn only, and call
`closeToolServers` with the returned agent in `finally` when the turn ends. It ends each MCP server
session and closes the client behind the agent. Calling it with an agent that
`addToolServersToAgent` didn't return (including a `withConfig()` copy) does nothing, so always pass
the returned agent.

**`src/client.ts`:**
```typescript
import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-langchain';
import { Authorization, TurnContext } from '@microsoft/agents-hosting';

// Module-level singleton — safe in 3.x: closeToolServers is scoped to the agent passed in.
const toolService = new McpToolRegistrationService();

export interface Client {
  invoke(prompt: string): Promise<string>;   // keep your existing invoke method(s)
  // A365 WorkIQ — added by add-workiq-tools skill
  close(): Promise<void>;
}

export async function getClient(
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
): Promise<Client> {
  // Build the agent for this turn only — never reuse an agent across turns.
  const personalizedAgent = createAgent({ model, name: agentName, systemPrompt: `...${displayName}...` });

  // A365 WorkIQ — added by add-workiq-tools skill
  // Capture the return — the extension returns a NEW agent with this turn's MCP tools.
  let agentWithMcpTools: ReactAgent | undefined;
  try {
    agentWithMcpTools = await toolService.addToolServersToAgent(
      personalizedAgent,
      authorization,
      authHandlerName,
      turnContext,
      process.env.BEARER_TOKEN || '',  // dev only — empty in production
    );
  } catch (error) {
    // A failed call closes the servers that did connect; continue without MCP tools.
    console.error('Error adding MCP tool servers:', error);
  }

  return new LangChainClient(agentWithMcpTools ?? personalizedAgent, turnContext);
}

class LangChainClient implements Client {
  constructor(private agent: ReactAgent, private turnContext: TurnContext) {}

  // ...existing invoke method(s)...

  // A365 WorkIQ — added by add-workiq-tools skill
  // Ends this turn's MCP sessions and closes the client. No-op for an agent without MCP tools.
  async close(): Promise<void> {
    await toolService.closeToolServers(this.agent);
  }
}
```

**`src/agent.ts`** — every handler that calls `getClient(...)` (message handler, notification
handlers, the Word `@mention` handler) closes the client when it's done with it:
```typescript
const client: Client = await getClient(this.authorization, MyAgent.authHandlerName, turnContext, displayName);
// A365 WorkIQ — added by add-workiq-tools skill
try {
  const response = await client.invoke(userMessage);
  await turnContext.sendActivity(response);
} finally {
  // A365 WorkIQ — added by add-workiq-tools skill
  await client.close();   // closes this turn's MCP connections
}
```

Call `close()` after the **last** `invoke` of the turn — the email handler, for example, invokes the
client twice. Keep the `try`/`finally` inside any existing observability wrapping
(`baggageScope.run(...)`); anchor the edit on the `getClient(...)` and `invoke(...)` lines only.

---

## LangChain — Wiring (2.x, VERIFIED)

Use this section when the project resolves **2.x** of the extension (the current stable release).

Sample: https://github.com/microsoft/Agent365-Samples/blob/main/nodejs/langchain/sample-agent/src/client.ts

Create a single `McpToolRegistrationService` instance at module level, then call `addToolServersToAgent()` inside the per-turn `getClient()` factory. **Capture the return** — LangChain rebuilds the agent because `createAgent`'s tools are immutable.

```typescript
import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-langchain';
import { Authorization, TurnContext } from '@microsoft/agents-hosting';

// Module-level singleton — created once, reused across turns
const toolService = new McpToolRegistrationService();

export async function getClient(
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
): Promise<Client> {
  // Build the personalized agent without tools
  const personalizedAgent = createAgent({ model, name: agentName, systemPrompt: `...${displayName}...` });

  // A365 WorkIQ — added by add-workiq-tools skill
  // Capture the return — LangChain extension returns a NEW agent with tools attached.
  let agentWithMcpTools = undefined;
  try {
    agentWithMcpTools = await toolService.addToolServersToAgent(
      personalizedAgent,
      authorization,
      authHandlerName,
      turnContext,
      process.env.BEARER_TOKEN || '',  // dev only — empty in production
    );
  } catch (error) {
    console.error('Error adding MCP tool servers:', error);
    // falls back to agent without tools
  }

  return new LangChainClient(agentWithMcpTools || personalizedAgent, turnContext);
}
```

> **2.x connection lifetime:** 2.x has no `closeToolServers`, so the MCP client behind each returned agent stays open after the turn, and passing an earlier turn's agent back in copies its MCP tools (with that turn's request headers) into the new agent. Upgrade to 3.x and use the section above.

---

## Optional: Word @mention notification handling (LangChain — BEST-EFFORT)

> **Status:** Public APIs (`NotificationType.WpxComment`, `wpxCommentNotification`, `AgentApplicationOptions.proactive`, `Proactive.storeConversation` / `sendActivity`) are verified in `@microsoft/agents-a365-notifications` and `@microsoft/agents-hosting`. No Microsoft Node.js sample published yet — mark generated lines with `// A365 WorkIQ — best-effort wiring (verify against SDK source before production)`.

When a user `@mentions` the agent on a Word comment, the runtime delivers an `AgentNotificationActivity` with `notificationType === NotificationType.WpxComment`. The document URL is **not** on `wpxCommentNotification` — read it from `activity.attachments[*].contentUrl`. The Node.js `WpxComment` shape exposes `documentId`, `initiatingCommentId`, `subjectCommentId` (note: no `parentCommentId` — that's the .NET shape). Delegate comment-ID resolution to the LLM via prompt so the agent doesn't depend on the typed shape.

### 1. Enable proactive on the `AgentApplication`

```typescript
super({
  storage: new MemoryStorage(),
  proactive: {},                       // required for proactive Teams DMs
  authorization: { agentic: { type: 'agentic', /* ... */ } },
});
```

### 2. Index Teams conversations by user identifiers

```typescript
const userKeyToConversationId = new Map<string, string>();

function userKeysFor(from: any): string[] {
  if (!from) return [];
  const keys = new Set<string>();
  if (from.aadObjectId) keys.add(`aad:${String(from.aadObjectId).toLowerCase()}`);
  if (from.id)          keys.add(`id:${String(from.id).toLowerCase()}`);
  if (from.name)        keys.add(`name:${String(from.name).toLowerCase()}`);
  return [...keys];
}

// A365 WorkIQ — best-effort wiring (verify against SDK source before production)
private async trackConversationForProactive(context: TurnContext): Promise<void> {
  const convId = await this.proactive.storeConversation(context);
  for (const k of userKeysFor(context.activity.from)) {
    userKeyToConversationId.set(k, convId);
  }
}
```

Call `trackConversationForProactive` from both the message handler **and** the `installationUpdate(add)` handler — proactive DMs require a previously stored conversation reference.

### 3. Handle the `WpxComment` notification

```typescript
// A365 WorkIQ — best-effort wiring (verify against SDK source before production)
case NotificationType.WpxComment:
  await this.handleWpxCommentNotification(context, state, agentNotificationActivity);
  break;

private async handleWpxCommentNotification(context, state, activity) {
  const wpx = activity.wpxCommentNotification;
  if (!wpx) return;

  // URL is not on wpxCommentNotification — pull from raw attachments.
  const attachments  = (context.activity as any)?.attachments ?? [];
  const fileAttachment = attachments.find((a: any) =>
    typeof a?.contentUrl === 'string' && /\.(docx?|doc)(\?|$)/i.test(a.contentUrl),
  ) ?? attachments[0];
  const documentUrl  = fileAttachment?.contentUrl;
  const documentName = fileAttachment?.name ?? 'the document';
  const commentText  = (context.activity as any)?.text ?? '';
  const senderName   = context.activity.from?.name ?? 'a user';

  const client = await getClient(this.authorization, A365Agent.authHandlerName, context);

  // Tell the LLM to use the REPLY tool — default behaviour is AddComment (new thread).
  const prompt =
    `${senderName} @mentioned you on a comment in "${documentName}".\n` +
    `Comment: ${commentText}\nDocument URL: ${documentUrl}\n` +
    `Steps:\n` +
    `1. Call mcp_WordServer.GetDocumentContent with the URL.\n` +
    `2. Find the comment matching the text above; capture driveId, documentId, commentId.\n` +
    `3. Use the Word REPLY tool (name contains "reply") — NOT AddComment.\n` +
    `4. Reply concisely. Finish with: "Replied to commentId=<id> with: <text>".`;

  let response: string;
  try {
    response = await client.invokeInferenceScope(prompt);
  } finally {
    // 3.x only: closes this turn's MCP connections. Omit on 2.x (Client has no close()).
    await client.close();
  }

  // Proactively notify the user in Teams (needs prior tracked conversation).
  const convId = userKeysFor(context.activity.from)
    .map(k => userKeyToConversationId.get(k))
    .find(Boolean);
  if (convId) {
    const replyText = response?.match(/Replied to commentId=\S+ with:\s*([\s\S]+)/)?.[1] ?? response;
    await this.proactive.sendActivity(this.adapter, convId, {
      text: `I replied to your comment on **${documentName}**:\n\n${replyText?.substring(0, 1500)}`,
    });
  }
}
```

### 4. (Optional) Keep multi-turn @mention threads coherent

Wire a LangGraph `MemorySaver` into `createAgent({ checkpointer })` and invoke with `{ configurable: { thread_id: conversation.id } }` so repeated @mentions on the same document retain tool-call history.

### Gotchas

- `wpxCommentNotification` does **not** carry the document URL — always pull from `activity.attachments`.
- `proactive.sendActivity` requires the recipient to have previously spoken to (or installed) the bot. If `userKeyToConversationId.get(...)` returns `undefined`, surface a friendly *"DM me once to enable Word notifications"* message instead of failing silently.
- Tell the LLM explicitly to use the **reply** tool. Without that instruction, models default to `AddComment` and create a new top-level thread.
- The Node.js `WpxComment` shape has `initiatingCommentId` / `subjectCommentId`, **not** `parentCommentId` (which is .NET-only). The prompt above delegates ID resolution to the LLM, avoiding the typing gap.
- Word MCP server's `audience` GUID in `ToolingManifest.json` is written by `a365 develop add-mcp-servers` — never hand-edit.

---

## OpenAI Agents SDK — Wiring (3.x — per-turn lifecycle)

Use this section when the project resolves **3.x** of `@microsoft/agents-a365-tooling-extensions-openai`.

Verified signatures (3.x):
```typescript
async addToolServersToAgent(
  agent: Agent,
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
  authToken: string,
): Promise<Agent>                                       // the same agent, mutated

async closeToolServers(agent: Agent): Promise<void>     // agent passed above
```

`addToolServersToAgent` adds this turn's `MCPServerStreamableHttp` servers to `agent.mcpServers`
without connecting them — the client connects them before `run(...)`, as before. Build the agent for
each turn and call `closeToolServers(agent)` in `finally` when the turn ends: it removes the servers
`addToolServersToAgent` added and closes the ones it created for this agent, which ends their
sessions, whether or not they were connected. Servers you add yourself are kept and left open.

**`src/client.ts`:**
```typescript
import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-openai';
import { Agent } from '@openai/agents';
import { Authorization, TurnContext } from '@microsoft/agents-hosting';

// Module-level singleton — safe in 3.x: closeToolServers is scoped to the agent passed in.
const toolService = new McpToolRegistrationService();

export interface Client {
  invokeAgentWithScope(prompt: string): Promise<string>;   // keep your existing invoke method(s)
  // A365 WorkIQ — added by add-workiq-tools skill
  close(): Promise<void>;
}

export async function getClient(
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
): Promise<Client> {
  // Build the agent for this turn only — never reuse an agent across turns.
  const agent = new Agent({
    name: 'OpenAI Agent',
    model: modelName,
    instructions: `...${displayName}...`,
  });

  // A365 WorkIQ — added by add-workiq-tools skill
  // Mutates agent.mcpServers in place — return value ignored.
  try {
    await toolService.addToolServersToAgent(
      agent,
      authorization,
      authHandlerName,
      turnContext,
      process.env.BEARER_TOKEN || '',
    );
  } catch (error) {
    console.warn('Failed to register MCP tool servers:', error);
  }

  return new OpenAIClient(agent, turnContext);
}

class OpenAIClient implements Client {
  constructor(public agent: Agent, private readonly turnContext: TurnContext) {}

  // ...existing invoke method(s): connect agent.mcpServers, run(this.agent, prompt)...

  // A365 WorkIQ — added by add-workiq-tools skill
  // Removes this turn's MCP servers from the agent and closes them (ends their sessions).
  async close(): Promise<void> {
    await toolService.closeToolServers(this.agent);
  }
}
```

**`src/agent.ts`** — every handler that calls `getClient(...)` closes the client in `finally` after
the turn's last invoke, exactly as in the LangChain 3.x section above. Keep the `try`/`finally`
inside any existing observability wrapping.

---

## OpenAI Agents SDK — Wiring (2.x, VERIFIED)

Use this section when the project resolves **2.x** of the extension (the current stable release).

Sample: https://github.com/microsoft/Agent365-Samples/blob/main/nodejs/openai/sample-agent/src/client.ts

OpenAI extension mutates `agent.mcpServers` **in place** — return value is the same agent. Variable name in the sample is `agent` (not `personalizedAgent`). After registration, the `OpenAIClient` calls `server.connect()` / `server.close()` per turn around `run(agent, prompt)`.

```typescript
import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-openai';
import { Agent } from '@openai/agents';
import { Authorization, TurnContext } from '@microsoft/agents-hosting';

// Module-level singleton
const toolService = new McpToolRegistrationService();

export async function getClient(
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
): Promise<Client> {
  const agent = new Agent({
    name: 'OpenAI Agent',
    model: modelName,
    instructions: `...${displayName}...`,
  });

  // A365 WorkIQ — added by add-workiq-tools skill
  // Mutates agent.mcpServers in place — return value ignored.
  try {
    await toolService.addToolServersToAgent(
      agent,
      authorization,
      authHandlerName,
      turnContext,
      process.env.BEARER_TOKEN || '',
    );
  } catch (error) {
    console.warn('Failed to register MCP tool servers:', error);
  }

  return new OpenAIClient(agent, turnContext);
}
```

> **2.x connection lifetime:** 2.x has no `closeToolServers`. A reused agent keeps every earlier call's servers (with those calls' request headers), and servers the client didn't close stay open. Upgrade to 3.x and use the section above.

---

## Claude SDK — Wiring (VERIFIED)

Sample: https://github.com/microsoft/Agent365-Samples/blob/main/nodejs/claude/sample-agent/src/client.ts

Claude extension's first parameter is `Options` from `@anthropic-ai/claude-agent-sdk`, **not** an Agent. The call mutates `agentOptions.allowedTools` and `agentOptions.mcpServers` in place and returns `Promise<void>`. The Options object is then passed to the Claude SDK client per turn.

**3.x — options per turn.** The Claude extension has no `closeToolServers`: `addToolServersToAgent`
lists each server's tools, then ends the MCP session and closes the connection before it returns,
and the Claude Agent SDK connects to the servers itself during the query. In 3.x each call first
removes the servers and `allowedTools` entries an earlier call added to the same options. Use the
same wiring for 2.x and 3.x, with these rules:
- Build the options for each turn inside `getClient` (as below), or copy a module-level base with
  `{ ...baseOptions }` before registering. Use them for that turn only.
- Don't share one options object between turns that run at the same time.
- Don't build a turn's options by deep-copying options that were already registered on
  (`structuredClone()`, a JSON round trip): the copies look like entries you added yourself and are
  kept by later calls. Copy the options from before registration instead.

Verified signature:
```typescript
async addToolServersToAgent(
  agentOptions: Options,
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
  authToken: string,
): Promise<void>
```

Wiring pattern (mirrors OpenAI shape — `Options` instead of `Agent`, no return capture):
```typescript
import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-claude';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { Authorization, TurnContext } from '@microsoft/agents-hosting';

// Module-level singleton
const toolService = new McpToolRegistrationService();

export async function getClient(
  authorization: Authorization,
  authHandlerName: string,
  turnContext: TurnContext,
): Promise<Client> {
  const agentOptions: Options = {
    systemPrompt: `...${displayName}...`,
    // ...other Claude SDK Options fields...
  };

  // A365 WorkIQ — added by add-workiq-tools skill
  // Mutates agentOptions.allowedTools and .mcpServers in place — returns void.
  try {
    await toolService.addToolServersToAgent(
      agentOptions,
      authorization,
      authHandlerName,
      turnContext,
      process.env.BEARER_TOKEN || '',
    );
  } catch (error) {
    console.error('Failed to register MCP tool servers:', error);
  }

  return new ClaudeClient(agentOptions, turnContext);
}
```

---

## Shared behavior across all three frameworks

- `McpToolRegistrationService` reads `ToolingManifest.json` when `NODE_ENV=development` (case-insensitive). Source: `RuntimeConfiguration.isNodeEnvDevelopment` in `@microsoft/agents-a365-runtime`.
- In production, tool server URLs come from the provisioned blueprint config via the MCP gateway.
- `BEARER_TOKEN` is only used in dev. In production the `authorization` context performs per-audience OBO exchange automatically (`AgenticAuthenticationService.GetAgenticUserToken`).
- Always wrap the call in try/catch — never let a tool-discovery failure block the turn.
- Build the agent (or Claude options) for each turn and never share it between turns that run at the same time — each MCP server carries the request headers of the call that created it. In 3.x, close OpenAI / LangChain servers with `closeToolServers(agent)` in `finally` when the turn ends. Garbage collection closes them eventually as a fallback, but don't rely on it.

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

Do not hand-edit this file. Key V2 fields:
- `scope` — unified across all WorkIQ servers: `Tools.ListInvoke.All`
- `audience` — V2 service principal GUID: `16b1878d-62c7-4009-aa25-68989d63bbad`
- `publisher` — always `"Microsoft"` for first-party WorkIQ servers

---

## .env Variables

```dotenv
# Development: single fallback bearer token from `a365 develop get-token`
BEARER_TOKEN=<token>

# V2 per-server bearer tokens (dev mode — SDK reads BEARER_TOKEN_<SERVER_NAME_UPPER>)
# Preferred over the single BEARER_TOKEN fallback when set
BEARER_TOKEN_MCP_MAILTOOLS=<token>
BEARER_TOKEN_MCP_CALENDARTOOLS=<token>

# Platform endpoint — leave empty to use the production default
MCP_PLATFORM_ENDPOINT=
MCP_PLATFORM_AUTHENTICATION_SCOPE=

# NODE_ENV=development causes the SDK to load servers from ToolingManifest.json
NODE_ENV=development
```

Token variable naming convention: `BEARER_TOKEN_<UPPERCASE_SERVER_UNIQUE_NAME_NO_UNDERSCORES_REMOVED>` — e.g. `mcp_MailTools` → `BEARER_TOKEN_MCP_MAILTOOLS`.

In production `NODE_ENV` is `production` (or `WEBSITE_SITE_NAME` is set by Azure App Service),
and bearer token env vars are not used — token exchange happens per-audience via `authorization.exchangeToken()`.

---

## Permissions Workflow

`a365 develop add-mcp-servers` only writes `ToolingManifest.json`. Permissions are separate:

| Scenario | Command | Who |
|----------|---------|-----|
| Blueprint not yet created | `a365 setup all` (reads manifest automatically) | Developer |
| Blueprint already exists | `a365 setup permissions mcp` | **Global Administrator** |
| V1→V2 migration (remove legacy scopes) | `a365 setup permissions mcp --remove-legacy-scopes` | **Global Administrator** |
| Custom client app | `a365 develop add-permissions` | Developer (needs `Application.ReadWrite.All`) |

The GA must run from the project directory (where `a365.config.json` lives):
```bash
a365 setup permissions mcp
```

### Permissions per server

All WorkIQ servers use **delegated** scopes — they require an OBO token (signed-in user or Agentic User). The agent code wires `Tools.ListInvoke.All`; the per-server Graph scopes are granted at the Entra app level by `a365 setup permissions mcp`, which reads them from the live catalog. Run `a365 develop list-available` to see the current scopes required per server — we don't reproduce them here because the catalog evolves.

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| `addToolServersToAgent` returns agent with no tools | Run `a365 develop list-configured` — verify servers are listed; check `NODE_ENV=development` |
| Token errors in dev | Run `a365 develop get-token`; set `BEARER_TOKEN` in `.env` |
| OBO exchange fails in production | Verify `authHandlerName` matches the authorization handler registered in `AgentApplication` |
| 403 at runtime | GA needs to run `a365 setup permissions mcp` with the updated `ToolingManifest.json` |
| `Cannot find module '@microsoft/agents-a365-tooling-extensions-langchain'` | Run `npm install @microsoft/agents-a365-tooling-extensions-langchain` |
| `Cannot find module '@microsoft/agents-a365-tooling'` | Run `npm install @microsoft/agents-a365-tooling` |
| `Property 'closeToolServers' does not exist on type 'McpToolRegistrationService'` | The project resolves 2.x of the extension. Use the 2.x section, or upgrade every `@microsoft/agents-a365-*` package to 3.x (`npm install <package>@next`) |
| MCP sessions / connections pile up on the MCP server over time | 2.x: expected — upgrade to 3.x. 3.x: a handler that calls `getClient(...)` doesn't call `client.close()` in `finally` |
| `Failed to read MCP servers from endpoint: UNKNOWN rawServers.map is not a function` | `@microsoft/agents-a365-tooling@~1.0.0` doesn't unwrap the WorkIQ gateway envelope `{ mcpServers: [...] }` (fixed in [PR #255](https://github.com/microsoft/Agent365-nodejs/commit/a9c03f2)). Upgrade every `@microsoft/agents-a365-*` package to the current stable release (2.x): `npm install @microsoft/agents-a365-tooling@latest @microsoft/agents-a365-runtime@latest <extension package>@latest`. Verify with `npm ls @microsoft/agents-a365-tooling`. |
