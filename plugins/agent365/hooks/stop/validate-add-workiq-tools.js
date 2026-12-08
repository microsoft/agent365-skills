#!/usr/bin/env node
// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.
/**
 * validate-add-workiq-tools.js
 *
 * Stop hook validator for the add-workiq-tools skill.
 * Verifies that WorkIQ MCP servers were added via the a365 CLI and that the agent code
 * uses the framework-specific symbols expected by the (programmingLanguage, agentStack)
 * pair recorded in .a365-workspace-detection.local.json.
 *
 * Hard-stop framework pairs (Python LangChain / Claude / CrewAI; Node.js Semantic Kernel /
 * Google ADK) early-exit clean — the skill aborted at Phase 0B framework support guard
 * and no MCP wiring is expected.
 *
 * If the cache is missing or the stack is unrecognized, falls back to a loose
 * language-only check (no regression vs the earlier framework-blind validator).
 *
 * When the project resolves stable Agent 365 tooling SDK 3.x (the per-turn MCP lifecycle
 * release), the wiring must also close each turn's MCP connections — see
 * add-workiq-tools/SKILL.md § 4.0. Earlier, prerelease and unknown versions keep the earlier checks.
 *
 * Exit codes:
 *   0  → ok: true  (session may end)
 *   1  → ok: false (session blocked, reason shown to user)
 */

const fs   = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { scanProject, filterByName, fileContains, anyFileContains } = require('../lib/project-scan');

function runCmd(cmd) {
  try { return execSync(cmd, { encoding: 'utf8', timeout: 8000 }); } catch { return ''; }
}

// Normalize agentStack labels: "Agent Framework" → "agentframework",
// "Google ADK" → "googleadk", "Azure AI Foundry" → "azureaifoundry", etc.
function normalizeStack(s) {
  return (s || '').toLowerCase().replace(/[\s_-]/g, '');
}

function normalizeLanguage(s) {
  return (s || '').toLowerCase();
}

function readText(filePath) {
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return ''; }
}

function anyFileMatches(files, regex) {
  return files.some(f => regex.test(readText(f)));
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Preview and Python dev builds can predate the lifecycle APIs. Only enforce the stable contract.
function requiresLifecycle(versionSpec) {
  const m = String(versionSpec || '').match(/^\s*[\^~>=v\s]*(\d+)(?:\.(?:\d+|\*))*([^\s,;]*)/i);
  return m ? Number(m[1]) >= 3 && !/^(?:-|\.?(?:dev|a|b|rc|pre))/i.test(m[2]) : null;
}

function dotnetRequiresLifecycle(csprojFiles, allFiles, packages) {
  const propsFiles = filterByName(allFiles, 'Directory.Packages.props');
  for (const pkg of packages) {
    const p = escapeRegex(pkg);
    // Installed: obj/project.assets.json next to each project (obj/ isn't scanned).
    for (const csproj of csprojFiles) {
      const assets = readText(path.join(path.dirname(csproj), 'obj', 'project.assets.json'));
      const m = assets.match(new RegExp(`"${p}/(\\d+[^"]*)"`, 'i'));
      if (m) return requiresLifecycle(m[1]);
    }
    // Declared: <PackageReference Include="pkg" Version="x" /> (or a <Version> child),
    // or <PackageVersion Include="pkg" Version="x" /> under central package management.
    const element = new RegExp(
      `<Package(?:Reference|Version)\\b[^>]*\\bInclude="${p}"[^>]*?(?:\\/>|>[\\s\\S]*?<\\/Package(?:Reference|Version)>)`,
      'gi');
    for (const f of [...csprojFiles, ...propsFiles]) {
      for (const el of readText(f).match(element) || []) {
        const v = el.match(/\b(?:VersionOverride|Version)="([^"]+)"/i) || el.match(/<Version>([^<]+)<\/Version>/i);
        const required = v ? requiresLifecycle(v[1]) : null;
        if (required !== null) return required;
      }
    }
  }
  return null;
}

function nodeRequiresLifecycle(pkgJsonFiles, packages) {
  for (const pkg of packages) {
    for (const pj of pkgJsonFiles) {
      const installed = path.join(path.dirname(pj), 'node_modules', ...pkg.split('/'), 'package.json');
      try {
        const required = requiresLifecycle(JSON.parse(fs.readFileSync(installed, 'utf8')).version);
        if (required !== null) return required;
      } catch { /* not installed here */ }
    }
    for (const pj of pkgJsonFiles) {
      try {
        const json = JSON.parse(fs.readFileSync(pj, 'utf8'));
        const range = (json.dependencies || {})[pkg] ?? (json.devDependencies || {})[pkg];
        const required = requiresLifecycle(range);
        if (required !== null) return required;
      } catch { /* unreadable package.json */ }
    }
  }
  return null;
}

function* pythonEnvironments() {
  const venvSitePackages = [];
  for (const venv of ['.venv', 'venv', 'env']) {
    venvSitePackages.push(path.join(cwd, venv, 'Lib', 'site-packages'));
    try {
      for (const py of fs.readdirSync(path.join(cwd, venv, 'lib'))) {
        venvSitePackages.push(path.join(cwd, venv, 'lib', py, 'site-packages'));
      }
    } catch { /* no POSIX venv layout */ }
  }
  for (const dir of venvSitePackages) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch { continue; }
    yield entries;
  }
}

function installedPythonVersion(entries, pkg) {
  const distInfo = new RegExp(`^${pkg.replace(/-/g, '_')}-(\\d+[^-]*)\\.dist-info$`, 'i');
  for (const entry of entries) {
    const m = entry.match(distInfo);
    if (m) return m[1];
  }
  return null;
}

function pythonRequiresLifecycle(reqFiles, packages) {
  const environments = [...pythonEnvironments()];
  for (const pkg of packages) {
    for (const entries of environments) {
      const installed = installedPythonVersion(entries, pkg);
      if (installed) return requiresLifecycle(installed);
    }
    // Declared: "<name> >= 3.0.0.dev5" in requirements.txt / pyproject.toml. A specifier that
    // starts with an upper bound only (<, <=, !=) says nothing about the minimum, so it's skipped.
    const spec = new RegExp(
      `${pkg.replace(/-/g, '[-_.]')}\\s*(?:\\[[^\\]]*\\])?\\s*(?:===|==|>=|~=|>)\\s*v?(\\d+[\\w.*+-]*)`, 'i');
    for (const f of reqFiles) {
      const m = readText(f).match(spec);
      if (m) return requiresLifecycle(m[1]);
    }
  }
  return null;
}

const cwd  = process.cwd();
const issues = [];

// ── Read detection cache for agentStack + programmingLanguage ────────────────

let agentStack = '';
let cachedLanguage = '';
// `wordMentionDeclined` is the machine-readable marker for "user explicitly
// said No to the Phase 4.5 @mention offer in this session". When set to true,
// the Phase 4.5 enforcement check below skips the wiring requirement — the
// declined branch IS the valid completion state. add-workiq-tools/SKILL.md
// Phase 4.5 "On No" writes this back to the detection cache.
let wordMentionDeclined = false;
let workiqPreflightOutcome;
try {
  const cachePath = path.join(cwd, '.a365-workspace-detection.local.json');
  if (fs.existsSync(cachePath)) {
    const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    agentStack          = normalizeStack(cache.agentStack);
    cachedLanguage      = normalizeLanguage(cache.programmingLanguage);
    wordMentionDeclined = cache.wordMentionDeclined === true;
    workiqPreflightOutcome = cache.workiqPreflightOutcome;
  }
} catch {
  // Cache unreadable — fall through to loose detection
}

// ── Hard-stop pairs: skill exited at Phase 0B; no MCP wiring expected ───────

const HARD_STOP_PAIRS = new Set([
  'python:langchain',
  'python:claude',
  'python:crewai',
  'nodejs:semantickernel',
  'nodejs:googleadk',
]);

if (HARD_STOP_PAIRS.has(`${cachedLanguage}:${agentStack}`)) {
  process.stdout.write(JSON.stringify({
    ok: true,
    note: `Skill exited at Phase 0B framework support guard — (${cachedLanguage}, ${agentStack}) has no Microsoft adapter; no MCP wiring expected.`,
  }));
  process.exit(0);
}

if (cachedLanguage === 'python' && agentStack === 'semantickernel') {
  const packages = ['microsoft-agents-a365-tooling', 'microsoft-agents-a365-tooling-extensions-semantickernel'];
  const versions = [...pythonEnvironments()].map(entries => packages.map(pkg => installedPythonVersion(entries, pkg)))
    .find(pair => pair.some(Boolean));
  if (!versions?.every(v => /^2(?:\.\d+)+$/.test(v))) {
    process.stdout.write(JSON.stringify({
      ok: true,
      note: 'No Python Semantic Kernel WorkIQ connector ships in v3. Migrate to Agent Framework; earlier releases remain available. No wiring expected.',
    }));
    process.exit(0);
  }
}

// ── Check 1: ToolingManifest.json exists and contains a WorkIQ server ───────

const manifestPath = path.join(cwd, 'ToolingManifest.json');
let manifestAbsentOrEmpty = !fs.existsSync(manifestPath);
let manifestHasWorkIQ = false;
// Track mcp_WordServer specifically — gates the Phase 4.5 @mention enforcement
// later in this validator. The exact catalog name is `mcp_WordServer`; we also
// accept any case-insensitive variant on `mcp_word*` defensively.
let manifestHasWordServer = false;
if (fs.existsSync(manifestPath)) {
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    // Accept all three shapes the repo's detection rules treat as valid:
    //   - top-level array (oldest)
    //   - { mcpServers: [...] } (current)
    //   - { servers: [...] } (legacy v1 schema, per shared/agent-detection.md § has_workiq)
    const entries  = Array.isArray(manifest)
                       ? manifest
                       : (manifest.mcpServers ?? manifest.servers ?? []);
    manifestAbsentOrEmpty = Array.isArray(manifest.mcpServers ?? manifest.servers ?? manifest) && entries.length === 0;
    manifestHasWorkIQ = entries.some(entry => {
      const name = (entry.mcpServerName ?? entry.name ?? entry.uniqueName ?? '').toLowerCase();
      return name.includes('workiq') || name.includes('work_iq') || name.includes('mail') ||
             name.includes('calendar') || name.includes('teams') || name.includes('sharepoint') ||
             name.includes('onedrive') || name.includes('word') || name.includes('user') ||
             name.includes('copilot') || name.includes('dataverse');
    });
    manifestHasWordServer = entries.some(entry => {
      const name = (entry.mcpServerName ?? entry.name ?? entry.uniqueName ?? '');
      return /^mcp_word/i.test(name);
    });
  } catch {
    issues.push('ToolingManifest.json exists but could not be parsed — file may be malformed');
  }
  if (!manifestHasWorkIQ) {
    issues.push('ToolingManifest.json does not contain any WorkIQ MCP server entries — run: a365 develop add-mcp-servers');
  }
} else {
  issues.push('ToolingManifest.json not found — run: a365 develop list-available to see the catalog, then a365 develop add-mcp-servers "<mcpServerName>" (e.g. "mcp_MailTools")');
}

// ── Detect project type (kept for fallback when cache missing) ──────────────

const allFiles     = scanProject(cwd);
const csprojFiles  = filterByName(allFiles, '.csproj');
const tsFiles      = filterByName(allFiles, '.ts', '.js');
const pkgJsonFiles = filterByName(allFiles, 'package.json');
const pyFiles      = filterByName(allFiles, '.py');
const reqFiles     = filterByName(allFiles, 'requirements.txt', 'pyproject.toml');

const isDotnet = csprojFiles.length > 0;
const isNodejs = !isDotnet && pkgJsonFiles.length > 0 && tsFiles.length > 0;
const isPython = !isDotnet && !isNodejs && (pyFiles.length > 0 || reqFiles.length > 0);

if (isPython && cachedLanguage === 'python' && agentStack === 'agentframework' &&
    workiqPreflightOutcome === 'python-af-no-compatible-stable-v3' && manifestAbsentOrEmpty) {
  const requirements = reqFiles.map(f => readText(f).replace(/#.*$/gm, '')).join('\n').toLowerCase().replace(/_/g, '-');
  const adapter = 'microsoft-agents-a365-tooling-extensions-agentframework';
  if (requirements.includes('agent-framework-core') && requirements.includes('agent-framework-openai') &&
      !requirements.includes(adapter) && ![...pythonEnvironments()].some(env => installedPythonVersion(env, adapter)) &&
      !anyFileMatches(pyFiles, /\b(?:add_tool_servers_to_agent|McpToolRegistrationService)\b/)) {
    process.stdout.write(JSON.stringify({
      ok: true, note: 'Phase 0B found no compatible stable v3 Python Agent Framework adapter. WorkIQ was not added.',
    }));
    process.exit(0);
  }
}

// ── Detection cache must exist when a language project is detected ──────────
// Phase 0A Step 1 triage writes .a365-workspace-detection.local.json via
// a365-setup. If we have a language project but no cache, the model skipped
// triage and wired MCP servers against unknown agentStack / authMode.

const hasLanguageProject = isDotnet || isNodejs || isPython;
if (hasLanguageProject && !fs.existsSync(path.join(cwd, '.a365-workspace-detection.local.json'))) {
  issues.push('.a365-workspace-detection.local.json was not written — Phase 0A Step 1 triage was skipped. The skill must run a365-setup (which writes this cache) before any MCP wiring. Re-run /agent365:a365-setup, then re-run /agent365:add-workiq-tools');
}

// ── Check 2: Agent code wiring — framework-scoped when cache present ────────

function toolSetCode(file) {
  // An interface or implementation can declare this API without acquiring a tool set.
  return readText(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ')
    .replace(/\b(?:Value)?Task\s*<\s*(?:[\w.:]+\.)?McpToolSet\s*\??\s*>\s*(?:[\w.:]+\.)?GetMcpToolSetAsync(?=\s*\()/g, ' ');
}

function hasUndisposedToolSet(code) {
  for (const call of code.matchAll(/\bGetMcpToolSetAsync\s*\(/g)) {
    const start = Math.max(...[';', '{', '}'].map(c => code.lastIndexOf(c, call.index))) + 1;
    const prefix = code.slice(start, call.index);
    if (/\bawait\s+using\s*(?:\(\s*)?(?:(?:var|[\w.]+\??)\s+\w+\s*=\s*)?await\s+(?:[\w.]+\s*\.\s*)?$/.test(prefix)) continue;
    const assignment = prefix.match(/\b(\w+)\s*=\s*await\b[^;=]*$/);
    if (!assignment) return true;
    const variable = escapeRegex(assignment[1]);
    const disposal = new RegExp(`\\b(?:await\\s+${variable}\\s*\\??\\.\\s*DisposeAsync\\s*\\(|await\\s+using\\s*\\(\\s*${variable}\\s*\\))`);
    if (!disposal.test(code.slice(call.index))) return true;
  }
  return false;
}

function checkDotnet() {
  const csFiles = filterByName(allFiles, '.cs');
  let expectedSymbols;
  let symbolDescription;
  let expectedPackage;

  if (agentStack === 'semantickernel') {
    expectedSymbols   = ['AddToolServersToAgentAsync'];
    symbolDescription = 'AddToolServersToAgentAsync (Semantic Kernel — Kernel-mutating call, void return)';
    expectedPackage   = 'Microsoft.Agents.A365.Tooling.Extensions.SemanticKernel';
  } else if (agentStack === 'azureaifoundry') {
    expectedSymbols   = ['IMcpToolRegistrationService', 'GetMcpToolsAsync', 'AddToolServersToAgent'];
    symbolDescription = 'IMcpToolRegistrationService reference (best-effort — no published Foundry sample)';
    expectedPackage   = 'Microsoft.Agents.A365.Tooling.Extensions.AzureAIFoundry';
  } else {
    // Default = Agent Framework (also covers "no cached stack" — preserves current behavior)
    expectedSymbols   = ['GetMcpToolSetAsync', 'GetMcpToolsAsync', 'AddToolServersToAgent', 'IMcpToolRegistrationService'];
    symbolDescription = 'GetMcpToolSetAsync, GetMcpToolsAsync or AddToolServersToAgent (Agent Framework)';
    expectedPackage   = 'Microsoft.Agents.A365.Tooling.Extensions.AgentFramework';
  }

  const hasMcpWiring = csFiles.some(f => expectedSymbols.some(sym => fileContains(f, sym)));
  if (!hasMcpWiring) {
    const stackLabel = agentStack ? `.NET ${agentStack}` : '.NET';
    issues.push(`${stackLabel}: No .cs file references ${symbolDescription}`);
  }

  const hasToolingPkg = csprojFiles.some(f => fileContains(f, expectedPackage));
  if (!hasToolingPkg) {
    issues.push(`.NET: ${expectedPackage} not referenced in any .csproj — run: dotnet add package ${expectedPackage}`);
  }

  // 3.x per-turn MCP lifecycle (add-workiq-tools/SKILL.md § 4.0). Foundry needs no extra call.
  if (!dotnetRequiresLifecycle(csprojFiles, allFiles, [expectedPackage, 'Microsoft.Agents.A365.Tooling']) || agentStack === 'azureaifoundry') return;
  if (agentStack === 'semantickernel') {
    if (anyFileContains(csFiles, 'AddToolServersToAgentAsync') && !anyFileContains(csFiles, 'RemoveToolServersAsync')) {
      issues.push('.NET Semantic Kernel (tooling SDK 3.x): AddToolServersToAgentAsync is wired but no .cs file calls RemoveToolServersAsync — register the MCP tools on a per-turn Kernel.Clone() and call await _toolService.RemoveToolServersAsync(kernel) in finally when the turn ends (dotnet-workiq.md § "Semantic Kernel, 3.x — per-turn kernel")');
    }
    return;
  }
  const loadsTools = anyFileContains(csFiles, 'GetMcpToolsAsync') || anyFileMatches(csFiles, /\bAddToolServersToAgent\s*\(/);
  const toolSetCalls = csFiles.filter(f => fileContains(f, 'GetMcpToolSetAsync')).map(toolSetCode)
    .filter(code => /\bGetMcpToolSetAsync\s*\(/.test(code));
  if (toolSetCalls.length === 0) {
    if (loadsTools) {
      issues.push('.NET Agent Framework (tooling SDK 3.x): MCP tools are loaded with GetMcpToolsAsync / AddToolServersToAgent, which never dispose their MCP clients — load them for each turn with await using var mcpTools = await _toolService.GetMcpToolSetAsync(...) in OnMessageAsync (dotnet-workiq.md § "Agent Framework (3.x — per-turn tool set)")');
    }
  } else if (toolSetCalls.some(hasUndisposedToolSet)) {
    issues.push('.NET Agent Framework (tooling SDK 3.x): GetMcpToolSetAsync is called but the McpToolSet is never disposed — use await using var mcpTools = await _toolService.GetMcpToolSetAsync(...) (or DisposeAsync() in finally) so the turn\'s MCP connections close when it ends');
  }
}

function checkNodejs() {
  let extensionImport;
  let stackLabel;

  if (agentStack === 'openai') {
    extensionImport = '@microsoft/agents-a365-tooling-extensions-openai';
    stackLabel = 'Node.js OpenAI';
  } else if (agentStack === 'claude') {
    extensionImport = '@microsoft/agents-a365-tooling-extensions-claude';
    stackLabel = 'Node.js Claude';
  } else if (agentStack === 'langchain') {
    extensionImport = '@microsoft/agents-a365-tooling-extensions-langchain';
    stackLabel = 'Node.js LangChain';
  } else {
    // No cached stack or unrecognized — loose check (current behavior, any extension)
    extensionImport = '@microsoft/agents-a365-tooling-extensions-';
    stackLabel = 'Node.js';
  }

  const hasMcpClient = tsFiles.some(f =>
    fileContains(f, 'addToolServersToAgent') ||
    fileContains(f, 'McpToolRegistrationService')
  );
  if (!hasMcpClient) {
    issues.push(`${stackLabel}: No TS/JS file calls addToolServersToAgent or imports McpToolRegistrationService`);
  }

  const hasExtensionPkg = pkgJsonFiles.some(f => fileContains(f, extensionImport));
  if (!hasExtensionPkg) {
    issues.push(`${stackLabel}: ${extensionImport} package not in package.json — run: npm install ${extensionImport}`);
  }

  // Core package is always required regardless of framework
  const hasCorePkg = pkgJsonFiles.some(f => fileContains(f, '@microsoft/agents-a365-tooling"'));
  if (!hasCorePkg) {
    issues.push('Node.js: @microsoft/agents-a365-tooling (core) not in package.json — run: npm install @microsoft/agents-a365-tooling');
  }

  // 3.x per-turn MCP lifecycle (add-workiq-tools/SKILL.md § 4.0). The Claude extension has no
  // closeToolServers — it closes the connection it lists tools with before returning.
  if (agentStack !== 'openai' && agentStack !== 'langchain') return;
  if (!nodeRequiresLifecycle(pkgJsonFiles, [extensionImport, '@microsoft/agents-a365-tooling'])) return;
  if (anyFileContains(tsFiles, 'addToolServersToAgent') && !anyFileContains(tsFiles, 'closeToolServers')) {
    issues.push(`${stackLabel} (tooling SDK 3.x): addToolServersToAgent is wired but no TS/JS file calls closeToolServers — build the agent for each turn, give the Client a close() that calls toolService.closeToolServers(agent), and call await client.close() in finally in every handler that calls getClient (nodejs-workiq.md § "${agentStack === 'openai' ? 'OpenAI Agents SDK' : 'LangChain'} — Wiring (3.x — per-turn lifecycle)")`);
  }
}

function checkPython() {
  // Symbol is the same (add_tool_servers_to_agent) across all Python extensions —
  // the difference is the extension package name. SK and Foundry are best-effort
  // (no published sample) so use looser symbol checks.
  let expectedPackage;
  let stackLabel;
  let looseSymbolOnly = false;

  if (agentStack === 'agentframework') {
    expectedPackage = 'microsoft-agents-a365-tooling-extensions-agentframework';
    stackLabel = 'Python Agent Framework';
  } else if (agentStack === 'openai') {
    expectedPackage = 'microsoft-agents-a365-tooling-extensions-openai';
    stackLabel = 'Python OpenAI';
  } else if (agentStack === 'googleadk') {
    expectedPackage = 'microsoft-agents-a365-tooling-extensions-googleadk';
    stackLabel = 'Python Google ADK';
  } else if (agentStack === 'semantickernel') {
    expectedPackage = 'microsoft-agents-a365-tooling-extensions-semantickernel';
    stackLabel = 'Python Semantic Kernel (best-effort)';
    looseSymbolOnly = true;
  } else if (agentStack === 'azureaifoundry') {
    expectedPackage = 'microsoft-agents-a365-tooling-extensions-azureaifoundry';
    stackLabel = 'Python Azure AI Foundry (best-effort)';
    looseSymbolOnly = true;
  } else {
    // No cached stack — preserve current loose behavior: just check core tooling
    expectedPackage = 'microsoft-agents-a365-tooling';
    stackLabel = 'Python';
    looseSymbolOnly = true;
  }

  if (!looseSymbolOnly) {
    const hasMcpWiring = pyFiles.some(f =>
      fileContains(f, 'add_tool_servers_to_agent') ||
      fileContains(f, 'McpToolRegistrationService')
    );
    if (!hasMcpWiring) {
      issues.push(`${stackLabel}: No .py file calls add_tool_servers_to_agent or imports McpToolRegistrationService`);
    }
  } else {
    // Best-effort: at least require some tooling reference
    const hasAnyToolingRef = pyFiles.some(f =>
      fileContains(f, 'microsoft_agents_a365') ||
      fileContains(f, 'McpToolRegistrationService') ||
      fileContains(f, 'add_tool_servers_to_agent')
    );
    if (!hasAnyToolingRef) {
      issues.push(`${stackLabel}: No .py file references microsoft_agents_a365.tooling or McpToolRegistrationService`);
    }
  }

  const expectedPackageUnderscore = expectedPackage.replace(/-/g, '_');
  const hasExtensionPkg = reqFiles.some(f =>
    fileContains(f, expectedPackage) ||
    fileContains(f, expectedPackageUnderscore)
  );
  if (!hasExtensionPkg) {
    issues.push(`${stackLabel}: ${expectedPackage} not in requirements.txt or pyproject.toml — append it (pip install does NOT update those files)`);
  }

  // 3.x per-turn MCP lifecycle (add-workiq-tools/SKILL.md § 4.0): a new service per turn and
  // its cleanup method in finally. Foundry has no generated wiring.
  const cleanupByStack = {
    agentframework: { regex: /\.cleanup\(\s*\)/, name: 'cleanup()' },
    openai:         { regex: /\.cleanup_all_servers\(\s*\)/, name: 'cleanup_all_servers()' },
    googleadk:      { regex: /\.cleanup\(\s*\)/, name: 'cleanup()' },
  };
  const cleanup = cleanupByStack[agentStack];
  if (!cleanup || !anyFileContains(pyFiles, 'add_tool_servers_to_agent')) return;
  // Google ADK Path B copies the sample's own mcp_tool_registration_service.py, which keeps
  // the sample's lifecycle — the 3.x gate applies to the PyPI extension only.
  if (agentStack === 'googleadk' && filterByName(pyFiles, 'mcp_tool_registration_service.py').length > 0) return;
  if (!pythonRequiresLifecycle(reqFiles, [expectedPackage, 'microsoft-agents-a365-tooling'])) return;
  if (!anyFileMatches(pyFiles, cleanup.regex)) {
    issues.push(`${stackLabel} (tooling SDK 3.x): add_tool_servers_to_agent is wired but no .py file calls ${cleanup.name} — create McpToolRegistrationService() for each turn and await tool_service.${cleanup.name} in finally when the turn ends (python-workiq.md § "SDK version gate")`);
  }
  if (agentStack === 'agentframework' && anyFileMatches(pyFiles, /^\s*(?:self\.)?mcp_servers_initialized\s*(?::[^#=\n]+)?=(?!=)/m)) {
    issues.push(`${stackLabel} (tooling SDK 3.x): mcp_servers_initialized means MCP tools are set up once and reused across turns and users — set them up for every turn on a per-turn service and remove the flag (python-workiq.md § "Python Agent Framework — Wiring (3.x — per-turn lifecycle)")`);
  }
}

if (isDotnet) checkDotnet();
if (isNodejs) checkNodejs();
if (isPython) checkPython();

// ── Check 2a: Phase 4.5 (Word @mention) was not silently skipped ────────────
// Phase 4.5 of add-workiq-tools/SKILL.md has two gates:
//   Gate 1 — programmingLanguage = NodeJS AND agentStack = LangChain
//   Gate 2 — mcp_WordServer present in ToolingManifest.json
// When BOTH pass, the skill MUST surface the Word @mention offer to the user
// and either wire the handler (yes branch) or explicitly record "user declined"
// (no branch). The SKILL.md text is advisory — this validator turns it into a
// hard session-end failure, so a model that silently jumps from Phase 4 to
// Phase 5 (instead of falling through to Phase 4.5) can't get away with it.
//
// The "yes" branch writes three distinctive symbols into src/**/*.ts:
//   - `WpxComment` — the case NotificationType.WpxComment branch
//   - `proactive` — the AgentApplication super({ proactive: {} }) option
//   - `userKeyToConversationId` — the per-user proactive conversation index
// All three are required by Phase 4.5; missing any one is strong evidence the
// gates were never run.

if (cachedLanguage === 'nodejs' && agentStack === 'langchain' && manifestHasWordServer && !wordMentionDeclined) {
  const hasWpxComment   = anyFileContains(tsFiles, 'WpxComment');
  const hasProactive    = anyFileContains(tsFiles, 'proactive');
  const hasUserKeyIndex = anyFileContains(tsFiles, 'userKeyToConversationId');
  if (!hasWpxComment || !hasProactive || !hasUserKeyIndex) {
    const missing = [
      !hasWpxComment   && 'WpxComment notification branch',
      !hasProactive    && 'proactive: {} in AgentApplication super()',
      !hasUserKeyIndex && 'userKeyToConversationId Map',
    ].filter(Boolean).join('; ');
    issues.push(
      'Phase 4.5 (Word @mention) was silently skipped: ToolingManifest.json contains mcp_WordServer ' +
      'AND the cached stack is Node.js LangChain — both gates pass, so the @mention offer was required. ' +
      'Missing wiring: ' + missing + '. Either re-enter Phase 4.5 and wire the @mention handler (per ' +
      'nodejs-workiq.md § "Word @mention notification handling"), OR — if the user explicitly declined ' +
      'the offer in this session — merge {"wordMentionDeclined": true} into ' +
      '.a365-workspace-detection.local.json so this check honours their choice on re-runs'
    );
  }
}

// ── Check 2b: WorkIQ did not clobber observability ──────────────────────────
// If the project has the observability entry-point call, the handler-side
// anchors (BaggageBuilder, InvokeAgentScope) MUST also still be present.
// Their absence after this skill ran is strong evidence Phase 4's Edit used
// a too-broad old_string and overwrote the observability wrapping. The
// "preserve-observability" rule in Phase 4 of add-workiq-tools/SKILL.md is
// what this check enforces.

function checkObsPreservation() {
  if (isDotnet) {
    const csFilesForObs = filterByName(allFiles, '.cs');
    const hasObsEntry = anyFileContains(csFilesForObs, 'UseMicrosoftOpenTelemetry') ||
                        anyFileContains(csFilesForObs, 'AddA365Tracing');
    if (!hasObsEntry) return; // observability never wired — nothing to preserve
    const hasHandlerAnchor = anyFileContains(csFilesForObs, 'BaggageBuilder') ||
                             anyFileContains(csFilesForObs, 'BaggageTurnMiddleware') ||
                             anyFileContains(csFilesForObs, 'InvokeAgentScope');
    if (!hasHandlerAnchor) {
      issues.push('Observability entry-point (UseMicrosoftOpenTelemetry / AddA365Tracing) is present in Program.cs but no .cs file has BaggageBuilder, BaggageTurnMiddleware, or InvokeAgentScope.Start — WorkIQ Phase 4 likely clobbered the observability wrapping in OnMessageAsync. Restore the BaggageBuilder + InvokeAgentScope using-scopes before ending the session');
    }
  }
  if (isNodejs) {
    const hasObsEntry = anyFileContains(tsFiles, 'useMicrosoftOpenTelemetry');
    if (!hasObsEntry) return;
    const hasHandlerAnchor = anyFileContains(tsFiles, 'BaggageBuilder') ||
                             anyFileContains(tsFiles, 'BaggageBuilderUtils') ||
                             anyFileContains(tsFiles, 'InvokeAgentScope') ||
                             anyFileContains(tsFiles, 'InferenceScope') ||
                             anyFileContains(tsFiles, 'configureA365Hosting');
    if (!hasHandlerAnchor) {
      issues.push('Observability entry-point (useMicrosoftOpenTelemetry) is present in src/ but no TS/JS file has BaggageBuilder, BaggageBuilderUtils, InvokeAgentScope, InferenceScope, or configureA365Hosting — WorkIQ Phase 4 likely clobbered the observability wrapping in the message handler or client wrapper. Restore the baggage scope + scope.start blocks before ending the session');
    }
  }
  if (isPython) {
    const hasObsEntry = anyFileContains(pyFiles, 'use_microsoft_opentelemetry');
    if (!hasObsEntry) return;
    const hasHandlerAnchor = anyFileContains(pyFiles, 'BaggageBuilder') ||
                             anyFileContains(pyFiles, 'populate_baggage') ||
                             anyFileContains(pyFiles, 'InvokeAgentScope') ||
                             anyFileContains(pyFiles, 'InferenceScope');
    if (!hasHandlerAnchor) {
      issues.push('Observability entry-point (use_microsoft_opentelemetry) is present but no .py file has BaggageBuilder, populate_baggage, InvokeAgentScope, or InferenceScope — WorkIQ Phase 4 likely clobbered the observability wrapping in process_user_message. Restore the with builder.build(): scope and InvokeAgentScope.start before ending the session');
    }
  }
}

checkObsPreservation();

// ── Check 3: a365 develop list-configured shows WorkIQ servers ──────────────
// (best-effort — skip if a365 CLI not installed or not authenticated)

const a365Version = process.env.VALIDATE_SKIP_EXEC ? '' : runCmd('a365 --version');
if (a365Version) {
  const configured = runCmd('a365 develop list-configured');
  if (configured && configured.trim()) {
    const hasWorkIQInCli = configured.toLowerCase().includes('workiq') ||
                           configured.toLowerCase().includes('work iq') ||
                           configured.toLowerCase().includes('mail') ||
                           configured.toLowerCase().includes('calendar') ||
                           configured.toLowerCase().includes('teams') ||
                           configured.toLowerCase().includes('sharepoint');
    if (!hasWorkIQInCli && !issues.some(i => i.includes('ToolingManifest'))) {
      console.warn('[validate-add-workiq-tools] Warning: a365 develop list-configured did not show WorkIQ servers');
    }
  }
}

// ── Build check ─────────────────────────────────────────────────────────────

function runBuild(cmd, timeoutMs) {
  try {
    const out = execSync(cmd, { cwd, timeout: timeoutMs, stdio: 'pipe' }).toString();
    return { ok: true, output: out };
  } catch (e) {
    const out = [(e.stdout || '').toString(), (e.stderr || '').toString()].join('\n').trim();
    return { ok: false, output: out.slice(0, 400) };
  }
}

if (!process.env.VALIDATE_SKIP_EXEC) {
  if (isDotnet) {
    const result = runBuild('dotnet build --no-restore -v minimal', 25000);
    if (!result.ok || !result.output.includes('Build succeeded')) {
      issues.push('dotnet build --no-restore failed — fix compilation errors before ending the session');
    }
  } else if (isNodejs) {
    const result = runBuild('npx tsc --noEmit', 15000);
    if (!result.ok) {
      issues.push('TypeScript compilation failed (tsc --noEmit) — fix errors before ending the session');
    }
  }
}
// Python has no compilation step.

// ── Result ──────────────────────────────────────────────────────────────────

if (issues.length > 0) {
  process.stdout.write(JSON.stringify({ ok: false, reason: issues.join('; ') }));
  process.exit(1);
} else {
  process.stdout.write(JSON.stringify({ ok: true }));
  process.exit(0);
}
