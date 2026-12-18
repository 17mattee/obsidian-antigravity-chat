import {
	App,
	Component,
	Editor,
	FileSystemAdapter,
	ItemView,
	Keymap,
	MarkdownFileInfo,
	MarkdownRenderer,
	MarkdownView,
	Menu,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TAbstractFile,
	TFile,
	WorkspaceLeaf,
	setIcon,
} from "obsidian";
import * as childProcessRaw from "child_process";
import * as fsRaw from "fs";
import * as osRaw from "os";
import * as pathRaw from "path";
import {
	parseExcludedFolders,
	isUserExcludedPath,
	stripAnsi,
	formatModelLabel,
	formatRelativeDate,
	extractAgyErrorLine,
	escapePowerShellSingleQuoted,
	escapeXmlClosingTag,
	escapeXmlAttr,
	parseModelsOutput,
	filterVisibleModels,
	compareSemverDesc,
	computeLineDiff,
	classifyCliError,
} from "./utils";
import type {
	StreamJsonPayload,
	ClassifiedCliError,
} from "./utils";


interface ReadableStreamLike {
	on(event: "data", listener: (chunk: { toString(encoding?: string): string }) => void): this;
}

interface TypedChildProcess {
	pid?: number;
	stdout: ReadableStreamLike | null;
	stderr: ReadableStreamLike | null;
	kill(signal?: string): boolean;
	on(event: "error", listener: (err: Error) => void): this;
	on(event: "close", listener: (code: number | null) => void): this;
}

interface SpawnOptionsLike {
	cwd?: string;
	env?: Record<string, string | undefined>;
	stdio?: Array<"ignore" | "pipe">;
	shell?: boolean;
	detached?: boolean;
	windowsHide?: boolean;
}

interface ExecFileOptionsLike {
	env?: Record<string, string | undefined>;
	timeout?: number;
	shell?: boolean;
	windowsHide?: boolean;
	maxBuffer?: number;
}

interface ChildProcessModuleLike {
	spawn(command: string, args: string[], options: SpawnOptionsLike): TypedChildProcess;
	execFile(
		file: string,
		args: string[],
		optionsOrCb: ExecFileOptionsLike | ((err: Error | null, stdout: string, stderr: string) => void),
		cb?: (err: Error | null, stdout: string, stderr: string) => void
	): void;
}

interface FsFileHandleLike {
	read(
		buf: Uint8Array,
		offset: number,
		length: number,
		position: number
	): Promise<{ bytesRead: number }>;
	close(): Promise<void>;
}

interface FsStatsLike {
	isFile(): boolean;
	isDirectory(): boolean;
	mtimeMs: number;
	size: number;
}

interface FsModuleLike {
	existsSync(p: string): boolean;
	readdirSync(p: string): string[];
	writeFileSync(p: string, data: string | Uint8Array, encoding?: string): void;
	unlinkSync(p: string): void;
	statSync(p: string): FsStatsLike;
	mkdirSync(p: string, options?: { recursive?: boolean }): void;
	promises?: {
		open?(p: string, flags: string): Promise<FsFileHandleLike>;
		writeFile?(p: string, data: Uint8Array): Promise<void>;
	};
}

interface OsModuleLike {
	homedir(): string;
	tmpdir(): string;
}

interface PathModuleLike {
	join(...paths: string[]): string;
	resolve(...paths: string[]): string;
	dirname(p: string): string;
	extname(p: string): string;
	sep: string;
}

interface NodeProcessLike {
	platform?: string;
	env?: Record<string, string | undefined>;
	kill?(pid: number, signal?: string | number): void;
}

interface ObsidianSettingDefinition {
	id: string;
	name: string;
	desc?: string;
	type?: string;
}

function getNodeProcess(): NodeProcessLike {
	const w = window as unknown as { process?: NodeProcessLike };
	return w.process ?? {};
}

const cpMod = childProcessRaw as unknown as ChildProcessModuleLike;
const fsMod = fsRaw as unknown as FsModuleLike;
const osMod = osRaw as unknown as OsModuleLike;
const pathMod = pathRaw as unknown as PathModuleLike;

const VIEW_TYPE_ANTIGRAVITY = "antigravity-chat-view";
const PROCESS_TIMEOUT_MS = 600_000;
const MAX_TEXT_SNAPSHOT_BYTES = 256 * 1024;
const MAX_BINARY_SNAPSHOT_BYTES = 512 * 1024;
const MAX_TOTAL_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const MAX_SAVED_SESSIONS = 20;
const MAX_MESSAGES_PER_SESSION = 40;
const MAX_STORED_MESSAGE_CHARS = 24_000;
const MAX_SELECTION_CHARS_WIN = 8_000;
const MAX_SELECTION_CHARS_UNIX = 32_000;
const PS_UTF8_PREFIX =
	"[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ";

type AgentMode = "plan" | "accept-edits" | "auto";

interface ModelOption {
	id: string;
	label: string;
}

interface ModeOption {
	value: AgentMode;
	label: string;
}

interface FileSnapshot {
	path: string;
	mtime: number;
	size: number;
	textContent: string | null;
	binaryContent: ArrayBuffer | null;
}

type SnapshotDict = { [path: string]: FileSnapshot };

interface VaultChangeEntry {
	path: string;
	kind: "created" | "modified" | "deleted";
	previousText: string | null;
	currentText: string | null;
	previousBinary: ArrayBuffer | null;
	rolledBack?: boolean;
}

interface SavedChangeSummary {
	path: string;
	kind: "created" | "modified" | "deleted";
}

interface ChatMessageRecord {
	role: "user" | "assistant" | "error" | "status";
	text: string;
	elapsedSec?: string;
	changes?: SavedChangeSummary[];
}

interface ChatSessionRecord {
	id: string;
	title: string;
	conversationId: string | null;
	updatedAt: number;
	messages: ChatMessageRecord[];
}

const DEFAULT_MODEL_OPTION: ModelOption = {
	id: "",
	label: "Default",
};

const TEXT_EXTENSIONS = new Set([
	"md",
	"canvas",
	"txt",
	"json",
	"csv",
	"tsv",
	"tex",
	"bib",
	"py",
	"c",
	"cpp",
	"h",
	"hpp",
	"java",
	"js",
	"ts",
	"html",
	"css",
	"xml",
	"yaml",
	"yml",
	"sh",
	"zsh",
]);

interface AntigravitySettings {
	binaryPath: string;
	defaultMode: AgentMode;
	selectedModel: string;
	includeActiveNote: boolean;
	vaultSafetyGuard: boolean;
	excludedFolders: string;
	hiddenModels: string;
	unavailableModels: string[];
	cachedModels: ModelOption[];
	sessions: ChatSessionRecord[];
	activeSessionId: string;
}

const DEFAULT_SETTINGS: AntigravitySettings = {
	binaryPath: "",
	defaultMode: "accept-edits",
	selectedModel: "",
	includeActiveNote: true,
	vaultSafetyGuard: true,
	excludedFolders: "",
	hiddenModels: "",
	unavailableModels: [],
	cachedModels: [],
	sessions: [],
	activeSessionId: "",
};

class DiffPreviewModal extends Modal {
	private change: VaultChangeEntry;

	constructor(app: App, change: VaultChangeEntry) {
		super(app);
		this.change = change;
	}

	onOpen() {
		const { contentEl, modalEl } = this;
		modalEl.addClass("ag-diff-modal");
		contentEl.empty();

		const badgeText =
			this.change.kind === "created"
				? "Creato"
				: this.change.kind === "modified"
					? "Modificato"
					: "Eliminato";
		this.titleEl.setText(`Diff · ${badgeText}`);

		const topbar = contentEl.createDiv({ cls: "ag-diff-topbar" });
		topbar.createDiv({ cls: "ag-diff-path", text: this.change.path });

		const existingFile = this.app.vault.getAbstractFileByPath(this.change.path);
		if (existingFile instanceof TFile) {
			const openBtn = topbar.createEl("button", {
				cls: "ag-mini-btn",
				text: "Apri file",
			});
			openBtn.type = "button";
			openBtn.onclick = (evt: MouseEvent) => {
				this.close();
				void this.app.workspace.openLinkText(this.change.path, "", Keymap.isModEvent(evt));
			};
		}

		const body = contentEl.createDiv({ cls: "ag-diff-body" });

		if (this.change.rolledBack) {
			body.createDiv({
				cls: "ag-diff-line ag-diff-ctx",
				text: "File già ripristinato allo stato precedente.",
			});
			return;
		}

		if (this.change.kind === "created") {
			if (this.change.currentText !== null) {
				const lines = this.change.currentText.split(/\r?\n/).slice(0, 400);
				for (const line of lines) {
					body.createDiv({ cls: "ag-diff-line ag-diff-add", text: `+ ${line}` });
				}
			} else {
				body.createDiv({
					cls: "ag-diff-line ag-diff-ctx",
					text: "Nuovo file binario creato nel vault.",
				});
			}
			return;
		}

		if (this.change.kind === "deleted") {
			if (this.change.previousText !== null) {
				const lines = this.change.previousText.split(/\r?\n/).slice(0, 400);
				for (const line of lines) {
					body.createDiv({ cls: "ag-diff-line ag-diff-del", text: `- ${line}` });
				}
			} else {
				body.createDiv({
					cls: "ag-diff-line ag-diff-ctx",
					text: "File binario eliminato dal vault.",
				});
			}
			return;
		}

		if (this.change.previousText !== null && this.change.currentText !== null) {
			const diffLines = computeLineDiff(
				this.change.previousText,
				this.change.currentText
			);
			for (const dl of diffLines) {
				const cls =
					dl.kind === "add"
						? "ag-diff-line ag-diff-add"
						: dl.kind === "del"
							? "ag-diff-line ag-diff-del"
							: "ag-diff-line ag-diff-ctx";
				body.createDiv({ cls, text: dl.text });
			}
		} else {
			body.createDiv({
				cls: "ag-diff-line ag-diff-ctx",
				text: "File binario modificato (anteprima testuale non disponibile).",
			});
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

function buildVaultOperationInstructions(configDir: string): string {
	return [
		"Obsidian vault operational rules:",
		"- Always reply in the exact same language used by the user in their request.",
		"- You operate directly in the root directory of the Obsidian vault.",
		`- When searching or listing files, skip hidden/heavy directories (${configDir}/, .git/, .trash/, node_modules/) unless explicitly requested by the user.`,
		"- When asked to create, edit, reorganize, rename, move, delete, or convert files (Markdown, Canvas, PDF, images, Office documents, scripts), apply the changes directly on disk using your file/command tools.",
		"- Do not paste the entire rewritten note in chat if you already wrote it to disk; provide a concise summary of the files created/modified and actions performed.",
		"- For .canvas files, strictly preserve valid Obsidian JSON Canvas format (nodes and edges arrays with unique id, type, x, y, width, height).",
		"- For binary files (PDF, images, DOCX, XLSX), inspect them with view_file or process/generate them via run_command (Python 3 or OS utilities) directly in the vault.",
		"- In existing Markdown notes, preserve YAML frontmatter (---), wikilinks ([[...]]), Obsidian callouts (> [!note]), and LaTeX math ($...$, $$...$$) unless asked otherwise.",
	].join("\n");
}

function buildOptionalVaultSafetyRules(configDir: string): string {
	return [
		"Active user safety restrictions:",
		`- Do not read, modify, or delete anything inside ${configDir}/.`,
		"- Do not rename or delete existing .md notes.",
	].join("\n");
}

function isIgnoredVaultPath(filePath: string, configDir: string): boolean {
	const normalizedConfig = configDir.replace(/\/+$/, "");
	return (
		(normalizedConfig.length > 0 && filePath.startsWith(`${normalizedConfig}/`)) ||
		filePath.startsWith(".git/") ||
		filePath.startsWith(".trash/") ||
		filePath.startsWith("node_modules/") ||
		filePath.includes("/node_modules/")
	);
}

function applyElementStyle(
	el: HTMLElement | null | undefined,
	props: Record<string, string>
): void {
	if (!el) return;
	const withCssProps = el as unknown as {
		setCssProps?: (p: Record<string, string>) => void;
	};
	if (typeof withCssProps.setCssProps === "function") {
		const cssVarProps: Record<string, string> = {};
		for (const [k, v] of Object.entries(props)) {
			cssVarProps[`--ag-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`] = v;
		}
		withCssProps.setCssProps(cssVarProps);
	}
	const styleMap = el.style as unknown as Record<string, string>;
	for (const [k, v] of Object.entries(props)) {
		styleMap[k] = v;
	}
}

function formatStepLabel(stepType: string, toolName?: string): string {
	if (toolName) {
		return `Esecuzione (${toolName})`;
	}
	switch (stepType) {
		case "tool":
		case "tool_call":
			return "Modifica/lettura file";
		case "agent_thought":
		case "thinking":
			return "Ragionamento";
		default:
			return `Operazione (${stepType})`;
	}
}

function isExistingFile(filePath: string): boolean {
	try {
		return fsMod.existsSync(filePath) && fsMod.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function resolveUnixTool(toolName: string): string | null {
	for (const dir of getExtraUnixDirs()) {
		const candidate = pathMod.join(dir, toolName);
		if (isExistingFile(candidate)) return candidate;
	}
	return null;
}

function expandHomePath(rawPath: string): string {
	const trimmed = rawPath.trim();
	if (trimmed === "~") {
		return osMod.homedir();
	}
	if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
		return pathMod.join(osMod.homedir(), trimmed.slice(2));
	}
	return trimmed;
}

function getEnvPathValue(envObj: Record<string, string | undefined>): string {
	return envObj.PATH ?? envObj.Path ?? envObj.path ?? "";
}

function getExtraUnixDirs(): string[] {
	const home = osMod.homedir();
	const envPath = getEnvPathValue(getNodeProcess().env ?? {});
	const pathEntries = envPath
		.split(":")
		.map((p) => p.trim())
		.filter(Boolean);

	const dirs = [
		"/opt/homebrew/bin",
		"/usr/local/bin",
		"/usr/bin",
		"/home/linuxbrew/.linuxbrew/bin",
		"/snap/bin",
		pathMod.join(home, ".local", "bin"),
		pathMod.join(home, ".npm-global", "bin"),
		pathMod.join(home, ".volta", "bin"),
		pathMod.join(home, ".bun", "bin"),
		pathMod.join(home, ".cargo", "bin"),
		pathMod.join(home, ".asdf", "shims"),
		pathMod.join(home, ".local", "share", "mise", "shims"),
		pathMod.join(home, ".local", "share", "pnpm"),
		pathMod.join(home, ".fnm", "aliases", "default", "bin"),
		pathMod.join(home, ".local", "share", "fnm", "aliases", "default", "bin"),
		...pathEntries,
	];

	const nvmVersionsDir = pathMod.join(home, ".nvm", "versions", "node");
	try {
		if (fsMod.existsSync(nvmVersionsDir)) {
			const versions = fsMod.readdirSync(nvmVersionsDir).sort(compareSemverDesc);
			for (const v of versions) {
				dirs.push(pathMod.join(nvmVersionsDir, v, "bin"));
			}
		}
	} catch {
		// Ignora se non accessibile
	}

	return Array.from(new Set(dirs));
}

function resolveAgyBinary(configuredPath: string): string {
	if (configuredPath && configuredPath.trim()) {
		return expandHomePath(configuredPath);
	}

	const proc = getNodeProcess();
	const envObj = proc.env ?? {};

	if (proc.platform === "win32") {
		const home = osMod.homedir();
		const localAppData = envObj.LOCALAPPDATA ?? "";
		const appData = envObj.APPDATA ?? "";
		const programFiles = envObj.ProgramFiles ?? "C:\\Program Files";
		const programFilesX86 = envObj["ProgramFiles(x86)"] ?? "";
		const nvmSymlink = envObj.NVM_SYMLINK ?? "";
		const pathDirs = getEnvPathValue(envObj)
			.split(";")
			.map((d) => d.trim().replace(/^"+|"+$/g, ""))
			.filter(Boolean);

		const winDirs = Array.from(
			new Set(
				[
					localAppData ? pathMod.join(localAppData, "Programs", "Antigravity") : "",
					localAppData ? pathMod.join(localAppData, "Programs", "Antigravity", "bin") : "",
					localAppData ? pathMod.join(localAppData, "Antigravity") : "",
					localAppData ? pathMod.join(localAppData, "Antigravity", "bin") : "",
					pathMod.join(programFiles, "Antigravity"),
					pathMod.join(programFiles, "Antigravity", "bin"),
					programFilesX86 ? pathMod.join(programFilesX86, "Antigravity") : "",
					programFilesX86 ? pathMod.join(programFilesX86, "Antigravity", "bin") : "",
					appData ? pathMod.join(appData, "npm") : "",
					localAppData ? pathMod.join(localAppData, "pnpm") : "",
					nvmSymlink,
					pathMod.join(home, "scoop", "shims"),
					pathMod.join(home, ".volta", "bin"),
					pathMod.join(home, ".bun", "bin"),
					pathMod.join(home, ".local", "bin"),
					...pathDirs,
				].filter(Boolean)
			)
		);

		for (const dir of winDirs) {
			const exeCandidate = pathMod.join(dir, "agy.exe");
			if (isExistingFile(exeCandidate)) return exeCandidate;
		}
		for (const dir of winDirs) {
			for (const scriptName of ["agy.cmd", "agy.bat"]) {
				const scriptCandidate = pathMod.join(dir, scriptName);
				if (isExistingFile(scriptCandidate)) return scriptCandidate;
			}
		}
		return "agy.exe";
	}

	for (const dir of getExtraUnixDirs()) {
		const candidate = pathMod.join(dir, "agy");
		if (isExistingFile(candidate)) return candidate;
	}

	return "agy";
}

function needsWindowsShell(binary: string): boolean {
	return getNodeProcess().platform === "win32" && /\.(cmd|bat)$/i.test(binary);
}

function execAgySimple(
	binary: string,
	args: string[],
	timeoutMs: number,
	cb: (err: Error | null, stdout: string, stderr: string) => void
): void {
	const env = getShellEnv();
	if (needsWindowsShell(binary)) {
		const psArgs = args.map(escapePowerShellSingleQuoted).join(" ");
		const psCommand = `${PS_UTF8_PREFIX}& ${escapePowerShellSingleQuoted(binary)} ${psArgs}`;
		cpMod.execFile(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-Command", psCommand],
			{ env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
			cb
		);
		return;
	}
	cpMod.execFile(
		binary,
		args,
		{ env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
		cb
	);
}

function spawnAgyProcess(
	binary: string,
	promptText: string,
	extraArgs: string[],
	cwd: string,
	env: Record<string, string | undefined>
): { child: TypedChildProcess; cleanup: () => void } {
	const isWin = getNodeProcess().platform === "win32";
	if (needsWindowsShell(binary)) {
		const tmpPromptPath = pathMod.join(
			osMod.tmpdir(),
			`agy-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`
		);
		fsMod.writeFileSync(tmpPromptPath, promptText, "utf-8");

		const cleanup = () => {
			try {
				if (fsMod.existsSync(tmpPromptPath)) {
					fsMod.unlinkSync(tmpPromptPath);
				}
			} catch {
				// Ignora se già rimosso
			}
		};

		const psArgs = extraArgs.map(escapePowerShellSingleQuoted).join(" ");
		const psCommand = `${PS_UTF8_PREFIX}$p = Get-Content -LiteralPath ${escapePowerShellSingleQuoted(
			tmpPromptPath
		)} -Raw -Encoding UTF8; & ${escapePowerShellSingleQuoted(binary)} '-p' $p ${psArgs}`;

		try {
			const child = cpMod.spawn(
				"powershell.exe",
				["-NoProfile", "-NonInteractive", "-Command", psCommand],
				{
					cwd,
					env,
					stdio: ["ignore", "pipe", "pipe"],
					windowsHide: true,
				}
			);
			return { child, cleanup };
		} catch (err) {
			cleanup();
			throw err;
		}
	}

	const child = cpMod.spawn(binary, ["-p", promptText, ...extraArgs], {
		cwd,
		env,
		stdio: ["ignore", "pipe", "pipe"],
		detached: !isWin,
		windowsHide: true,
	});
	return { child, cleanup: () => {} };
}

function killProcessTree(child: TypedChildProcess | null) {
	if (!child) return;
	const nodeProc = getNodeProcess();
	try {
		if (nodeProc.platform === "win32" && child.pid) {
			cpMod.execFile(
				"taskkill",
				["/pid", String(child.pid), "/T", "/F"],
				{ windowsHide: true },
				(err: Error | null) => {
					if (err) {
						try {
							child.kill();
						} catch {
							// Processo già terminato
						}
					}
				}
			);
		} else {
			const signalGroupOrChild = (sig: "SIGTERM" | "SIGKILL") => {
				if (child.pid && typeof nodeProc.kill === "function") {
					try {
						nodeProc.kill(-child.pid, sig);
						return;
					} catch {
						// Fallback al singolo processo
					}
				}
				child.kill(sig);
			};

			signalGroupOrChild("SIGTERM");
			const proc = child as TypedChildProcess & {
				exitCode?: number | null;
				signalCode?: string | null;
				once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
			};
			const killFallback = window.setTimeout(() => {
				if (proc.exitCode === null && proc.signalCode === null) {
					try {
						signalGroupOrChild("SIGKILL");
					} catch {
						// Processo già terminato
					}
				}
			}, 2000);
			proc.once?.("close", () => window.clearTimeout(killFallback));
		}
	} catch {
		// Ignora se già terminato
	}
}

function getShellEnv(): Record<string, string | undefined> {
	const proc = getNodeProcess();
	const envObj = proc.env ?? {};
	const baseEnv: Record<string, string | undefined> = { ...envObj, NO_COLOR: "1" };
	if (proc.platform === "win32") {
		return baseEnv;
	}
	baseEnv.PATH = getExtraUnixDirs().join(":");
	return baseEnv;
}

export default class AntigravityChatPlugin extends Plugin {
	settings: AntigravitySettings;
	private saveQueue: Promise<void> = Promise.resolve();

	async onload() {
		await this.loadSettings();

		this.registerView(
			VIEW_TYPE_ANTIGRAVITY,
			(leaf) => new AntigravityChatView(leaf, this)
		);

		this.addRibbonIcon("bot", "Gemini Chat", () => {
			void this.activateView();
		});

		this.addCommand({
			id: "open-antigravity-chat",
			name: "Open Gemini chat",
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: "new-antigravity-chat",
			name: "New Gemini chat session",
			callback: async () => {
				const view = await this.activateView();
				if (view) {
					await view.resetConversation();
				}
			},
		});

		this.addCommand({
			id: "ask-gemini-selection",
			name: "Ask Gemini about current selection",
			callback: async () => {
				const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
				const sourceFile = mdView?.file ?? this.app.workspace.getActiveFile();
				const selection = mdView ? mdView.editor.getSelection().trim() : "";
				const view = await this.activateView();
				if (view) {
					const starter = selection
						? "Spiega o analizza il testo selezionato: "
						: "";
					view.prefillPrompt(starter, true, { file: sourceFile, selection });
				}
			},
		});

		this.registerEvent(
			this.app.workspace.on(
				"editor-menu",
				(menu: Menu, editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
					const selection = editor.getSelection().trim();
					if (!selection) return;
					const sourceFile = info.file ?? this.app.workspace.getActiveFile();

					menu.addItem((item) => {
						item
							.setTitle("Chiedi a Gemini")
							.setIcon("sparkles")
							.onClick(async () => {
								const chatView = await this.activateView();
								if (chatView) {
									chatView.prefillPrompt("", true, { file: sourceFile, selection });
								}
							});
					});

					menu.addItem((item) => {
						item
							.setTitle("Modifica selezione con Gemini")
							.setIcon("pencil")
							.onClick(async () => {
								const chatView = await this.activateView();
								if (chatView) {
									chatView.prefillPrompt(
										"Modifica il testo selezionato in modo che ",
										true,
										{ file: sourceFile, selection }
									);
								}
							});
					});
				}
			)
		);

		this.addSettingTab(new AntigravitySettingTab(this.app, this));
	}

	syncOpenViewsFromSettings() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_ANTIGRAVITY)) {
			if (leaf.view instanceof AntigravityChatView) {
				leaf.view.syncFromSettings();
			}
		}
	}

	onunload() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_ANTIGRAVITY)) {
			if (leaf.view instanceof AntigravityChatView) {
				leaf.view.abortRunningProcess();
			}
		}
	}

	async activateView(): Promise<AntigravityChatView | null> {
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
			workspace.setActiveLeaf(leaf, { focus: true });
			if (leaf.view instanceof AntigravityChatView) {
				return leaf.view;
			}
		}
		return null;
	}

	async loadSettings() {
		const raw = (await this.loadData()) as Record<string, unknown> | null;
		const data = raw ?? {};
		const validRoles = new Set(["user", "assistant", "error", "status"]);
		const validChangeKinds = new Set(["created", "modified", "deleted"]);

		const sanitizeMessages = (rawMessages: unknown[]): ChatMessageRecord[] => {
			const out: ChatMessageRecord[] = [];
			for (const entry of rawMessages) {
				if (!entry || typeof entry !== "object") continue;
				const rec = entry as Record<string, unknown>;
				if (typeof rec.role !== "string" || !validRoles.has(rec.role)) continue;
				if (typeof rec.text !== "string") continue;
				const msg: ChatMessageRecord = {
					role: rec.role as ChatMessageRecord["role"],
					text: rec.text,
				};
				if (typeof rec.elapsedSec === "string") {
					msg.elapsedSec = rec.elapsedSec;
				}
				if (Array.isArray(rec.changes)) {
					const cleanChanges: SavedChangeSummary[] = [];
					for (const ch of rec.changes) {
						if (!ch || typeof ch !== "object") continue;
						const c = ch as Record<string, unknown>;
						if (
							typeof c.path === "string" &&
							typeof c.kind === "string" &&
							validChangeKinds.has(c.kind)
						) {
							cleanChanges.push({
								path: c.path,
								kind: c.kind as SavedChangeSummary["kind"],
							});
						}
					}
					if (cleanChanges.length > 0) {
						msg.changes = cleanChanges;
					}
				}
				out.push(msg);
			}
			return out.slice(-MAX_MESSAGES_PER_SESSION);
		};

		const sanitizedSessions: ChatSessionRecord[] = [];
		if (Array.isArray(data.sessions)) {
			for (const s of data.sessions) {
				if (!s || typeof s !== "object") continue;
				const obj = s as Record<string, unknown>;
				if (
					typeof obj.id !== "string" ||
					typeof obj.title !== "string" ||
					!Array.isArray(obj.messages)
				) {
					continue;
				}
				sanitizedSessions.push({
					id: obj.id,
					title: obj.title,
					conversationId: typeof obj.conversationId === "string" ? obj.conversationId : null,
					updatedAt:
						typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
							? obj.updatedAt
							: Date.now(),
					messages: sanitizeMessages(obj.messages),
				});
				if (sanitizedSessions.length >= MAX_SAVED_SESSIONS) break;
			}
		}

		this.settings = {
			binaryPath:
				typeof data.binaryPath === "string"
					? data.binaryPath
					: DEFAULT_SETTINGS.binaryPath,
			defaultMode:
				data.defaultMode === "plan" ||
				data.defaultMode === "accept-edits" ||
				data.defaultMode === "auto"
					? data.defaultMode
					: DEFAULT_SETTINGS.defaultMode,
			selectedModel:
				typeof data.selectedModel === "string"
					? data.selectedModel
					: DEFAULT_SETTINGS.selectedModel,
			includeActiveNote:
				typeof data.includeActiveNote === "boolean"
					? data.includeActiveNote
					: DEFAULT_SETTINGS.includeActiveNote,
			vaultSafetyGuard:
				typeof data.vaultSafetyGuard === "boolean"
					? data.vaultSafetyGuard
					: DEFAULT_SETTINGS.vaultSafetyGuard,
			excludedFolders:
				typeof data.excludedFolders === "string"
					? data.excludedFolders
					: DEFAULT_SETTINGS.excludedFolders,
			hiddenModels:
				typeof data.hiddenModels === "string"
					? data.hiddenModels
					: DEFAULT_SETTINGS.hiddenModels,
			unavailableModels: Array.isArray(data.unavailableModels)
				? data.unavailableModels.filter(
						(id: unknown): id is string => typeof id === "string" && id.length > 0
					)
				: [],
			cachedModels: Array.isArray(data.cachedModels)
				? data.cachedModels.filter(
						(m: unknown): m is ModelOption =>
							Boolean(m) &&
							typeof (m as ModelOption).id === "string" &&
							typeof (m as ModelOption).label === "string"
					)
				: [],
			sessions: sanitizedSessions,
			activeSessionId:
				typeof data.activeSessionId === "string" ? data.activeSessionId : "",
		};
	}

	saveSettings(): Promise<void> {
		this.saveQueue = this.saveQueue
			.then(() => this.saveData(this.settings))
			.catch(() => {});
		return this.saveQueue;
	}
}

interface PreparedAttachmentsPayload {
	promptSection: string;
	extraDirs: string[];
}

const TEXT_LIKE_EXTS = new Set([
	"md", "txt", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml", "toml",
	"ini", "env", "log", "sql", "sh", "zsh", "bash", "py", "js", "jsx", "ts",
	"tsx", "c", "cpp", "cc", "h", "hpp", "java", "rs", "go", "rb", "php",
	"swift", "kt", "html", "htm", "css", "scss", "tex", "bib", "r", "m", "svg"
]);

const RICH_DOC_EXTS = new Set(["docx", "doc", "rtf", "odt", "webarchive"]);

function cleanupStaleTempAttachments(): void {
	try {
		const tmpDir = pathMod.join(osMod.tmpdir(), "ag-obsidian-uploads");
		if (!fsMod.existsSync(tmpDir)) return;
		const now = Date.now();
		for (const entry of fsMod.readdirSync(tmpDir)) {
			const full = pathMod.join(tmpDir, entry);
			try {
				const st = fsMod.statSync(full);
				if (st.isFile() && now - st.mtimeMs > 24 * 60 * 60 * 1000) {
					fsMod.unlinkSync(full);
				}
			} catch {
				// Ignora singoli file bloccati
			}
		}
	} catch {
		// Ignora errori directory temp
	}
}

function runExecFileTextAsync(binary: string, args: string[], timeoutMs: number): Promise<string> {
	return new Promise((resolve) => {
		try {
			cpMod.execFile(
				binary,
				args,
				{
					env: getShellEnv(),
					timeout: timeoutMs,
					maxBuffer: 8 * 1024 * 1024,
					windowsHide: true,
				},
				(err: Error | null, stdout: string) => {
					if (err || !stdout) {
						resolve("");
						return;
					}
					resolve(stdout.trim());
				}
			);
		} catch {
			resolve("");
		}
	});
}

async function extractTextWithOsTool(filePath: string, ext: string): Promise<string> {
	const platform = getNodeProcess().platform;
	if (platform === "darwin") {
		if (RICH_DOC_EXTS.has(ext) && fsMod.existsSync("/usr/bin/textutil")) {
			return await runExecFileTextAsync(
				"/usr/bin/textutil",
				["-convert", "txt", "-stdout", filePath],
				4000
			);
		}
		if (ext === "pdf") {
			const pdftotextBin = resolveUnixTool("pdftotext");
			if (pdftotextBin) {
				const extracted = await runExecFileTextAsync(
					pdftotextBin,
					["-q", "-enc", "UTF-8", filePath, "-"],
					4000
				);
				if (extracted) return extracted;
			}
			if (fsMod.existsSync("/usr/bin/mdls")) {
				const raw = await runExecFileTextAsync(
					"/usr/bin/mdls",
					["-raw", "-name", "kMDItemTextContent", filePath],
					3000
				);
				if (raw && raw !== "(null)") {
					return raw;
				}
			}
		}
		return "";
	}
	if (platform === "linux" && ext === "pdf") {
		const pdftotextBin = resolveUnixTool("pdftotext") ?? "pdftotext";
		return await runExecFileTextAsync(pdftotextBin, ["-q", "-enc", "UTF-8", filePath, "-"], 4000);
	}
	if (platform === "win32" && ext === "pdf") {
		return await runExecFileTextAsync("pdftotext", ["-q", "-enc", "UTF-8", filePath, "-"], 4000);
	}
	return "";
}

async function readTextHeadAsync(filePath: string, maxBytes: number): Promise<string> {
	const fsPromises = fsMod.promises;
	if (!fsPromises?.open) {
		return "";
	}
	const handle = await fsPromises.open(filePath, "r");
	try {
		const buffer = new Uint8Array(maxBytes);
		const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
		return new TextDecoder("utf-8", { fatal: false }).decode(buffer.subarray(0, bytesRead));
	} finally {
		await handle.close();
	}
}

async function prepareAttachedFilesForPrompt(
	files: { name: string; path: string }[],
	vaultPath: string,
	binary: string
): Promise<PreparedAttachmentsPayload> {
	if (files.length === 0) {
		return { promptSection: "", extraDirs: [] };
	}

	const isWin = getNodeProcess().platform === "win32";
	const maxTotalInlineChars = isWin ? (needsWindowsShell(binary) ? 5000 : 12000) : 64000;
	let usedInlineChars = 0;

	const normalizedVault = pathMod.resolve(vaultPath);
	const vaultCmp = isWin ? normalizedVault.toLowerCase() : normalizedVault;
	const extraDirSet = new Set<string>();
	const blocks: string[] = [];

	for (const f of files) {
		const resolvedPath = pathMod.resolve(f.path);
		const parentDir = pathMod.dirname(resolvedPath);
		const parentCmp = isWin ? parentDir.toLowerCase() : parentDir;
		if (
			parentCmp !== vaultCmp &&
			!parentCmp.startsWith(vaultCmp + pathMod.sep) &&
			fsMod.existsSync(parentDir)
		) {
			extraDirSet.add(parentDir);
		}

		const ext = pathMod.extname(f.name).replace(/^\./, "").toLowerCase();
		let sizeBytes = 0;
		try {
			sizeBytes = fsMod.statSync(resolvedPath).size;
		} catch {
			// Ignora se non accessibile
		}

		const safeName = escapeXmlAttr(f.name);
		const safePath = escapeXmlAttr(resolvedPath);
		const remainingBudget = maxTotalInlineChars - usedInlineChars;

		if (TEXT_LIKE_EXTS.has(ext) && sizeBytes > 0 && remainingBudget > 512) {
			try {
				const bytesToRead = Math.min(sizeBytes, 32768, remainingBudget);
				const headText = await readTextHeadAsync(resolvedPath, bytesToRead);
				if (headText.length > 0) {
					if (sizeBytes <= bytesToRead && headText.length <= remainingBudget) {
						const safeText = escapeXmlClosingTag(headText, "attached_file");
						usedInlineChars += safeText.length;
						blocks.push(
							`<attached_file name="${safeName}" path="${safePath}" mode="inline">\n${safeText}\n</attached_file>`
						);
						continue;
					}
					const previewLimit = Math.min(12000, remainingBudget);
					const preview = escapeXmlClosingTag(headText.slice(0, previewLimit), "attached_file");
					usedInlineChars += preview.length;
					blocks.push(
						`<attached_file name="${safeName}" path="${safePath}" mode="preview" total_bytes="${sizeBytes}">\n${preview}\n...[troncato: leggi il resto direttamente da path se necessario]\n</attached_file>`
					);
					continue;
				}
			} catch {
				// Fallback a riferimento su disco
			}
		}

		if ((RICH_DOC_EXTS.has(ext) || ext === "pdf") && remainingBudget > 512) {
			const extracted = await extractTextWithOsTool(resolvedPath, ext);
			if (extracted.length > 0) {
				const maxExtracted = Math.min(24000, remainingBudget);
				const clipped =
					extracted.length > maxExtracted
						? extracted.slice(0, maxExtracted) + "\n...[testo estratto troncato: file completo su path]"
						: extracted;
				const safeClipped = escapeXmlClosingTag(clipped, "attached_file");
				usedInlineChars += safeClipped.length;
				blocks.push(
					`<attached_file name="${safeName}" path="${safePath}" format="${escapeXmlAttr(ext)}" mode="extracted_text">\n${safeClipped}\n</attached_file>`
				);
				continue;
			}
		}

		const sizeLabel = sizeBytes > 0 ? ` (${Math.max(1, Math.round(sizeBytes / 1024))} KB)` : "";
		blocks.push(
			`<attached_file name="${safeName}" path="${safePath}" format="${escapeXmlAttr(ext || "binary")}" size="${escapeXmlAttr(sizeLabel.trim())}" mode="disk_reference" />`
		);
	}

	const header =
		"Attached local files from user's computer (use inline/extracted content directly, or inspect path on disk for binary/full files):";
	return {
		promptSection: `${header}\n${blocks.join("\n")}`,
		extraDirs: Array.from(extraDirSet),
	};
}

async function validateChangedFilesSyntax(
	app: App,
	changes: VaultChangeEntry[]
): Promise<string[]> {
	const warnings: string[] = [];
	for (const ch of changes) {
		if (ch.kind === "deleted") continue;
		const af = app.vault.getAbstractFileByPath(ch.path);
		if (!(af instanceof TFile)) continue;

		if (af.extension === "canvas") {
			try {
				const content = await app.vault.read(af);
				JSON.parse(content);
			} catch {
				warnings.push(`${af.name}: JSON .canvas non valido`);
			}
		} else if (af.extension === "md") {
			try {
				const content = await app.vault.read(af);
				if (content.startsWith("---\n") || content.startsWith("---\r\n")) {
					const rest = content.slice(content.startsWith("---\r\n") ? 5 : 4);
					if (!/\r?\n---(?:\r?\n|$)/.test(rest)) {
						warnings.push(`${af.name}: frontmatter YAML non chiuso`);
					}
				}
			} catch {
				// Ignora errori di lettura
			}
		}
	}
	return warnings;
}

class AntigravityChatView extends ItemView {
	plugin: AntigravityChatPlugin;
	private currentSessionId: string | null = null;
	private conversationId: string | null = null;
	private activeProcess: TypedChildProcess | null = null;
	private activeTurnAbort: ((showStatus?: boolean) => void) | null = null;
	private turnCounter = 0;
	private sessionComponent: Component = new Component();
	private contextChipEl: HTMLButtonElement | null = null;
	private chipTextEl: HTMLSpanElement | null = null;
	private modeSelectEl: HTMLSelectElement | null = null;
	private modelSelectEl: HTMLSelectElement | null = null;
	private actionBtnEl: HTMLButtonElement | null = null;
	private textareaEl: HTMLTextAreaElement | null = null;
	private historyMenuEl: HTMLDivElement | null = null;
	private mentionMenuEl: HTMLDivElement | null = null;
	private mentionMatches: TFile[] = [];
	private mentionSelectedIndex = 0;
	private resetUiCallback: (() => void) | null = null;
	private attachedFiles: { name: string; path: string }[] = [];
	private attachmentsBarEl: HTMLDivElement | null = null;
	private attachBtnEl: HTMLButtonElement | null = null;
	private fileInputEl: HTMLInputElement | null = null;
	private lastSentContextSignature = "";
	private lastSentConversationId: string | null = null;
	private streamFlushTimer: number | null = null;
	private snapshotCache: SnapshotDict = {};
	private preparingTurnId: number | null = null;
	private sessionRenderSeq = 0;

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

	public syncFromSettings() {
		if (this.modeSelectEl) {
			this.modeSelectEl.value = this.plugin.settings.defaultMode;
		}
		this.populateModels([DEFAULT_MODEL_OPTION, ...this.plugin.settings.cachedModels]);
	}

	public abortRunningProcess(showStatus = false) {
		this.preparingTurnId = null;
		this.turnCounter++;
		if (this.streamFlushTimer !== null) {
			window.clearTimeout(this.streamFlushTimer);
			this.streamFlushTimer = null;
		}
		if (this.activeTurnAbort) {
			const abortFn = this.activeTurnAbort;
			this.activeTurnAbort = null;
			abortFn(showStatus);
		}
		if (this.activeProcess) {
			killProcessTree(this.activeProcess);
			this.activeProcess = null;
		}
		if (this.actionBtnEl) {
			this.resetButton(this.actionBtnEl);
		}
	}

	public prefillPrompt(
		text: string,
		focus = true,
		contextOverride?: { file?: TFile | null; selection?: string }
	) {
		if (contextOverride && (contextOverride.file || contextOverride.selection)) {
			if (contextOverride.file) {
				this.lastActiveFile = contextOverride.file;
			}
			if (typeof contextOverride.selection === "string") {
				this.lastSelectionText = contextOverride.selection;
			}
			this.updateContextChip();
		} else {
			this.syncActiveFileState();
			this.app.workspace.onLayoutReady(() => {
				this.syncActiveFileState();
				this.updateContextChip();
			});
		}
		if (!this.textareaEl) return;
		if (text) {
			this.textareaEl.value = text;
		}
		applyElementStyle(this.textareaEl, { height: "auto" });
		applyElementStyle(this.textareaEl, {
			height: `${Math.min(this.textareaEl.scrollHeight, 150)}px`,
		});
		if (focus) {
			this.textareaEl.focus();
			const end = this.textareaEl.value.length;
			this.textareaEl.setSelectionRange(end, end);
		}
	}

	public async resetConversation() {
		this.sessionRenderSeq++;
		this.abortRunningProcess();
		this.currentSessionId = null;
		this.conversationId = null;
		this.lastSentContextSignature = "";
		this.lastSentConversationId = null;
		this.attachedFiles = [];
		this.renderAttachedFiles();
		this.plugin.settings.activeSessionId = "";
		await this.plugin.saveSettings();

		this.sessionComponent.unload();
		this.snapshotCache = {};
		this.sessionComponent = new Component();
		this.sessionComponent.load();
		if (this.resetUiCallback) {
			this.resetUiCallback();
		}
	}

	private getOrCreateSession(firstPrompt: string): ChatSessionRecord {
		if (this.currentSessionId) {
			const existing = this.plugin.settings.sessions.find(
				(s) => s.id === this.currentSessionId
			);
			if (existing) return existing;
		}
		const newSession: ChatSessionRecord = {
			id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			title: firstPrompt.replace(/\s+/g, " ").trim().slice(0, 52) || "Nuova chat",
			conversationId: this.conversationId,
			updatedAt: Date.now(),
			messages: [],
		};
		this.currentSessionId = newSession.id;
		this.plugin.settings.activeSessionId = newSession.id;
		this.plugin.settings.sessions = [
			newSession,
			...this.plugin.settings.sessions,
		].slice(0, MAX_SAVED_SESSIONS);
		return newSession;
	}

	private async appendMessageToSession(
		firstPromptForTitle: string,
		record: ChatMessageRecord
	) {
		const safeRecord: ChatMessageRecord = {
			...record,
			text:
				record.text.length > MAX_STORED_MESSAGE_CHARS
					? `${record.text.slice(0, MAX_STORED_MESSAGE_CHARS)}\n…`
					: record.text,
		};
		const session = this.getOrCreateSession(firstPromptForTitle);
		session.conversationId = this.conversationId;
		session.updatedAt = Date.now();
		session.messages.push(safeRecord);
		if (session.messages.length > MAX_MESSAGES_PER_SESSION) {
			session.messages = session.messages.slice(-MAX_MESSAGES_PER_SESSION);
		}
		this.plugin.settings.sessions = [
			session,
			...this.plugin.settings.sessions.filter((s) => s.id !== session.id),
		].slice(0, MAX_SAVED_SESSIONS);
		this.plugin.settings.activeSessionId = session.id;
		await this.plugin.saveSettings();
	}

	private async exportCurrentSessionToNote() {
		const session = this.currentSessionId
			? this.plugin.settings.sessions.find((s) => s.id === this.currentSessionId)
			: null;
		if (!session || session.messages.length === 0) {
			new Notice("Nessun messaggio da salvare nella chat corrente.");
			return;
		}

		const now = new Date();
		const pad = (n: number) => String(n).padStart(2, "0");
		const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
			now.getDate()
		)} ${pad(now.getHours())}-${pad(now.getMinutes())}`;
		const rawPath = `Gemini Chat ${stamp}.md`;
		const targetPath = this.resolveAttachmentPath(rawPath, "");

		const lines: string[] = [
			"---",
			`created: ${now.toISOString()}`,
			"source: Antigravity Gemini Chat",
			"---",
			"",
			`# ${session.title}`,
			"",
		];

		for (const msg of session.messages) {
			if (msg.role === "user") {
				lines.push("## Utente", "", msg.text, "");
			} else if (msg.role === "assistant") {
				lines.push("## Gemini", "", msg.text, "");
			}
		}

		try {
			const created = await this.app.vault.create(targetPath, lines.join("\n"));
			new Notice(`Conversazione salvata in ${created.name}`);
			await this.app.workspace.openLinkText(created.path, "", false);
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`Errore salvataggio nota: ${msg}`);
		}
	}

	async onOpen() {
		this.sessionComponent.unload();
		this.sessionComponent = new Component();
		this.sessionComponent.load();

		const ownerDoc = this.containerEl.ownerDocument;
		const viewContent = this.containerEl.children[1] as HTMLElement;
		viewContent.empty();
		applyElementStyle(viewContent, { padding: "0", overflow: "hidden" });

		const container = viewContent.createDiv({ cls: "ag-chat-container" });

		this.syncActiveFileState();

		const header = container.createDiv({ cls: "ag-header" });
		const brand = header.createDiv({ cls: "ag-header-brand" });
		const brandIcon = brand.createSpan({ cls: "ag-header-icon" });
		setIcon(brandIcon, "sparkles");
		brand.createSpan({ cls: "ag-header-title", text: "Gemini" });

		const controls = header.createDiv({ cls: "ag-controls" });
		const modeSelect = controls.createEl("select", { cls: "ag-select" });
		modeSelect.title = "Modalità agente";
		this.modeSelectEl = modeSelect;
		const modes: ModeOption[] = [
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

		const exportBtn = controls.createEl("button", { cls: "ag-icon-btn" });
		exportBtn.setAttr("aria-label", "Esporta conversazione in una nota");
		exportBtn.type = "button";
		exportBtn.title = "Salva chat come nota";
		setIcon(exportBtn, "file-plus");
		exportBtn.onclick = () => {
			void this.exportCurrentSessionToNote();
		};

		const historyBtn = controls.createEl("button", { cls: "ag-icon-btn" });
		historyBtn.setAttr("aria-label", "Cronologia conversazioni");
		historyBtn.type = "button";
		historyBtn.title = "Cronologia chat";
		setIcon(historyBtn, "history");

		const newChatBtn = controls.createEl("button", { cls: "ag-icon-btn" });
		newChatBtn.setAttr("aria-label", "Nuova conversazione");
		newChatBtn.type = "button";
		newChatBtn.title = "Nuova chat";
		setIcon(newChatBtn, "plus");

		const historyMenu = header.createDiv({ cls: "ag-history-menu" });
		this.historyMenuEl = historyMenu;

		const messagesWrap = container.createDiv({ cls: "ag-messages-wrap" });
		const messagesEl = messagesWrap.createDiv({ cls: "ag-messages" });

		const scrollBottomBtn = messagesWrap.createEl("button", {
			cls: "ag-scroll-bottom-btn",
		});
		scrollBottomBtn.setAttr("aria-label", "Vai all'ultimo messaggio");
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
				text: "Usa @ per citare file o Cmd/Ctrl+V per incollare immagini",
			});
			scrollBottomBtn.removeClass("is-visible");
		};
		this.resetUiCallback = showEmptyState;

		const renderChangePillsStatic = (
			parent: HTMLElement,
			items: SavedChangeSummary[]
		) => {
			if (!items || items.length === 0) return;
			const box = parent.createDiv({ cls: "ag-changes-box" });
			for (const ch of items) {
				const pill = box.createEl("button", {
					cls: `ag-file-pill${ch.kind === "deleted" ? " is-deleted" : ""}`,
				});
				pill.type = "button";
				pill.createSpan({
					cls: `ag-file-badge${ch.kind === "deleted" ? " is-del" : ""}`,
					text:
						ch.kind === "created" ? "+" : ch.kind === "modified" ? "~" : "-",
				});
				const shortName = ch.path.includes("/")
					? ch.path.slice(ch.path.lastIndexOf("/") + 1)
					: ch.path;
				pill.createSpan({ text: shortName });
				pill.title = ch.path;
				if (ch.kind !== "deleted") {
					pill.onclick = (evt: MouseEvent) => {
						void this.app.workspace.openLinkText(ch.path, "", Keymap.isModEvent(evt));
					};
				}
			}
		};

		const renderStoredSession = async (session: ChatSessionRecord) => {
			const renderSeq = ++this.sessionRenderSeq;
			this.abortRunningProcess();
			if (this.streamFlushTimer !== null) {
				window.clearTimeout(this.streamFlushTimer);
				this.streamFlushTimer = null;
			}
			this.lastSentContextSignature = "";
			this.lastSentConversationId = null;
			this.attachedFiles = [];
			this.renderAttachedFiles();
			this.currentSessionId = session.id;
			this.conversationId = session.conversationId;
			this.plugin.settings.activeSessionId = session.id;
			await this.plugin.saveSettings();
			if (renderSeq !== this.sessionRenderSeq) return;

			this.sessionComponent.unload();
			this.sessionComponent = new Component();
			this.sessionComponent.load();

			messagesEl.empty();
			if (session.messages.length === 0) {
				showEmptyState();
				return;
			}

			let lastUserPrompt = "";
			for (const msg of session.messages) {
				if (renderSeq !== this.sessionRenderSeq) return;
				if (msg.role === "user") {
					lastUserPrompt = msg.text;
					const ub = messagesEl.createDiv({ cls: "ag-msg-user" });
					ub.setText(msg.text);
				} else if (msg.role === "assistant") {
					const promptToReplay = lastUserPrompt;
					const bw = messagesEl.createDiv({ cls: "ag-msg-bot-wrap" });
					const bb = bw.createDiv({ cls: "ag-msg-bot" });
					await MarkdownRenderer.render(
						this.app,
						msg.text,
						bb,
						this.lastActiveFile?.path ?? "",
						this.sessionComponent
					);
					if (renderSeq !== this.sessionRenderSeq) return;
					if (msg.changes && msg.changes.length > 0) {
						renderChangePillsStatic(bw, msg.changes);
					}
					const meta = bw.createDiv({ cls: "ag-msg-meta" });
					meta.createSpan({ text: msg.elapsedSec ? `${msg.elapsedSec}s` : "" });
					const metaActions = meta.createDiv({ cls: "ag-meta-actions" });

					if (promptToReplay) {
						const regenBtn = metaActions.createEl("button", { cls: "ag-mini-btn" });
						regenBtn.setAttr("aria-label", "Rigenera risposta");
						regenBtn.type = "button";
						regenBtn.title = "Rigenera risposta";
						const rgIcon = regenBtn.createSpan();
						setIcon(rgIcon, "refresh-cw");
						regenBtn.createSpan({ text: "Rigenera" });
						regenBtn.onclick = () => {
							if (this.activeProcess || this.preparingTurnId !== null) return;
							void this.sendMessage(
								promptToReplay,
								messagesEl,
								actionBtn,
								scrollToBottom
							);
						};
					}

					const copyBtn = metaActions.createEl("button", { cls: "ag-mini-btn" });
					copyBtn.setAttr("aria-label", "Copia risposta");
					copyBtn.type = "button";
					copyBtn.title = "Copia risposta";
					const cIcon = copyBtn.createSpan();
					setIcon(cIcon, "copy");
					const cLabel = copyBtn.createSpan({ text: "Copia" });
					copyBtn.onclick = async () => {
						try {
							await navigator.clipboard.writeText(msg.text);
							setIcon(cIcon, "check");
							cLabel.setText("Copiato");
							window.setTimeout(() => {
								setIcon(cIcon, "copy");
								cLabel.setText("Copia");
							}, 1500);
						} catch {
							new Notice("Impossibile accedere agli appunti di sistema.");
						}
					};
				} else if (msg.role === "error") {
					const bw = messagesEl.createDiv({ cls: "ag-msg-bot-wrap" });
					const bb = bw.createDiv({ cls: "ag-msg-bot ag-msg-error" });
					bb.setText(msg.text);
				} else {
					const bw = messagesEl.createDiv({ cls: "ag-msg-bot-wrap" });
					const bb = bw.createDiv({ cls: "ag-msg-bot ag-msg-status" });
					bb.setText(msg.text);
				}
			}
			if (renderSeq === this.sessionRenderSeq) {
				scrollToBottom(true);
			}
		};

		const renderHistoryMenu = () => {
			historyMenu.empty();
			const topBar = historyMenu.createDiv({ cls: "ag-history-topbar" });
			topBar.createSpan({ cls: "ag-history-heading", text: "Cronologia" });
			const clearAllBtn = topBar.createEl("button", {
				cls: "ag-mini-btn ag-mini-btn-warn",
				text: "Svuota tutto",
			});
			clearAllBtn.type = "button";
			clearAllBtn.disabled = this.plugin.settings.sessions.length === 0;
			let armedConfirm = false;
			let armTimer: number | null = null;
			clearAllBtn.onclick = async (e) => {
				e.stopPropagation();
				if (!armedConfirm) {
					armedConfirm = true;
					clearAllBtn.setText("Conferma?");
					if (armTimer !== null) window.clearTimeout(armTimer);
					armTimer = window.setTimeout(() => {
						armedConfirm = false;
						clearAllBtn.setText("Svuota tutto");
						armTimer = null;
					}, 4000);
					return;
				}
				if (armTimer !== null) {
					window.clearTimeout(armTimer);
					armTimer = null;
				}
				armedConfirm = false;
				this.plugin.settings.sessions = [];
				await this.resetConversation();
				historyMenu.removeClass("is-open");
				new Notice("Cronologia chat svuotata");
			};

			const sessions = this.plugin.settings.sessions;
			if (sessions.length === 0) {
				historyMenu.createDiv({
					cls: "ag-history-empty",
					text: "Nessuna conversazione salvata",
				});
				return;
			}
			for (const s of sessions) {
				const row = historyMenu.createDiv({
					cls: `ag-history-row${s.id === this.currentSessionId ? " is-active" : ""}`,
				});
				const info = row.createDiv({ cls: "ag-history-info" });
				info.createDiv({ cls: "ag-history-title", text: s.title });
				info.createDiv({
					cls: "ag-history-meta",
					text: `${s.messages.length} msg · ${formatRelativeDate(s.updatedAt)}`,
				});
				info.onclick = async () => {
					historyMenu.removeClass("is-open");
					await renderStoredSession(s);
				};

				const delBtn = row.createEl("button", { cls: "ag-history-del" });
				delBtn.setAttr("aria-label", "Elimina conversazione");
				delBtn.type = "button";
				delBtn.title = "Elimina chat";
				delBtn.setText("×");
				delBtn.onclick = async (e) => {
					e.stopPropagation();
					this.plugin.settings.sessions = this.plugin.settings.sessions.filter(
						(item) => item.id !== s.id
					);
					if (this.currentSessionId === s.id) {
						await this.resetConversation();
					} else {
						await this.plugin.saveSettings();
					}
					renderHistoryMenu();
				};
			}
		};

		historyBtn.onclick = (e) => {
			e.stopPropagation();
			if (historyMenu.hasClass("is-open")) {
				historyMenu.removeClass("is-open");
			} else {
				renderHistoryMenu();
				historyMenu.addClass("is-open");
			}
		};

		this.registerDomEvent(ownerDoc, "click", (e: MouseEvent) => {
			const target = e.target;
			if (
				target instanceof Node &&
				historyMenu.hasClass("is-open") &&
				!historyMenu.contains(target) &&
				!historyBtn.contains(target)
			) {
				historyMenu.removeClass("is-open");
			}
		});

		const composerWrap = container.createDiv({ cls: "ag-composer-wrap" });
		const mentionMenu = composerWrap.createDiv({ cls: "ag-mention-menu" });
		this.mentionMenuEl = mentionMenu;
		mentionMenu.onmousedown = (e: MouseEvent) => {
			e.preventDefault();
		};

		const composer = composerWrap.createDiv({ cls: "ag-composer" });
		const textarea = composer.createEl("textarea", {
			cls: "ag-textarea",
			attr: { placeholder: "Chiedi o modifica nel vault...", rows: "2" },
		});
		this.textareaEl = textarea;

		const autoResize = () => {
			applyElementStyle(textarea, { height: "auto" });
			applyElementStyle(textarea, {
				height: `${Math.min(textarea.scrollHeight, 150)}px`,
			});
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
			const replacedBefore = before.replace(
				/(?:^|\s)@([^@\n]{0,45})$/,
				(fullMatch) => {
					const leadingSpace =
						fullMatch.startsWith(" ") || fullMatch.startsWith("\t")
							? fullMatch[0]
							: "";
					return `${leadingSpace}@"${file.path}" `;
				}
			);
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
			const match = before.match(/(?:^|\s)@([^@\n]{0,45})$/);

			if (!match) {
				closeMentionMenu();
				return;
			}

			const query = match[1].toLowerCase().trim();
			const configDir = this.app.vault.configDir;
			const files = this.app.vault
				.getFiles()
				.filter((f) => {
					if (!query.startsWith(configDir) && isIgnoredVaultPath(f.path, configDir)) {
						return false;
					}
					return (
						f.name.toLowerCase().includes(query) ||
						f.path.toLowerCase().includes(query)
					);
				})
				.sort((a, b) => {
					const aStarts = a.basename.toLowerCase().startsWith(query) ? 0 : 1;
					const bStarts = b.basename.toLowerCase().startsWith(query) ? 0 : 1;
					if (aStarts !== bStarts) return aStarts - bStarts;
					return a.basename.localeCompare(b.basename);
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

		textarea.addEventListener("blur", () => {
			window.setTimeout(() => closeMentionMenu(), 120);
		});

		textarea.addEventListener("paste", (e: ClipboardEvent) => {
			const items = e.clipboardData?.items;
			if (!items) return;
			const pastedDiskFiles: File[] = [];
			const pastedRawImages: File[] = [];
			const pastedRawBlobs: File[] = [];

			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (item.kind !== "file") continue;
				const file = item.getAsFile();
				if (!file) continue;
				const diskPath = this.getLocalFilePath(file);
				if (diskPath) {
					pastedDiskFiles.push(file);
				} else if (item.type.startsWith("image/")) {
					pastedRawImages.push(file);
				} else {
					pastedRawBlobs.push(file);
				}
			}

			if (pastedDiskFiles.length > 0) {
				e.preventDefault();
				void ingestLocalFiles(pastedDiskFiles).catch((err: unknown) => {
					const msg = err instanceof Error ? err.message : String(err);
					new Notice(`Errore allegato da appunti: ${msg}`);
				});
				return;
			}

			if (pastedRawImages.length > 0) {
				e.preventDefault();
				const stamp = Date.now();
				void (async () => {
					const insertions: string[] = [];
					const createdNames: string[] = [];
					for (let idx = 0; idx < pastedRawImages.length; idx++) {
						const blob = pastedRawImages[idx];
						const rawSubtype = blob.type.split("/")[1]?.split("+")[0] ?? "png";
						const ext =
							rawSubtype
								.replace("jpeg", "jpg")
								.replace(/[^a-z0-9]/gi, "")
								.toLowerCase() || "png";
						const suffix = pastedRawImages.length > 1 ? `-${idx + 1}` : "";
						const fileName = `gemini-paste-${stamp}${suffix}.${ext}`;
						const buffer = await blob.arrayBuffer();
						const targetPath = await this.resolvePastedImagePath(
							fileName,
							this.lastActiveFile?.path ?? ""
						);
						const parentDir = targetPath.includes("/")
							? targetPath.slice(0, targetPath.lastIndexOf("/"))
							: "";
						if (parentDir) {
							await this.ensureFolderExists(parentDir);
						}
						const created = await this.app.vault.createBinary(targetPath, buffer);
						insertions.push(`@"${created.path}"`);
						createdNames.push(created.name);
					}
					if (insertions.length > 0) {
						const cursor = textarea.selectionStart ?? textarea.value.length;
						const before = textarea.value.slice(0, cursor);
						const after = textarea.value.slice(cursor);
						const prefix = before.length > 0 && !/\s$/.test(before) ? " " : "";
						const insertion = `${prefix}${insertions.join(" ")} `;
						textarea.value = before + insertion + after;
						const newPos = before.length + insertion.length;
						textarea.setSelectionRange(newPos, newPos);
						autoResize();
						new Notice(
							createdNames.length === 1
								? `Immagine allegata: ${createdNames[0]}`
								: `Allegate ${createdNames.length} immagini nel vault`
						);
					}
				})().catch((err: unknown) => {
					const msg = err instanceof Error ? err.message : String(err);
					new Notice(`Errore salvataggio immagine: ${msg}`);
				});
			}

			if (pastedRawBlobs.length > 0) {
				e.preventDefault();
				void ingestLocalFiles(pastedRawBlobs).catch((err: unknown) => {
					const msg = err instanceof Error ? err.message : String(err);
					new Notice(`Errore allegato da appunti: ${msg}`);
				});
			}
		});

		const footer = composer.createDiv({ cls: "ag-composer-footer" });
		const footerLeft = footer.createDiv({ cls: "ag-footer-left" });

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

		const attachBtn = footerLeft.createEl("button", {
			cls: "ag-attach-btn",
		});
		attachBtn.setAttr("aria-label", "Allega file");
		attachBtn.type = "button";
		attachBtn.title = "Allega file dal computer (qualsiasi formato)";
		const attachIcon = attachBtn.createSpan({ cls: "ag-chip-icon" });
		setIcon(attachIcon, "paperclip");
		this.attachBtnEl = attachBtn;

		const attachmentsBar = composer.createDiv({ cls: "ag-attachments-bar" });
		composer.insertBefore(attachmentsBar, footer);
		this.attachmentsBarEl = attachmentsBar;

		const fileInput = ownerDoc.body.createEl("input", {
			type: "file",
			cls: "ag-hidden-file-input",
		});
		fileInput.multiple = true;
		this.fileInputEl = fileInput;

		fileInput.onclick = (e: MouseEvent) => {
			e.stopPropagation();
		};

		const ingestLocalFiles = async (files: File[]) => {
			if (files.length === 0) return;
			const isWin = getNodeProcess().platform === "win32";
			for (const file of files) {
				let filePath = this.getLocalFilePath(file);
				if (filePath) {
					try {
						if (fsMod.existsSync(filePath) && fsMod.statSync(filePath).isDirectory()) {
							new Notice(`Cartella ignorata (${file.name}): seleziona i singoli file.`);
							continue;
						}
					} catch {
						// Ignora errori stat
					}
				}
				if (!filePath) {
					const tmpDir = pathMod.join(osMod.tmpdir(), "ag-obsidian-uploads");
					fsMod.mkdirSync(tmpDir, { recursive: true });
					const rand = Math.random().toString(36).slice(2, 8);
					const safeName = `${Date.now()}-${rand}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
					filePath = pathMod.join(tmpDir, safeName);
					const bytes = new Uint8Array(await file.arrayBuffer());
					if (fsMod.promises?.writeFile) {
						await fsMod.promises.writeFile(filePath, bytes);
					} else {
						fsMod.writeFileSync(filePath, bytes);
					}
				}
				const alreadyAttached = this.attachedFiles.some((f) =>
					isWin ? f.path.toLowerCase() === filePath.toLowerCase() : f.path === filePath
				);
				if (!alreadyAttached) {
					this.attachedFiles.push({ name: file.name, path: filePath });
				}
			}
			this.renderAttachedFiles();
		};

		attachBtn.onclick = (e: MouseEvent) => {
			e.stopPropagation();
			if (!fileInput.isConnected) {
				ownerDoc.body.appendChild(fileInput);
			}
			fileInput.value = "";
			fileInput.click();
		};

		fileInput.onchange = async () => {
			await ingestLocalFiles(Array.from(fileInput.files ?? []));
		};

		composer.addEventListener("dragover", (e: DragEvent) => {
			if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
				e.preventDefault();
				e.dataTransfer.dropEffect = "copy";
				composer.addClass("ag-drop-active");
			}
		});

		composer.addEventListener("dragleave", (e: DragEvent) => {
			if (!composer.contains(e.relatedTarget as Node | null)) {
				composer.removeClass("ag-drop-active");
			}
		});

		composer.addEventListener("drop", (e: DragEvent) => {
			composer.removeClass("ag-drop-active");
			const dropped = Array.from(e.dataTransfer?.files ?? []);
			if (dropped.length > 0) {
				e.preventDefault();
				e.stopPropagation();
				void ingestLocalFiles(dropped);
			}
		});

		const modelRow = footerLeft.createDiv({ cls: "ag-model-row" });

		const modelSelect = modelRow.createEl("select", {
			cls: "ag-select ag-select-subtle",
		});
		modelSelect.title = "Modello Gemini";
		this.modelSelectEl = modelSelect;
		this.populateModels([DEFAULT_MODEL_OPTION, ...this.plugin.settings.cachedModels]);
		this.loadAvailableModels();

		modelSelect.addEventListener("mousedown", () => {
			if (this.plugin.settings.cachedModels.length === 0) {
				this.loadAvailableModels();
			}
		});

		modelSelect.onchange = async () => {
			this.plugin.settings.selectedModel = modelSelect.value;
			await this.plugin.saveSettings();
		};

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", (leaf) => {
				if (leaf && leaf.view instanceof AntigravityChatView) return;
				this.syncActiveFileState();
			})
		);
		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.syncActiveFileState();
			})
		);
		this.registerDomEvent(ownerDoc, "selectionchange", () => {
			const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (mdView && mdView.file) {
				const nextSelection = mdView.editor.getSelection().trim();
				if (this.lastActiveFile === mdView.file && this.lastSelectionText === nextSelection) {
					return;
				}
				this.lastActiveFile = mdView.file;
				this.lastSelectionText = nextSelection;
				this.updateContextChip();
			}
		});
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (this.lastActiveFile && file.path === this.lastActiveFile.path) {
					this.lastActiveFile = null;
					this.lastSelectionText = "";
					this.updateContextChip();
				}
			})
		);
		this.registerEvent(
			this.app.vault.on("rename", (file) => {
				if (this.lastActiveFile && file === this.lastActiveFile) {
					this.updateContextChip();
				}
			})
		);

		const actionBtn = footer.createEl("button", {
			cls: "ag-send-btn mod-cta",
		});
		actionBtn.type = "button";
		actionBtn.title = "Invia (Invio)";
		setIcon(actionBtn, "arrow-up");
		this.actionBtnEl = actionBtn;

		const initialSession = this.plugin.settings.activeSessionId
			? this.plugin.settings.sessions.find(
					(s) => s.id === this.plugin.settings.activeSessionId
				)
			: null;
		if (initialSession && initialSession.messages.length > 0) {
			await renderStoredSession(initialSession);
		} else {
			showEmptyState();
		}

		messagesEl.addEventListener("click", (evt: MouseEvent) => {
			const target = evt.target as HTMLElement;
			const link = target.closest<HTMLAnchorElement>("a.internal-link");
			if (link) {
				evt.preventDefault();
				const href = link.getAttribute("data-href") || link.getAttribute("href");
				if (href) {
					const sourcePath = this.lastActiveFile?.path ?? "";
					void this.app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(evt));
				}
			}
		});

		newChatBtn.onclick = () => {
			historyMenu.removeClass("is-open");
			void this.resetConversation();
		};

		const triggerSend = () => {
			if (this.activeProcess || this.preparingTurnId !== null) {
				this.abortRunningProcess(true);
				return;
			}
			const prompt = textarea.value.trim();
			if (!prompt) return;
			closeMentionMenu();
			textarea.value = "";
			autoResize();
			void this.sendMessage(prompt, messagesEl, actionBtn, scrollToBottom);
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
			if (this.lastActiveFile?.path !== mdView.file.path) {
				this.lastSelectionText = "";
			}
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
			const active = idx === this.mentionSelectedIndex;
			el.toggleClass("is-selected", active);
			if (active) {
				el.scrollIntoView({ block: "nearest" });
			}
		});
	}

	private getLocalFilePath(file: File): string {
		let filePath = (file as File & { path?: string }).path ?? "";
		if (!filePath) {
			try {
				const req = (window as unknown as { require?: (id: string) => unknown }).require;
				const electronMod = req?.("electron") as
					| { webUtils?: { getPathForFile?: (f: File) => string } }
					| undefined;
				filePath = electronMod?.webUtils?.getPathForFile?.(file) ?? "";
			} catch {
				// Fallback se webUtils non disponibile
			}
		}
		return filePath;
	}

	private populateModels(models: ModelOption[]) {
		if (!this.modelSelectEl) return;
		this.modelSelectEl.empty();

		const filteredModels = filterVisibleModels(
			models,
			this.plugin.settings.unavailableModels,
			this.plugin.settings.hiddenModels
		);

		let current = this.plugin.settings.selectedModel;
		const hasFetchedCatalog = models.length > 1;
		const exists = filteredModels.some((m) => m.id === current);

		if (current && !exists) {
			if (hasFetchedCatalog || /(claude|orchestrator)/i.test(current)) {
				current = DEFAULT_MODEL_OPTION.id;
				this.plugin.settings.selectedModel = current;
				void this.plugin.saveSettings();
			}
		}

		const list =
			!current || filteredModels.some((m) => m.id === current)
				? filteredModels
				: [{ id: current, label: formatModelLabel(current) }, ...filteredModels];

		for (const m of list) {
			const opt = this.modelSelectEl.createEl("option", {
				value: m.id,
				text: m.label,
			});
			if (m.id === current) opt.selected = true;
		}
	}

	private loadAvailableModels() {
		const binary = resolveAgyBinary(this.plugin.settings.binaryPath);

		execAgySimple(
			binary,
			["models"],
			5000,
			(err: Error | null, stdout: string) => {
				if (err || !stdout) return;
				const parsedModels: ModelOption[] = parseModelsOutput(stdout);
				if (parsedModels.length > 0) {
					const changed =
						JSON.stringify(parsedModels) !==
						JSON.stringify(this.plugin.settings.cachedModels);
					if (changed) {
						this.plugin.settings.cachedModels = parsedModels;
						void this.plugin.saveSettings();
					}
					this.populateModels([DEFAULT_MODEL_OPTION, ...parsedModels]);
				}
			}
		);
	}

	private renderAttachedFiles() {
		if (this.attachBtnEl) {
			const count = this.attachedFiles.length;
			this.attachBtnEl.toggleClass("is-active", count > 0);
			this.attachBtnEl.title =
				count > 0
					? `${count} file allegat${count === 1 ? "o" : "i"} (clicca per aggiungerne altri)`
					: "Allega file dal computer (qualsiasi formato)";
		}
		const barEl = this.attachmentsBarEl;
		if (!barEl) return;
		barEl.empty();
		if (this.attachedFiles.length === 0) {
			barEl.removeClass("has-items");
			return;
		}
		barEl.addClass("has-items");
		this.attachedFiles.forEach((item, index) => {
			const chip = barEl.createDiv({ cls: "ag-attachment-chip" });
			const iconEl = chip.createSpan({ cls: "ag-chip-icon" });
			setIcon(iconEl, "paperclip");
			chip.createSpan({
				cls: "ag-attachment-name",
				text: item.name,
				attr: { title: item.path },
			});
			const removeBtn = chip.createEl("button", {
				cls: "ag-attachment-remove",
				text: "×",
				attr: { type: "button", "aria-label": "Rimuovi allegato" },
			});
			removeBtn.onclick = (e: MouseEvent) => {
				e.preventDefault();
				e.stopPropagation();
				this.attachedFiles.splice(index, 1);
				this.renderAttachedFiles();
			};
		});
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

	onClose(): Promise<void> {
		this.sessionRenderSeq++;
		this.preparingTurnId = null;
		if (this.streamFlushTimer !== null) {
			window.clearTimeout(this.streamFlushTimer);
			this.streamFlushTimer = null;
		}
		this.abortRunningProcess();
		this.sessionComponent.unload();
		this.fileInputEl?.remove();
		this.fileInputEl = null;
		this.contextChipEl = null;
		this.chipTextEl = null;
		this.modeSelectEl = null;
		this.modelSelectEl = null;
		this.actionBtnEl = null;
		this.textareaEl = null;
		this.historyMenuEl = null;
		this.mentionMenuEl = null;
		this.attachmentsBarEl = null;
		this.attachBtnEl = null;
		this.snapshotCache = {};
		cleanupStaleTempAttachments();
		return Promise.resolve();
	}

	private async flushOpenEditors(): Promise<void> {
		const saves: Promise<void>[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) {
				saves.push(leaf.view.save());
			}
		});
		if (saves.length > 0) {
			await Promise.allSettled(saves);
		}
	}

	private async captureVaultSnapshot(excludedFolders: string[]): Promise<SnapshotDict> {
		const map: SnapshotDict = {};
		const configDir = this.app.vault.configDir;
		const rawFiles = this.app.vault.getFiles();
		const files =
			this.lastActiveFile && rawFiles.includes(this.lastActiveFile)
				? [this.lastActiveFile, ...rawFiles.filter((f) => f !== this.lastActiveFile)]
				: rawFiles;
		let totalBytes = 0;

		for (const file of files) {
			if (
				isIgnoredVaultPath(file.path, configDir) ||
				isUserExcludedPath(file.path, excludedFolders)
			) {
				continue;
			}

			const ext = file.extension.toLowerCase();
			let textContent: string | null = null;
			let binaryContent: ArrayBuffer | null = null;

			const cached = this.snapshotCache[file.path];
			const canReuseCache =
				cached !== undefined &&
				cached.mtime === file.stat.mtime &&
				cached.size === file.stat.size;

			if (
				TEXT_EXTENSIONS.has(ext) &&
				file.stat.size <= MAX_TEXT_SNAPSHOT_BYTES &&
				totalBytes + file.stat.size <= MAX_TOTAL_SNAPSHOT_BYTES
			) {
				if (canReuseCache && cached.textContent !== null) {
					textContent = cached.textContent;
					totalBytes += file.stat.size;
				} else {
					try {
						textContent = await this.app.vault.cachedRead(file);
						totalBytes += file.stat.size;
					} catch {
						textContent = null;
					}
				}
			} else if (
				!TEXT_EXTENSIONS.has(ext) &&
				file.stat.size <= MAX_BINARY_SNAPSHOT_BYTES &&
				totalBytes + file.stat.size <= MAX_TOTAL_SNAPSHOT_BYTES
			) {
				if (canReuseCache && cached.binaryContent !== null) {
					binaryContent = cached.binaryContent;
					totalBytes += file.stat.size;
				} else {
					try {
						binaryContent = await this.app.vault.readBinary(file);
						totalBytes += file.stat.size;
					} catch {
						binaryContent = null;
					}
				}
			}

			map[file.path] = {
				path: file.path,
				mtime: file.stat.mtime,
				size: file.stat.size,
				textContent,
				binaryContent,
			};
		}
		this.snapshotCache = map;
		return map;
	}

	private async computeVaultChanges(
		beforeMap: SnapshotDict,
		excludedFolders: string[]
	): Promise<VaultChangeEntry[]> {
		const changes: VaultChangeEntry[] = [];
		const configDir = this.app.vault.configDir;
		const afterFiles = this.app.vault
			.getFiles()
			.filter(
				(f) =>
					!isIgnoredVaultPath(f.path, configDir) &&
					!isUserExcludedPath(f.path, excludedFolders)
			);
		const afterPaths = new Set<string>();

		for (const file of afterFiles) {
			afterPaths.add(file.path);
			const hasPrev = Object.prototype.hasOwnProperty.call(beforeMap, file.path);
			const ext = file.extension.toLowerCase();
			const isText = TEXT_EXTENSIONS.has(ext);

			if (!hasPrev) {
				let currentText: string | null = null;
				if (isText && file.stat.size <= MAX_TEXT_SNAPSHOT_BYTES) {
					try {
						currentText = await this.app.vault.read(file);
					} catch {
						currentText = null;
					}
				}
				changes.push({
					path: file.path,
					kind: "created",
					previousText: null,
					currentText,
					previousBinary: null,
				});
			} else {
				const prev = beforeMap[file.path];
				if (file.stat.mtime !== prev.mtime || file.stat.size !== prev.size) {
					let currentText: string | null = null;
					if (isText && file.stat.size <= MAX_TEXT_SNAPSHOT_BYTES) {
						try {
							currentText = await this.app.vault.read(file);
						} catch {
							currentText = null;
						}
					}
					changes.push({
						path: file.path,
						kind: "modified",
						previousText: prev.textContent,
						currentText,
						previousBinary: prev.binaryContent,
					});
				}
			}
		}

		for (const oldPath of Object.keys(beforeMap)) {
			if (!afterPaths.has(oldPath)) {
				const prev = beforeMap[oldPath];
				changes.push({
					path: oldPath,
					kind: "deleted",
					previousText: prev.textContent,
					currentText: null,
					previousBinary: prev.binaryContent,
				});
			}
		}

		return changes;
	}

	private async trashVaultFileRespectingPrefs(file: TAbstractFile): Promise<void> {
		const fm = this.app.fileManager as unknown as {
			trashFile: (target: TAbstractFile) => Promise<void>;
		};
		await fm.trashFile(file);
	}

	private async rollbackVaultChanges(changes: VaultChangeEntry[]): Promise<number> {
		let restoredCount = 0;
		for (const ch of changes) {
			try {
				if (ch.kind === "created") {
					const createdFile = this.app.vault.getAbstractFileByPath(ch.path);
					if (createdFile instanceof TFile) {
						await this.trashVaultFileRespectingPrefs(createdFile);
						restoredCount++;
					}
				} else if (ch.kind === "modified") {
					const modFile = this.app.vault.getAbstractFileByPath(ch.path);
					if (modFile instanceof TFile) {
						if (ch.previousText !== null) {
							await this.app.vault.modify(modFile, ch.previousText);
							restoredCount++;
						} else if (ch.previousBinary !== null) {
							await this.app.vault.modifyBinary(modFile, ch.previousBinary);
							restoredCount++;
						}
					}
				} else if (ch.kind === "deleted") {
					const folderPath = ch.path.includes("/")
						? ch.path.slice(0, ch.path.lastIndexOf("/"))
						: "";
					if (folderPath) {
						await this.ensureFolderExists(folderPath);
					}
					const existing = this.app.vault.getAbstractFileByPath(ch.path);
					if (ch.previousText !== null) {
						if (existing instanceof TFile) {
							await this.app.vault.modify(existing, ch.previousText);
						} else {
							await this.app.vault.create(ch.path, ch.previousText);
						}
						restoredCount++;
					} else if (ch.previousBinary !== null) {
						if (existing instanceof TFile) {
							await this.app.vault.modifyBinary(existing, ch.previousBinary);
						} else {
							await this.app.vault.createBinary(ch.path, ch.previousBinary);
						}
						restoredCount++;
					}
				}
			} catch (rbErr: unknown) {
				console.warn("Antigravity rollback warning:", rbErr);
			} finally {
				ch.rolledBack = true;
				ch.previousText = null;
				ch.currentText = null;
				ch.previousBinary = null;
			}
		}
		return restoredCount;
	}

	private buildPromptWithContext(
		userPrompt: string,
		targetFile: TFile | null,
		mode: AgentMode
	): { prompt: string; contextSignature: string } {
		const parts: string[] = [];
		const configDir = this.app.vault.configDir;
		const isWin = getNodeProcess().platform === "win32";
		const maxSelectionChars = isWin ? MAX_SELECTION_CHARS_WIN : MAX_SELECTION_CHARS_UNIX;

		if (mode !== "plan") {
			parts.push(buildVaultOperationInstructions(configDir));
		} else {
			parts.push(
				`Read-only Plan mode: always reply in the same language as the user, inspect the vault excluding ${configDir}/, .git/, .trash/, and node_modules/, and do not modify any files.`
			);
		}

		if (this.plugin.settings.vaultSafetyGuard) {
			parts.push(buildOptionalVaultSafetyRules(configDir));
		}

		const activeSig =
			this.plugin.settings.includeActiveNote && targetFile
				? `${targetFile.path}:${targetFile.stat.mtime}:${this.lastSelectionText}`
				: "none";
		const sameTurnContext =
			Boolean(this.conversationId) &&
			this.conversationId === this.lastSentConversationId &&
			activeSig === this.lastSentContextSignature;

		if (this.plugin.settings.includeActiveNote && targetFile) {
			if (sameTurnContext) {
				parts.push(`Active Obsidian file (unchanged since previous turn): "${targetFile.path}".`);
			} else {
				if (targetFile.extension === "md") {
					parts.push(`Active Obsidian note: "${targetFile.path}".`);
				} else {
					parts.push(
						`Active Obsidian file (.${targetFile.extension}): "${targetFile.path}".`
					);
				}
				if (this.lastSelectionText) {
					const rawSel =
						this.lastSelectionText.length > maxSelectionChars
							? `${this.lastSelectionText.slice(0, maxSelectionChars)}\n...[selezione troncata per lunghezza: leggi il file completo da path]`
							: this.lastSelectionText;
					const safeSel = escapeXmlClosingTag(rawSel, "active_selection");
					parts.push(
						`<active_selection file="${escapeXmlAttr(targetFile.path)}">\n${safeSel}\n</active_selection>`
					);
				}
			}
		}

		parts.push(`<user_request>\n${escapeXmlClosingTag(userPrompt, "user_request")}\n</user_request>`);
		return { prompt: parts.join("\n\n"), contextSignature: activeSig };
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

	private async renderTurnChangesAndRollback(
		botWrap: HTMLElement,
		snapshot: SnapshotDict,
		excludedFolders: string[],
		targetMetaActions?: HTMLDivElement
	): Promise<VaultChangeEntry[]> {
		await new Promise((resolve) => window.setTimeout(resolve, 250));
		if (!botWrap.isConnected) return [];

		const changes = await this.computeVaultChanges(snapshot, excludedFolders);
		if (changes.length === 0 || !botWrap.isConnected) {
			return changes;
		}

		const changesBox = botWrap.createDiv({ cls: "ag-changes-box" });
		for (const ch of changes) {
			const pill = changesBox.createEl("button", {
				cls: `ag-file-pill${ch.kind === "deleted" ? " is-deleted" : ""}`,
			});
			pill.type = "button";
			const badge = pill.createSpan({
				cls: `ag-file-badge${ch.kind === "deleted" ? " is-del" : ""}`,
				text: ch.kind === "created" ? "+" : ch.kind === "modified" ? "~" : "-",
			});
			badge.title =
				ch.kind === "created"
					? "Creato"
					: ch.kind === "modified"
						? "Modificato"
						: "Eliminato";
			const shortName = ch.path.includes("/")
				? ch.path.slice(ch.path.lastIndexOf("/") + 1)
				: ch.path;
			pill.createSpan({ text: shortName });
			pill.title = `${ch.path} (clicca per vedere il diff)`;
			pill.onclick = () => {
				new DiffPreviewModal(this.app, ch).open();
			};
		}

		const syntaxWarnings = await validateChangedFilesSyntax(this.app, changes);
		for (const warnMsg of syntaxWarnings) {
			changesBox.createSpan({
				cls: "ag-syntax-warn-pill",
				text: `⚠ ${warnMsg}`,
				attr: {
					title: "Rilevata possibile anomalia sintattica: puoi chiedere a Gemini di correggerla o usare Ripristina.",
				},
			});
		}

		const restorableChanges = changes.filter(
			(c) =>
				c.kind === "created" ||
				c.previousText !== null ||
				c.previousBinary !== null
		);
		if (restorableChanges.length > 0) {
			let actionsContainer = targetMetaActions;
			if (!actionsContainer) {
				const meta = botWrap.createDiv({ cls: "ag-msg-meta" });
				meta.createSpan({ text: "Modifiche rilevate sul disco" });
				actionsContainer = meta.createDiv({ cls: "ag-meta-actions" });
			}
			const restoreBtn = actionsContainer.createEl("button", {
				cls: "ag-mini-btn ag-mini-btn-warn",
			});
			restoreBtn.setAttr("aria-label", "Ripristina file modificati");
			restoreBtn.type = "button";
			const rIcon = restoreBtn.createSpan();
			setIcon(rIcon, "rotate-ccw");
			const rLabel = restoreBtn.createSpan({
				text:
					restorableChanges.length === 1
						? "Ripristina"
						: `Ripristina (${restorableChanges.length})`,
			});
			restoreBtn.onclick = async () => {
				if (restoreBtn.disabled) return;
				restoreBtn.disabled = true;
				const count = await this.rollbackVaultChanges(restorableChanges);
				rLabel.setText(`Ripristinati (${count})`);
				applyElementStyle(changesBox, { opacity: "0.55" });
				const openRestored = restorableChanges.filter((c) =>
					this.isFileOpenInEditor(c.path)
				);
				if (openRestored.length > 0) {
					new Notice(
						`Ripristinati ${count} file (alcuni sono aperti nell'editor: controlla la vista).`
					);
				} else {
					new Notice(`Ripristinati ${count} file nel vault`);
				}
			};
		}

		return changes;
	}

	private async markModelUnavailable(modelId: string): Promise<void> {
		if (!modelId) return;
		if (!this.plugin.settings.unavailableModels.includes(modelId)) {
			this.plugin.settings.unavailableModels = [
				...this.plugin.settings.unavailableModels,
				modelId,
			];
		}
		if (this.plugin.settings.selectedModel === modelId) {
			this.plugin.settings.selectedModel = "";
		}
		await this.plugin.saveSettings();
		this.plugin.syncOpenViewsFromSettings();
	}

	private async sendMessage(
		userPrompt: string,
		messagesEl: HTMLElement,
		actionBtn: HTMLButtonElement,
		scrollToBottom: (force?: boolean) => void
	) {
		if (this.preparingTurnId !== null) return;
		const currentTurn = ++this.turnCounter;
		this.preparingTurnId = currentTurn;
		try {
			await this.runSendMessage(currentTurn, userPrompt, messagesEl, actionBtn, scrollToBottom);
		} finally {
			if (this.preparingTurnId === currentTurn) {
				this.preparingTurnId = null;
			}
		}
	}

	private async runSendMessage(
		currentTurn: number,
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

		this.syncActiveFileState();

		const turnState = { aborted: false };
		this.activeTurnAbort = () => {
			turnState.aborted = true;
		};

		const emptyState = messagesEl.querySelector(".ag-empty-state");
		if (emptyState) emptyState.remove();

		const vaultPath = adapter.getBasePath();
		const targetFile = this.lastActiveFile;
		const mode = this.plugin.settings.defaultMode;
		const requestedModel = this.plugin.settings.selectedModel;
		const excludedFolders = parseExcludedFolders(this.plugin.settings.excludedFolders);

		actionBtn.removeClass("mod-cta");
		actionBtn.addClass("is-stop");
		actionBtn.title = "Interrompi";
		setIcon(actionBtn, "square");

		if (mode !== "plan") {
			await this.flushOpenEditors();
		}
		if (currentTurn !== this.turnCounter || turnState.aborted) {
			if (currentTurn === this.turnCounter) {
				this.activeTurnAbort = null;
			}
			this.resetButton(actionBtn);
			return;
		}

		let beforeSnapshot: SnapshotDict | null =
			mode !== "plan" ? await this.captureVaultSnapshot(excludedFolders) : null;
		if (currentTurn !== this.turnCounter || turnState.aborted) {
			beforeSnapshot = null;
			if (currentTurn === this.turnCounter) {
				this.activeTurnAbort = null;
			}
			this.resetButton(actionBtn);
			return;
		}

		const { prompt: fullPrompt, contextSignature } = this.buildPromptWithContext(
			userPrompt,
			targetFile,
			mode
		);

		const userBubble = messagesEl.createDiv({ cls: "ag-msg-user" });
		userBubble.setText(userPrompt);
		await this.appendMessageToSession(userPrompt, {
			role: "user",
			text: userPrompt,
		});

		const botWrap = messagesEl.createDiv({ cls: "ag-msg-bot-wrap" });
		const botBubble = botWrap.createDiv({ cls: "ag-msg-bot" });
		this.renderThinkingState(botBubble, "Elaborazione");

		let streamPreviewEl: HTMLDivElement | null = null;
		let liveStepEl: HTMLDivElement | null = null;

		const setLiveStep = (label: string) => {
			if (!liveStepEl) {
				liveStepEl = botWrap.createDiv({ cls: "ag-live-step" });
			}
			liveStepEl.setText(label);
			scrollToBottom(false);
		};
		const clearLiveStep = () => {
			if (liveStepEl) {
				liveStepEl.remove();
				liveStepEl = null;
			}
		};

		scrollToBottom(true);

		const extraArgs: string[] = ["--mode", mode, "--output-format", "stream-json"];

		if (mode === "auto") {
			extraArgs.push("--dangerously-skip-permissions");
		}

		if (requestedModel) {
			extraArgs.push("--model", requestedModel);
		}

		if (this.conversationId) {
			extraArgs.push("--conversation", this.conversationId);
		}

		const binary = resolveAgyBinary(this.plugin.settings.binaryPath);
		const startTime = Date.now();

		const turnAttachments = [...this.attachedFiles];
		const restoreTurnAttachments = () => {
			if (turnAttachments.length > 0 && this.attachedFiles.length === 0) {
				this.attachedFiles = [...turnAttachments];
				this.renderAttachedFiles();
			}
		};

		let abortUiFinalized = false;
		const finalizeAbortedTurn = (showStatus: boolean) => {
			if (abortUiFinalized) return;
			abortUiFinalized = true;
			const abortSnapshot = beforeSnapshot;
			beforeSnapshot = null;
			clearLiveStep();
			if (showStatus) {
				restoreTurnAttachments();
				if (botBubble.isConnected) {
					const statusMsg = "Generazione interrotta.";
					botBubble.empty();
					botBubble.addClass("ag-msg-status");
					botBubble.setText(statusMsg);
					void this.appendMessageToSession(userPrompt, {
						role: "status",
						text: statusMsg,
					});
					if (abortSnapshot) {
						void this.renderTurnChangesAndRollback(
							botWrap,
							abortSnapshot,
							excludedFolders
						)
							.then(() => scrollToBottom(false))
							.catch(() => {});
					}
				}
			}
		};

		this.activeTurnAbort = (showStatus = false) => {
			turnState.aborted = true;
			finalizeAbortedTurn(showStatus);
		};

		let effectivePrompt = fullPrompt;
		if (turnAttachments.length > 0) {
			const prepared = await prepareAttachedFilesForPrompt(turnAttachments, vaultPath, binary);
			for (const extDir of prepared.extraDirs) {
				extraArgs.push("--add-dir", extDir);
			}
			if (prepared.promptSection) {
				effectivePrompt = `${prepared.promptSection}\n\n${fullPrompt}`;
			}
			this.attachedFiles = [];
			this.renderAttachedFiles();
		}

		if (currentTurn !== this.turnCounter || turnState.aborted) {
			if (currentTurn === this.turnCounter) {
				this.activeTurnAbort = null;
			}
			finalizeAbortedTurn(false);
			this.resetButton(actionBtn);
			return;
		}

		let spawned: { child: TypedChildProcess; cleanup: () => void };
		try {
			spawned = spawnAgyProcess(
				binary,
				effectivePrompt,
				extraArgs,
				vaultPath,
				getShellEnv()
			);
		} catch (err: unknown) {
			beforeSnapshot = null;
			if (currentTurn === this.turnCounter) {
				this.activeTurnAbort = null;
			}
			const errMsg = err instanceof Error ? err.message : String(err);
			const classified = classifyCliError(errMsg, binary, true);
			restoreTurnAttachments();
			this.renderCliError(
				botBubble,
				classified,
				userPrompt,
				messagesEl,
				actionBtn,
				scrollToBottom
			);
			await this.appendMessageToSession(userPrompt, {
				role: "error",
				text: classified.message,
			});
			this.resetButton(actionBtn);
			return;
		}

		const { child, cleanup } = spawned;
		this.activeProcess = child;
		if (this.preparingTurnId === currentTurn) {
			this.preparingTurnId = null;
		}

		const killTimer = window.setTimeout(() => {
			if (this.activeProcess === child) {
				new Notice("Timeout raggiunto (10 min): esecuzione interrotta.");
				this.abortRunningProcess(true);
			}
		}, PROCESS_TIMEOUT_MS);

		let lineBuffer = "";
		let streamedText = "";
		let activeResponseStepIndex: number | null = null;
		let finalResultText = "";
		let errorText = "";
		let stderrBuf = "";
		let reportedModel = "";

		const handleNdjsonLine = (rawLine: string) => {
			if (currentTurn !== this.turnCounter) return;
			const line = stripAnsi(rawLine).trim();
			if (!line) return;

			const agyErr = extractAgyErrorLine(line);
			if (agyErr) {
				errorText = agyErr;
				return;
			}

			try {
				const obj = JSON.parse(line) as StreamJsonPayload;
				const convId =
					obj.conversation_id ??
					obj.init?.conversation_id ??
					obj.step_update?.conversation_id ??
					obj.result?.conversation_id;
				if (typeof convId === "string" && convId) {
					this.conversationId = convId;
				}

				const evModel =
					obj.result?.model ??
					obj.init?.model ??
					obj.step_update?.model ??
					obj.model;
				if (typeof evModel === "string" && evModel.trim()) {
					reportedModel = evModel.trim();
				}

				if (typeof obj.short_error === "string" && obj.short_error) {
					errorText = obj.short_error;
				} else if (typeof obj.error === "string" && obj.error) {
					errorText = obj.error;
				}

				const eventName = typeof obj.event === "string" ? obj.event : "";

				if (eventName === "step_update" && obj.step_update) {
					const step = obj.step_update;
					const stepType = typeof step.step_type === "string" ? step.step_type : "";
					const toolName =
						typeof step.tool_name === "string" ? step.tool_name : undefined;
					const stepIndex =
						typeof step.step_index === "number" ? step.step_index : null;

					if (stepType === "agent_response") {
						clearLiveStep();
						if (
							stepIndex !== null &&
							activeResponseStepIndex !== null &&
							stepIndex !== activeResponseStepIndex
						) {
							streamedText = "";
						}
						if (stepIndex !== null) {
							activeResponseStepIndex = stepIndex;
						}

						if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
							if (!streamPreviewEl) {
								botBubble.empty();
								streamPreviewEl = botBubble.createDiv({
									cls: "ag-streaming-preview",
								});
							}
							streamedText += step.text_delta;
							if (this.streamFlushTimer === null) {
								this.streamFlushTimer = window.setTimeout(() => {
									this.streamFlushTimer = null;
									if (streamPreviewEl && currentTurn === this.turnCounter) {
										window.requestAnimationFrame(() => {
											if (streamPreviewEl && currentTurn === this.turnCounter) {
												streamPreviewEl.setText(streamedText);
												scrollToBottom(false);
											}
										});
									}
								}, 65);
							}
						}
					} else if (
						stepType &&
						stepType !== "user_input" &&
						stepType !== "error_message"
					) {
						const friendlyLabel = formatStepLabel(stepType, toolName);
						if (!streamPreviewEl) {
							this.renderThinkingState(botBubble, friendlyLabel);
						} else {
							setLiveStep(`${friendlyLabel}...`);
						}
					}
				} else if (eventName === "result" && obj.result) {
					clearLiveStep();
					const res = obj.result;
					if (typeof res.response === "string" && res.response.trim()) {
						finalResultText = res.response.trim();
					}
					if (
						typeof res.status === "string" &&
						res.status !== "SUCCESS" &&
						!finalResultText
					) {
						errorText =
							typeof res.error === "string" && res.error
								? res.error
								: `Stato CLI: ${res.status}`;
					}
				}
			} catch {
				// Ignora righe non JSON
			}
		};

		const stdoutDecoder = new TextDecoder("utf-8");
		const stderrDecoder = new TextDecoder("utf-8");
		let stderrLineBuffer = "";
		let settled = false;

		child.stdout?.on("data", (chunk) => {
			if (currentTurn !== this.turnCounter) return;
			const decoded =
				typeof chunk === "string"
					? chunk
					: stdoutDecoder.decode(chunk as Uint8Array, { stream: true });
			lineBuffer += decoded;
			const lines = lineBuffer.split("\n");
			lineBuffer = lines.pop() ?? "";
			for (const l of lines) {
				handleNdjsonLine(l);
			}
		});

		child.stderr?.on("data", (chunk) => {
			if (currentTurn !== this.turnCounter) return;
			const decodedErr =
				typeof chunk === "string"
					? chunk
					: stderrDecoder.decode(chunk as Uint8Array, { stream: true });
			const textChunk = stripAnsi(decodedErr);
			stderrBuf += textChunk;
			if (stderrBuf.length > 16384) {
				stderrBuf = stderrBuf.slice(-16384);
			}
			stderrLineBuffer += textChunk;
			const errLines = stderrLineBuffer.split("\n");
			stderrLineBuffer = errLines.pop() ?? "";
			for (const errLine of errLines) {
				const agyErr = extractAgyErrorLine(errLine);
				if (agyErr) {
					errorText = agyErr;
				}
			}
		});

		child.on("error", (err: Error) => {
			if (settled) return;
			settled = true;
			window.clearTimeout(killTimer);
			cleanup();
			beforeSnapshot = null;
			if (currentTurn !== this.turnCounter) return;
			this.activeTurnAbort = null;
			clearLiveStep();
			const classified = classifyCliError(err.message, binary, true);
			restoreTurnAttachments();
			this.renderCliError(
				botBubble,
				classified,
				userPrompt,
				messagesEl,
				actionBtn,
				scrollToBottom
			);
			void this.appendMessageToSession(userPrompt, {
				role: "error",
				text: classified.message,
			});
			this.resetButton(actionBtn, child);
		});

		child.on("close", (code: number | null) => {
			if (settled) return;
			settled = true;
			window.clearTimeout(killTimer);
			cleanup();
			if (currentTurn !== this.turnCounter) {
				beforeSnapshot = null;
				return;
			}
			this.activeTurnAbort = null;

			void (async () => {
				lineBuffer += stdoutDecoder.decode();
				if (lineBuffer.trim()) {
					handleNdjsonLine(lineBuffer);
				}
				stderrLineBuffer += stripAnsi(stderrDecoder.decode());
				if (stderrLineBuffer.trim()) {
					const agyErr = extractAgyErrorLine(stderrLineBuffer);
					if (agyErr) {
						errorText = agyErr;
					}
				}
				clearLiveStep();
				this.resetButton(actionBtn, child);

				if (turnState.aborted) {
					finalizeAbortedTurn(true);
					return;
				}

				if (this.streamFlushTimer !== null) {
					window.clearTimeout(this.streamFlushTimer);
					this.streamFlushTimer = null;
				}
				const replyText = (finalResultText || streamedText).trim();
				const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);

				if (replyText) {
					this.lastSentContextSignature = contextSignature;
					this.lastSentConversationId = this.conversationId;
					botBubble.empty();
					streamPreviewEl = null;
					await MarkdownRenderer.render(
						this.app,
						replyText,
						botBubble,
						targetFile?.path ?? "",
						this.sessionComponent
					);

					const meta = botWrap.createDiv({ cls: "ag-msg-meta" });
					const fallbackSuffix =
						requestedModel &&
						reportedModel &&
						reportedModel.toLowerCase() !== requestedModel.toLowerCase()
							? ` · usato ${formatModelLabel(reportedModel)}`
							: "";
					meta.createSpan({ text: `${elapsedSec}s${fallbackSuffix}` });
					const metaActions = meta.createDiv({ cls: "ag-meta-actions" });

					const snap = beforeSnapshot;
					beforeSnapshot = null;
					const changes = snap
						? await this.renderTurnChangesAndRollback(
								botWrap,
								snap,
								excludedFolders,
								metaActions
							)
						: [];
					if (changes.length > 0) {
						botWrap.appendChild(meta);
					}

					const regenBtn = metaActions.createEl("button", {
						cls: "ag-mini-btn",
					});
					regenBtn.setAttr("aria-label", "Rigenera risposta");
					regenBtn.type = "button";
					regenBtn.title = "Rigenera risposta";
					const rgIcon = regenBtn.createSpan();
					setIcon(rgIcon, "refresh-cw");
					regenBtn.createSpan({ text: "Rigenera" });
					regenBtn.onclick = () => {
						if (this.activeProcess || this.preparingTurnId !== null) return;
						void this.sendMessage(
							userPrompt,
							messagesEl,
							actionBtn,
							scrollToBottom
						);
					};

					const copyBtn = metaActions.createEl("button", {
						cls: "ag-mini-btn",
					});
					copyBtn.setAttr("aria-label", "Copia risposta");
					copyBtn.type = "button";
					copyBtn.title = "Copia risposta";
					const cIcon = copyBtn.createSpan();
					setIcon(cIcon, "copy");
					const cLabel = copyBtn.createSpan({ text: "Copia" });

					copyBtn.onclick = async () => {
						try {
							await navigator.clipboard.writeText(replyText);
							setIcon(cIcon, "check");
							cLabel.setText("Copiato");
							window.setTimeout(() => {
								setIcon(cIcon, "copy");
								cLabel.setText("Copia");
							}, 1500);
						} catch {
							new Notice("Impossibile accedere agli appunti di sistema.");
						}
					};

					await this.appendMessageToSession(userPrompt, {
						role: "assistant",
						text: replyText,
						elapsedSec,
						changes: changes.map((c) => ({ path: c.path, kind: c.kind })),
					});
				} else {
					const errSnap = beforeSnapshot;
					beforeSnapshot = null;
					const rawErr =
						errorText ||
						stderrBuf.trim() ||
						`Nessuna risposta dalla CLI (exit code ${code ?? "?"}).`;
					const classified = classifyCliError(rawErr, binary);
					if (classified.kind === "conversation") {
						this.conversationId = null;
						this.lastSentConversationId = null;
					} else if (classified.kind === "model" && requestedModel) {
						await this.markModelUnavailable(requestedModel);
					}
					restoreTurnAttachments();
					this.renderCliError(
						botBubble,
						classified,
						userPrompt,
						messagesEl,
						actionBtn,
						scrollToBottom
					);
					if (errSnap) {
						await this.renderTurnChangesAndRollback(
							botWrap,
							errSnap,
							excludedFolders
						);
					}
					await this.appendMessageToSession(userPrompt, {
						role: "error",
						text: classified.message,
					});
				}
				scrollToBottom(false);
			})().catch(() => {});
		});
	}

	private async ensureFolderExists(folderPath: string): Promise<void> {
		const parts = folderPath.split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(current)) {
				await this.app.vault.createFolder(current);
			}
		}
	}

	private async resolvePastedImagePath(fileName: string, sourcePath: string): Promise<string> {
		try {
			const fm = this.app.fileManager as unknown as {
				getAvailablePathForAttachment?: (filename: string, sourcePath?: string) => Promise<string>;
			};
			if (typeof fm.getAvailablePathForAttachment === "function") {
				return await fm.getAvailablePathForAttachment(fileName, sourcePath);
			}
		} catch {
			// Fallback al percorso della nota attiva
		}
		return this.resolveAttachmentPath(fileName, sourcePath);
	}

	private resolveAttachmentPath(fileName: string, folderHint: string): string {
		const base =
			folderHint && folderHint.includes("/")
				? `${folderHint.slice(0, folderHint.lastIndexOf("/"))}/${fileName}`
				: fileName;
		if (!this.app.vault.getAbstractFileByPath(base)) {
			return base;
		}
		const dotIdx = base.lastIndexOf(".");
		const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
		const ext = dotIdx > 0 ? base.slice(dotIdx) : "";
		for (let i = 1; i < 1000; i++) {
			const candidate = `${stem} ${i}${ext}`;
			if (!this.app.vault.getAbstractFileByPath(candidate)) {
				return candidate;
			}
		}
		return `${stem}-${Date.now()}${ext}`;
	}

	private openPluginSettings() {
		const setting = (
			this.app as unknown as {
				setting?: { open?: () => void; openTabById?: (id: string) => void };
			}
		).setting;
		if (setting?.open) {
			setting.open();
			setting.openTabById?.(this.plugin.manifest.id);
		} else {
			new Notice("Apri Impostazioni → Plugin della community → Antigravity Gemini Chat");
		}
	}

	private isFileOpenInEditor(filePath: string): boolean {
		let isOpen = false;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView && leaf.view.file?.path === filePath) {
				isOpen = true;
			}
		});
		return isOpen;
	}

	private renderCliError(
		botBubble: HTMLElement,
		classified: ClassifiedCliError,
		retryPrompt: string,
		messagesEl: HTMLElement,
		actionBtn: HTMLButtonElement,
		scrollToBottom: (force?: boolean) => void
	) {
		botBubble.empty();
		botBubble.addClass("ag-msg-error");
		botBubble.createDiv({ text: classified.message });
		const actions = botBubble.createDiv({ cls: "ag-msg-meta" });
		const btnGroup = actions.createDiv({ cls: "ag-meta-actions" });

		if (classified.kind === "model" || (classified.kind === "quota" && Boolean(this.plugin.settings.selectedModel))) {
			const defaultModelBtn = btnGroup.createEl("button", {
				cls: "ag-mini-btn",
				text: "Usa modello Default",
			});
			defaultModelBtn.type = "button";
			defaultModelBtn.onclick = async () => {
				this.plugin.settings.selectedModel = "";
				await this.plugin.saveSettings();
				if (this.modelSelectEl) {
					this.modelSelectEl.value = "";
				}
				new Notice("Modello impostato su Default");
			};
		}

		if (classified.kind === "auth" || classified.kind === "not_found") {
			const settingsBtn = btnGroup.createEl("button", {
				cls: "ag-mini-btn",
				text: "Apri impostazioni",
			});
			settingsBtn.type = "button";
			settingsBtn.onclick = () => this.openPluginSettings();
		}

		const retryBtn = btnGroup.createEl("button", {
			cls: "ag-mini-btn",
			text: "Riprova",
		});
		retryBtn.type = "button";
		retryBtn.onclick = () => {
			if (this.activeProcess || this.preparingTurnId !== null) return;
			void this.sendMessage(retryPrompt, messagesEl, actionBtn, scrollToBottom);
		};
	}

	private resetButton(actionBtn: HTMLButtonElement, expectedChild?: TypedChildProcess) {
		if (!expectedChild || this.activeProcess === expectedChild) {
			this.activeProcess = null;
		}
		if (!this.activeProcess) {
			actionBtn.removeClass("is-stop");
			actionBtn.addClass("mod-cta");
			actionBtn.title = "Invia (Invio)";
			setIcon(actionBtn, "arrow-up");
		}
	}
}

class AntigravitySettingTab extends PluginSettingTab {
	plugin: AntigravityChatPlugin;

	constructor(app: App, plugin: AntigravityChatPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): ObsidianSettingDefinition[] {
		return [
			{
				id: "binaryPath",
				name: "Percorso Antigravity CLI",
				desc: "Lascia vuoto per rilevamento automatico su macOS, Linux e Windows.",
				type: "text",
			},
			{
				id: "defaultMode",
				name: "Modalità predefinita",
				desc: "Modalità agente predefinita (Edit, Plan, Auto).",
				type: "dropdown",
			},
			{
				id: "vaultSafetyGuard",
				name: "Limita operazioni sulla cartella di configurazione e rinomina note",
				desc: "Consigliato se il vault non è sotto controllo versione Git.",
				type: "toggle",
			},
			{
				id: "excludedFolders",
				name: "Cartelle escluse dallo snapshot",
				desc: "Elenco separato da virgole di cartelle pesanti da escludere dal rilevamento modifiche.",
				type: "text",
			},
			{
				id: "hiddenModels",
				name: "Modelli nascosti dal menu",
				desc: "Parole chiave o ID separati da virgola da nascondere nella tendina modelli (es. xhigh, neon).",
				type: "text",
			},
		];
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("ag-settings-tab");

		new Setting(containerEl)
			.setName("Antigravity CLI")
			.setHeading();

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
					.addOption("accept-edits", "Edit (modifica file)")
					.addOption("plan", "Plan (solo lettura)")
					.addOption("auto", "Auto (accesso completo e comandi)")
					.setValue(this.plugin.settings.defaultMode)
					.onChange(async (value) => {
						this.plugin.settings.defaultMode = value as AgentMode;
						await this.plugin.saveSettings();
						this.plugin.syncOpenViewsFromSettings();
					})
			);

		new Setting(containerEl)
			.setName("Limita operazioni sulla cartella di configurazione e rinomina note")
			.setDesc(
				"Consigliato se il vault non è sotto controllo versione Git."
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.vaultSafetyGuard)
					.onChange(async (value) => {
						this.plugin.settings.vaultSafetyGuard = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Cartelle escluse dallo snapshot")
			.setDesc(
				"Cartelle pesanti separate da virgola da ignorare nel diff/ripristino (es. Allegati, PDF, Archivio)."
			)
			.addText((text) =>
				text
					.setPlaceholder("Allegati, PDF, Archivio")
					.setValue(this.plugin.settings.excludedFolders)
					.onChange(async (value) => {
						this.plugin.settings.excludedFolders = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Modelli nascosti dal menu")
			.setDesc(
				"Parole chiave o ID separati da virgola da nascondere dal selettore modelli (es. xhigh, neon). I modelli rifiutati dal tuo piano vengono già nascosti automaticamente."
			)
			.addText((text) =>
				text
					.setPlaceholder("xhigh, neon")
					.setValue(this.plugin.settings.hiddenModels)
					.onChange(async (value) => {
						this.plugin.settings.hiddenModels = value;
						await this.plugin.saveSettings();
						this.plugin.syncOpenViewsFromSettings();
					})
			);

		let diagBox: HTMLDivElement | null = null;

		new Setting(containerEl)
			.setName("Diagnostica e autenticazione Antigravity CLI")
			.setDesc("Verifica percorso, versione, stato di accesso Google e aggiorna l'elenco dei modelli Gemini.")
			.addButton((btn) =>
				btn
					.setButtonText("Verifica CLI")
					.setCta()
					.onClick(() => {
						const binary = resolveAgyBinary(this.plugin.settings.binaryPath);
						btn.setDisabled(true);

						if (!diagBox) {
							diagBox = containerEl.createDiv({ cls: "ag-diag-box" });
						}
						diagBox.removeClass("is-error");
						diagBox.setText(`Verifica in corso su: ${binary}...`);

						execAgySimple(
							binary,
							["--version"],
							5000,
							(verErr: Error | null, verOut: string, verStderr: string) => {
								if (verErr) {
									btn.setDisabled(false);
									if (!diagBox) return;
									diagBox.addClass("is-error");
									const classified = classifyCliError(
										`${verStderr || ""} ${verErr.message}`,
										binary,
										true
									);
									diagBox.setText(`Errore CLI (${binary})\n${classified.message}`);
									return;
								}

								const versionStr = stripAnsi(verOut).trim() || "rilevata";

								execAgySimple(
									binary,
									["models"],
									6000,
									(modErr: Error | null, modOut: string, modStderr: string) => {
										btn.setDisabled(false);
										if (!diagBox) return;
										if (modErr || !modOut) {
											diagBox.addClass("is-error");
											const rawModErr = `${modStderr || ""} ${modErr?.message || ""}`;
											const classified = classifyCliError(rawModErr, binary);
											if (classified.kind === "auth") {
												diagBox.setText(
													`CLI trovata (${binary}, versione: ${versionStr}), ma non autenticata.\n${classified.message}`
												);
											} else if (classified.kind === "network") {
												diagBox.setText(
													`CLI trovata (${binary}, versione: ${versionStr}), ma nessuna connessione di rete.\n${classified.message}`
												);
											} else {
												diagBox.setText(
													`CLI trovata (${binary}, versione: ${versionStr}), ma impossibile elencare i modelli.\nApri Antigravity ed effettua l'accesso con il tuo account Google.\nDettaglio: ${stripAnsi(rawModErr).trim()}`
												);
											}
											return;
										}

										const parsedModels: ModelOption[] = parseModelsOutput(modOut);

										if (parsedModels.length > 0) {
											this.plugin.settings.unavailableModels = [];
											this.plugin.settings.cachedModels = parsedModels;
											void this.plugin.saveSettings();
											this.plugin.syncOpenViewsFromSettings();
										}

										const visibleCount = filterVisibleModels(
											parsedModels,
											this.plugin.settings.unavailableModels,
											this.plugin.settings.hiddenModels
										).length;

										diagBox.removeClass("is-error");
										diagBox.setText(
											`OK — Antigravity CLI pronta e autenticata\nPercorso: ${binary}\nVersione: ${versionStr}\nModelli Gemini disponibili: ${parsedModels.length} (visibili nel menu: ${visibleCount})`
										);
									}
								);
							}
						);
					})
			);
	}
}
