# CodexianM

CodexianM is a desktop-only Obsidian plugin that wraps your authenticated Codex CLI session. It is built for users who want an ObsidianCode-like agent sidebar, but powered by Codex instead of Claude Code.

Core chat and visual generation are routed through Codex CLI. CodexianM does **not** require an OpenAI API key for normal use.

## Current Repository

Latest source version: **0.2.18**

Repository URL:

```text
https://github.com/hyunsdaddy-moon/codexianm
```

## 설치 방법

### Codex 또는 Antigravity로 설치

Codex나 Antigravity가 로컬 파일과 Obsidian vault에 접근할 수 있다면 아래처럼 요청할 수 있습니다.

```text
hyunsdaddy-moon/codexianm

이 플러그인을 내 Obsidian vault에 설치하고 활성화해줘.
```

Codex/Antigravity는 GitHub 저장소에서 플러그인 파일을 받아 `.obsidian/plugins/codexianm/` 폴더에 설치하고, 필요하면 Obsidian에서 플러그인을 활성화합니다.

이 방법은 로컬 파일 접근 권한이 있는 AI 작업 환경에서 사용하는 방법입니다. 일반 사용자는 BRAT 설치나 수동 설치 방법을 사용하면 됩니다.

### BRAT로 설치

1. Obsidian Community Plugins에서 **Obsidian42 - BRAT**을 설치합니다.
2. BRAT 설정을 엽니다.
3. **Add Beta Plugin**을 클릭합니다.
4. 아래 저장소 URL을 붙여넣습니다.

```text
https://github.com/hyunsdaddy-moon/codexianm
```

5. Obsidian Community Plugins에서 **CodexianM**을 활성화합니다.

BRAT 설치에는 `main.js`, `manifest.json`, `styles.css`가 포함된 GitHub Release가 필요합니다. 아직 Release가 없다면 Codex/Antigravity 설치나 수동 설치를 사용하세요.

### 수동 설치

1. 저장소를 다운로드하거나 clone합니다.
2. `npm install`을 실행합니다.
3. `npm run build`를 실행합니다.
4. `main.js`, `manifest.json`, `styles.css` 파일을 vault의 `.obsidian/plugins/codexianm/` 폴더에 복사합니다.
5. Obsidian을 다시 열거나 새로고침한 뒤 **CodexianM**을 활성화합니다.

## 사용 방법

- Obsidian에서 CodexianM 사이드바를 엽니다.
- Codex CLI가 설치되어 있고 로그인되어 있는지 확인합니다.
- 노트를 열면 현재 노트, 선택한 텍스트, 고정한 노트를 Codex 컨텍스트로 보낼 수 있습니다.
- 이미지 버튼을 눌러 현재 노트에서 PNG 또는 SVG 시각 자료를 만들 수 있습니다.
- **Build Memory Map**으로 vault 색인을 만든 뒤 **Find Context**로 관련 노트를 찾을 수 있습니다.
- 설정에서 모델, reasoning effort, 권한 모드, 미디어 폴더, 환경 변수를 조정할 수 있습니다.

## Installation

### Install With Codex or Antigravity

If Codex or Antigravity can access your local files and Obsidian vault, you can ask it like this:

```text
hyunsdaddy-moon/codexianm

Install this plugin into my Obsidian vault and enable it.
```

Codex/Antigravity can download the plugin files from the GitHub repository, install them into `.obsidian/plugins/codexianm/`, and enable the plugin in Obsidian when needed.

This method is for AI work environments that have local file access. General users should use BRAT installation or manual installation.

### Install With BRAT

1. Install **Obsidian42 - BRAT** from Obsidian Community Plugins.
2. Open BRAT settings.
3. Click **Add Beta Plugin**.
4. Paste this repository URL.

```text
https://github.com/hyunsdaddy-moon/codexianm
```

5. Enable **CodexianM** in Obsidian Community Plugins.

BRAT installation requires a GitHub Release that includes `main.js`, `manifest.json`, and `styles.css`. If no release is available yet, use Codex/Antigravity installation or manual installation.

### Manual Installation

1. Download or clone the repository.
2. Run `npm install`.
3. Run `npm run build`.
4. Copy `main.js`, `manifest.json`, and `styles.css` into `.obsidian/plugins/codexianm/` inside your vault.
5. Reload or reopen Obsidian, then enable **CodexianM**.

## Usage

- Open the CodexianM sidebar in Obsidian.
- Make sure Codex CLI is installed and authenticated.
- Open a note to send the current note, selected text, and pinned notes as Codex context.
- Use the image button to create PNG or SVG visual assets from the current note.
- Run **Build Memory Map** to index your vault, then use **Find Context** to discover related notes.
- Use settings to configure the model, reasoning effort, permission mode, media folder, and environment variables.

## What It Does

- **Codex sidebar in Obsidian**: Chat with Codex from a native sidebar using an ObsidianCode-style interface.
- **Automatic note context**: The active note, selected text, and pinned notes can be sent to Codex automatically.
- **Pinned and dismissible note chips**: Pin important notes with `+` or remove noisy notes with `x`.
- **Memory Map**: Build a local vault index, find related notes, and add them to context with clear hover reasons.
- **Visible Codex work timeline**: Codex CLI progress lines are shown as a step-by-step timeline while the final answer is being generated.
- **Slash command menu**: Type `/` to open a scrollable Codex-style command menu.
- **Model selector**: Includes `gpt-5.5`, `gpt-5.4`, and fallback Codex model options. Settings still allow manual model IDs.
- **Windows-aware Codex launch**: Avoids known `codex.cmd` spawn issues by running the Codex Node entrypoint directly when needed.
- **Permission modes**: Review, Auto, and Yolo map to Codex sandbox behavior.
- **Obsidian appearance-aware text**: Chat and composer text follow your Obsidian font, size, and line-height settings.

## Visual Generation

CodexianM can generate and embed PNG or SVG visual assets from the current note.

Supported visual types:

- Infographic
- Poster
- Cartoon / storyboard
- Concept art
- Diagram illustration
- YouTube thumbnail
- Profile / avatar
- Product marketing
- E-commerce hero image
- UI / app mockup

Flow:

1. Open a note.
2. Click the image button in the CodexianM sidebar.
3. Choose `PNG via Codex image generation` or `SVG via Codex code generation`.
4. Choose a visual format.
5. CodexianM analyzes the note and drafts a production-ready image prompt.
6. Review or edit the prompt.
7. CodexianM generates the asset and embeds it into the note.

Important details:

- PNG generation uses Codex CLI built-in `image_generation`.
- SVG generation uses Codex CLI to write a text-safe SVG file.
- Generated assets are saved to the configured media folder.
- Embeds are inserted below YAML frontmatter/properties so Obsidian properties stay valid.
- Korean text guidance is included to reduce garbled labels.
- Prompt drafting uses GPT Image 2-style recipes: `subject`, `composition`, `style`, `environment`, `lighting`, `typography`, `details`, and `aspect_ratio`.
- The progress modal shows Codex CLI steps while prompts and image files are being generated, copied, verified, and embedded.

## One-Click Setup Helpers

Open Obsidian Settings → Community plugins → CodexianM.

CodexianM settings include:

- **Run diagnostics**: Check whether Obsidian can find `codex`, `npm`, `node`, `git`, and `omx`.
- **Install / update Codex + OMX**: Installs `@openai/codex` and `oh-my-codex`, then runs `omx setup` and `omx doctor`.
- **Update Codex CLI**: Runs `npm install -g @openai/codex@latest`.
- **Enable image generation**: Runs `codex features enable image_generation`.
- **Install / update Obsidian Skills**: Installs [`kepano/obsidian-skills`](https://github.com/kepano/obsidian-skills) into `~/.codex/skills`.

`obsidian-skills` is not an Obsidian community plugin. It is an Agent Skills repository that teaches Codex CLI about Obsidian Markdown, Bases, JSON Canvas, Obsidian CLI workflows, and Defuddle web extraction.

## Requirements

- Obsidian desktop.
- Node.js 20+.
- Git, for one-click Obsidian Skills installation.
- OpenAI Codex CLI installed and authenticated.
- A recent Codex CLI with `image_generation` enabled for PNG visual generation.
- Optional: oh-my-codex for advanced OMX workflows.

Recommended CLI setup:

```bash
npm install -g @openai/codex oh-my-codex
codex login
codex features enable image_generation
omx setup
omx doctor
```

Platform notes:

- **macOS**: CodexianM auto-detects Homebrew, npm, and NVM Codex paths such as `/opt/homebrew/bin/codex`.
- **Windows**: CodexianM auto-detects npm paths such as `%APPDATA%\npm\codex.cmd`. When this `.cmd` wrapper causes Node spawn issues, CodexianM runs the underlying `@openai/codex/bin/codex.js` entrypoint through `node`.
- **Windows PowerShell**: Recommended for manual setup commands.
- **Windows WSL**: Still a practical fallback for advanced OMX/team workflows if native Windows terminal tooling is unstable.

## Note Context Workflow

CodexianM is designed to make Obsidian notes feel native inside Codex CLI:

- Open a note and CodexianM detects it automatically.
- Use the pin icon to keep a note attached while switching files.
- Use `x` to exclude a note when you want a note-independent conversation.
- Run `CodexianM: Attach current note to chat` from Obsidian commands or bind it to a hotkey.
- Ask Codex normally; CodexianM sends the selected note context through Codex CLI.

## Memory Map

Memory Map is a local, API-free way to find relevant notes in your vault.

User flow:

1. Click **Build Memory Map** once to index the vault locally.
2. Open any note.
3. Click **Find Context**.
4. CodexianM recommends related notes with clear reasons.
5. Add useful notes to CodexianM context with `+`.

Memory Map uses note titles, tags, links, backlinks, headings, keywords, folders, modified times, URL-noise filtering, and BM25-style term scoring.

Memory Map data is saved locally in the vault:

```text
.codexian/memory/index.json
```

Available commands:

- `CodexianM: Build Memory Map`
- `CodexianM: Find related notes for current note`

## Configuration

Open Obsidian Settings → Community plugins → CodexianM.

- Set `Codex CLI path` only if auto-detection fails.
- Add `PATH` under environment variables only if Obsidian cannot find `codex`, `npm`, `git`, or `omx`.
- On Windows, `Codex CLI path` may point to `codex.cmd`; CodexianM will internally prefer the matching `codex.js` entrypoint when available.
- On macOS/Linux, CodexianM keeps the normal executable path and does not use the Windows `.cmd` workaround.
- Choose your Codex model and reasoning effort.
- Use `Review` permission mode until you trust the current vault workflow.
- Configure the media folder for generated visual assets.

## Development

```bash
npm install
npm run build
```

Manual install for local development:

```text
<vault>/.obsidian/plugins/codexianm/
  main.js
  manifest.json
  styles.css
```

Then enable **CodexianM** in Obsidian settings.

## Release Workflow

This repository includes a GitHub Actions workflow that builds and uploads BRAT assets when a tag matching the manifest version is pushed.

Example:

```bash
git tag <manifest-version>
git push origin <manifest-version>
```

## Security Notes

- Review mode is the safest default.
- Auto mode maps to Codex full-auto behavior.
- Yolo mode maps to Codex's dangerous bypass mode and should only be used in trusted, backed-up vaults.
- One-click installers show command previews and log setup output.
- Visual generation edits the current note only after the asset file exists.

## Project Status

CodexianM is in active MVP development. Current focus areas:

- Better Codex CLI parity with interactive slash commands.
- More robust visual generation workflows.
- Optional embedding-based Memory Map ranking.
- Deeper tool-call rendering and diff previews.
- Long-term conversation persistence.
