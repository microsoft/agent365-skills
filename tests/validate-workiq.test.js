// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path   = require('path');
const { createFixture, runValidator, cleanup } = require('./helpers');

const VALIDATOR = path.join(__dirname, '../plugins/agent365/hooks/stop/validate-add-workiq-tools.js');

const MANIFEST_VALID = JSON.stringify([{ mcpServerName: 'Work IQ Mail' }], null, 2);

// Minimal detection cache stub — the validator only checks existence, not
// content. Required by the Phase 0A Step 1 "cache must exist" guard.
const DETECTION_CACHE_STUB = JSON.stringify({
  agentStack: 'LangChain',
  programmingLanguage: 'NodeJS',
  detectedAt: '2026-01-01T00:00:00.000Z',
});

// ── Cross-language: .a365-workspace-detection.local.json must exist ─────────

describe('validate-workiq — detection cache (required)', () => {
  test('Node.js project without detection cache → reports cache-required', () => {
    const dir = createFixture({
      'ToolingManifest.json': MANIFEST_VALID,
      'package.json': JSON.stringify({ name: 'a', dependencies: { '@microsoft/agents-a365-tooling': '^1.0.0', '@microsoft/agents-a365-tooling-extensions-langchain': '^1.0.0' } }),
      'index.ts': `import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-langchain';`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /a365-workspace-detection\.local\.json was not written/);
    } finally { cleanup(dir); }
  });

  test('.NET project without detection cache → reports cache-required', () => {
    const dir = createFixture({
      'ToolingManifest.json': MANIFEST_VALID,
      'MyAgent.csproj': `<Project><ItemGroup><PackageReference Include="Microsoft.Agents.A365.Tooling.Extensions.AgentFramework" Version="1.0.0"/></ItemGroup></Project>`,
      'Agent.cs': `await mcpService.GetMcpToolsAsync(toolingManifest);`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /a365-workspace-detection\.local\.json was not written/);
    } finally { cleanup(dir); }
  });

  test('Python project without detection cache → reports cache-required', () => {
    const dir = createFixture({
      'ToolingManifest.json': MANIFEST_VALID,
      'requirements.txt': 'microsoft-agents-a365-tooling>=1.0.0\n',
      'agent.py': `from microsoft_agents_a365.tooling import McpToolRegistrationService\nawait svc.get_mcp_tools_async(manifest)`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /a365-workspace-detection\.local\.json was not written/);
    } finally { cleanup(dir); }
  });
});

// ── Manifest checks ───────────────────────────────────────────────────────────

describe('validate-workiq — ToolingManifest', () => {
  test('no ToolingManifest.json → reports missing manifest', () => {
    const dir = createFixture({
      'package.json': JSON.stringify({ name: 'my-agent', dependencies: { '@microsoft/agents-a365-tooling': '^1.0.0' } }),
      'index.ts': `import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling';`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /ToolingManifest\.json not found/);
    } finally { cleanup(dir); }
  });

  test('ToolingManifest.json without WorkIQ servers → reports missing servers', () => {
    const dir = createFixture({
      'ToolingManifest.json': JSON.stringify([{ mcpServerName: 'some-other-server' }]),
      'package.json': JSON.stringify({ name: 'my-agent', dependencies: { '@microsoft/agents-a365-tooling': '^1.0.0' } }),
      'index.ts': `import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling';`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /does not contain any WorkIQ/);
    } finally { cleanup(dir); }
  });

  test('malformed ToolingManifest.json → reports parse error', () => {
    const dir = createFixture({
      'ToolingManifest.json': '{ invalid json',
      'package.json': JSON.stringify({ name: 'my-agent' }),
      'index.ts': `// empty`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /could not be parsed/);
    } finally { cleanup(dir); }
  });
});

// ── Node.js checks ────────────────────────────────────────────────────────────

describe('validate-workiq — Node.js', () => {
  test('valid wiring → ok', () => {
    const dir = createFixture({
      '.a365-workspace-detection.local.json': JSON.stringify({ programmingLanguage: 'NodeJS', agentStack: 'LangChain' }),
      'ToolingManifest.json': MANIFEST_VALID,
      'package.json': JSON.stringify({
        name: 'my-agent',
        dependencies: {
          '@microsoft/agents-a365-tooling': '^1.0.0',
          '@microsoft/agents-a365-tooling-extensions-langchain': '^1.0.0',
        },
      }),
      'index.ts': `import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-langchain';`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, true, r.reason);
    } finally { cleanup(dir); }
  });

  test('missing tooling package in package.json → reports package', () => {
    const dir = createFixture({
      '.a365-workspace-detection.local.json': JSON.stringify({ programmingLanguage: 'NodeJS', agentStack: 'LangChain' }),
      'ToolingManifest.json': MANIFEST_VALID,
      'package.json': JSON.stringify({ name: 'my-agent', dependencies: {} }),
      'index.ts': `import { McpToolRegistrationService } from '@microsoft/agents-a365-tooling-extensions-langchain';`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /agents-a365-tooling.*not in package\.json/);
    } finally { cleanup(dir); }
  });

  test('missing McpToolRegistrationService wiring → reports service name', () => {
    const dir = createFixture({
      'ToolingManifest.json': MANIFEST_VALID,
      'package.json': JSON.stringify({ name: 'my-agent', dependencies: { '@microsoft/agents-a365-tooling': '^1.0.0' } }),
      'index.ts': `// no mcp wiring`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /McpToolRegistrationService/);
    } finally { cleanup(dir); }
  });
});

// ── .NET checks ───────────────────────────────────────────────────────────────

describe('validate-workiq — .NET', () => {
  test('valid wiring → ok', () => {
    const dir = createFixture({
      '.a365-workspace-detection.local.json': DETECTION_CACHE_STUB,
      'ToolingManifest.json': MANIFEST_VALID,
      'MyAgent.csproj': `<Project><ItemGroup><PackageReference Include="Microsoft.Agents.A365.Tooling.Extensions.AgentFramework" Version="1.0.0"/></ItemGroup></Project>`,
      'Agent.cs': `await mcpService.GetMcpToolsAsync(toolingManifest);`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, true, r.reason);
    } finally { cleanup(dir); }
  });

  test('missing tooling package → reports package name', () => {
    const dir = createFixture({
      '.a365-workspace-detection.local.json': DETECTION_CACHE_STUB,
      'ToolingManifest.json': MANIFEST_VALID,
      'MyAgent.csproj': `<Project><ItemGroup></ItemGroup></Project>`,
      'Agent.cs': `await mcpService.GetMcpToolsAsync(toolingManifest);`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /Microsoft\.Agents\.A365\.Tooling/);
    } finally { cleanup(dir); }
  });
});

// ── Python checks ─────────────────────────────────────────────────────────────

describe('validate-workiq — Python', () => {
  test('valid wiring → ok', () => {
    const dir = createFixture({
      '.a365-workspace-detection.local.json': DETECTION_CACHE_STUB,
      'ToolingManifest.json': MANIFEST_VALID,
      'requirements.txt': 'microsoft-agents-a365-tooling>=1.0.0\n',
      'agent.py': `from microsoft_agents_a365.tooling import McpToolRegistrationService\nawait svc.get_mcp_tools_async(manifest)`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, true, r.reason);
    } finally { cleanup(dir); }
  });

  test('missing tooling package in requirements.txt → reports package', () => {
    const dir = createFixture({
      '.a365-workspace-detection.local.json': DETECTION_CACHE_STUB,
      'ToolingManifest.json': MANIFEST_VALID,
      'requirements.txt': 'requests>=2.0\n',
      'agent.py': `from microsoft_agents_a365.tooling import McpToolRegistrationService\nawait svc.get_mcp_tools_async(manifest)`,
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, false);
      assert.match(r.reason, /microsoft-agents-a365-tooling/);
    } finally { cleanup(dir); }
  });
});

// ── Tooling SDK 3.x — per-turn MCP lifecycle ─────────────────────────────────

const cacheFor = (programmingLanguage, agentStack) =>
  JSON.stringify({ programmingLanguage, agentStack, detectedAt: '2026-01-01T00:00:00.000Z' });

const csproj = (pkg, version) =>
  `<Project><ItemGroup><PackageReference Include="${pkg}" Version="${version}" /></ItemGroup></Project>`;

const nodePkg = (extension, range) => JSON.stringify({
  name: 'my-agent',
  dependencies: { '@microsoft/agents-a365-tooling': range, [extension]: range },
});

function run(files) {
  const dir = createFixture({ 'ToolingManifest.json': MANIFEST_VALID, ...files });
  try { return runValidator(VALIDATOR, dir); } finally { cleanup(dir); }
}

describe('validate-workiq — tooling SDK 3.x lifecycle (.NET)', () => {
  const AF = 'Microsoft.Agents.A365.Tooling.Extensions.AgentFramework';
  const SK = 'Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel';

  test('AF 3.x with GetMcpToolsAsync only → reports GetMcpToolSetAsync', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Agent Framework'),
      'MyAgent.csproj': csproj(AF, '3.0.0'),
      'Agent.cs': `var tools = await _toolService.GetMcpToolsAsync(agentId, UserAuthorization, handler, turnContext);`,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /tooling SDK 3\.x.*GetMcpToolSetAsync/);
  });

  test('AF 3.x with await using GetMcpToolSetAsync → ok', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Agent Framework'),
      'MyAgent.csproj': csproj(AF, '3.0.0'),
      'Agent.cs': `await using var mcpTools = await _toolService.GetMcpToolSetAsync(agentId, UserAuthorization, handler, turnContext);`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('AF ignores a method declaration when checking tool-set disposal', () => {
    const files = {
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Agent Framework'),
      'MyAgent.csproj': csproj(AF, '3.0.0'),
      'ITurnTools.cs': `interface ITurnTools { Task<McpToolSet> GetMcpToolSetAsync(); }`,
    };
    const disposed = run({ ...files, 'Agent.cs': `await using var tools = await svc.GetMcpToolSetAsync();` });
    assert.equal(disposed.ok, true, disposed.reason);

    const oldWiring = run({ ...files, 'Agent.cs': `var tools = await svc.GetMcpToolsAsync();` });
    assert.equal(oldWiring.ok, false);
    assert.match(oldWiring.reason, /tools are loaded with GetMcpToolsAsync/);
  });

  test('AF 3.x disposing an unrelated resource does not dispose the tool set', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Agent Framework'),
      'MyAgent.csproj': csproj(AF, '3.0.0'),
      'Agent.cs': `await using var stream = OpenStream();\nvar mcpTools = await _toolService.GetMcpToolSetAsync(agentId, UserAuthorization, handler, turnContext);\nawait other.DisposeAsync();`,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /McpToolSet is never disposed/);
  });

  test('AF accepts the documented explicit disposal of the acquired tool set', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Agent Framework'),
      'MyAgent.csproj': csproj(AF, '3.0.0'),
      'Agent.cs': `McpToolSet? tools = null;\ntry { tools = await svc.GetMcpToolSetAsync(args); }\nfinally { if (tools is not null) await tools.DisposeAsync(); }`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('AF does not require the stable lifecycle for a restored NuGet preview', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Agent Framework'),
      'MyAgent.csproj': csproj(AF, '3.0.0'),
      'obj/project.assets.json': JSON.stringify({ libraries: { [`${AF}/3.0.0-preview.1`]: {} } }),
      'Agent.cs': `var tools = await svc.GetMcpToolsAsync(args);`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('AF 2.x with GetMcpToolsAsync → ok (2.x keeps the current pattern)', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Agent Framework'),
      'MyAgent.csproj': csproj(AF, '2.0.0'),
      'Agent.cs': `var tools = await _toolService.GetMcpToolsAsync(agentId, UserAuthorization, handler, turnContext);`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('SK 3.x via Directory.Packages.props without RemoveToolServersAsync → reports it', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Semantic Kernel'),
      'Directory.Packages.props': `<Project><ItemGroup><PackageVersion Include="${SK}" Version="3.0.0" /></ItemGroup></Project>`,
      'MyAgent.csproj': `<Project><ItemGroup><PackageReference Include="${SK}" /></ItemGroup></Project>`,
      'Agent.cs': `await _toolService.AddToolServersToAgentAsync(kernel, UserAuthorization, handler, turnContext);`,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /RemoveToolServersAsync/);
  });

  test('SK 3.x with per-turn RemoveToolServersAsync → ok', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('DotNet', 'Semantic Kernel'),
      'MyAgent.csproj': csproj(SK, '3.0.0'),
      'Agent.cs': `var kernel = _kernel.Clone();\nawait _toolService.AddToolServersToAgentAsync(kernel, UserAuthorization, handler, turnContext);\ntry { } finally { await _toolService.RemoveToolServersAsync(kernel); }`,
    });
    assert.equal(r.ok, true, r.reason);
  });
});

describe('validate-workiq — tooling SDK 3.x lifecycle (Node.js)', () => {
  const OPENAI = '@microsoft/agents-a365-tooling-extensions-openai';
  const CLAUDE = '@microsoft/agents-a365-tooling-extensions-claude';
  const wiring = (ext) => `import { McpToolRegistrationService } from '${ext}';\nawait toolService.addToolServersToAgent(agent, authorization, handler, turnContext, '');`;

  test('OpenAI installed 3.x (package.json still declares 2.x) without closeToolServers → reports it', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('NodeJS', 'OpenAI'),
      'package.json': nodePkg(OPENAI, '^2.0.0'),
      'node_modules/@microsoft/agents-a365-tooling-extensions-openai/package.json': JSON.stringify({ version: '3.0.0' }),
      'src/client.ts': wiring(OPENAI),
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /tooling SDK 3\.x.*closeToolServers/);
  });

  test('OpenAI 3.x with closeToolServers → ok', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('NodeJS', 'OpenAI'),
      'package.json': nodePkg(OPENAI, '^3.0.0'),
      'src/client.ts': `${wiring(OPENAI)}\nasync close() { await toolService.closeToolServers(this.agent); }`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('OpenAI preview.1 does not have closeToolServers; prefer the installed package', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('NodeJS', 'OpenAI'),
      'package.json': nodePkg(OPENAI, '^3.0.0'),
      'node_modules/@microsoft/agents-a365-tooling-extensions-openai/package.json': JSON.stringify({ version: '3.0.0-preview.1' }),
      'src/client.ts': wiring(OPENAI),
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('Claude 3.x without closeToolServers → ok (the Claude extension has none)', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('NodeJS', 'Claude'),
      'package.json': nodePkg(CLAUDE, '^3.0.0'),
      'src/client.ts': wiring(CLAUDE),
    });
    assert.equal(r.ok, true, r.reason);
  });
});

describe('validate-workiq — tooling SDK 3.x lifecycle (Python)', () => {
  const OPENAI = 'microsoft-agents-a365-tooling-extensions-openai';
  const AF = 'microsoft-agents-a365-tooling-extensions-agentframework';
  const ADK = 'microsoft-agents-a365-tooling-extensions-googleadk';

  test('only the recorded unavailable-adapter preflight permits an unchanged split-provider host', () => {
    const cache = { programmingLanguage: 'Python', agentStack: 'Agent Framework' };
    const marked = { ...cache, workiqPreflightOutcome: 'python-af-no-compatible-stable-v3' };
    const files = {
      '.a365-workspace-detection.local.json': JSON.stringify(marked),
      'requirements.txt': 'agent-framework-core\nagent-framework-openai\nmicrosoft-agents-a365-tooling',
      'agent.py': 'from agent_framework import RawAgent',
    };
    function check(overrides) {
      const dir = createFixture({ ...files, ...overrides });
      try { return runValidator(VALIDATOR, dir); } finally { cleanup(dir); }
    }

    assert.match(check({}).note, /WorkIQ was not added/);
    assert.equal(check({ 'ToolingManifest.json': '{"mcpServers":[]}' }).ok, true);
    const retry = check({ '.a365-workspace-detection.local.json': JSON.stringify(cache) });
    assert.equal(retry.ok, false);
    assert.match(retry.reason, /ToolingManifest.json not found/);
    for (const partial of [
      { 'ToolingManifest.json': MANIFEST_VALID },
      { 'ToolingManifest.json': '{invalid' },
      { 'requirements.txt': `${files['requirements.txt']}\n${AF}>=3` },
      { '.venv/Lib/site-packages/microsoft_agents_a365_tooling_extensions_agentframework-3.0.0.dist-info/METADATA': '' },
      { 'agent.py': 'await service.add_tool_servers_to_agent(...)' },
      { 'requirements.txt': 'agent-framework' },
      { '.a365-workspace-detection.local.json': JSON.stringify({ ...marked, agentStack: 'OpenAI' }) },
    ]) {
      assert.equal(check(partial).ok, false, JSON.stringify(partial));
    }
  });

  test('Semantic Kernel on v3 stops before requiring a manifest or a retired connector', () => {
    const dir = createFixture({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'Semantic Kernel'),
      'requirements.txt': 'microsoft-agents-a365-tooling==3.0.0',
      '.venv/Lib/site-packages/microsoft_agents_a365_tooling-3.0.0.dist-info/METADATA': '',
      '.venv/Lib/site-packages/microsoft_agents_a365_tooling_extensions_semantickernel-2.0.0.dist-info/METADATA': '',
    });
    try {
      const r = runValidator(VALIDATOR, dir);
      assert.equal(r.ok, true, r.reason);
      assert.match(r.note, /Migrate to Agent Framework/);
    } finally { cleanup(dir); }
  });

  test('Semantic Kernel with both legacy 2.x wheels still validates the wiring', () => {
    const files = {
      '.a365-workspace-detection.local.json': cacheFor('Python', 'Semantic Kernel'),
      'requirements.txt': 'microsoft-agents-a365-tooling-extensions-semantickernel==2.0.0',
      '.venv/lib/python3.12/site-packages/microsoft_agents_a365_tooling-2.0.0.dist-info/METADATA': '',
      '.venv/lib/python3.12/site-packages/microsoft_agents_a365_tooling_extensions_semantickernel-2.0.0.dist-info/METADATA': '',
    };
    const missing = run({ ...files, 'agent.py': '' });
    assert.equal(missing.ok, false);
    assert.match(missing.reason, /No .py file references/);
    const wired = run({ ...files, 'agent.py': 'await service.add_tool_servers_to_agent(kernel=kernel)' });
    assert.equal(wired.ok, true, wired.reason);
  });

  test('OpenAI 3.x without cleanup_all_servers → reports it', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'OpenAI'),
      'requirements.txt': `microsoft-agents-a365-tooling>=3.0.0\n${OPENAI}>=3.0.0\n`,
      'agent.py': `self.agent = await self.tool_service.add_tool_servers_to_agent(agent=self.agent, auth=auth, auth_handler_name=h, context=context)`,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /tooling SDK 3\.x.*cleanup_all_servers\(\)/);
  });

  test('OpenAI 3.x with per-turn service and cleanup_all_servers → ok', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'OpenAI'),
      'requirements.txt': `microsoft-agents-a365-tooling>=3.0.0\n${OPENAI}>=3.0.0\n`,
      'agent.py': `tool_service = McpToolRegistrationService()\ntry:\n    turn_agent = await tool_service.add_tool_servers_to_agent(agent=self.agent, auth=auth, auth_handler_name=h, context=context)\nfinally:\n    await tool_service.cleanup_all_servers()`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('Agent Framework 3.x keeping mcp_servers_initialized → reports one-time setup', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'Agent Framework'),
      'pyproject.toml': `[project]\ndependencies = ["${AF} >= 3.0.0"]\n`,
      'agent.py': `self.mcp_servers_initialized = False\nagent = await tool_service.add_tool_servers_to_agent(chat_client=c, agent_instructions=i, initial_tools=[], auth=a, auth_handler_name=h, turn_context=t)\nawait tool_service.cleanup()`,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /mcp_servers_initialized/);
  });

  test('Agent Framework template comment is not a one-time registration flag', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'Agent Framework'),
      'requirements.txt': `${AF}>=3.0.0`,
      'agent.py': `# No tool service and no mcp_servers_initialized flag here — both are per turn.\nagent = await svc.add_tool_servers_to_agent(...)\nawait svc.cleanup()`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('OpenAI Python dev build does not trigger stable lifecycle checks', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'OpenAI'),
      'requirements.txt': `${OPENAI}>=3.0.0.dev1`,
      'agent.py': `agent = await svc.add_tool_servers_to_agent(...)`,
    });
    assert.equal(r.ok, true, r.reason);
  });

  test('Google ADK 3.x from .venv dist-info, unpinned requirements, no cleanup → reports it', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'Google ADK'),
      'requirements.txt': `microsoft-agents-a365-tooling\n${ADK}\n`,
      '.venv/Lib/site-packages/microsoft_agents_a365_tooling_extensions_googleadk-3.0.0.dist-info/METADATA': 'Name: x',
      'agent.py': `await tool_service.add_tool_servers_to_agent(agent=agent, auth=a, auth_handler_name=h, context=t)`,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /tooling SDK 3\.x.*cleanup\(\)/);
  });

  test('Google ADK Path B (local DIY scaffold) on 3.x → ok', () => {
    const r = run({
      '.a365-workspace-detection.local.json': cacheFor('Python', 'Google ADK'),
      'requirements.txt': `microsoft-agents-a365-tooling>=3.0.0\n${ADK}>=3.0.0\n`,
      'mcp_tool_registration_service.py': 'class McpToolRegistrationService: ...',
      'agent.py': `await tool_service.add_tool_servers_to_agent(agent=agent, agentic_app_id=app_id, auth=a, auth_handler_name=h, context=t)`,
    });
    assert.equal(r.ok, true, r.reason);
  });
});
