import { addIcon, MarkdownView, Notice, Plugin, type TFile } from 'obsidian';

import { CodexProvider } from './core/agent/CodexProvider';
import { findCodexCli } from './core/codex/CodexCliResolver';
import { draftVisualPrompt, generateVisualAsset } from './core/images/VisualAssetService';
import { buildImagePrompt } from './core/images/ImagePromptBuilder';
import { MemoryMapService } from './core/memory/MemoryMapService';
import { buildProcessEnv } from './core/settings/env';
import type { CodexianSettings, MemoryMapResult } from './core/types';
import { DEFAULT_SETTINGS } from './core/types';
import { CodexianView, VIEW_TYPE_CODEXIAN } from './ui/CodexianView';
import { ImageGenerationModal } from './ui/modals/ImageGenerationModal';
import { VisualGenerationProgressModal } from './ui/modals/VisualGenerationProgressModal';
import { VisualPromptPreviewModal } from './ui/modals/VisualPromptPreviewModal';
import { CodexianSettingsTab } from './ui/settings/CodexianSettingsTab';

export const CODEXIANM_ICON_ID = 'codexianm-cloud';
export const CODEXIANM_ICON_SVG = `
<defs>
  <linearGradient id="codexianm-cloud-gradient" x1="20" y1="18" x2="82" y2="78" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#A98CFF"/>
    <stop offset="0.45" stop-color="#5D78FF"/>
    <stop offset="1" stop-color="#0A63FF"/>
  </linearGradient>
</defs>
<g transform="matrix(5 0 0 5 -10 0)">
  <path fill="url(#codexianm-cloud-gradient)" d="M7.3 17.2c-2.45 0-4.42-1.78-4.42-4.02 0-1.92 1.42-3.56 3.34-3.91C6.92 6.7 9.22 4.8 11.94 4.8c2.18 0 4.05 1.15 5.1 2.91h.32c2.1 0 3.76 1.66 3.76 3.79 0 3.13-2.48 5.7-5.58 5.7H7.3Z"/>
  <path fill="#0751D7" opacity=".34" d="M8.08 15.46h7.74c1.69 0 3.12-.82 3.85-2.08-.55 2.18-2.57 3.82-5.02 3.82H7.3c-2.45 0-4.42-1.78-4.42-4.02 0-.21.02-.42.05-.62.58 1.7 2.47 2.9 5.15 2.9Z"/>
</g>`;

interface ActiveNoteContext {
  file: TFile;
  path: string;
  content: string;
  selection?: string;
  pinnedNotes: Array<{ path: string; content: string }>;
}

export default class CodexianPlugin extends Plugin {
  settings: CodexianSettings;
  agent: CodexProvider;
  memoryMap: MemoryMapService;
  private lastActiveMarkdownFile: TFile | null = null;

  async onload(): Promise<void> {
    addIcon(CODEXIANM_ICON_ID, CODEXIANM_ICON_SVG);
    await this.loadSettings();
    await this.autofillCodexCliPath();
    this.agent = new CodexProvider(() => this.settings);
    this.memoryMap = new MemoryMapService(this.app);

    this.registerView(VIEW_TYPE_CODEXIAN, (leaf) => new CodexianView(leaf, this));

    this.addRibbonIcon(CODEXIANM_ICON_ID, 'Open CodexianM', () => {
      void this.activateView();
    });

    this.addCommand({
      id: 'open-codexianm',
      name: 'Open CodexianM',
      callback: () => void this.activateView(),
    });

    this.addCommand({
      id: 'generate-visual-from-note',
      name: 'Generate visual asset from active note',
      callback: () => void this.generateImageFromActiveNote(),
    });

    this.addCommand({
      id: 'attach-current-note',
      name: 'Attach current note to chat',
      checkCallback: (checking: boolean) => {
        const activeFile = this.getActiveMarkdownFile();
        if (!activeFile) return false;
        if (checking) return true;

        void this.attachCurrentNoteToChat();
        return true;
      },
    });

    this.addCommand({
      id: 'build-memory-map',
      name: 'Build Memory Map',
      callback: () => void this.buildMemoryMap(),
    });

    this.addCommand({
      id: 'find-related-notes',
      name: 'Find related notes for current note',
      checkCallback: (checking: boolean) => {
        const activeFile = this.getActiveMarkdownFile();
        if (!activeFile) return false;
        if (checking) return true;

        void this.findRelatedNotes();
        return true;
      },
    });

    this.addSettingTab(new CodexianSettingsTab(this));
  }

  onunload(): void {
    this.agent?.cancel();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_CODEXIAN);
  }

  async loadSettings(): Promise<void> {
    const data = await this.loadData();
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...data,
      pinnedNotePaths: Array.isArray(data?.pinnedNotePaths) ? data.pinnedNotePaths : DEFAULT_SETTINGS.pinnedNotePaths,
      excludedNotePaths: Array.isArray(data?.excludedNotePaths) ? data.excludedNotePaths : DEFAULT_SETTINGS.excludedNotePaths,
      omx: {
        ...DEFAULT_SETTINGS.omx,
        ...data?.omx,
      },
      blockedCommands: {
        ...DEFAULT_SETTINGS.blockedCommands,
        ...data?.blockedCommands,
      },
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private async autofillCodexCliPath(): Promise<void> {
    if (this.settings.codexCliPath.trim()) return;
    const detected = findCodexCli('', buildProcessEnv(this.settings.environmentVariables).PATH);
    if (!detected) return;
    this.settings.codexCliPath = detected;
    await this.saveSettings();
  }

  async activateView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_CODEXIAN)[0];
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (!rightLeaf) return;
      leaf = rightLeaf;
      await leaf.setViewState({ type: VIEW_TYPE_CODEXIAN, active: true });
    }
    if (leaf) {
      workspace.revealLeaf(leaf);
    }
  }

  getVaultPath(): string {
    const adapter = this.app.vault.adapter as { basePath?: string };
    return adapter.basePath || '/';
  }

  async getActiveNoteContext(): Promise<ActiveNoteContext | null> {
    const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = this.getActiveMarkdownFile();
    const includeActiveFile = Boolean(
      file
      && this.settings.autoIncludeActiveNote
      && !this.isNoteExcluded(file.path),
    );
    const pinnedNotes = await this.getPinnedNoteContents(file?.path);
    if (!file && pinnedNotes.length === 0) return null;

    const content = file && includeActiveFile ? await this.app.vault.read(file) : '';
    const selection = includeActiveFile && markdownView?.file?.path === file?.path
      ? markdownView?.editor?.getSelection()?.trim() || undefined
      : undefined;
    return {
      file: file!,
      path: file?.path || '',
      content,
      selection,
      pinnedNotes,
    };
  }

  async getPinnedNoteContents(excludePath?: string): Promise<Array<{ path: string; content: string }>> {
    const notes: Array<{ path: string; content: string }> = [];
    for (const notePath of this.settings.pinnedNotePaths) {
      if (notePath === excludePath) continue;
      if (this.isNoteExcluded(notePath)) continue;
      const file = this.app.vault.getAbstractFileByPath(notePath);
      if (!file || !('extension' in file)) continue;
      try {
        notes.push({ path: notePath, content: await this.app.vault.read(file as TFile) });
      } catch {
        // Ignore stale pinned files; the UI still exposes the stored path.
      }
    }
    return notes;
  }

  getActiveMarkdownFile(): TFile | null {
    const markdownViewFile = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
    const activeFile = this.app.workspace.getActiveFile();
    const file = markdownViewFile || activeFile || this.lastActiveMarkdownFile;

    if (file && file.extension === 'md') {
      this.lastActiveMarkdownFile = file;
      return file;
    }

    return this.lastActiveMarkdownFile;
  }

  isNotePinned(path: string): boolean {
    const normalizedPath = path.replace(/\\/g, '/');
    return this.settings.pinnedNotePaths.includes(normalizedPath);
  }

  isNoteExcluded(path: string): boolean {
    const normalizedPath = path.replace(/\\/g, '/');
    return this.settings.excludedNotePaths.includes(normalizedPath);
  }

  async pinNote(path: string): Promise<void> {
    const normalizedPath = path.replace(/\\/g, '/');
    await this.includeNote(normalizedPath);
    if (!this.settings.pinnedNotePaths.includes(normalizedPath)) {
      this.settings.pinnedNotePaths.push(normalizedPath);
      await this.saveSettings();
    }
  }

  async attachCurrentNoteToChat(): Promise<void> {
    const activeFile = this.getActiveMarkdownFile();
    if (!activeFile) {
      new Notice('Open a markdown note before attaching it.');
      return;
    }

    await this.pinNote(activeFile.path.replace(/\\/g, '/'));
    await this.activateView();
    this.refreshOpenViews();
    new Notice(`Attached: ${activeFile.name}`);
  }

  async buildMemoryMap(): Promise<void> {
    new Notice('Building CodexianM Memory Map...');
    try {
      const index = await this.memoryMap.build();
      this.refreshOpenViews();
      new Notice(`Memory Map ready: ${index.entries.length} notes indexed.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`Memory Map failed: ${message}`);
    }
  }

  async getMemoryMapStatus(): Promise<{ built: boolean; count: number; builtAt: number | null }> {
    return this.memoryMap.getStatus();
  }

  async findRelatedNotes(limit = 8): Promise<MemoryMapResult[]> {
    const activeFile = this.getActiveMarkdownFile();
    if (!activeFile) {
      new Notice('Open a markdown note before finding related notes.');
      return [];
    }

    try {
      const results = await this.memoryMap.findRelated(activeFile, limit);
      this.refreshOpenViews();
      if (results.length === 0) new Notice('No related notes found.');
      return results;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`Find Context failed: ${message}`);
      return [];
    }
  }

  refreshOpenViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CODEXIAN)) {
      const view = leaf.view;
      if (view instanceof CodexianView) {
        view.refreshContextChips();
      }
    }
  }

  async unpinNote(path: string): Promise<void> {
    const normalizedPath = path.replace(/\\/g, '/');
    const next = this.settings.pinnedNotePaths.filter((item) => item !== normalizedPath);
    if (next.length !== this.settings.pinnedNotePaths.length) {
      this.settings.pinnedNotePaths = next;
      await this.saveSettings();
    }
  }

  async excludeNote(path: string): Promise<void> {
    const normalizedPath = path.replace(/\\/g, '/');
    this.settings.pinnedNotePaths = this.settings.pinnedNotePaths.filter((item) => item !== normalizedPath);
    if (!this.settings.excludedNotePaths.includes(normalizedPath)) {
      this.settings.excludedNotePaths.push(normalizedPath);
    }
    await this.saveSettings();
  }

  async includeNote(path: string): Promise<void> {
    const normalizedPath = path.replace(/\\/g, '/');
    const next = this.settings.excludedNotePaths.filter((item) => item !== normalizedPath);
    if (next.length !== this.settings.excludedNotePaths.length) {
      this.settings.excludedNotePaths = next;
      await this.saveSettings();
    }
  }

  async generateImageFromActiveNote(): Promise<void> {
    const activeFile = this.getActiveMarkdownFile();
    const context = await this.getActiveNoteContext();
    if (!context || !activeFile) {
      new Notice('Open a markdown note before generating an image.');
      return;
    }

    const input = await new ImageGenerationModal(this.app).openAndWait();
    if (!input) return;

    const progressModal = new VisualGenerationProgressModal(this.app);
    progressModal.open();
    progressModal.addStep(`Source note: ${activeFile.path}`);
    progressModal.addStep(`Visual format: ${input.mode}`);
    progressModal.addStep(`Output type: ${input.outputType.toUpperCase()}`);

    let activeProgressModal = progressModal;
    try {
      const noteContent = context.content || await this.app.vault.read(activeFile);
      progressModal.addStep('Analyzing note and drafting image prompt...');
      const draftedPrompt = await draftVisualPrompt({
        app: this.app,
        agent: this.agent,
        vaultPath: this.getVaultPath(),
        file: activeFile,
        mediaFolder: this.settings.mediaFolder,
        mode: input.mode,
        outputType: input.outputType,
        userPrompt: input.prompt,
        noteContent,
        selection: context.selection,
        onProgress: (message) => progressModal.addStep(message),
      });
      progressModal.close();

      const promptForReview = draftedPrompt || buildImagePrompt({
        mode: input.mode,
        outputType: input.outputType,
        userPrompt: input.prompt,
        noteTitle: activeFile.basename,
        noteContent,
        selection: context.selection,
      });
      const reviewedPrompt = await new VisualPromptPreviewModal(this.app, promptForReview, input.outputType).openAndWait();
      if (!reviewedPrompt) return;

      const generationProgressModal = new VisualGenerationProgressModal(this.app);
      activeProgressModal = generationProgressModal;
      generationProgressModal.open();
      generationProgressModal.addStep(`Generating ${input.outputType.toUpperCase()} with reviewed prompt...`);
      const generated = await generateVisualAsset({
        app: this.app,
        agent: this.agent,
        vaultPath: this.getVaultPath(),
        file: activeFile,
        mediaFolder: this.settings.mediaFolder,
        mode: input.mode,
        outputType: input.outputType,
        userPrompt: input.prompt,
        generatedPrompt: reviewedPrompt,
        noteContent,
        selection: context.selection,
        onProgress: (message) => generationProgressModal.addStep(message),
      });

      generationProgressModal.finish(`Done. Embedded ${generated.path}`, 'success');
      new Notice(`Visual embedded: ${generated.path}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      activeProgressModal.finish(`Error: ${message}`, 'error');
      console.error('[CodexianM visual] Visual generation failed:', error);
      new Notice(`Visual generation failed: ${message}`);
    }
  }
}
