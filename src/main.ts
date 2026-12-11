import {
	App,
	Component,
	FileSystemAdapter,
	ItemView,
	MarkdownRenderer,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	WorkspaceLeaf,
	setIcon,
} from "obsidian";
import type { ChildProcess } from "child_process";

const VIEW_TYPE_ANTIGRAVITY = "antigravity-chat-view";
const PROCESS_TIMEOUT_MS = 600_000;

type AgentMode = "plan" | "accept-edits" | "auto";

interface ModelOption {
	id: string;
	label: string;
}

const DEFAULT_MODEL_OPTION: ModelOption = {
	id: "",
	label: "Default",
};

interface AntigravitySettings {
	binaryPath: string;
	defaultMode: AgentMode;
	selectedModel: string;
	includeActiveNote: boolean;
	vaultSafetyGuard: boolean;
	cachedModels: ModelOption[];
}

const DEFAULT_SETTINGS: AntigravitySettings = {
	binaryPath: "",
	defaultMode: "auto",
	selectedModel: "",
	includeActiveNote: true,
	vaultSafetyGuard: false,
	cachedModels: [],
};

const DIRECT_EDIT_INSTRUCTIONS = [
	"Modalità operativa diretta nel vault Obsidian:",
	"- Quando l'utente chiede di creare, modificare, riorganizzare, rinominare, eliminare o convertire file (Markdown, Canvas, PDF, immagini, documenti o altri file nel vault), applica direttamente le modifiche ai file su disco usando i tuoi tool (write_to_file, replace_file_content, multi_replace_file_content, run_command, ecc.).",
	"- Non incollare in chat l'intero contenuto riscritto della nota se lo hai già applicato al file: rispondi in chat solo con un riepilogo sintetico e preciso delle operazioni eseguite.",
	"- Per file binari o non testuali (PDF, immagini, DOCX, XLSX, ecc.), puoi ispezionarli con view_file oppure elaborarlosi/generarli tramite run_command (Python o utility macOS come textutil, sips, ecc.) direttamente nella directory del vault.",
	"- Quando modifichi note Markdown esistenti, preserva l'eventuale frontmatter YAML (---) e la sintassi LaTeX ($...$, $$...$$) salvo diversa richiesta.",
].join("\n");

const OPTIONAL_VAULT_SAFETY_RULES = [
	"Restrizioni attive (su richiesta dell'utente):",
	"- Non leggere, modificare o eliminare file nella cartella .obsidian/.",
	"- Non rinominare né eliminare file .md esistenti.",
].join("\n");

function stripAnsi(text: string): string {
	return text.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
}

function formatModelLabel(id: string): string {
	if (!id) return "Default";
	const withoutPrefix = id.replace(/^gemini-\d+-/i, "");
	const parts = withoutPrefix.split("-").filter(Boolean);
	if (parts.length >= 2) {
		const base = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
		const variant = parts
			.slice(1)
			.map((p) =>
				p.toLowerCase() === "xhigh"
					? "XHigh"
					: p.charAt(0).toUpperCase() + p.slice(1)
			)
			.join(" ");
		return `${base} (${variant})`;
	}
	return id;
}

function resolveAgyBinary(configuredPath: string): string {
	const fs = require("fs");
	const path = require("path");
	const os = require("os");

	if (configuredPath && configuredPath.trim()) {
		return configuredPath.trim();
	}

	if (process.platform === "win32") {
		const winCandidates = [
			path.join(process.env.LOCALAPPDATA || "", "Programs", "Antigravity", "agy.exe"),
			path.join(os.homedir(), ".local", "bin", "agy.exe"),
		];
		for (const candidate of winCandidates) {
			if (candidate && fs.existsSync(candidate)) return candidate;
		}
		return "agy.exe";
	}

	const unixCandidates = [
		"/opt/homebrew/bin/agy",
		"/usr/local/bin/agy",
		path.join(os.homedir(), ".local/bin/agy"),
	];
	for (const candidate of unixCandidates) {
		if (fs.existsSync(candidate)) return candidate;
	}

	return "agy";
}

function getShellEnv(): NodeJS.ProcessEnv {
	if (process.platform === "win32") {
		return { ...process.env, NO_COLOR: "1" };
	}
	return {
		...process.env,
		NO_COLOR: "1",
		PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ""}`,
	};
}

export default class AntigravityChatPlugin extends Plugin {
	settings: AntigravitySettings;

	async onload() {
		await this.loadSettings();

		this.registerView(
			VIEW_TYPE_ANTIGRAVITY,
			(leaf) => new AntigravityChatView(leaf, this)
		);

		this.addRibbonIcon("bot", "Gemini Chat", () => {
			this.activateView();
		});

		this.addCommand({
			id: "open-antigravity-chat",
			name: "Apri chat Gemini",
			callback: () => this.activateView(),
		});

		this.addSettingTab(new AntigravitySettingTab(this.app, this));
	}

	async activateView() {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null =
			workspace.getLeavesOfType(VIEW_TYPE_ANTIGRAVITY)[0] ?? null;

		if (!leaf) {
			const rightLeaf = workspace.getRightLeaf(false);
			if (rightLeaf) {
				leaf = rightLeaf;
				await leaf.setViewState({ type: VIEW_TYPE_ANTIGRAVITY, active: true });
			}
		}

		if (leaf) {
			workspace.revealLeaf(leaf);
		}
	}

	async loadSettings() {
		const raw = (await this.loadData()) || {};
		this.settings = {
			binaryPath:
				typeof raw.binaryPath === "string"
					? raw.binaryPath
					: DEFAULT_SETTINGS.binaryPath,
			defaultMode:
				raw.defaultMode === "plan" ||
				raw.defaultMode === "accept-edits" ||
				raw.defaultMode === "auto"
					? raw.defaultMode
					: DEFAULT_SETTINGS.defaultMode,
			selectedModel:
				typeof raw.selectedModel === "string"
					? raw.selectedModel
					: DEFAULT_SETTINGS.selectedModel,
			includeActiveNote:
				typeof raw.includeActiveNote === "boolean"
					? raw.includeActiveNote
					: DEFAULT_SETTINGS.includeActiveNote,
			vaultSafetyGuard:
				typeof raw.vaultSafetyGuard === "boolean"
					? raw.vaultSafetyGuard
					: DEFAULT_SETTINGS.vaultSafetyGuard,
			cachedModels: Array.isArray(raw.cachedModels)
				? raw.cachedModels.filter(
						(m: any) =>
							m && typeof m.id === "string" && typeof m.label === "string"
					)
				: [],
		};
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class AntigravityChatView extends ItemView {
	plugin: AntigravityChatPlugin;
	private conversationId: string | null = null;
	private activeProcess: ChildProcess | null = null;
	private isAborted = false;
	private sessionComponent: Component = new Component();
	private contextChipEl: HTMLButtonElement | null = null;
	private chipTextEl: HTMLSpanElement | null = null;
	private modelSelectEl: HTMLSelectElement | null = null;
	private mentionMenuEl: HTMLDivElement | null = null;
	private mentionMatches: TFile[] = [];
	private mentionSelectedIndex = 0;

	private lastActiveFile: TFile | null = null;
	private lastSelectionText = "";

	constructor(leaf: WorkspaceLeaf, plugin: AntigravityChatPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_ANTIGRAVITY;
	}

	getDisplayText(): string {
		return "Gemini";
	}

	getIcon(): string {
		return "bot";
	}

	async onOpen() {
		this.sessionComponent.load();
		const viewContent = this.containerEl.children[1] as HTMLElement;
		viewContent.empty();
		viewContent.style.padding = "0";
		viewContent.style.overflow = "hidden";

		const container = viewContent.createDiv({ cls: "ag-chat-container" });

		this.syncActiveFileState();

		// Header
		const header = container.createDiv({ cls: "ag-header" });
		const brand = header.createDiv({ cls: "ag-header-brand" });
		const brandIcon = brand.createSpan({ cls: "ag-header-icon" });
		setIcon(brandIcon, "sparkles");
		brand.createSpan({ cls: "ag-header-title", text: "Gemini" });

		const controls = header.createDiv({ cls: "ag-controls" });
		const modeSelect = controls.createEl("select", { cls: "ag-select" });
		modeSelect.title = "Modalità agente";
		const modes: Array<{ value: AgentMode; label: string }> = [
			{ value: "auto", label: "Auto" },
			{ value: "accept-edits", label: "Edit" },
			{ value: "plan", label: "Plan" },
		];
		for (const m of modes) {
			const opt = modeSelect.createEl("option", { value: m.value, text: m.label });
			if (m.value === this.plugin.settings.defaultMode) opt.selected = true;
		}
		modeSelect.onchange = async () => {
			this.plugin.settings.defaultMode = modeSelect.value as AgentMode;
			await this.plugin.saveSettings();
		};

		const newChatBtn = controls.createEl("button", { cls: "ag-icon-btn" });
		newChatBtn.type = "button";
		newChatBtn.title = "Nuova chat";
		setIcon(newChatBtn, "plus");

		// Area messaggi + scroll intelligente
		const messagesWrap = container.createDiv({ cls: "ag-messages-wrap" });
		const messagesEl = messagesWrap.createDiv({ cls: "ag-messages" });

		const scrollBottomBtn = messagesWrap.createEl("button", {
			cls: "ag-scroll-bottom-btn",
		});
		scrollBottomBtn.type = "button";
		scrollBottomBtn.title = "Vai in fondo";
		setIcon(scrollBottomBtn, "arrow-down");

		let isUserScrolledUp = false;
		const scrollToBottom = (force = false) => {
			if (force || !isUserScrolledUp) {
				messagesEl.scrollTop = messagesEl.scrollHeight;
				isUserScrolledUp = false;
				scrollBottomBtn.removeClass("is-visible");
			}
		};

		messagesEl.addEventListener("scroll", () => {
			const distanceFromBottom =
				messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
			isUserScrolledUp = distanceFromBottom > 60;
			scrollBottomBtn.toggleClass("is-visible", isUserScrolledUp);
		});

		scrollBottomBtn.onclick = () => scrollToBottom(true);

		const showEmptyState = () => {
			messagesEl.empty();
			const empty = messagesEl.createDiv({ cls: "ag-empty-state" });
			empty.createDiv({ cls: "ag-empty-title", text: "Chiedi o modifica nel vault" });
			empty.createDiv({
				text: "Usa @ per citare note, PDF o immagini — le modifiche vengono applicate ai file",
			});
			scrollBottomBtn.removeClass("is-visible");
		};
		showEmptyState();

		// Navigazione wikilink interni
		messagesEl.addEventListener("click", (evt: MouseEvent) => {
			const target = evt.target as HTMLElement;
			const link = target.closest("a.internal-link") as HTMLAnchorElement | null;
			if (link) {
				evt.preventDefault();
				const href = link.getAttribute("data-href") || link.getAttribute("href");
				if (href) {
					const sourcePath = this.lastActiveFile?.path ?? "";
					this.app.workspace.openLinkText(href, sourcePath, false);
				}
			}
		});

		newChatBtn.onclick = () => {
			if (this.activeProcess) {
				this.isAborted = true;
				this.activeProcess.kill();
				this.activeProcess = null;
			}
			this.conversationId = null;
			this.sessionComponent.unload();
			this.sessionComponent = new Component();
			this.sessionComponent.load();
			showEmptyState();
		};

		// Composer + menu @ (tutti i file del vault: md, pdf, immagini, canvas, ecc.)
		const composerWrap = container.createDiv({ cls: "ag-composer-wrap" });
		const mentionMenu = composerWrap.createDiv({ cls: "ag-mention-menu" });
		this.mentionMenuEl = mentionMenu;

		const composer = composerWrap.createDiv({ cls: "ag-composer" });
		const textarea = composer.createEl("textarea", {
			cls: "ag-textarea",
			attr: { placeholder: "Chiedi o modifica nel vault...", rows: "2" },
		});

		const autoResize = () => {
			textarea.style.height = "auto";
			textarea.style.height = `${Math.min(textarea.scrollHeight, 150)}px`;
		};

		const closeMentionMenu = () => {
			mentionMenu.removeClass("is-open");
			mentionMenu.empty();
			this.mentionMatches = [];
			this.mentionSelectedIndex = 0;
		};

		const insertMention = (file: TFile) => {
			const cursor = textarea.selectionStart ?? textarea.value.length;
			const before = textarea.value.slice(0, cursor);
			const after = textarea.value.slice(cursor);
			const replacedBefore = before.replace(/@([^\s@]*)$/, `@"${file.path}" `);
			textarea.value = replacedBefore + after;
			const newCursor = replacedBefore.length;
			textarea.setSelectionRange(newCursor, newCursor);
			textarea.focus();
			autoResize();
			closeMentionMenu();
		};

		const updateMentionMenu = () => {
			const cursor = textarea.selectionStart ?? textarea.value.length;
			const before = textarea.value.slice(0, cursor);
			const match = before.match(/(?:^|\s)@([^\s@]*)$/);

			if (!match) {
				closeMentionMenu();
				return;
			}

			const query = match[1].toLowerCase();
			const files = this.app.vault
				.getFiles()
				.filter((f) => {
					if (!query.startsWith(".obsidian") && f.path.startsWith(".obsidian/")) {
						return false;
					}
					return (
						f.name.toLowerCase().includes(query) ||
						f.path.toLowerCase().includes(query)
					);
				})
				.slice(0, 8);

			if (files.length === 0) {
				closeMentionMenu();
				return;
			}

			this.mentionMatches = files;
			this.mentionSelectedIndex = 0;
			mentionMenu.empty();
			mentionMenu.addClass("is-open");

			files.forEach((file, idx) => {
				const item = mentionMenu.createDiv({
					cls: `ag-mention-item${idx === 0 ? " is-selected" : ""}`,
				});
				const displayTitle =
					file.extension === "md" ? file.basename : file.name;
				item.createDiv({ cls: "ag-mention-title", text: displayTitle });
				item.createDiv({ cls: "ag-mention-path", text: file.path });
				item.onmousedown = (e) => {
					e.preventDefault();
					insertMention(file);
				};
			});
		};

		textarea.addEventListener("input", () => {
			autoResize();
			updateMentionMenu();
		});

		const footer = composer.createDiv({ cls: "ag-composer-footer" });
		const footerLeft = footer.createDiv({ cls: "ag-footer-left" });

		// Chip file attivo (qualsiasi formato) / selezione
		const chip = footerLeft.createEl("button", { cls: "ag-context-chip" });
		chip.type = "button";
		const chipIcon = chip.createSpan({ cls: "ag-chip-icon" });
		setIcon(chipIcon, "file-text");
		this.chipTextEl = chip.createSpan({ cls: "ag-chip-text" });
		this.contextChipEl = chip;
		this.updateContextChip();

		chip.onclick = async () => {
			this.plugin.settings.includeActiveNote = !this.plugin.settings.includeActiveNote;
			await this.plugin.saveSettings();
			this.updateContextChip();
		};

		const modelRow = footerLeft.createDiv({ cls: "ag-model-row" });

		// Selettore unico modello
		const modelSelect = modelRow.createEl("select", {
			cls: "ag-select ag-select-subtle",
		});
		modelSelect.title = "Modello Gemini";
		this.modelSelectEl = modelSelect;
		this.populateModels([DEFAULT_MODEL_OPTION, ...this.plugin.settings.cachedModels]);
		this.loadAvailableModels();

		modelSelect.onchange = async () => {
			this.plugin.settings.selectedModel = modelSelect.value;
			await this.plugin.saveSettings();
		};

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.syncActiveFileState();
			})
		);
		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.syncActiveFileState();
			})
		);
		this.registerDomEvent(document, "selectionchange", () => {
			const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (mdView && mdView.file) {
				this.lastActiveFile = mdView.file;
				this.lastSelectionText = mdView.editor.getSelection().trim();
				this.updateContextChip();
			}
		});

		const actionBtn = footer.createEl("button", {
			cls: "ag-send-btn mod-cta",
		});
		actionBtn.type = "button";
		actionBtn.title = "Invia (Invio)";
		setIcon(actionBtn, "arrow-up");

		const triggerSend = () => {
			if (this.activeProcess) {
				this.isAborted = true;
				this.activeProcess.kill();
				this.activeProcess = null;
				return;
			}
			const prompt = textarea.value.trim();
			if (!prompt) return;
			closeMentionMenu();
			textarea.value = "";
			autoResize();
			this.sendMessage(prompt, messagesEl, actionBtn, scrollToBottom);
		};

		actionBtn.onclick = triggerSend;

		textarea.addEventListener("keydown", (e: KeyboardEvent) => {
			if (e.isComposing) return;

			if (mentionMenu.hasClass("is-open") && this.mentionMatches.length > 0) {
				if (e.key === "ArrowDown") {
					e.preventDefault();
					this.mentionSelectedIndex =
						(this.mentionSelectedIndex + 1) % this.mentionMatches.length;
					this.highlightMentionItem();
					return;
				}
				if (e.key === "ArrowUp") {
					e.preventDefault();
					this.mentionSelectedIndex =
						(this.mentionSelectedIndex - 1 + this.mentionMatches.length) %
						this.mentionMatches.length;
					this.highlightMentionItem();
					return;
				}
				if (e.key === "Enter" || e.key === "Tab") {
					e.preventDefault();
					insertMention(this.mentionMatches[this.mentionSelectedIndex]);
					return;
				}
				if (e.key === "Escape") {
					e.preventDefault();
					closeMentionMenu();
					return;
				}
			}

			if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				triggerSend();
			}
		});
	}

	private syncActiveFileState() {
		const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (mdView && mdView.file) {
			this.lastActiveFile = mdView.file;
			this.lastSelectionText = mdView.editor.getSelection().trim();
		} else {
			const activeFile = this.app.workspace.getActiveFile();
			if (activeFile) {
				if (this.lastActiveFile?.path !== activeFile.path) {
					this.lastSelectionText = "";
				}
				this.lastActiveFile = activeFile;
			} else {
				this.lastActiveFile = null;
				this.lastSelectionText = "";
			}
		}
		this.updateContextChip();
	}

	private highlightMentionItem() {
		if (!this.mentionMenuEl) return;
		const items = Array.from(this.mentionMenuEl.querySelectorAll(".ag-mention-item"));
		items.forEach((el, idx) => {
			el.toggleClass("is-selected", idx === this.mentionSelectedIndex);
		});
	}

	private populateModels(models: ModelOption[]) {
		if (!this.modelSelectEl) return;
		this.modelSelectEl.empty();

		const current = this.plugin.settings.selectedModel;
		const exists = models.some((m) => m.id === current);
		const list = exists
			? models
			: [{ id: current, label: formatModelLabel(current) }, ...models];

		for (const m of list) {
			const opt = this.modelSelectEl.createEl("option", {
				value: m.id,
				text: m.label,
			});
			if (m.id === current) opt.selected = true;
		}
	}

	private loadAvailableModels() {
		const { execFile } = require("child_process");
		const binary = resolveAgyBinary(this.plugin.settings.binaryPath);

		execFile(
			binary,
			["models"],
			{ env: getShellEnv(), timeout: 5000 },
			async (err: Error | null, stdout: string) => {
				if (err || !stdout) return;
				const parsedModels: ModelOption[] = [];
				for (const rawLine of stripAnsi(stdout).split("\n")) {
					const line = rawLine.trim();
					if (!line) continue;
					const match = line.match(/^(\S+)\s+(.+)$/);
					if (match) {
						const id = match[1];
						const label = match[2].replace(/^Gemini\s+\d+\s+/i, "");
						parsedModels.push({ id, label });
					}
				}
				if (parsedModels.length > 0) {
					const changed =
						JSON.stringify(parsedModels) !==
						JSON.stringify(this.plugin.settings.cachedModels);
					if (changed) {
						this.plugin.settings.cachedModels = parsedModels;
						await this.plugin.saveSettings();
					}
					this.populateModels([DEFAULT_MODEL_OPTION, ...parsedModels]);
				}
			}
		);
	}

	private updateContextChip() {
		if (!this.contextChipEl || !this.chipTextEl) return;
		const file = this.lastActiveFile;
		const enabled = this.plugin.settings.includeActiveNote && Boolean(file);

		this.contextChipEl.toggleClass("is-active", enabled);
		if (!file) {
			this.chipTextEl.setText("Nessun file");
			this.contextChipEl.title = "Apri un file per includerlo nel contesto";
		} else {
			const displayName = file.extension === "md" ? file.basename : file.name;
			if (this.plugin.settings.includeActiveNote) {
				const suffix = this.lastSelectionText ? " · sel" : "";
				this.chipTextEl.setText(`${displayName}${suffix}`);
				this.contextChipEl.title = this.lastSelectionText
					? `File + selezione inclusa: ${file.path}`
					: `File incluso: ${file.path}`;
			} else {
				this.chipTextEl.setText(`${displayName} (off)`);
				this.contextChipEl.title = "Clicca per includere il file attivo";
			}
		}
	}

	async onClose() {
		if (this.activeProcess) {
			this.isAborted = true;
			this.activeProcess.kill();
			this.activeProcess = null;
		}
		this.sessionComponent.unload();
	}

	private buildPromptWithContext(
		userPrompt: string,
		targetFile: TFile | null,
		mode: AgentMode
	): string {
		const parts: string[] = [];

		if (mode !== "plan") {
			parts.push(DIRECT_EDIT_INSTRUCTIONS);
		}

		if (this.plugin.settings.vaultSafetyGuard) {
			parts.push(OPTIONAL_VAULT_SAFETY_RULES);
		}

		if (this.plugin.settings.includeActiveNote && targetFile) {
			if (targetFile.extension === "md") {
				parts.push(`Nota attiva in Obsidian: "${targetFile.path}".`);
			} else {
				parts.push(
					`File attivo in Obsidian (formato .${targetFile.extension}): "${targetFile.path}".`
				);
			}
			if (this.lastSelectionText) {
				parts.push(
					`Testo selezionato dall'utente nel file attivo:\n"""\n${this.lastSelectionText}\n"""`
				);
			}
		}

		parts.push(`Richiesta utente: ${userPrompt}`);
		return parts.join("\n\n");
	}

	private renderThinkingState(container: HTMLElement, statusLabel: string) {
		container.empty();
		const row = container.createDiv({ cls: "ag-thinking-row" });
		const dots = row.createSpan({ cls: "ag-typing-dots" });
		dots.createSpan();
		dots.createSpan();
		dots.createSpan();
		row.createSpan({ text: statusLabel });
	}

	private async sendMessage(
		userPrompt: string,
		messagesEl: HTMLElement,
		actionBtn: HTMLButtonElement,
		scrollToBottom: (force?: boolean) => void
	) {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) {
			new Notice("Vault locale non supportato.");
			return;
		}

		const emptyState = messagesEl.querySelector(".ag-empty-state");
		if (emptyState) emptyState.remove();

		const { spawn } = require("child_process");
		const vaultPath = adapter.getBasePath();
		const targetFile = this.lastActiveFile;
		const mode = this.plugin.settings.defaultMode;

		let backupContent: string | null = null;
		if (targetFile && targetFile.extension === "md" && mode !== "plan") {
			try {
				backupContent = await this.app.vault.read(targetFile);
			} catch {
				backupContent = null;
			}
		}

		const fullPrompt = this.buildPromptWithContext(userPrompt, targetFile, mode);

		const userBubble = messagesEl.createDiv({ cls: "ag-msg-user" });
		userBubble.setText(userPrompt);

		const botWrap = messagesEl.createDiv({ cls: "ag-msg-bot-wrap" });
		const botBubble = botWrap.createDiv({ cls: "ag-msg-bot" });
		this.renderThinkingState(botBubble, "Elaborazione");
		scrollToBottom(true);

		const args: string[] = [
			"-p",
			fullPrompt,
			"--mode",
			mode,
			"--dangerously-skip-permissions",
			"--output-format",
			"stream-json",
		];

		if (this.plugin.settings.selectedModel) {
			args.push("--model", this.plugin.settings.selectedModel);
		}

		if (this.conversationId) {
			args.push("--conversation", this.conversationId);
		}

		const binary = resolveAgyBinary(this.plugin.settings.binaryPath);
		const startTime = Date.now();
		this.isAborted = false;

		actionBtn.removeClass("mod-cta");
		actionBtn.addClass("is-stop");
		actionBtn.title = "Interrompi";
		setIcon(actionBtn, "square");

		let child: ChildProcess;
		try {
			child = spawn(binary, args, {
				cwd: vaultPath,
				env: getShellEnv(),
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (err: any) {
			botBubble.empty();
			botBubble.addClass("ag-msg-error");
			botBubble.setText(`Impossibile avviare Antigravity CLI: ${err.message}`);
			this.resetButton(actionBtn);
			return;
		}

		this.activeProcess = child;

		const killTimer = window.setTimeout(() => {
			if (this.activeProcess === child) {
				this.isAborted = true;
				child.kill();
				new Notice("Timeout raggiunto (10 min): esecuzione interrotta.");
			}
		}, PROCESS_TIMEOUT_MS);

		let lineBuffer = "";
		let streamedText = "";
		let finalResultText = "";
		let errorText = "";
		let stderrBuf = "";

		const handleNdjsonLine = (rawLine: string) => {
			const line = stripAnsi(rawLine).trim();
			if (!line) return;

			try {
				const obj = JSON.parse(line);
				const convId =
					obj.conversation_id ||
					obj.step_update?.conversation_id ||
					obj.result?.conversation_id;
				if (convId) {
					this.conversationId = String(convId);
				}

				if (obj.error) {
					errorText = String(obj.error);
				}

				const eventName = String(obj.event || "");

				if (eventName === "step_update" && obj.step_update) {
					const step = obj.step_update;
					const stepType = String(step.step_type || "");

					if (stepType === "agent_response") {
						if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
							if (!streamedText) {
								botBubble.empty();
							}
							streamedText += step.text_delta;
							botBubble.setText(streamedText);
							scrollToBottom(false);
						}
					} else if (stepType && stepType !== "user_input" && !streamedText) {
						this.renderThinkingState(botBubble, `Operazione (${stepType})`);
					}
				} else if (eventName === "result" && obj.result) {
					const res = obj.result;
					if (typeof res.response === "string" && res.response.trim()) {
						finalResultText = res.response.trim();
					}
					if (res.status && res.status !== "SUCCESS" && !finalResultText) {
						errorText = String(res.error || `Stato CLI: ${res.status}`);
					}
				}
			} catch {
				// Ignora righe non JSON
			}
		};

		child.stdout?.on("data", (chunk: Buffer) => {
			lineBuffer += chunk.toString("utf-8");
			const lines = lineBuffer.split("\n");
			lineBuffer = lines.pop() ?? "";
			for (const l of lines) {
				handleNdjsonLine(l);
			}
		});

		child.stderr?.on("data", (chunk: Buffer) => {
			stderrBuf += stripAnsi(chunk.toString("utf-8"));
		});

		child.on("error", (err: Error) => {
			window.clearTimeout(killTimer);
			botBubble.empty();
			botBubble.addClass("ag-msg-error");
			botBubble.setText(
				`CLI non trovata (${binary}): verifica che Antigravity CLI sia installata.`
			);
			this.resetButton(actionBtn);
		});

		child.on("close", async (code: number | null) => {
			window.clearTimeout(killTimer);
			if (lineBuffer.trim()) {
				handleNdjsonLine(lineBuffer);
			}
			this.resetButton(actionBtn);

			if (this.isAborted) {
				botBubble.empty();
				botBubble.addClass("ag-msg-status");
				botBubble.setText("Generazione interrotta.");
				return;
			}

			const replyText = (finalResultText || streamedText).trim();
			const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);

			if (replyText) {
				botBubble.empty();
				await MarkdownRenderer.render(
					this.app,
					replyText,
					botBubble,
					targetFile?.path ?? "",
					this.sessionComponent
				);

				const meta = botWrap.createDiv({ cls: "ag-msg-meta" });
				meta.createSpan({ text: `${elapsedSec}s` });

				const metaActions = meta.createDiv({ cls: "ag-meta-actions" });

				if (targetFile && backupContent !== null) {
					try {
						const currentContent = await this.app.vault.read(targetFile);
						if (currentContent !== backupContent) {
							const restoreBtn = metaActions.createEl("button", {
								cls: "ag-mini-btn ag-mini-btn-warn",
							});
							restoreBtn.type = "button";
							const rIcon = restoreBtn.createSpan();
							setIcon(rIcon, "rotate-ccw");
							const rLabel = restoreBtn.createSpan({ text: "Ripristina" });
							const savedSnapshot = backupContent;
							restoreBtn.onclick = async () => {
								await this.app.vault.modify(targetFile, savedSnapshot);
								rLabel.setText("Ripristinata");
								restoreBtn.disabled = true;
								new Notice(`Ripristinato: ${targetFile.basename}`);
							};
						}
					} catch {
						// Ignora se il file è stato rinominato o eliminato
					}
				}

				const copyBtn = metaActions.createEl("button", {
					cls: "ag-mini-btn",
				});
				copyBtn.type = "button";
				copyBtn.title = "Copia risposta";
				const cIcon = copyBtn.createSpan();
				setIcon(cIcon, "copy");
				const cLabel = copyBtn.createSpan({ text: "Copia" });

				copyBtn.onclick = async () => {
					await navigator.clipboard.writeText(replyText);
					setIcon(cIcon, "check");
					cLabel.setText("Copiato");
					setTimeout(() => {
						setIcon(cIcon, "copy");
						cLabel.setText("Copia");
					}, 1500);
				};
			} else {
				const errDetail =
					errorText ||
					stderrBuf.trim() ||
					`Nessuna risposta dalla CLI (exit code ${code ?? "?"}).`;
				botBubble.empty();
				botBubble.addClass("ag-msg-error");
				botBubble.setText(errDetail);
			}
			scrollToBottom(false);
		});
	}

	private resetButton(actionBtn: HTMLButtonElement) {
		this.activeProcess = null;
		actionBtn.removeClass("is-stop");
		actionBtn.addClass("mod-cta");
		actionBtn.title = "Invia (Invio)";
		setIcon(actionBtn, "arrow-up");
	}
}

class AntigravitySettingTab extends PluginSettingTab {
	plugin: AntigravityChatPlugin;

	constructor(app: App, plugin: AntigravityChatPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Percorso Antigravity CLI")
			.setDesc("Lascia vuoto per rilevamento automatico su macOS, Linux e Windows.")
			.addText((text) =>
				text
					.setPlaceholder("/opt/homebrew/bin/agy")
					.setValue(this.plugin.settings.binaryPath)
					.onChange(async (value) => {
						this.plugin.settings.binaryPath = value.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Modalità predefinita")
			.addDropdown((drop) =>
				drop
					.addOption("auto", "Auto (accesso completo e modifiche dirette)")
					.addOption("accept-edits", "Edit (modifica file)")
					.addOption("plan", "Plan (solo lettura)")
					.setValue(this.plugin.settings.defaultMode)
					.onChange(async (value) => {
						this.plugin.settings.defaultMode = value as AgentMode;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Limita operazioni su .obsidian/ e rinomina note")
			.setDesc(
				"Disattivato di default per consentire operazioni complete su tutto il vault."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.vaultSafetyGuard)
					.onChange(async (value) => {
						this.plugin.settings.vaultSafetyGuard = value;
						await this.plugin.saveSettings();
					})
			);
	}
}
