<div align="center">

<img src="./docs/logo.svg" alt="Zorvex Logo" width="96" height="96" />

# Zorvex

**Terminal-Native AI Coding Agent**

```text
  ███████╗
  ╚══███╔╝
    ███╔╝    Z O R V E X
   ███╔╝     Build · Plan · Diff · Remember
  ███████╗
  ╚══════╝
```

**Code directly from your terminal with any model, full codebase awareness, live diffs, and persistent project memory.**

[![Node.js 18+](https://img.shields.io/badge/node-%3E%3D18.0.0-22D3EE?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict-818CF8?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-34D399?style=flat-square)](./LICENSE)
[![CI](https://github.com/chellamuthukumar001/Zorvex-CLI/actions/workflows/ci.yml/badge.svg)](https://github.com/chellamuthukumar001/Zorvex-CLI/actions/workflows/ci.yml)

[Quick Start](#quick-start) · [Providers](#providers--bring-your-own-key) · [Modes & Safety](#agents-modes--safety) · [Memory & MCP](#persistent-memory--mcp) · [Deploy to Vercel](#vercel-deployment-for-installers)

</div>

---

## Why Zorvex?

Most AI coding tools lock you into one vendor or hide edits behind opaque prompts. **Zorvex** is built to feel fast, transparent, and controllable inside any terminal:

- **Bring Any Key, Fetch Models Live**: Paste an **OpenRouter** key and Zorvex pulls live models, context windows, and pricing automatically — or connect **Anthropic**, **OpenAI**, **Google Gemini**, or any **Custom OpenAI-Compatible** server (Ollama, vLLM, LM Studio, LiteLLM) right inside the TUI.
- **Full-Screen Terminal UX**: Built with React + Ink, featuring live token & reasoning streaming, syntax-highlighted markdown, width-adaptive **unified / side-by-side diffs**, and 3 themes (`zorvex-dark`, `zorvex-light`, `terminal`).
- **Safe by Design**: Every file path is confined to your project root (blocking `../` traversal and symlink escapes), `.env` / private keys are protected by default, dangerous shell commands require explicit confirmation, and `/undo` reverts file snapshots cleanly.
- **Remembers Your Repo**: `ZORVEX.md` (via `/init`), `AGENTS.md`, and deduplicated `.zorvex/memory/*.md` notes carry project conventions and verified commands across sessions.

---

## Install

> **Prerequisite:** [Node.js 18+](https://nodejs.org/)

### npm (Recommended)
```bash
npm install -g zorvex
```

### macOS / Linux
```bash
curl -fsSL https://zorvex-cli.vercel.app/install | bash
```

### Windows (PowerShell)
```powershell
irm https://zorvex-cli.vercel.app/install.ps1 | iex
```

### Zero-Install Fallback
```bash
npx zorvex
```

---

## Quick Start

> ![Zorvex TUI Demo](./docs/demo-placeholder.gif)
> *Demo placeholder — First-run onboarding, `@file` attachment, side-by-side diff approval, and test verification.*

Launch Zorvex inside any project directory:

```bash
cd /path/to/your/project
zorvex
# or target another directory directly:
zorvex /path/to/your/project
```

On first launch, Zorvex walks you through:
1. Selecting a provider (**OpenRouter**, **Anthropic**, **OpenAI**, **Google Gemini**, or **Custom OpenAI-Compatible**).
2. Pasting your API key (masked input — never printed or logged).
3. Searching/picking a default model and running a quick validation check.

### Headless & Pipe Mode
```bash
# Single non-interactive coding task
zorvex -p "fix the failing unit test"

# Structured JSON output for CI or scripts
zorvex -p "audit src/agent/loop.ts for edge cases" --output json

# Pipe git diff or logs straight into Zorvex
git diff | zorvex -p "review these changes for regressions"
```

---

## Providers & Bring Your Own Key

| Provider | Key Env Variable | Highlights |
| --- | --- | --- |
| **OpenRouter** | `OPENROUTER_API_KEY` | Live `/api/v1/models` fetch & pricing (`qwen/qwen3-coder`, `anthropic/claude-sonnet-4`, `deepseek/deepseek-chat-v3-0324`, `google/gemini-2.5-flash`, `:free` models) |
| **Anthropic** | `ANTHROPIC_API_KEY` | Claude Sonnet 4, Claude 3.7 Sonnet, Claude 3.5 Haiku |
| **OpenAI** | `OPENAI_API_KEY` | GPT-4.1, GPT-4.1 mini, o4-mini |
| **Google Gemini** | `GEMINI_API_KEY` | Gemini 2.5 Pro, Gemini 2.5 Flash |
| **Custom OpenAI-Compatible** | `ZORVEX_CUSTOM_API_KEY` | Any local/self-hosted endpoint (`baseUrl` + key + model configured directly in TUI) |

**Key Lookup Order:** `CLI flag (-k / --api-key)` → `Environment Variable` → `Saved Credentials` (OS keychain via optional `keytar`, or `0600` file via `env-paths`).

---

## Commands & Shortcuts

### CLI Commands
```bash
zorvex [projectPath]     # Start interactive TUI
zorvex login             # Configure provider, API key, and default model
zorvex logout            # Delete saved API keys
zorvex config            # Show merged settings and masked key status
zorvex models            # List models from the active provider
zorvex serve             # Start HTTP/SSE server for remote attachment
zorvex attach <url>      # Attach to a remote Zorvex server
zorvex --continue        # Resume the most recent session in this project
zorvex --resume          # Pick from saved sessions
```

### TUI Slash Commands & Keys
| Input | Action |
| --- | --- |
| `Tab` | Switch between **BUILD** (full tools) and **PLAN** (read-only) modes |
| `Esc` / `Ctrl+C` | Cancel the current generation or tool execution |
| `PgUp` / `PgDn` | Scroll conversation history (`Ctrl+U` / `Ctrl+D` also supported) |
| `@path/to/file` | Attach a project file inline; paste or drag image paths for vision models |
| `/init` | Scan the repository and generate `ZORVEX.md` |
| `/model [id]` | List available models or switch models live |
| `/agent [build\|plan]` | Switch agent mode |
| `/orchestrate <goal>` | Break a large goal into work units, run sub-agents, and verify |
| `/undo` | Revert the agent's last file edit or write snapshot |
| `/compact` | Compact older conversation turns and distill learnings to memory |
| `/memory` | View or append to `.zorvex/memory/*.md` |
| `/cost` | Show session input/output tokens and estimated USD cost |
| `/theme [name]` | Switch live between `zorvex-dark`, `zorvex-light`, and `terminal` |
| `/clear` · `/exit` | Clear history or save session & quit |

---

## Agents, Modes & Safety

- **Agent Modes**:
  - **Build** (default): Full tool access (`list_dir`, `read_file`, `write_file`, `edit_file`, `glob`, `grep`, `run_command`, `git_status`, `git_diff`, `git_commit`, `web_fetch`, `todo`, `memory`, plus MCP tools).
  - **Plan**: Strictly read-only exploration and step-by-step architectural planning.
- **Permission Modes**:
  - `default` — Shows colored diffs before edits and asks before shell commands (`[y]` approve once, `[a]` always allow pattern, `[n]` deny).
  - `acceptEdits` (`--accept-edits`) — Auto-approves edits inside the project root; still prompts for shell commands and commits.
  - `plan` — Blocks all mutations.
  - `auto` (`--auto` / `--yolo`) — Auto-approves non-dangerous actions with a visible warning banner.
- **Built-in Guardrails**:
  - Project-root confinement with symlink escape detection.
  - Blocks `.env`, `.env.*` (allowing `.env.example`/`.sample`/`.template`), `*.pem`, `*.key`, and `~/.ssh` unless `--allow-sensitive` is passed.
  - Dangerous command detection (`rm -rf /`, `git push --force ... main`, `curl | sh`, `irm | iex`, etc.) always prompts for explicit confirmation.

---

## Settings Hierarchy

Merged from highest to lowest priority:

1. **CLI flags** (`--model`, `--provider`, `--theme`, `--permission-mode`, etc.)
2. **`.zorvex/settings.local.json`** (project-local, automatically gitignored)
3. **`.zorvex/settings.json`** (project-shared)
4. **`~/.zorvex/settings.json`** (user-global)

```json
{
  "provider": "openrouter",
  "model": "qwen/qwen3-coder",
  "theme": "zorvex-dark",
  "permissionMode": "default",
  "diffStyle": "auto",
  "allowedCommandPatterns": ["npm test*", "git status"],
  "deniedCommandPatterns": ["git push --force*"],
  "mcpServers": {}
}
```

---

## Persistent Memory & MCP

- **Project Instructions**: `ZORVEX.md` and `AGENTS.md` are automatically injected into the system prompt on startup.
- **Project Memory (`.zorvex/memory/*.md`)**: Stores deduplicated markdown notes across `project.md`, `conventions.md`, `commands.md`, and `decisions.md`, updated via the `memory` tool and distilled automatically on `/compact` and session exit.
- **MCP Servers**: Add stdio or HTTP MCP servers under `mcpServers` in settings:
  ```json
  {
    "mcpServers": {
      "filesystem": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
      }
    }
  }
  ```

---

## Vercel Deployment (for Installers)

This repository includes [vercel.json](./vercel.json) and a static [public/](./public/) directory (`index.html`, `install.sh`, `install.ps1`) ready for zero-config deployment on Vercel:

1. Import `chellamuthukumar001/Zorvex-CLI` in [Vercel](https://vercel.com/new) and deploy (Vercel uses `vercel.json` automatically: `outputDirectory: "public"`, rewriting `/install` → `/install.sh` as `text/plain`).
2. Publish the CLI package to npm (`npm publish --access public`) so `install.sh` and `install.ps1` can install `zorvex` globally.
3. Ensure **Vercel Deployment Protection** is disabled for your production URL so `curl` and `irm` can fetch the scripts directly.

---

## Troubleshooting & Terminal Compatibility

- **Colors look off or low-contrast**: Run `/theme terminal` to inherit your terminal's ANSI palette, or `/theme zorvex-light`.
- **Windows terminals**: Use Windows Terminal or VS Code's integrated terminal with UTF-8 (`chcp 65001`) for best box-drawing and spinner rendering.
- **Optional keychain**: `keytar` is an optional dependency; if native compilation is unavailable on your OS, Zorvex falls back seamlessly to a `0600` credentials file.

---

## Contributing & Security

- See [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md).
- License: [MIT](./LICENSE).
