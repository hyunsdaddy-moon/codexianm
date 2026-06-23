import * as path from 'path';
import { ItemView, MarkdownRenderer, MarkdownView, Notice, normalizePath, setIcon, type TFile, type WorkspaceLeaf } from 'obsidian';

import type CodexianPlugin from '../main';
import { CodexProvider } from '../core/agent/CodexProvider';
import { buildImagePrompt } from '../core/images/ImagePromptBuilder';
import { draftVisualPrompt, generateVisualAsset } from '../core/images/VisualAssetService';
import type {
  AgentImageAttachment,
  ChatImageAttachment,
  ConversationMessage,
  ImageMode,
  InterfaceLanguage,
  MemoryMapResult,
  PermissionMode,
  ReasoningEffort,
  VisualAspectRatio,
  VisualCartoonStyle,
  VisualInsertPosition,
  VisualOutputType,
} from '../core/types';

export const VIEW_TYPE_CODEXIAN = 'codexian-view';

const CODEX_SLASH_COMMANDS = [
  { name: '/help', hint: 'Show Codex CLI help', description: 'Ask Codex CLI for available commands and usage.' },
  { name: '/init', hint: 'Create AGENTS.md', description: 'Initialize repository/vault instructions for Codex.' },
  { name: '/status', hint: 'Show session status', description: 'Ask Codex for current model, workdir, sandbox, and session state.' },
  { name: '/model', hint: 'Change model', description: 'Open or request Codex model selection if supported by the CLI surface.' },
  { name: '/approvals', hint: 'Approval mode', description: 'Open or request approval/sandbox mode selection if supported.' },
  { name: '/compact', hint: 'Compact context', description: 'Ask Codex to compact the current conversation context.' },
  { name: '/diff', hint: 'Review changes', description: 'Ask Codex to summarize current git/worktree changes.' },
  { name: '/clear', hint: 'Clear context', description: 'Ask Codex to clear or reset the active conversation context.' },
  { name: '/new', hint: 'New session', description: 'Start a fresh Codex session when the CLI surface supports it.' },
  { name: '/resume', hint: 'Resume session', description: 'Resume a previous Codex session when available.' },
  { name: '/login', hint: 'Authenticate', description: 'Open or request Codex login/authentication guidance.' },
  { name: '/logout', hint: 'Sign out', description: 'Open or request Codex logout guidance.' },
  { name: '/doctor', hint: 'Diagnostics', description: 'Ask Codex to inspect CLI setup, auth, PATH, and environment issues.' },
  { name: '/features', hint: 'Feature flags', description: 'Ask Codex to list or manage CLI feature flags such as image_generation.' },
  { name: '/memory', hint: 'Memory', description: 'Ask Codex to inspect or update available memory context.' },
  { name: '/review', hint: 'Review changes', description: 'Ask Codex to review local changes and identify risks.' },
  { name: '/tests', hint: 'Run tests', description: 'Ask Codex to run or suggest the relevant verification commands.' },
  { name: '/image', hint: 'Generate image', description: 'Ask Codex to use built-in image generation when enabled.' },
];

const MAX_CHAT_IMAGE_SIZE = 10 * 1024 * 1024;
const IMAGE_MEDIA_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

interface ConversationSession {
  id: string;
  title: string;
  messages: ConversationMessage[];
  sessionId: string | null;
  agent: CodexProvider;
  isRunning: boolean;
  activeRunKeyHandler: ((event: KeyboardEvent) => void) | null;
  createdAt: number;
  updatedAt: number;
}

interface VisualGenerationOptions {
  mode: ImageMode;
  cartoonStyle: VisualCartoonStyle;
  aspectRatio: VisualAspectRatio;
  outputType: VisualOutputType;
  insertPosition: VisualInsertPosition;
  cursorOffset?: number | null;
  userPrompt: string;
}

export class CodexianView extends ItemView {
  private plugin: CodexianPlugin;
  private sessionTabsEl: HTMLElement | null = null;
  private languageSelectorEl: HTMLElement | null = null;
  private languageButtonLabelEl: HTMLElement | null = null;
  private messagesEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private filePickerEl: HTMLInputElement | null = null;
  private memoryMapEl: HTMLElement | null = null;
  private fileIndicatorEl: HTMLElement | null = null;
  private imagePreviewEl: HTMLElement | null = null;
  private dropOverlayEl: HTMLElement | null = null;
  private selectionIndicatorEl: HTMLElement | null = null;
  private slashDropdownEl: HTMLElement | null = null;
  private welcomeEl: HTMLElement | null = null;
  private sessions: ConversationSession[] = [];
  private activeSessionId: string | null = null;
  private messages: ConversationMessage[] = [];
  private attachedImages: ChatImageAttachment[] = [];
  private relatedNotes: MemoryMapResult[] = [];
  private hiddenRelatedPaths = new Set<string>();
  private memoryMapRenderToken = 0;
  private isMemoryMapExpanded = true;
  private selectedSlashCommandIndex = 0;

  constructor(leaf: WorkspaceLeaf, plugin: CodexianPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_CODEXIAN;
  }

  getDisplayText(): string {
    return 'CodexianM';
  }

  getIcon(): string {
    return 'codexianm-cloud';
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass('oc-container');

    const header = container.createDiv({ cls: 'oc-header' });
    this.buildHeader(header);

    this.ensureActiveSession();
    this.sessionTabsEl = container.createDiv({ cls: 'oc-session-tabs' });
    this.renderSessionTabs();

    this.messagesEl = container.createDiv({ cls: 'oc-messages' });
    this.renderActiveConversation();

    const inputContainerEl = container.createDiv({ cls: 'oc-input-container' });
    this.buildInputArea(inputContainerEl);

    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.renderFileChips()));
    this.registerEvent(this.app.workspace.on('file-open', () => {
      this.relatedNotes = [];
      this.hiddenRelatedPaths.clear();
      this.renderMemoryMapPanel();
      this.renderFileChips();
    }));
    void this.renderMemoryMapPanel();
    this.renderFileChips();
  }

  async onClose(): Promise<void> {
    for (const session of this.sessions) {
      session.agent.cancel();
      if (session.activeRunKeyHandler) {
        document.removeEventListener('keydown', session.activeRunKeyHandler);
        session.activeRunKeyHandler = null;
      }
    }
  }

  refreshContextChips(): void {
    if (this.inputEl) this.inputEl.setAttribute('placeholder', this.text('welcomeInput'));
    if (this.welcomeEl) this.renderWelcome();
    this.refreshLanguageSelector();
    this.renderSessionTabs();
    void this.renderMemoryMapPanel();
    this.renderFileChips();
  }

  private buildHeader(header: HTMLElement): void {
    const titleContainer = header.createDiv({ cls: 'oc-title' });
    const logoEl = titleContainer.createSpan({ cls: 'oc-logo' });
    setIcon(logoEl, 'codexianm-cloud');
    titleContainer.createEl('h4', { text: 'CodexianM' });

    const headerActions = header.createDiv({ cls: 'oc-header-actions' });

    this.buildLanguageSelector(headerActions);

    const visualBtn = headerActions.createDiv({ cls: 'oc-header-btn' });
    setIcon(visualBtn, 'image');
    visualBtn.setAttribute('aria-label', 'Generate visual from note');
    visualBtn.addEventListener('click', () => void this.showVisualGenerationOptions());

    const newBtn = headerActions.createDiv({ cls: 'oc-header-btn' });
    setIcon(newBtn, 'plus');
    newBtn.setAttribute('aria-label', this.isKoreanUi() ? '새 대화' : 'New conversation');
    newBtn.setAttribute('title', this.isKoreanUi() ? '새 대화' : 'New conversation');
    newBtn.addEventListener('click', () => this.createNewConversation());
  }

  private buildLanguageSelector(parent: HTMLElement): void {
    const selector = parent.createDiv({ cls: 'oc-language-selector' });
    this.languageSelectorEl = selector;

    const button = selector.createDiv({ cls: 'oc-language-btn' });
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    setIcon(button.createSpan({ cls: 'oc-language-icon' }), 'languages');
    this.languageButtonLabelEl = button.createSpan({ cls: 'oc-language-label' });
    setIcon(button.createSpan({ cls: 'oc-language-chevron' }), 'chevron-down');

    const menu = selector.createDiv({ cls: 'oc-language-menu' });
    const options: Array<{ value: InterfaceLanguage; label: string }> = [
      { value: 'ko', label: '한국어' },
      { value: 'en', label: 'English' },
    ];

    for (const option of options) {
      const item = menu.createDiv({ cls: 'oc-language-option' });
      item.dataset.value = option.value;
      item.createSpan({ text: option.label });
      item.addEventListener('click', async (event) => {
        event.stopPropagation();
        this.plugin.settings.interfaceLanguage = option.value;
        await this.plugin.saveSettings();
        selector.removeClass('is-open');
        this.refreshContextChips();
      });
    }

    button.addEventListener('click', (event) => {
      event.stopPropagation();
      selector.toggleClass('is-open', !selector.hasClass('is-open'));
    });
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      selector.toggleClass('is-open', !selector.hasClass('is-open'));
    });
    menu.addEventListener('click', (event) => event.stopPropagation());
    this.registerDomEvent(document, 'click', () => selector.removeClass('is-open'));
    this.refreshLanguageSelector();
  }

  private refreshLanguageSelector(): void {
    if (!this.languageSelectorEl) return;
    const current = this.plugin.settings.interfaceLanguage;
    const label = current === 'en' ? 'EN' : '한국어';
    this.languageButtonLabelEl?.setText(label);
    this.languageSelectorEl.setAttribute('aria-label', current === 'en' ? 'Interface language' : '인터페이스 언어');
    this.languageSelectorEl.setAttribute('title', current === 'en' ? 'Interface language' : '인터페이스 언어');

    for (const option of Array.from(this.languageSelectorEl.querySelectorAll<HTMLElement>('.oc-language-option'))) {
      const selected = option.dataset.value === current;
      option.toggleClass('selected', selected);
      option.querySelector('.oc-language-check')?.remove();
      if (selected) {
        setIcon(option.createSpan({ cls: 'oc-language-check' }), 'check');
      }
    }
  }

  private buildInputArea(inputContainerEl: HTMLElement): void {
    const inputWrapper = inputContainerEl.createDiv({ cls: 'oc-input-wrapper' });
    this.setupDropOverlay(inputWrapper);

    this.selectionIndicatorEl = inputWrapper.createDiv({ cls: 'oc-selection-indicator' });
    this.selectionIndicatorEl.style.display = 'none';

    this.memoryMapEl = inputWrapper.createDiv({ cls: 'oc-memory-map-panel' });

    this.imagePreviewEl = inputWrapper.createDiv({ cls: 'oc-image-preview' });

    this.fileIndicatorEl = inputWrapper.createDiv({ cls: 'oc-file-indicator' });

    this.inputEl = inputWrapper.createEl('textarea', {
      cls: 'oc-input',
      attr: {
        placeholder: this.text('welcomeInput'),
        rows: '3',
      },
    });
    this.inputEl.addEventListener('keydown', (event) => {
      if (this.handleSlashKeydown(event)) return;
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void this.submit();
      }
    });
    this.inputEl.addEventListener('input', () => {
      this.autoResizeInput();
      this.renderSlashCommands();
    });
    this.inputEl.addEventListener('blur', () => {
      window.setTimeout(() => this.hideSlashCommands(), 120);
    });
    this.inputEl.addEventListener('paste', (event) => {
      void this.handlePasteImages(event);
    });

    this.slashDropdownEl = inputWrapper.createDiv({ cls: 'oc-slash-dropdown' });
    this.slashDropdownEl.addEventListener('wheel', (event) => event.stopPropagation());

    this.filePickerEl = inputWrapper.createEl('input', {
      cls: 'oc-image-file-input',
      attr: {
        type: 'file',
        accept: 'image/png,image/jpeg,image/gif,image/webp',
        multiple: 'true',
      },
    });
    this.filePickerEl.addEventListener('change', () => {
      void this.handleFilePickerChange();
    });

    const toolbar = inputWrapper.createDiv({ cls: 'oc-input-toolbar' });
    this.buildModelSelector(toolbar);
    this.buildPermissionToggle(toolbar);

    const spacer = toolbar.createDiv({ cls: 'oc-toolbar-spacer' });
    spacer.setAttribute('aria-hidden', 'true');

    const attachBtn = toolbar.createDiv({ cls: 'oc-header-btn oc-attach-btn', attr: { 'aria-label': 'Attach image' } });
    attachBtn.setAttribute('title', 'Attach image');
    setIcon(attachBtn, 'plus-square');
    attachBtn.addEventListener('click', () => this.filePickerEl?.click());

    const sendBtn = toolbar.createDiv({ cls: 'oc-header-btn oc-send-btn', attr: { 'aria-label': 'Send message' } });
    setIcon(sendBtn, 'send');
    sendBtn.addEventListener('click', () => void this.submit());
  }

  private setupDropOverlay(inputWrapper: HTMLElement): void {
    this.dropOverlayEl = inputWrapper.createDiv({ cls: 'oc-drop-overlay' });
    const dropContent = this.dropOverlayEl.createDiv({ cls: 'oc-drop-content' });
    setIcon(dropContent.createSpan({ cls: 'oc-drop-icon' }), 'upload');
    dropContent.createSpan({ text: 'Drop image here' });

    inputWrapper.addEventListener('dragenter', (event) => this.handleDragEnter(event));
    inputWrapper.addEventListener('dragover', (event) => this.handleDragOver(event));
    inputWrapper.addEventListener('dragleave', (event) => this.handleDragLeave(event, inputWrapper));
    inputWrapper.addEventListener('drop', (event) => {
      void this.handleDrop(event);
    });
  }

  private handleDragEnter(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    this.dropOverlayEl?.addClass('visible');
  }

  private handleDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
  }

  private handleDragLeave(event: DragEvent, inputWrapper: HTMLElement): void {
    if (!this.dropOverlayEl?.hasClass('visible')) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = inputWrapper.getBoundingClientRect();
    if (event.clientX <= rect.left || event.clientX >= rect.right || event.clientY <= rect.top || event.clientY >= rect.bottom) {
      this.dropOverlayEl.removeClass('visible');
    }
  }

  private async handleDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    this.dropOverlayEl?.removeClass('visible');
    const files = event.dataTransfer?.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      if (this.isSupportedImage(file)) await this.addImageFromFile(file, 'drop');
    }
  }

  private async handlePasteImages(event: ClipboardEvent): Promise<void> {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (!item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (!file) continue;
      event.preventDefault();
      await this.addImageFromFile(file, 'paste');
      return;
    }
  }

  private async handleFilePickerChange(): Promise<void> {
    const files = this.filePickerEl?.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      if (this.isSupportedImage(file)) await this.addImageFromFile(file, 'picker');
      else new Notice(`Unsupported image type: ${file.name}`);
    }
    if (this.filePickerEl) this.filePickerEl.value = '';
  }

  private isSupportedImage(file: File): boolean {
    if (!file.type.startsWith('image/')) return false;
    return Boolean(this.getMediaType(file.name) || IMAGE_MEDIA_TYPES[this.extensionFromMediaType(file.type)]);
  }

  private async addImageFromFile(file: File, source: ChatImageAttachment['source']): Promise<void> {
    if (file.size > MAX_CHAT_IMAGE_SIZE) {
      new Notice(`Image exceeds ${this.formatSize(MAX_CHAT_IMAGE_SIZE)} limit.`);
      return;
    }

    const mediaType = this.getMediaType(file.name) || file.type;
    if (!mediaType) {
      new Notice('Unsupported image type.');
      return;
    }

    const data = await this.fileToBase64(file);
    this.attachedImages.push({
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      name: file.name || `image-${Date.now()}${this.extensionFromMediaType(mediaType)}`,
      mediaType,
      size: file.size,
      data,
      source,
    });
    this.renderImagePreview();
  }

  private renderImagePreview(): void {
    if (!this.imagePreviewEl) return;
    this.imagePreviewEl.empty();
    this.imagePreviewEl.style.display = this.attachedImages.length > 0 ? 'flex' : 'none';

    for (const image of this.attachedImages) {
      const chip = this.imagePreviewEl.createDiv({ cls: 'oc-image-chip' });
      const thumb = chip.createDiv({ cls: 'oc-image-thumb' });
      thumb.createEl('img', {
        attr: {
          src: `data:${image.mediaType};base64,${image.data}`,
          alt: image.name,
        },
      });
      thumb.addEventListener('click', () => this.showImageModal(image));

      const info = chip.createDiv({ cls: 'oc-image-info' });
      const name = info.createSpan({ cls: 'oc-image-name', text: this.truncateName(image.name, 22) });
      name.setAttribute('title', image.name);
      info.createSpan({ cls: 'oc-image-size', text: this.formatSize(image.size) });

      const remove = chip.createSpan({ cls: 'oc-image-remove' });
      remove.setText('×');
      remove.setAttribute('aria-label', 'Remove image');
      remove.addEventListener('click', (event) => {
        event.stopPropagation();
        this.attachedImages = this.attachedImages.filter((item) => item.id !== image.id);
        this.renderImagePreview();
      });
    }
  }

  private showImageModal(image: ChatImageAttachment): void {
    const overlay = document.body.createDiv({ cls: 'oc-image-modal-overlay' });
    const modal = overlay.createDiv({ cls: 'oc-image-modal' });
    modal.createEl('img', {
      attr: {
        src: `data:${image.mediaType};base64,${image.data}`,
        alt: image.name,
      },
    });
    const closeBtn = modal.createDiv({ cls: 'oc-image-modal-close' });
    closeBtn.setText('×');

    const close = (): void => {
      document.removeEventListener('keydown', handleEsc);
      overlay.remove();
    };
    const handleEsc = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close();
    };

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });
    document.addEventListener('keydown', handleEsc);
  }

  private async persistAttachedImages(images: ChatImageAttachment[]): Promise<AgentImageAttachment[]> {
    if (images.length === 0) return [];
    const folder = normalizePath(this.plugin.settings.mediaFolder || 'attachments/codexianm');
    await this.ensureVaultFolder(folder);

    const saved: AgentImageAttachment[] = [];
    for (const image of images) {
      const filename = this.buildStoredImageName(image);
      const vaultPath = normalizePath(`${folder}/${filename}`);
      const bytes = Buffer.from(image.data, 'base64');
      const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      await this.app.vault.adapter.writeBinary(vaultPath, arrayBuffer);
      image.vaultPath = vaultPath;
      image.absolutePath = path.join(this.plugin.getVaultPath(), vaultPath);
      saved.push({
        name: image.name,
        mediaType: image.mediaType,
        size: image.size,
        vaultPath,
        absolutePath: image.absolutePath,
      });
    }
    return saved;
  }

  private async ensureVaultFolder(folder: string): Promise<void> {
    const parts = normalizePath(folder).split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      if (await this.app.vault.adapter.exists(current)) continue;
      await this.app.vault.createFolder(current);
    }
  }

  private buildStoredImageName(image: ChatImageAttachment): string {
    const ext = this.getMediaType(image.name) ? path.extname(image.name) : this.extensionFromMediaType(image.mediaType);
    const base = image.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
    return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${base}${ext}`;
  }

  private getMediaType(filename: string): string | null {
    const ext = path.extname(filename).toLowerCase();
    return IMAGE_MEDIA_TYPES[ext] || null;
  }

  private extensionFromMediaType(mediaType: string): string {
    if (mediaType === 'image/jpeg') return '.jpg';
    if (mediaType === 'image/png') return '.png';
    if (mediaType === 'image/gif') return '.gif';
    if (mediaType === 'image/webp') return '.webp';
    return '';
  }

  private async fileToBase64(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    return Buffer.from(buffer).toString('base64');
  }

  private truncateName(name: string, maxLen: number): string {
    if (name.length <= maxLen) return name;
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length);
    return `${base.slice(0, Math.max(1, maxLen - ext.length - 3))}...${ext}`;
  }

  private formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  private isKoreanUi(): boolean {
    return this.plugin.settings.interfaceLanguage !== 'en';
  }

  private text(key: string, value?: number): string {
    const ko = this.isKoreanUi();
    const dictionary: Record<string, [string, string]> = {
      welcomeInput: ['오늘은 무엇을 만들고 싶어?', 'What would you like to make today?'],
      welcomeHero: ['오늘은 무엇을\n만들고 싶어?', 'What would you like\nto make today?'],
      reasoningLevel: ['추론 수준', 'Reasoning'],
      reasoningLow: ['즉시', 'Quick'],
      reasoningMedium: ['중간', 'Medium'],
      reasoningHigh: ['높음', 'High'],
      reasoningXhigh: ['매우 높음', 'Very high'],
      memoryNotBuilt: ['메모리 맵이 아직 없습니다', 'Memory Map not built'],
      clear: ['지우기', 'Clear'],
      rebuild: ['다시 만들기', 'Rebuild'],
      buildMemory: ['메모리 맵 만들기', 'Build Memory Map'],
      building: ['만드는 중...', 'Building...'],
      findContext: ['관련 노트 찾기', 'Find Context'],
      finding: ['찾는 중...', 'Finding...'],
      memoryHintBuilt: ['관련 노트를 찾으려면 [관련 노트 찾기]를 눌러주세요.', 'Click Find Context to recommend related notes.'],
      memoryHintEmpty: ['먼저 메모리 맵을 만들면 관련 노트를 찾을 수 있습니다.', 'Build once, then find related notes from this vault.'],
    };
    if (key === 'memoryBuilt') return ko ? `메모리 맵 · ${value ?? 0}개 노트` : `Memory Map · ${value ?? 0} notes`;
    return dictionary[key]?.[ko ? 0 : 1] || key;
  }

  private buildModelSelector(parent: HTMLElement): void {
    const selector = parent.createDiv({ cls: 'oc-model-selector' });
    const button = selector.createDiv({ cls: 'oc-model-btn' });
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    const label = button.createSpan({ cls: 'oc-model-label', text: this.formatModelLabel(this.plugin.settings.codexModel) });
    setIcon(button.createSpan({ cls: 'oc-model-chevron' }), 'chevron-down');

    const menu = selector.createDiv({ cls: 'oc-model-menu' });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      selector.toggleClass('is-open', !selector.hasClass('is-open'));
    });
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      selector.toggleClass('is-open', !selector.hasClass('is-open'));
    });
    menu.addEventListener('click', (event) => event.stopPropagation());
    this.registerDomEvent(document, 'click', () => selector.removeClass('is-open'));

    const mainPanel = menu.createDiv({ cls: 'oc-model-panel oc-model-main-panel' });
    mainPanel.createDiv({ cls: 'oc-model-section-title', text: this.text('reasoningLevel') });

    const effortOptions: Array<{ value: ReasoningEffort; label: string }> = [
      { value: 'low', label: this.text('reasoningLow') },
      { value: 'medium', label: this.text('reasoningMedium') },
      { value: 'high', label: this.text('reasoningHigh') },
      { value: 'xhigh', label: this.text('reasoningXhigh') },
    ];
    const effortItems: HTMLElement[] = [];
    for (const effort of effortOptions) {
      const option = mainPanel.createDiv({ cls: 'oc-model-option oc-model-effort-option' });
      effortItems.push(option);
      option.createSpan({ text: effort.label });
      if (effort.value === this.plugin.settings.reasoningEffort) {
        option.addClass('selected');
        setIcon(option.createSpan({ cls: 'oc-model-check' }), 'check');
      }
      option.addEventListener('click', async (event) => {
        event.stopPropagation();
        this.plugin.settings.reasoningEffort = effort.value;
        await this.plugin.saveSettings();
        for (const item of effortItems) {
          item.removeClass('selected');
          item.querySelector('.oc-model-check')?.remove();
        }
        option.addClass('selected');
        setIcon(option.createSpan({ cls: 'oc-model-check' }), 'check');
        selector.removeClass('is-open');
      });
    }

    const modelTrigger = mainPanel.createDiv({ cls: 'oc-model-option oc-model-nested-trigger selected' });
    const modelTriggerLabel = modelTrigger.createSpan({ text: this.formatModelLabel(this.plugin.settings.codexModel) });
    setIcon(modelTrigger.createSpan({ cls: 'oc-model-next' }), 'chevron-right');

    const modelPanel = menu.createDiv({ cls: 'oc-model-panel oc-model-submenu' });
    const models = [
      'gpt-5.5',
      'gpt-5.4',
      'gpt-5.4-mini',
      'gpt-5.3-codex',
      'gpt-5.3-codex-spark',
    ];
    const modelItems: HTMLElement[] = [];
    for (const model of models) {
      const option = modelPanel.createDiv({ cls: 'oc-model-option oc-model-choice' });
      modelItems.push(option);
      const textWrap = option.createSpan({ cls: 'oc-model-choice-text' });
      textWrap.createSpan({ text: this.formatModelLabel(model) });
      if (model === 'gpt-5.4-mini') {
        textWrap.createSpan({ cls: 'oc-model-desc', text: '가벼운 작업' });
      }
      if (model === this.plugin.settings.codexModel) {
        option.addClass('selected');
        setIcon(option.createSpan({ cls: 'oc-model-check' }), 'check');
      }
      option.addEventListener('click', async () => {
        this.plugin.settings.codexModel = model;
        await this.plugin.saveSettings();
        label.setText(this.formatModelLabel(model));
        modelTriggerLabel.setText(this.formatModelLabel(model));
        for (const item of modelItems) {
          item.removeClass('selected');
          item.querySelector('.oc-model-check')?.remove();
        }
        option.addClass('selected');
        setIcon(option.createSpan({ cls: 'oc-model-check' }), 'check');
        selector.removeClass('is-open');
      });
    }
  }

  private formatModelLabel(model: string): string {
    const exactLabels: Record<string, string> = {
      'gpt-5.5': 'GPT-5.5',
      'gpt-5.4': 'GPT-5.4',
      'gpt-5.4-mini': 'GPT-5.4 Mini',
      'gpt-5.3-codex': 'GPT-5.3 Codex',
      'gpt-5.3-codex-spark': 'GPT-5.3 Spark',
    };
    return exactLabels[model] || model.toUpperCase();
  }

  private buildThinkingSelector(parent: HTMLElement): void {
    const selector = parent.createDiv({ cls: 'oc-thinking-selector' });
    selector.createSpan({ cls: 'oc-thinking-label-text', text: 'Thinking:' });
    const gears = selector.createDiv({ cls: 'oc-thinking-gears' });
    const current = gears.createDiv({ cls: 'oc-thinking-current', text: this.plugin.settings.reasoningEffort });
    const options = gears.createDiv({ cls: 'oc-thinking-options' });
    const efforts: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
    const items: HTMLElement[] = [];
    for (const effort of efforts) {
      const option = options.createDiv({ cls: 'oc-thinking-gear', text: effort });
      items.push(option);
      if (effort === this.plugin.settings.reasoningEffort) option.addClass('selected');
      option.addEventListener('click', async () => {
        this.plugin.settings.reasoningEffort = effort;
        await this.plugin.saveSettings();
        current.setText(effort);
        for (const item of items) item.removeClass('selected');
        option.addClass('selected');
      });
    }
  }

  private buildPermissionToggle(parent: HTMLElement): void {
    const toggle = parent.createDiv({ cls: 'oc-permission-toggle' });
    const label = toggle.createSpan({ cls: 'oc-permission-label' });
    const switchEl = toggle.createDiv({ cls: 'oc-toggle-switch' });
    this.updatePermissionToggle(label, switchEl);
    toggle.addEventListener('click', async () => {
      this.plugin.settings.permissionMode = this.nextPermissionMode(this.plugin.settings.permissionMode);
      await this.plugin.saveSettings();
      this.updatePermissionToggle(label, switchEl);
    });
  }

  private updatePermissionToggle(label: HTMLElement, switchEl: HTMLElement): void {
    const mode = this.plugin.settings.permissionMode;
    switchEl.toggleClass('active', mode === 'auto' || mode === 'yolo');
    label.setText(mode === 'review' ? 'Safe' : mode === 'auto' ? 'AUTO' : 'Yolo');
  }

  private nextPermissionMode(mode: PermissionMode): PermissionMode {
    if (mode === 'review') return 'auto';
    if (mode === 'auto') return 'yolo';
    return 'review';
  }

  private renderWelcome(): void {
    if (!this.welcomeEl) return;
    this.welcomeEl.empty();
    this.welcomeEl.createDiv({ cls: 'oc-welcome-greeting', text: this.text('welcomeHero') });
  }

  private async renderMemoryMapPanel(): Promise<void> {
    if (!this.memoryMapEl) return;
    const renderToken = ++this.memoryMapRenderToken;

    const status = await this.plugin.getMemoryMapStatus();
    if (renderToken !== this.memoryMapRenderToken || !this.memoryMapEl) return;

    this.memoryMapEl.empty();
    this.memoryMapEl.toggleClass('is-collapsed', !this.isMemoryMapExpanded);
    const header = this.memoryMapEl.createDiv({ cls: 'oc-memory-map-header' });
    const title = header.createDiv({ cls: 'oc-memory-map-title' });
    title.setAttribute('role', 'button');
    title.setAttribute('aria-expanded', String(this.isMemoryMapExpanded));
    title.addEventListener('click', async () => {
      this.isMemoryMapExpanded = !this.isMemoryMapExpanded;
      await this.renderMemoryMapPanel();
    });
    setIcon(title.createSpan({ cls: 'oc-memory-map-toggle' }), this.isMemoryMapExpanded ? 'chevron-down' : 'chevron-right');
    setIcon(title.createSpan({ cls: 'oc-memory-map-icon' }), 'network');
    title.createSpan({ text: status.built ? this.text('memoryBuilt', status.count) : this.text('memoryNotBuilt') });

    const actions = header.createDiv({ cls: 'oc-memory-map-actions' });
    if (this.relatedNotes.length > 0) {
      const clearBtn = actions.createEl('button', { cls: 'oc-memory-map-btn', text: this.text('clear') });
      clearBtn.addEventListener('click', async () => {
        this.relatedNotes = [];
        this.hiddenRelatedPaths.clear();
        await this.renderMemoryMapPanel();
      });
    }

    const buildBtn = actions.createEl('button', { cls: 'oc-memory-map-btn', text: status.built ? this.text('rebuild') : this.text('buildMemory') });
    buildBtn.addEventListener('click', async () => {
      buildBtn.setText(this.text('building'));
      await this.plugin.buildMemoryMap();
      await this.renderMemoryMapPanel();
    });

    const findBtn = actions.createEl('button', { cls: 'oc-memory-map-btn oc-memory-map-primary', text: this.text('findContext') });
    findBtn.disabled = !Boolean(this.plugin.getActiveMarkdownFile());
    findBtn.addEventListener('click', async () => {
      findBtn.setText(this.text('finding'));
      this.relatedNotes = await this.plugin.findRelatedNotes();
      this.hiddenRelatedPaths.clear();
      this.isMemoryMapExpanded = true;
      await this.renderMemoryMapPanel();
    });

    if (!this.isMemoryMapExpanded) return;

    const visibleResults = this.relatedNotes.filter((result) => !this.hiddenRelatedPaths.has(result.path));
    if (visibleResults.length === 0) {
      const hint = this.memoryMapEl.createDiv({ cls: 'oc-memory-map-hint' });
      hint.setText(status.built ? this.text('memoryHintBuilt') : this.text('memoryHintEmpty'));
      return;
    }

    const list = this.memoryMapEl.createDiv({ cls: 'oc-memory-map-results' });
    for (const result of visibleResults) {
      this.createRelatedNoteChip(list, result);
    }
  }

  private createRelatedNoteChip(parent: HTMLElement, result: MemoryMapResult): void {
    const chip = parent.createDiv({ cls: 'oc-memory-chip' });
    chip.addEventListener('click', () => void this.openNote(result.path));

    const name = chip.createSpan({ cls: 'oc-memory-chip-name', text: result.title });
    name.setAttribute('title', result.path);
    chip.createSpan({ cls: 'oc-memory-chip-reason', text: result.reasons[0] || `score ${result.score}` });

    const tooltip = chip.createDiv({ cls: 'oc-memory-chip-tooltip' });
    tooltip.createDiv({ cls: 'oc-memory-tooltip-title', text: result.title });
    tooltip.createDiv({ cls: 'oc-memory-tooltip-path', text: result.path });
    const reasons = tooltip.createDiv({ cls: 'oc-memory-tooltip-reasons' });
    if (result.reasons.length > 0) {
      for (const reason of result.reasons) {
        reasons.createDiv({ cls: 'oc-memory-tooltip-reason', text: reason });
      }
    } else {
      reasons.createDiv({ cls: 'oc-memory-tooltip-reason', text: '규칙 기반 점수로 추천됨' });
    }
    tooltip.createDiv({ cls: 'oc-memory-tooltip-score', text: `Relevance score ${result.score}` });

    const add = chip.createSpan({ cls: 'oc-memory-chip-action' });
    setIcon(add, 'plus');
    add.setAttribute('aria-label', 'Add note to CodexianM context');
    add.setAttribute('title', 'Add to context');
    add.addEventListener('click', async (event) => {
      event.stopPropagation();
      await this.plugin.pinNote(result.path);
      this.renderFileChips();
      new Notice(`Added context: ${result.title}`);
    });

    const hide = chip.createSpan({ cls: 'oc-memory-chip-action' });
    setIcon(hide, 'x');
    hide.setAttribute('aria-label', 'Hide recommendation');
    hide.setAttribute('title', 'Hide this recommendation');
    hide.addEventListener('click', async (event) => {
      event.stopPropagation();
      this.hiddenRelatedPaths.add(result.path);
      await this.renderMemoryMapPanel();
    });
  }

  private renderFileChips(): void {
    if (!this.fileIndicatorEl) return;
    this.fileIndicatorEl.empty();

    const activeFile = this.plugin.getActiveMarkdownFile();
    if (activeFile && !this.plugin.isNoteExcluded(activeFile.path)) {
      this.createFileChip(activeFile.path, {
        current: this.plugin.settings.autoIncludeActiveNote,
        pinned: this.plugin.isNotePinned(activeFile.path),
      });
    }

    for (const pinnedPath of this.plugin.settings.pinnedNotePaths) {
      if (pinnedPath === activeFile?.path) continue;
      if (this.plugin.isNoteExcluded(pinnedPath)) continue;
      this.createFileChip(pinnedPath, { pinned: true });
    }

    const hasChips = this.fileIndicatorEl.children.length > 0;
    this.fileIndicatorEl.style.display = hasChips ? 'flex' : 'none';
  }

  private createFileChip(filePath: string, options: { current?: boolean; pinned?: boolean }): void {
    if (!this.fileIndicatorEl) return;
    const chip = this.fileIndicatorEl.createDiv({ cls: 'oc-file-chip' });
    if (options.pinned) {
      chip.addClass('oc-file-chip-pinned');
    } else if (options.current) {
      chip.addClass('oc-file-chip-current');
    } else {
      chip.addClass('oc-file-chip-attached');
    }

    const icon = chip.createSpan({ cls: 'oc-file-chip-icon' });
    setIcon(icon, 'file-text');
    const normalizedPath = filePath.replace(/\\/g, '/');
    const filename = normalizedPath.split('/').pop() || filePath;
    const name = chip.createSpan({ cls: 'oc-file-chip-name', text: filename });
    name.setAttribute('title', options.current ? `Current: ${filePath}` : filePath);

    const pin = chip.createSpan({ cls: 'oc-file-chip-pin' });
    setIcon(pin, options.pinned ? 'pin-off' : 'pin');
    pin.setAttribute('aria-label', options.pinned ? 'Unpin note' : 'Pin note');
    pin.setAttribute('title', options.pinned ? 'Pinned - click to unpin' : 'Click to pin this note');
    pin.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (this.plugin.isNotePinned(filePath)) await this.plugin.unpinNote(filePath);
      else await this.plugin.pinNote(filePath);
      this.renderFileChips();
    });

    const remove = chip.createSpan({ cls: 'oc-file-chip-remove' });
    setIcon(remove, 'x');
    remove.setAttribute('aria-label', 'Remove note from CodexianM context');
    remove.setAttribute('title', 'Remove this note from the chat context');
    remove.addEventListener('click', async (event) => {
      event.stopPropagation();
      await this.plugin.excludeNote(filePath);
      this.renderFileChips();
    });

    chip.addEventListener('click', () => void this.openNote(filePath));
  }

  private async openNote(filePath: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!file || !('extension' in file)) return;
    await this.app.workspace.getLeaf(false).openFile(file as TFile);
  }

  private ensureActiveSession(): ConversationSession {
    const existing = this.getActiveSession();
    if (existing) {
      this.messages = existing.messages;
      return existing;
    }

    const session = this.createSession();
    this.sessions.push(session);
    this.activeSessionId = session.id;
    this.messages = session.messages;
    return session;
  }

  private createSession(): ConversationSession {
    const now = Date.now();
    return {
      id: `session-${now}-${Math.random().toString(36).slice(2, 8)}`,
      title: this.defaultSessionTitle(this.sessions.length + 1),
      messages: [],
      sessionId: null,
      agent: new CodexProvider(() => this.plugin.settings),
      isRunning: false,
      activeRunKeyHandler: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  private defaultSessionTitle(index: number): string {
    return this.isKoreanUi() ? `대화 ${index}` : `Chat ${index}`;
  }

  private getActiveSession(): ConversationSession | null {
    return this.sessions.find((session) => session.id === this.activeSessionId) || null;
  }

  private saveActiveSessionState(): void {
    const session = this.getActiveSession();
    if (!session) return;
    session.messages = this.messages;
    session.sessionId = session.agent.getSessionId();
    session.updatedAt = Date.now();
  }

  private updateSessionAfterMessage(session: ConversationSession, message?: ConversationMessage): void {
    session.updatedAt = Date.now();
    session.sessionId = session.agent.getSessionId();
    if (message?.role === 'user' && this.isDefaultSessionTitle(session.title)) {
      session.title = this.buildSessionTitle(message.content);
    }
    this.renderSessionTabs();
  }

  private isDefaultSessionTitle(title: string): boolean {
    return /^대화 \d+$/.test(title) || /^Chat \d+$/.test(title);
  }

  private buildSessionTitle(content: string): string {
    const normalized = content.replace(/\s+/g, ' ').trim();
    if (!normalized) return this.defaultSessionTitle(this.sessions.length);
    return this.truncateName(normalized, 22);
  }

  private renderSessionTabs(): void {
    if (!this.sessionTabsEl) return;
    this.sessionTabsEl.empty();
    this.sessionTabsEl.style.display = this.sessions.length > 1 ? 'flex' : 'none';

    for (const session of this.sessions) {
      const tab = this.sessionTabsEl.createDiv({ cls: 'oc-session-tab' });
      tab.toggleClass('is-active', session.id === this.activeSessionId);
      tab.toggleClass('is-running', session.isRunning);
      tab.setAttribute('role', 'button');
      tab.setAttribute('tabindex', '0');
      tab.setAttribute('title', session.title);
      tab.createSpan({ cls: 'oc-session-tab-title', text: session.title });
      if (session.isRunning) {
        tab.createSpan({ cls: 'oc-session-running-dot' });
      }
      tab.addEventListener('click', () => this.switchConversation(session.id));
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        this.switchConversation(session.id);
      });
    }
  }

  private switchConversation(sessionId: string): void {
    if (sessionId === this.activeSessionId) return;

    this.saveActiveSessionState();
    const session = this.sessions.find((item) => item.id === sessionId);
    if (!session) return;
    this.activeSessionId = session.id;
    this.messages = session.messages;
    this.renderSessionTabs();
    this.renderActiveConversation();
  }

  private renderActiveConversation(): void {
    if (!this.messagesEl) return;
    this.messagesEl.empty();

    if (this.messages.length === 0) {
      this.welcomeEl = this.messagesEl.createDiv({ cls: 'oc-welcome' });
      this.renderWelcome();
      return;
    }

    this.welcomeEl = null;
    for (const message of this.messages) {
      this.renderStoredMessage(message);
    }
  }

  private renderStoredMessage(message: ConversationMessage): void {
    const el = this.createMessageEl(message.role);
    if (message.id) el.dataset.messageId = message.id;
    if (message.images && message.images.length > 0) {
      this.renderMessageImages(el, message.images);
    }
    const content = el.createDiv({ cls: 'oc-message-content' });
    if (message.role === 'assistant') {
      void this.renderMarkdown(message.content, content);
      if (this.shouldShowCopyButton(message)) {
        this.createCopyAnswerButton(el, message.content);
      }
    } else {
      content.setText(message.content);
    }
  }

  private shouldShowCopyButton(message: ConversationMessage): boolean {
    return message.role === 'assistant' && message.status !== 'running' && message.content.trim().length > 0;
  }

  private createNewConversation(): void {
    this.saveActiveSessionState();
    const session = this.createSession();
    this.sessions.push(session);
    this.activeSessionId = session.id;
    this.messages = session.messages;
    this.renderSessionTabs();
    this.renderActiveConversation();
    this.inputEl?.focus();
  }

  private reopen(): void {
    const leaf = this.leaf;
    void leaf.setViewState({ type: VIEW_TYPE_CODEXIAN, active: true });
  }

  private autoResizeInput(): void {
    if (!this.inputEl) return;
    this.inputEl.style.height = 'auto';
    this.inputEl.style.height = `${Math.min(this.inputEl.scrollHeight, 200)}px`;
  }

  private handleSlashKeydown(event: KeyboardEvent): boolean {
    if (!this.slashDropdownEl?.hasClass('visible')) return false;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.selectedSlashCommandIndex = Math.min(this.selectedSlashCommandIndex + 1, this.getFilteredSlashCommands().length - 1);
      this.renderSlashCommands();
      return true;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.selectedSlashCommandIndex = Math.max(this.selectedSlashCommandIndex - 1, 0);
      this.renderSlashCommands();
      return true;
    }

    if (event.key === 'Tab' || event.key === 'Enter') {
      const command = this.getFilteredSlashCommands()[this.selectedSlashCommandIndex];
      if (command) {
        event.preventDefault();
        this.insertSlashCommand(command.name);
        return true;
      }
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      this.hideSlashCommands();
      return true;
    }

    return false;
  }

  private getSlashQuery(): string | null {
    if (!this.inputEl) return null;
    const value = this.inputEl.value;
    const cursor = this.inputEl.selectionStart ?? value.length;
    const beforeCursor = value.slice(0, cursor);
    if (!beforeCursor.startsWith('/')) return null;
    if (beforeCursor.includes('\n')) return null;
    if (beforeCursor.includes(' ')) return null;
    return beforeCursor.toLowerCase();
  }

  private getFilteredSlashCommands(): typeof CODEX_SLASH_COMMANDS {
    const query = this.getSlashQuery();
    if (query === null) return [];
    return CODEX_SLASH_COMMANDS.filter((command) => command.name.startsWith(query));
  }

  private renderSlashCommands(): void {
    if (!this.slashDropdownEl) return;
    const commands = this.getFilteredSlashCommands();
    this.slashDropdownEl.empty();

    if (commands.length === 0) {
      this.hideSlashCommands();
      return;
    }

    this.selectedSlashCommandIndex = Math.min(this.selectedSlashCommandIndex, commands.length - 1);
    this.slashDropdownEl.addClass('visible');

    for (const [index, command] of commands.entries()) {
      const item = this.slashDropdownEl.createDiv({ cls: 'oc-slash-item' });
      if (index === this.selectedSlashCommandIndex) {
        item.addClass('selected');
        window.requestAnimationFrame(() => item.scrollIntoView({ block: 'nearest' }));
      }
      item.createSpan({ cls: 'oc-slash-name', text: command.name });
      item.createSpan({ cls: 'oc-slash-hint', text: command.hint });
      item.createDiv({ cls: 'oc-slash-desc', text: command.description });
      item.addEventListener('mousedown', (event) => {
        event.preventDefault();
        this.insertSlashCommand(command.name);
      });
    }
  }

  private insertSlashCommand(command: string): void {
    if (!this.inputEl) return;
    this.inputEl.value = `${command} `;
    this.inputEl.focus();
    this.inputEl.setSelectionRange(this.inputEl.value.length, this.inputEl.value.length);
    this.autoResizeInput();
    this.hideSlashCommands();
  }

  private hideSlashCommands(): void {
    this.slashDropdownEl?.removeClass('visible');
    this.selectedSlashCommandIndex = 0;
  }

  private buildRunProgressMarkdown(startedAt: number, currentStep: string, steps: string[]): string {
    const elapsed = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    const recentSteps = steps.slice(-10);
    const base = this.isKoreanUi()
      ? [
          '**Codex가 작업 중입니다.**',
          '',
          `- 현재 단계: ${currentStep}`,
          `- 진행 시간: ${elapsed}초`,
          '- 이 대화 탭으로 돌아오면 최신 진행 상황이 계속 표시됩니다.',
          '- 중단하려면 이 탭에서 Esc를 누르세요.',
        ].join('\n')
      : [
          '**Codex is working.**',
          '',
          `- Current step: ${currentStep}`,
          `- Elapsed: ${elapsed}s`,
          '- The latest progress will stay visible when you return to this chat tab.',
          '- Press Esc in this tab to interrupt.',
        ].join('\n');

    if (recentSteps.length === 0) return base;

    const stepLines = recentSteps
      .map((step, index) => {
        const text = index === recentSteps.length - 1 ? `**${step}**` : step;
        return `- ${text}`;
      })
      .join('\n');
    const heading = this.isKoreanUi() ? '진행 로그' : 'Progress log';
    return `${base}\n\n**${heading}**\n${stepLines}`;
  }

  private getMessageContentEl(messageId: string): HTMLElement | null {
    if (!this.messagesEl) return null;
    return this.messagesEl.querySelector<HTMLElement>(`[data-message-id="${messageId}"] .oc-message-content`);
  }

  private async submit(): Promise<void> {
    const runSession = this.ensureActiveSession();
    if (!this.inputEl || runSession.isRunning) return;
    const rawPrompt = this.inputEl.value.trim();
    const pendingImages = [...this.attachedImages];
    if (!rawPrompt && pendingImages.length === 0) return;

    runSession.isRunning = true;
    this.renderSessionTabs();

    let attachedImages: AgentImageAttachment[] = [];
    try {
      attachedImages = await this.persistAttachedImages(pendingImages);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`Failed to attach image: ${message}`);
      runSession.isRunning = false;
      this.renderSessionTabs();
      return;
    }

    const prompt = rawPrompt || 'Please analyze the attached image.';
    const priorMessages = runSession.messages.slice(-10);

    this.inputEl.value = '';
    this.autoResizeInput();
    this.attachedImages = [];
    this.renderImagePreview();
    this.appendMessageToSession(runSession, { role: 'user', content: prompt, timestamp: Date.now(), images: pendingImages });

    const startedAt = Date.now();
    const progressSteps: string[] = [];
    let currentProgress = this.isKoreanUi() ? '요청을 준비하고 있습니다.' : 'Preparing the request.';
    const progressMessage: ConversationMessage = {
      id: `run-progress-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'assistant',
      content: this.buildRunProgressMarkdown(startedAt, currentProgress, progressSteps),
      timestamp: Date.now(),
      kind: 'run-progress',
      status: 'running',
    };
    const progressEl = this.appendMessageToSession(runSession, progressMessage);
    const progressContentEl = progressEl?.querySelector<HTMLElement>('.oc-message-content') || null;

    const renderProgressMessage = async (): Promise<void> => {
      progressMessage.content = this.buildRunProgressMarkdown(startedAt, currentProgress, progressSteps);
      progressMessage.timestamp = Date.now();
      this.updateSessionAfterMessage(runSession, progressMessage);

      const targetEl = progressContentEl?.isConnected
        ? progressContentEl
        : progressMessage.id && this.activeSessionId === runSession.id
          ? this.getMessageContentEl(progressMessage.id)
          : null;

      if (targetEl) {
        await this.renderMarkdown(progressMessage.content, targetEl);
      } else if (this.activeSessionId === runSession.id) {
        this.renderActiveConversation();
      }
    };
    const progressTimer = window.setInterval(() => {
      if (progressMessage.status === 'running') void renderProgressMessage();
    }, 1000);

    const keyHandler = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !runSession.isRunning || this.activeSessionId !== runSession.id) return;
      event.preventDefault();
      runSession.agent.cancel();
    };
    runSession.activeRunKeyHandler = keyHandler;
    document.addEventListener('keydown', keyHandler);

    try {
      await renderProgressMessage();
      const context = await this.plugin.getActiveNoteContext();
      let assistantBuffer = '';

      for await (const event of runSession.agent.query({
        prompt,
        cwd: this.plugin.getVaultPath(),
        conversationHistory: priorMessages,
        activeNotePath: context?.path,
        activeNoteContent: context?.content,
        selectedText: context?.selection,
        pinnedNotes: context?.pinnedNotes,
        attachedImages,
      })) {
        if (event.type === 'text') {
          assistantBuffer += event.content;
        } else if (event.type === 'progress') {
          currentProgress = event.content;
          if (progressSteps[progressSteps.length - 1] !== event.content) {
            progressSteps.push(event.content);
          }
          await renderProgressMessage();
        } else if (event.type === 'error') {
          progressMessage.role = 'error';
          progressMessage.content = event.content;
          progressMessage.timestamp = Date.now();
          progressMessage.status = 'error';
          this.updateSessionAfterMessage(runSession, progressMessage);
          if (this.activeSessionId === runSession.id) {
            this.renderActiveConversation();
          }
        }
      }

      if (assistantBuffer.trim()) {
        progressMessage.role = 'assistant';
        progressMessage.content = assistantBuffer;
        progressMessage.timestamp = Date.now();
        progressMessage.status = 'complete';
        delete progressMessage.kind;
        this.updateSessionAfterMessage(runSession, progressMessage);
        const targetEl = progressMessage.id && this.activeSessionId === runSession.id
          ? this.getMessageContentEl(progressMessage.id)
          : null;
        if (targetEl) {
          await this.renderMarkdown(assistantBuffer, targetEl);
          const parent = targetEl.closest('.oc-message') as HTMLElement | null;
          if (parent) this.createCopyAnswerButton(parent, assistantBuffer);
        } else if (this.activeSessionId === runSession.id) {
          this.renderActiveConversation();
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(message);
      progressMessage.role = 'error';
      progressMessage.content = message;
      progressMessage.timestamp = Date.now();
      progressMessage.status = 'error';
      this.updateSessionAfterMessage(runSession, progressMessage);
      if (this.activeSessionId === runSession.id) {
        this.renderActiveConversation();
      }
    } finally {
      window.clearInterval(progressTimer);
      runSession.isRunning = false;
      if (runSession.activeRunKeyHandler) {
        document.removeEventListener('keydown', runSession.activeRunKeyHandler);
        runSession.activeRunKeyHandler = null;
      }
      this.renderSessionTabs();
    }
  }

  private async showVisualGenerationOptions(): Promise<void> {
    const runSession = this.ensureActiveSession();
    if (runSession.isRunning) {
      new Notice(this.isKoreanUi() ? '이미 CodexianM 작업이 진행 중입니다.' : 'CodexianM is already working.');
      return;
    }

    const activeFile = this.plugin.getActiveMarkdownFile();
    if (!activeFile) {
      new Notice(this.isKoreanUi() ? '이미지를 만들려면 먼저 마크다운 노트를 열어주세요.' : 'Open a markdown note before generating an image.');
      return;
    }

    const cursorOffset = this.getCursorOffsetForFile(activeFile);
    const assistantEl = this.createMessageEl('assistant');
    const card = assistantEl.createDiv({ cls: 'oc-visual-options-card' });
    const title = this.isKoreanUi() ? '이미지 생성 옵션' : 'Image generation options';
    const description = this.isKoreanUi()
      ? '현재 문서를 바탕으로 만들 이미지 형식과 문서에 붙일 위치를 선택하세요.'
      : 'Choose the image style and where CodexianM should insert it in the current note.';

    card.createDiv({ cls: 'oc-visual-options-title', text: title });
    card.createDiv({ cls: 'oc-visual-options-desc', text: description });

    const modeSelect = this.createVisualSelect<ImageMode>(
      card,
      this.isKoreanUi() ? '이미지 형식' : 'Image style',
      [
        'cartoon',
        'infographic',
        'poster',
        'diagram',
        'thumbnail',
        'concept',
        'avatar',
        'product',
        'ecommerce',
        'ui',
      ],
      'cartoon',
      (value) => this.formatImageModeLabel(value),
    );

    const cartoonStyleRow = card.createDiv({ cls: 'oc-visual-options-cartoon-style' });
    const cartoonStyleSelect = this.createVisualSelect<VisualCartoonStyle>(
      cartoonStyleRow,
      this.isKoreanUi() ? '카툰 세부 스타일' : 'Cartoon style',
      [
        'auto',
        'korean-webtoon',
        'western-feature-animation',
        'soft-watercolor-fantasy',
        'japanese-manga-line',
        'children-picture-book',
        'comic-strip',
      ],
      'auto',
      (value) => this.formatCartoonStyleLabel(value),
    );
    cartoonStyleRow.createDiv({
      cls: 'oc-visual-options-hint',
      text: this.isKoreanUi()
        ? '특정 회사/스튜디오 이름을 그대로 흉내내지 않고, 일반화된 분위기로 반영합니다.'
        : 'Uses generalized style directions rather than copying a specific company or studio.',
    });

    const outputSelect = this.createVisualSelect<VisualOutputType>(
      card,
      this.isKoreanUi() ? '파일 형식' : 'File type',
      ['png', 'svg'],
      'png',
      (value) => value.toUpperCase(),
    );

    const aspectRatioSelect = this.createVisualSelect<VisualAspectRatio>(
      card,
      this.isKoreanUi() ? '가로 세로 비율' : 'Aspect ratio',
      ['1:1', '1:2', '2:1', 'a4'],
      '1:1',
      (value) => this.formatAspectRatioLabel(value),
    );

    const insertSelect = this.createVisualSelect<VisualInsertPosition>(
      card,
      this.isKoreanUi() ? '삽입 위치' : 'Insert position',
      ['top', 'cursor', 'bottom'],
      'top',
      (value) => this.formatInsertPositionLabel(value),
      (value) => value === 'cursor' && cursorOffset === null,
    );

    const userPromptInput = this.createVisualTextarea(
      card,
      this.isKoreanUi() ? '추가 명령사항' : 'Extra instructions',
      this.isKoreanUi() ? '만화칸과 말풍선으로' : 'Use comic panels and speech bubbles',
      this.isKoreanUi()
        ? '필요하면 지우고 원하는 지시사항을 작성하세요. 빈 칸이면 CodexianM이 문서를 보고 알아서 판단합니다.'
        : 'Edit or delete this. If left blank, CodexianM decides from the note.',
    );

    const updateCartoonStyleVisibility = (): void => {
      cartoonStyleRow.style.display = modeSelect.value === 'cartoon' ? 'block' : 'none';
    };
    modeSelect.addEventListener('change', updateCartoonStyleVisibility);
    updateCartoonStyleVisibility();

    if (cursorOffset === null) {
      card.createDiv({
        cls: 'oc-visual-options-hint',
        text: this.isKoreanUi()
          ? '현재 커서 위치에 넣으려면 노트 편집창에 커서를 둔 뒤 다시 눌러주세요.'
          : 'To insert at the cursor, place the cursor in the note editor and open this again.',
      });
    }

    const actions = card.createDiv({ cls: 'oc-visual-options-actions' });
    const cancelBtn = actions.createEl('button', {
      cls: 'oc-visual-options-btn',
      text: this.isKoreanUi() ? '취소' : 'Cancel',
    });
    cancelBtn.addEventListener('click', () => assistantEl.remove());

    const generateBtn = actions.createEl('button', {
      cls: 'oc-visual-options-btn oc-visual-options-primary',
      text: this.isKoreanUi() ? '생성 시작' : 'Generate',
    });
    generateBtn.addEventListener('click', () => {
      const selectedMode = modeSelect.value as ImageMode;
      const options: VisualGenerationOptions = {
        mode: selectedMode,
        cartoonStyle: selectedMode === 'cartoon' ? cartoonStyleSelect.value as VisualCartoonStyle : 'auto',
        aspectRatio: aspectRatioSelect.value as VisualAspectRatio,
        outputType: outputSelect.value as VisualOutputType,
        insertPosition: insertSelect.value as VisualInsertPosition,
        cursorOffset: insertSelect.value === 'cursor' ? cursorOffset : null,
        userPrompt: userPromptInput.value.trim(),
      };
      assistantEl.empty();
      void this.generateVisualFromActiveNoteInline(options, assistantEl);
    });
  }

  private createVisualSelect<T extends string>(
    parent: HTMLElement,
    label: string,
    values: T[],
    defaultValue: T,
    formatLabel: (value: T) => string,
    isDisabled?: (value: T) => boolean,
  ): HTMLSelectElement {
    const row = parent.createDiv({ cls: 'oc-visual-options-row' });
    row.createDiv({ cls: 'oc-visual-options-label', text: label });
    const select = document.createElement('select');
    select.className = 'oc-visual-options-select';
    for (const value of values) {
      const option = document.createElement('option');
      option.value = value;
      option.text = formatLabel(value);
      option.disabled = Boolean(isDisabled?.(value));
      select.appendChild(option);
    }
    select.value = defaultValue;
    row.appendChild(select);
    return select;
  }

  private createVisualTextarea(parent: HTMLElement, label: string, defaultValue: string, helperText: string): HTMLTextAreaElement {
    const row = parent.createDiv({ cls: 'oc-visual-options-row oc-visual-options-row-textarea' });
    row.createDiv({ cls: 'oc-visual-options-label', text: label });
    const textarea = document.createElement('textarea');
    textarea.className = 'oc-visual-options-textarea';
    textarea.value = defaultValue;
    textarea.rows = 3;
    textarea.classList.add('is-example');
    textarea.addEventListener('input', () => {
      textarea.classList.toggle('is-example', textarea.value === defaultValue);
    });
    textarea.addEventListener('focus', () => {
      if (textarea.value === defaultValue) textarea.select();
    });
    row.appendChild(textarea);
    row.createDiv({ cls: 'oc-visual-options-helper', text: helperText });
    return textarea;
  }

  private getCursorOffsetForFile(file: TFile): number | null {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (activeView?.file?.path === file.path) {
      return activeView.editor.posToOffset(activeView.editor.getCursor());
    }

    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file?.path === file.path) {
        return view.editor.posToOffset(view.editor.getCursor());
      }
    }

    return null;
  }

  private formatImageModeLabel(mode: ImageMode): string {
    const ko = this.isKoreanUi();
    const labels: Record<ImageMode, [string, string]> = {
      cartoon: ['카툰 / 스토리보드', 'Cartoon / storyboard'],
      infographic: ['인포그래픽', 'Infographic'],
      poster: ['포스터', 'Poster'],
      diagram: ['다이어그램', 'Diagram'],
      thumbnail: ['썸네일', 'Thumbnail'],
      concept: ['컨셉 아트', 'Concept art'],
      avatar: ['프로필 이미지', 'Avatar'],
      product: ['제품 포스터', 'Product poster'],
      ecommerce: ['쇼핑몰 이미지', 'E-commerce image'],
      ui: ['UI 목업', 'UI mockup'],
    };
    return labels[mode][ko ? 0 : 1];
  }

  private formatCartoonStyleLabel(style: VisualCartoonStyle): string {
    const ko = this.isKoreanUi();
    const labels: Record<VisualCartoonStyle, [string, string]> = {
      auto: ['자동 판단', 'Auto'],
      'korean-webtoon': ['한국 웹툰풍', 'Korean webtoon'],
      'western-feature-animation': ['서구 장편 애니메이션풍', 'Western feature animation feel'],
      'soft-watercolor-fantasy': ['따뜻한 수채화 판타지풍', 'Warm watercolor fantasy'],
      'japanese-manga-line': ['일본 만화 선화풍', 'Japanese manga line art'],
      'children-picture-book': ['어린이 그림책풍', 'Children picture-book'],
      'comic-strip': ['코믹 스트립풍', 'Comic strip'],
    };
    return labels[style][ko ? 0 : 1];
  }

  private formatAspectRatioLabel(aspectRatio: VisualAspectRatio): string {
    const ko = this.isKoreanUi();
    const labels: Record<VisualAspectRatio, [string, string]> = {
      '1:1': ['1:1 정사각형', '1:1 square'],
      '1:2': ['1:2 세로형', '1:2 portrait'],
      '2:1': ['2:1 가로형', '2:1 landscape'],
      a4: ['A4', 'A4'],
    };
    return labels[aspectRatio][ko ? 0 : 1];
  }

  private formatInsertPositionLabel(position: VisualInsertPosition): string {
    const ko = this.isKoreanUi();
    const labels: Record<VisualInsertPosition, [string, string]> = {
      top: ['문서 맨 위', 'Top of document'],
      cursor: ['현재 커서 위치', 'Current cursor position'],
      bottom: ['문서 맨 아래', 'Bottom of document'],
    };
    return labels[position][ko ? 0 : 1];
  }

  private async generateVisualFromActiveNoteInline(options: VisualGenerationOptions, assistantEl?: HTMLElement): Promise<void> {
    const runSession = this.ensureActiveSession();
    if (runSession.isRunning) {
      new Notice(this.isKoreanUi() ? '이미 CodexianM 작업이 진행 중입니다.' : 'CodexianM is already working.');
      return;
    }

    const activeFile = this.plugin.getActiveMarkdownFile();
    const context = await this.plugin.getActiveNoteContext();
    if (!context || !activeFile) {
      new Notice(this.isKoreanUi() ? '이미지를 만들려면 먼저 마크다운 노트를 열어주세요.' : 'Open a markdown note before generating an image.');
      return;
    }

    const mode = options.mode;
    const cartoonStyle = options.cartoonStyle;
    const aspectRatio = options.aspectRatio;
    const outputType = options.outputType;
    const insertPosition = options.insertPosition;
    const userPrompt = options.userPrompt;
    const estimateSeconds = 120;
    const startedAt = Date.now();
    const modeLabel = this.formatImageModeLabel(mode);
    const cartoonStyleLabel = mode === 'cartoon' ? this.formatCartoonStyleLabel(cartoonStyle) : '';
    const aspectRatioLabel = this.formatAspectRatioLabel(aspectRatio);
    const outputLabel = outputType.toUpperCase();
    const insertPositionLabel = this.formatInsertPositionLabel(insertPosition);
    let lastStatus = this.isKoreanUi()
      ? `현재 문서를 읽고 ${modeLabel} 형식의 이미지 프롬프트를 분석하고 있습니다.`
      : `Reading the current note and analyzing a ${modeLabel} image prompt.`;
    let progressPercent = 4;
    const progressSteps: string[] = [];
    const progressMessage: ConversationMessage = {
      id: `visual-progress-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      kind: 'visual-progress',
      status: 'running',
    };
    runSession.messages.push(progressMessage);
    this.updateSessionAfterMessage(runSession, progressMessage);

    runSession.isRunning = true;
    this.renderSessionTabs();
    const progressEl = assistantEl || this.createMessageEl('assistant');
    progressEl.dataset.messageId = progressMessage.id;
    const contentEl = progressEl.createDiv({ cls: 'oc-message-content' });
    const timeline = this.createProgressTimeline(progressEl);
    this.updateProgressBar(timeline, progressPercent);
    const titleEl = timeline.querySelector('.oc-progress-title') as HTMLElement | null;
    titleEl?.setText(this.isKoreanUi() ? '시각 자료 생성 진행 상황' : 'Visual generation progress');
    const listEl = timeline.querySelector('.oc-progress-list') as HTMLElement | null;

    const progressForStep = (message: string): number => {
      if (message.includes('읽고') || message.includes('Reading')) return 12;
      if (message.includes('분석') || message.includes('Analyzing')) return 28;
      if (message.includes('초안') || message.includes('Drafted')) return 45;
      if (message.includes('Codex CLI') || message.includes('Asking Codex')) return 62;
      if (message.includes('첨부 폴더') || message.includes('Preparing attachment')) return 72;
      if (message.includes('삽입') || message.includes('Embedding')) return 88;
      if (message.includes('완료') || message.includes('Visual embedded') || message.includes('Done')) return 96;
      return Math.min(92, 8 + progressSteps.length * 10);
    };

    const buildStatusMarkdown = (extra = '', includeSteps = false): string => {
      const elapsed = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const remaining = Math.max(0, estimateSeconds - elapsed);
      if (progressMessage.status === 'running') {
        const timeProgress = Math.min(95, Math.round(8 + (elapsed / estimateSeconds) * 82));
        progressPercent = Math.max(progressPercent, timeProgress);
        this.updateProgressBar(timeline, progressPercent);
      }
      const base = this.isKoreanUi()
        ? [
            `**${lastStatus}**`,
            '',
            `- 현재 문서: \`${activeFile.path}\``,
            `- 이미지 형식: ${modeLabel}`,
            cartoonStyleLabel ? `- 카툰 세부 스타일: ${cartoonStyleLabel}` : '',
            `- 가로 세로 비율: ${aspectRatioLabel}`,
            `- 파일 형식: ${outputLabel}`,
            `- 삽입 위치: ${insertPositionLabel}`,
            userPrompt ? `- 추가 명령사항: ${userPrompt}` : '- 추가 명령사항: 자동 판단',
            `- 예상 소요 시간: 약 ${Math.ceil(estimateSeconds / 60)}분`,
            `- 진행 시간: ${elapsed}초`,
            `- 남은 예상 시간: 약 ${remaining}초`,
            `- 진행률: ${progressPercent}% \`${this.formatTextProgressBar(progressPercent)}\``,
            extra ? `- 현재 단계: ${extra}` : '',
          ].filter(Boolean).join('\n')
        : [
            `**${lastStatus}**`,
            '',
            `- Current note: \`${activeFile.path}\``,
            `- Image style: ${modeLabel}`,
            cartoonStyleLabel ? `- Cartoon style: ${cartoonStyleLabel}` : '',
            `- Aspect ratio: ${aspectRatioLabel}`,
            `- File type: ${outputLabel}`,
            `- Insert position: ${insertPositionLabel}`,
            userPrompt ? `- Extra instructions: ${userPrompt}` : '- Extra instructions: Auto',
            `- Estimated time: about ${Math.ceil(estimateSeconds / 60)} minutes`,
            `- Elapsed: ${elapsed}s`,
            `- Estimated remaining: about ${remaining}s`,
            `- Progress: ${progressPercent}% \`${this.formatTextProgressBar(progressPercent)}\``,
            extra ? `- Current step: ${extra}` : '',
          ].filter(Boolean).join('\n');
      if (!includeSteps || progressSteps.length === 0) return base;

      const steps = progressSteps
        .map((step, index) => {
          const text = index === progressSteps.length - 1 ? `**${step}**` : step;
          return `- ${text}`;
        })
        .join('\n');
      const stepsTitle = this.isKoreanUi() ? '진행 상황' : 'Progress';
      return `${base}\n\n**${stepsTitle}**\n${steps}`;
    };

    const renderStatus = async (extra = ''): Promise<void> => {
      const visibleMarkdown = buildStatusMarkdown(extra, false);
      const storedMarkdown = buildStatusMarkdown(extra, true);
      progressMessage.content = storedMarkdown;
      progressMessage.timestamp = Date.now();
      this.updateSessionAfterMessage(runSession);

      if (contentEl.isConnected) {
        await this.renderMarkdown(visibleMarkdown, contentEl);
        return;
      }

      if (this.activeSessionId !== runSession.id || !this.messagesEl) return;
      const storedContentEl = this.messagesEl.querySelector<HTMLElement>(`[data-message-id="${progressMessage.id}"] .oc-message-content`);
      if (storedContentEl) {
        await this.renderMarkdown(storedMarkdown, storedContentEl);
      } else {
        this.renderActiveConversation();
      }
    };

    const addStep = (message: string): void => {
      const translated = this.translateVisualProgress(message);
      lastStatus = translated;
      if (progressSteps[progressSteps.length - 1] !== translated) {
        progressSteps.push(translated);
      }
      progressPercent = Math.max(progressPercent, progressForStep(translated));
      this.updateProgressBar(timeline, progressPercent);
      if (listEl) this.appendProgressStep(listEl, translated);
      void renderStatus(translated);
    };

    const timer = window.setInterval(() => {
      void renderStatus(lastStatus);
    }, 1000);

    try {
      await renderStatus(lastStatus);
      addStep(this.isKoreanUi() ? '현재 문서를 읽고 있습니다.' : 'Reading the current note.');
      const noteContent = context.content || await this.app.vault.read(activeFile);

      addStep(this.isKoreanUi() ? `${modeLabel} 형식의 이미지 프롬프트를 분석하고 있습니다.` : `Analyzing a ${modeLabel} image prompt.`);
      const draftedPrompt = await draftVisualPrompt({
        app: this.app,
        agent: runSession.agent,
        vaultPath: this.plugin.getVaultPath(),
        file: activeFile,
        mediaFolder: this.plugin.settings.mediaFolder,
        mode,
        cartoonStyle,
        aspectRatio,
        outputType,
        insertPosition,
        cursorOffset: options.cursorOffset,
        userPrompt,
        noteContent,
        selection: context.selection,
        onProgress: addStep,
      });

      const promptForGeneration = draftedPrompt || buildImagePrompt({
        mode,
        cartoonStyle,
        aspectRatio,
        outputType,
        userPrompt,
        noteTitle: activeFile.basename,
        noteContent,
        selection: context.selection,
      });
      addStep(this.isKoreanUi() ? '이미지 프롬프트 초안을 만들었습니다.' : 'Drafted the image prompt.');
      addStep(this.isKoreanUi() ? `Codex CLI로 ${outputLabel} 이미지를 생성하고 있습니다.` : `Asking Codex CLI to create the ${outputLabel}.`);

      const generated = await generateVisualAsset({
        app: this.app,
        agent: runSession.agent,
        vaultPath: this.plugin.getVaultPath(),
        file: activeFile,
        mediaFolder: this.plugin.settings.mediaFolder,
        mode,
        cartoonStyle,
        aspectRatio,
        outputType,
        insertPosition,
        cursorOffset: options.cursorOffset,
        userPrompt,
        generatedPrompt: promptForGeneration,
        noteContent,
        selection: context.selection,
        onProgress: addStep,
      });

      lastStatus = this.isKoreanUi()
        ? `완료했습니다. 생성된 이미지를 ${insertPositionLabel}에 삽입했습니다: ${generated.path}`
        : `Done. Embedded the generated image at ${insertPositionLabel}: ${generated.path}`;
      addStep(lastStatus);
      const elapsed = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const finalMarkdown = this.isKoreanUi()
        ? [
            '**이미지를 생성하고 문서에 추가 완료했습니다. 기다리시느라 수고하셨어요. 다음 작업을 진행하세요.**',
            '',
            `- 생성 파일: \`${generated.path}\``,
            `- 이미지 형식: ${modeLabel}`,
            cartoonStyleLabel ? `- 카툰 세부 스타일: ${cartoonStyleLabel}` : '',
            `- 가로 세로 비율: ${aspectRatioLabel}`,
            `- 파일 형식: ${outputLabel}`,
            `- 삽입 위치: ${insertPositionLabel}`,
            userPrompt ? `- 추가 명령사항: ${userPrompt}` : '- 추가 명령사항: 자동 판단',
            `- 총 소요 시간: ${elapsed}초`,
          ].filter(Boolean).join('\n')
        : [
            '**The image has been generated and added to the document. Thanks for waiting. You can continue with the next task.**',
            '',
            `- Generated file: \`${generated.path}\``,
            `- Image style: ${modeLabel}`,
            cartoonStyleLabel ? `- Cartoon style: ${cartoonStyleLabel}` : '',
            `- Aspect ratio: ${aspectRatioLabel}`,
            `- File type: ${outputLabel}`,
            `- Insert position: ${insertPositionLabel}`,
            userPrompt ? `- Extra instructions: ${userPrompt}` : '- Extra instructions: Auto',
            `- Total time: ${elapsed}s`,
          ].filter(Boolean).join('\n');
      await this.renderMarkdown(finalMarkdown, contentEl);
      progressPercent = 100;
      this.updateProgressBar(timeline, progressPercent, 'complete');
      progressMessage.content = finalMarkdown;
      progressMessage.timestamp = Date.now();
      progressMessage.status = 'complete';
      this.updateSessionAfterMessage(runSession, progressMessage);
      if (progressEl.isConnected) {
        this.createCopyAnswerButton(progressEl, finalMarkdown);
      } else if (this.activeSessionId === runSession.id) {
        this.renderActiveConversation();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const errorMessage = this.isKoreanUi() ? `시각 자료 생성 실패: ${message}` : `Visual generation failed: ${message}`;
      addStep(errorMessage);
      this.updateProgressBar(timeline, progressPercent, 'error');
      await this.renderMarkdown(`**${errorMessage}**`, contentEl);
      progressMessage.role = 'error';
      progressMessage.content = errorMessage;
      progressMessage.timestamp = Date.now();
      progressMessage.status = 'error';
      this.updateSessionAfterMessage(runSession, progressMessage);
      if (!progressEl.isConnected && this.activeSessionId === runSession.id) {
        this.renderActiveConversation();
      }
    } finally {
      window.clearInterval(timer);
      runSession.isRunning = false;
      this.renderSessionTabs();
    }
  }

  private translateVisualProgress(message: string): string {
    if (!this.isKoreanUi()) return message;
    if (message.startsWith('Codex:')) return message;
    if (message.includes('Preparing attachment folder')) return '첨부 폴더를 준비하고 있습니다.';
    if (message.includes('Asking Codex CLI to create the PNG')) return 'Codex CLI로 PNG 이미지를 생성하고 있습니다.';
    if (message.includes('Asking Codex CLI to create the SVG')) return 'Codex CLI로 SVG 이미지를 생성하고 있습니다.';
    if (message.includes('Embedding generated PNG at the top of the note')) return '생성된 PNG를 문서 맨 위에 삽입하고 있습니다.';
    if (message.includes('Embedding generated SVG at the top of the note')) return '생성된 SVG를 문서 맨 위에 삽입하고 있습니다.';
    if (message.includes('Embedding generated PNG at the current cursor position')) return '생성된 PNG를 현재 커서 위치에 삽입하고 있습니다.';
    if (message.includes('Embedding generated SVG at the current cursor position')) return '생성된 SVG를 현재 커서 위치에 삽입하고 있습니다.';
    if (message.includes('Embedding generated PNG at the bottom of the note')) return '생성된 PNG를 문서 맨 아래에 삽입하고 있습니다.';
    if (message.includes('Embedding generated SVG at the bottom of the note')) return '생성된 SVG를 문서 맨 아래에 삽입하고 있습니다.';
    if (message.includes('Visual embedded:')) return message.replace('Visual embedded:', '시각 자료 삽입 완료:');
    if (message.includes('Prompt draft warning:')) return message.replace('Prompt draft warning:', '프롬프트 초안 경고:');
    if (message.includes('PNG file was not created')) return '예상 위치에 PNG 파일이 생성되지 않았습니다.';
    if (message.includes('SVG file was not created')) return '예상 위치에 SVG 파일이 생성되지 않았습니다.';
    return message;
  }

  private appendMessage(message: ConversationMessage): void {
    this.appendMessageToSession(this.ensureActiveSession(), message);
  }

  private appendMessageToSession(session: ConversationSession, message: ConversationMessage): HTMLElement | null {
    session.messages.push(message);
    this.updateSessionAfterMessage(session, message);
    if (session.id !== this.activeSessionId) return null;
    this.messages = session.messages;
    const el = this.createMessageEl(message.role);
    if (message.images && message.images.length > 0) {
      this.renderMessageImages(el, message.images);
    }
    const content = el.createDiv({ cls: 'oc-message-content' });
    if (message.role === 'assistant') {
      void this.renderMarkdown(message.content, content);
      if (this.shouldShowCopyButton(message)) {
        this.createCopyAnswerButton(el, message.content);
      }
    } else {
      content.setText(message.content);
    }
    return el;
  }

  private createCopyAnswerButton(parent: HTMLElement, text: string): void {
    if (!text.trim()) return;
    parent.querySelector('.oc-message-actions')?.remove();

    const actions = parent.createDiv({ cls: 'oc-message-actions' });
    const button = actions.createEl('button', {
      cls: 'oc-message-copy-btn',
      attr: {
        type: 'button',
        'aria-label': this.isKoreanUi() ? '답변 복사' : 'Copy answer',
        title: this.isKoreanUi() ? '답변 복사' : 'Copy answer',
      },
    });
    setIcon(button.createSpan({ cls: 'oc-message-copy-icon' }), 'copy');
    const label = button.createSpan({ cls: 'oc-message-copy-label', text: this.isKoreanUi() ? '복사' : 'Copy' });

    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        label.setText(this.isKoreanUi() ? '복사됨' : 'Copied');
        button.classList.add('is-copied');
        window.setTimeout(() => {
          label.setText(this.isKoreanUi() ? '복사' : 'Copy');
          button.classList.remove('is-copied');
        }, 1400);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        new Notice(this.isKoreanUi() ? `복사하지 못했습니다: ${message}` : `Failed to copy: ${message}`);
      }
    });
  }

  private createMessageEl(role: ConversationMessage['role']): HTMLElement {
    if (this.welcomeEl) {
      this.welcomeEl.remove();
      this.welcomeEl = null;
    }
    const className = role === 'user'
      ? 'oc-message oc-message-user'
      : role === 'error'
        ? 'oc-message oc-message-assistant oc-message-error'
        : 'oc-message oc-message-assistant';
    const el = this.messagesEl!.createDiv({ cls: className });
    this.messagesEl!.scrollTop = this.messagesEl!.scrollHeight;
    return el;
  }

  private renderMessageImages(parent: HTMLElement, images: ChatImageAttachment[]): void {
    const container = parent.createDiv({ cls: 'oc-message-images' });
    for (const image of images) {
      const imageEl = container.createDiv({ cls: 'oc-message-image' });
      imageEl.createEl('img', {
        attr: {
          src: `data:${image.mediaType};base64,${image.data}`,
          alt: image.name,
        },
      });
      imageEl.addEventListener('click', () => this.showImageModal(image));
    }
  }

  private createProgressTimeline(parent: HTMLElement): HTMLElement {
    const wrapper = parent.createDiv({ cls: 'oc-progress-timeline' });
    const header = wrapper.createDiv({ cls: 'oc-progress-header' });
    header.createSpan({ cls: 'oc-progress-dot' });
    header.createSpan({ cls: 'oc-progress-title', text: 'Codex working steps' });
    const progressRow = wrapper.createDiv({ cls: 'oc-progress-bar-row' });
    const progressBar = progressRow.createDiv({
      cls: 'oc-progress-bar',
      attr: {
        role: 'progressbar',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': '0',
      },
    });
    progressBar.createDiv({ cls: 'oc-progress-bar-fill' });
    progressRow.createSpan({ cls: 'oc-progress-bar-value', text: '0%' });
    wrapper.createDiv({ cls: 'oc-progress-list' });
    return wrapper;
  }

  private updateProgressBar(timeline: HTMLElement, percent: number, state: 'running' | 'complete' | 'error' = 'running'): void {
    const safePercent = Math.max(0, Math.min(100, Math.round(percent)));
    const bar = timeline.querySelector<HTMLElement>('.oc-progress-bar');
    const label = timeline.querySelector<HTMLElement>('.oc-progress-bar-value');
    timeline.toggleClass('is-complete', state === 'complete');
    timeline.toggleClass('is-error', state === 'error');
    if (!bar) return;
    bar.style.setProperty('--oc-progress-percent', `${safePercent}%`);
    bar.setAttribute('aria-valuenow', String(safePercent));
    label?.setText(`${safePercent}%`);
  }

  private formatTextProgressBar(percent: number): string {
    const total = 16;
    const filled = Math.max(0, Math.min(total, Math.round((percent / 100) * total)));
    return `${'█'.repeat(filled)}${'░'.repeat(total - filled)}`;
  }

  private appendProgressStep(listEl: HTMLElement, message: string): void {
    for (const step of Array.from(listEl.querySelectorAll<HTMLElement>('.oc-progress-step.is-current'))) {
      step.removeClass('is-current');
    }

    const previous = listEl.lastElementChild;
    if (previous instanceof HTMLElement && previous.textContent === message) {
      previous.addClass('is-current');
      previous.scrollIntoView({ block: 'nearest' });
      return;
    }

    const item = listEl.createDiv({ cls: 'oc-progress-step is-current' });
    item.setText(message);
    const maxItems = 24;
    while (listEl.children.length > maxItems) {
      listEl.firstElementChild?.remove();
    }
    item.scrollIntoView({ block: 'nearest' });
    if (this.messagesEl) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private async renderMarkdown(markdown: string, el: HTMLElement): Promise<void> {
    el.empty();
    await MarkdownRenderer.renderMarkdown(markdown, el, '', this);
    if (this.messagesEl) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
}
