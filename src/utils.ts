// Utility pure e tipi StreamJson estratti da src/main.ts (zero dipendenze DOM/Obsidian/Node)

export interface StreamJsonInit {
	conversation_id?: unknown;
	model?: unknown;
}

export interface StreamJsonStepUpdate {
	conversation_id?: unknown;
	model?: unknown;
	step_type?: unknown;
	tool_name?: unknown;
	step_index?: unknown;
	text_delta?: unknown;
}

export interface StreamJsonResult {
	conversation_id?: unknown;
	model?: unknown;
	response?: unknown;
	status?: unknown;
	error?: unknown;
}

export interface StreamJsonPayload {
	conversation_id?: unknown;
	model?: unknown;
	error?: unknown;
	short_error?: unknown;
	event?: unknown;
	init?: StreamJsonInit;
	step_update?: StreamJsonStepUpdate;
	result?: StreamJsonResult;
}

export interface ParsedNdjsonEvent {
	conversationId?: string;
	model?: string;
	errorText?: string;
	stepUpdate?: {
		stepType: string;
		toolName?: string;
		stepIndex: number | null;
		textDelta?: string;
	};
	result?: {
		response?: string;
		status?: string;
		error?: string;
	};
}

export interface ParsedModelOption {
	id: string;
	label: string;
}

export interface DiffLine {
	kind: "add" | "del" | "ctx";
	text: string;
}

export interface ClassifiedCliError {
	kind: "not_found" | "auth" | "network" | "quota" | "model" | "conversation" | "generic";
	message: string;
}

export interface SanitizedChangeSummary {
	path: string;
	kind: "created" | "modified" | "deleted";
}

export interface SanitizedChatMessage {
	role: "user" | "assistant" | "error" | "status";
	text: string;
	elapsedSec?: string;
	changes?: SanitizedChangeSummary[];
}

export interface SanitizedChatSession {
	id: string;
	title: string;
	conversationId: string | null;
	updatedAt: number;
	messages: SanitizedChatMessage[];
}

export interface SanitizedPluginSettings {
	binaryPath: string;
	defaultMode: "plan" | "accept-edits" | "auto";
	selectedModel: string;
	includeActiveNote: boolean;
	vaultSafetyGuard: boolean;
	excludedFolders: string;
	hiddenModels: string;
	unavailableModels: string[];
	cachedModels: ParsedModelOption[];
	sessions: SanitizedChatSession[];
	activeSessionId: string;
}

export function parseExcludedFolders(raw: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const part of raw.split(",")) {
		const normalized = part
			.trim()
			.replace(/\\/g, "/")
			.replace(/^\/+|\/+$/g, "");
		if (!normalized) continue;
		const key = normalized.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(normalized);
	}
	return out;
}

export function isUserExcludedPath(filePath: string, excludedFolders: string[]): boolean {
	const normalizedPath = filePath.replace(/\\/g, "/").toLowerCase();
	for (const folder of excludedFolders) {
		const lowerFolder = folder.toLowerCase();
		if (normalizedPath === lowerFolder || normalizedPath.startsWith(`${lowerFolder}/`)) {
			return true;
		}
	}
	return false;
}

export function stripAnsi(text: string): string {
	const esc = String.fromCharCode(0x1b);
	const bel = String.fromCharCode(0x07);
	const ansiRegex = new RegExp(
		`${esc}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${bel}${esc}]*(?:${bel}|${esc}\\\\))`,
		"g"
	);
	return text.replace(ansiRegex, "");
}

export function formatModelLabel(id: string): string {
	if (!id) return "Default";
	const withoutPrefix = id.replace(/^gemini-\d+(?:\.\d+)?-/i, "");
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

function getModelFamilyAndRank(model: ParsedModelOption): { family: string; rank: number } {
	const lowerId = model.id.toLowerCase().replace(/^gemini-\d+(?:\.\d+)?-/, "");
	const lowerLabel = model.label.toLowerCase();
	const family = lowerId.split("-")[0] || lowerLabel.split(/\s+/)[0] || lowerId;
	let rank = 50;
	if (/(?:^|-|\()low(?:\)|$)/.test(lowerId) || /\(low\)/.test(lowerLabel)) {
		rank = 10;
	} else if (/(?:^|-|\()medium(?:\)|$)/.test(lowerId) || /\(medium\)/.test(lowerLabel)) {
		rank = 20;
	} else if (/(?:^|-|\()xhigh(?:\)|$)/.test(lowerId) || /\(xhigh\)/.test(lowerLabel)) {
		rank = 40;
	} else if (/(?:^|-|\()high(?:\)|$)/.test(lowerId) || /\(high\)/.test(lowerLabel)) {
		rank = 30;
	}
	return { family, rank };
}

export function parseModelsOutput(stdout: string): ParsedModelOption[] {
	const parsedModels: ParsedModelOption[] = [];
	const seen = new Set<string>();
	const familyOrder = new Map<string, number>();

	for (const rawLine of stripAnsi(stdout).split("\n")) {
		const line = rawLine.trim();
		if (!line || /^fetching\b/i.test(line)) continue;
		const match = line.match(/^(\S+)\s+(.+)$/);
		if (!match) continue;
		const id = match[1];
		const rawLabel = match[2].trim();
		const isGemini = /^gemini-/i.test(id) || /^gemini\b/i.test(rawLabel);
		if (!isGemini) continue;
		if (/(claude|orchestrator)/i.test(id) || /(claude|orchestrator)/i.test(rawLabel)) {
			continue;
		}
		if (seen.has(id)) continue;
		seen.add(id);
		const label = rawLabel.replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, "").trim() || rawLabel;
		const entry = { id, label };
		const { family } = getModelFamilyAndRank(entry);
		if (!familyOrder.has(family)) {
			familyOrder.set(family, familyOrder.size);
		}
		parsedModels.push(entry);
	}

	return parsedModels.sort((a, b) => {
		const ma = getModelFamilyAndRank(a);
		const mb = getModelFamilyAndRank(b);
		const fa = familyOrder.get(ma.family) ?? 999;
		const fb = familyOrder.get(mb.family) ?? 999;
		if (fa !== fb) return fa - fb;
		if (ma.rank !== mb.rank) return ma.rank - mb.rank;
		return a.label.localeCompare(b.label);
	});
}

export function parseModelFilterPatterns(raw: string): string[] {
	return Array.from(
		new Set(
			raw
				.split(",")
				.map((p) => p.trim().toLowerCase())
				.filter(Boolean)
		)
	);
}

export function filterVisibleModels(
	models: ParsedModelOption[],
	unavailableIds: string[],
	hiddenRaw: string
): ParsedModelOption[] {
	const unavailableSet = new Set(unavailableIds.map((id) => id.toLowerCase()));
	const hiddenPatterns = parseModelFilterPatterns(hiddenRaw);

	return models.filter((m) => {
		if (!m.id) return true;
		const idLower = m.id.toLowerCase();
		const labelLower = m.label.toLowerCase();
		if (/(claude|orchestrator)/i.test(idLower) || /(claude|orchestrator)/i.test(labelLower)) {
			return false;
		}
		if (unavailableSet.has(idLower)) {
			return false;
		}
		for (const pat of hiddenPatterns) {
			if (idLower.includes(pat) || labelLower.includes(pat)) {
				return false;
			}
		}
		return true;
	});
}

export function consumeNdjsonChunk(
	buffer: string,
	chunk: string
): { lines: string[]; remainder: string } {
	const combined = buffer + chunk;
	const lines = combined.split(/\r?\n/);
	const remainder = lines.pop() ?? "";
	return { lines, remainder };
}

export function parseNdjsonLine(rawLine: string): ParsedNdjsonEvent | null {
	const line = stripAnsi(rawLine).trim();
	if (!line) return null;

	const agyErr = extractAgyErrorLine(line);
	if (agyErr) {
		return { errorText: agyErr };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return null;
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return null;
	}

	const obj = parsed as StreamJsonPayload;
	const out: ParsedNdjsonEvent = {};

	const convId =
		obj.conversation_id ??
		obj.init?.conversation_id ??
		obj.step_update?.conversation_id ??
		obj.result?.conversation_id;
	if (typeof convId === "string" && convId) {
		out.conversationId = convId;
	}

	const evModel =
		obj.result?.model ??
		obj.init?.model ??
		obj.step_update?.model ??
		obj.model;
	if (typeof evModel === "string" && evModel.trim()) {
		out.model = evModel.trim();
	}

	if (typeof obj.short_error === "string" && obj.short_error) {
		out.errorText = obj.short_error;
	} else if (typeof obj.error === "string" && obj.error) {
		out.errorText = obj.error;
	}

	const eventName = typeof obj.event === "string" ? obj.event : "";

	if (eventName === "step_update" && obj.step_update && typeof obj.step_update === "object") {
		const step = obj.step_update;
		out.stepUpdate = {
			stepType: typeof step.step_type === "string" ? step.step_type : "",
			toolName: typeof step.tool_name === "string" ? step.tool_name : undefined,
			stepIndex: typeof step.step_index === "number" ? step.step_index : null,
			textDelta: typeof step.text_delta === "string" ? step.text_delta : undefined,
		};
	} else if (eventName === "result" && obj.result && typeof obj.result === "object") {
		const res = obj.result;
		const response =
			typeof res.response === "string" && res.response.trim()
				? res.response.trim()
				: undefined;
		const status = typeof res.status === "string" ? res.status : undefined;
		const resErr = typeof res.error === "string" && res.error ? res.error : undefined;
		out.result = { response, status, error: resErr };
		if (status && status !== "SUCCESS" && !response) {
			out.errorText = resErr ?? `Stato CLI: ${status}`;
		}
	}

	return out;
}

export function sanitizePluginSettings(
	raw: unknown,
	defaults: SanitizedPluginSettings,
	limits: { maxSessions: number; maxMessagesPerSession: number }
): SanitizedPluginSettings {
	const data =
		raw && typeof raw === "object" && !Array.isArray(raw)
			? (raw as Record<string, unknown>)
			: {};
	const validRoles = new Set(["user", "assistant", "error", "status"]);
	const validChangeKinds = new Set(["created", "modified", "deleted"]);

	const sanitizeMessages = (rawMessages: unknown[]): SanitizedChatMessage[] => {
		const out: SanitizedChatMessage[] = [];
		for (const entry of rawMessages) {
			if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
			const rec = entry as Record<string, unknown>;
			if (typeof rec.role !== "string" || !validRoles.has(rec.role)) continue;
			if (typeof rec.text !== "string") continue;
			const msg: SanitizedChatMessage = {
				role: rec.role as SanitizedChatMessage["role"],
				text: rec.text,
			};
			if (typeof rec.elapsedSec === "string") {
				msg.elapsedSec = rec.elapsedSec;
			}
			if (Array.isArray(rec.changes)) {
				const cleanChanges: SanitizedChangeSummary[] = [];
				for (const ch of rec.changes) {
					if (!ch || typeof ch !== "object" || Array.isArray(ch)) continue;
					const c = ch as Record<string, unknown>;
					if (
						typeof c.path === "string" &&
						typeof c.kind === "string" &&
						validChangeKinds.has(c.kind)
					) {
						cleanChanges.push({
							path: c.path,
							kind: c.kind as SanitizedChangeSummary["kind"],
						});
					}
				}
				if (cleanChanges.length > 0) {
					msg.changes = cleanChanges;
				}
			}
			out.push(msg);
		}
		return out.slice(-limits.maxMessagesPerSession);
	};

	const sanitizedSessions: SanitizedChatSession[] = [];
	if (Array.isArray(data.sessions)) {
		for (const s of data.sessions) {
			if (!s || typeof s !== "object" || Array.isArray(s)) continue;
			const obj = s as Record<string, unknown>;
			if (
				typeof obj.id !== "string" ||
				!obj.id ||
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
			if (sanitizedSessions.length >= limits.maxSessions) break;
		}
	}

	const unavailableModels = Array.isArray(data.unavailableModels)
		? Array.from(
				new Set(
					data.unavailableModels.filter(
						(id: unknown): id is string => typeof id === "string" && id.trim().length > 0
					)
				)
			)
		: [];

	const cachedModels = Array.isArray(data.cachedModels)
		? data.cachedModels.filter(
				(m: unknown): m is ParsedModelOption =>
					Boolean(m) &&
					typeof m === "object" &&
					!Array.isArray(m) &&
					typeof (m as ParsedModelOption).id === "string" &&
					typeof (m as ParsedModelOption).label === "string"
			)
		: [];

	return {
		binaryPath:
			typeof data.binaryPath === "string" ? data.binaryPath : defaults.binaryPath,
		defaultMode:
			data.defaultMode === "plan" ||
			data.defaultMode === "accept-edits" ||
			data.defaultMode === "auto"
				? data.defaultMode
				: defaults.defaultMode,
		selectedModel:
			typeof data.selectedModel === "string"
				? data.selectedModel
				: defaults.selectedModel,
		includeActiveNote:
			typeof data.includeActiveNote === "boolean"
				? data.includeActiveNote
				: defaults.includeActiveNote,
		vaultSafetyGuard:
			typeof data.vaultSafetyGuard === "boolean"
				? data.vaultSafetyGuard
				: defaults.vaultSafetyGuard,
		excludedFolders:
			typeof data.excludedFolders === "string"
				? data.excludedFolders
				: defaults.excludedFolders,
		hiddenModels:
			typeof data.hiddenModels === "string"
				? data.hiddenModels
				: defaults.hiddenModels,
		unavailableModels,
		cachedModels,
		sessions: sanitizedSessions,
		activeSessionId:
			typeof data.activeSessionId === "string" ? data.activeSessionId : "",
	};
}

export function compareSemverDesc(a: string, b: string): number {
	const parse = (v: string) =>
		v
			.replace(/^v/i, "")
			.split(".")
			.map((n) => parseInt(n, 10) || 0);
	const pa = parse(a);
	const pb = parse(b);
	const len = Math.max(pa.length, pb.length);
	for (let i = 0; i < len; i++) {
		const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return b.localeCompare(a);
}

export function formatRelativeDate(ts: number): string {
	const diffMs = Date.now() - ts;
	const mins = Math.floor(diffMs / 60_000);
	if (mins < 1) return "adesso";
	if (mins < 60) return `${mins}m fa`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h fa`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}g fa`;
	return new Date(ts).toLocaleDateString();
}

export function extractAgyErrorLine(line: string): string {
	const trimmed = line.trim();
	if (!trimmed.startsWith("AGY_ERROR:")) return "";
	const jsonPart = trimmed.slice("AGY_ERROR:".length).trim();
	try {
		const parsed = JSON.parse(jsonPart) as StreamJsonPayload;
		if (parsed && typeof parsed === "object") {
			if (typeof parsed.short_error === "string" && parsed.short_error.trim()) {
				return parsed.short_error.trim();
			}
			if (typeof parsed.error === "string" && parsed.error.trim()) {
				return parsed.error.trim();
			}
		}
	} catch {
		return jsonPart;
	}
	return "";
}

export function escapePowerShellSingleQuoted(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

export function escapeXmlClosingTag(text: string, tagName: string): string {
	return text.replace(new RegExp(`</${tagName}>`, "gi"), `<\\/${tagName}>`);
}

export function escapeXmlAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

export function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
	const a = beforeText.split(/\r?\n/);
	const b = afterText.split(/\r?\n/);
	if (a.length * b.length > 160_000) {
		const fallback: DiffLine[] = [];
		for (const line of a.slice(0, 120)) {
			fallback.push({ kind: "del", text: `- ${line}` });
		}
		for (const line of b.slice(0, 120)) {
			fallback.push({ kind: "add", text: `+ ${line}` });
		}
		return fallback;
	}

	const m = a.length;
	const n = b.length;
	const dp: number[][] = Array.from({ length: m + 1 }, () =>
		new Array<number>(n + 1).fill(0)
	);

	for (let i = m - 1; i >= 0; i--) {
		for (let j = n - 1; j >= 0; j--) {
			if (a[i] === b[j]) {
				dp[i][j] = dp[i + 1][j + 1] + 1;
			} else {
				dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
			}
		}
	}

	const raw: DiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (a[i] === b[j]) {
			raw.push({ kind: "ctx", text: `  ${a[i]}` });
			i++;
			j++;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) {
			raw.push({ kind: "del", text: `- ${a[i]}` });
			i++;
		} else {
			raw.push({ kind: "add", text: `+ ${b[j]}` });
			j++;
		}
	}
	while (i < m) {
		raw.push({ kind: "del", text: `- ${a[i]}` });
		i++;
	}
	while (j < n) {
		raw.push({ kind: "add", text: `+ ${b[j]}` });
		j++;
	}

	const keep = new Array<boolean>(raw.length).fill(false);
	for (let idx = 0; idx < raw.length; idx++) {
		if (raw[idx].kind !== "ctx") {
			for (let k = Math.max(0, idx - 2); k <= Math.min(raw.length - 1, idx + 2); k++) {
				keep[k] = true;
			}
		}
	}

	const filtered: DiffLine[] = [];
	let skipped = false;
	for (let idx = 0; idx < raw.length; idx++) {
		if (keep[idx]) {
			skipped = false;
			filtered.push(raw[idx]);
		} else if (!skipped) {
			skipped = true;
			filtered.push({ kind: "ctx", text: "  ···" });
		}
	}
	return filtered.length > 0 ? filtered : [{ kind: "ctx", text: "Nessuna differenza testuale." }];
}

export function classifyCliError(
	rawError: string,
	binary: string,
	isSpawnError = false
): ClassifiedCliError {
	const cleaned = stripAnsi(rawError).trim();
	const lower = cleaned.toLowerCase();

	if (
		lower.includes("enoent") ||
		lower.includes("command not found") ||
		lower.includes("non trovata") ||
		lower.includes("is not recognized") ||
		lower.includes("cannot find the path") ||
		(isSpawnError && (lower.includes("not found") || lower.includes("no such file or directory")))
	) {
		return {
			kind: "not_found",
			message: `Antigravity CLI non trovata (${binary}). Installa Antigravity e verifica il percorso nelle impostazioni.`,
		};
	}

	if (
		lower.includes("conversation") &&
		(lower.includes("not found") ||
			lower.includes("expired") ||
			lower.includes("invalid") ||
			lower.includes("unknown"))
	) {
		return {
			kind: "conversation",
			message: `La sessione CLI precedente è scaduta o non più valida.\nIl contesto remoto è stato azzerato: clicca su "Riprova" per continuare in una nuova sessione.\n\nDettaglio: ${cleaned}`,
		};
	}

	if (
		lower.includes("unauthenticated") ||
		lower.includes("not authenticated") ||
		lower.includes("not logged in") ||
		lower.includes("please log in") ||
		lower.includes("login required") ||
		lower.includes("sign in") ||
		lower.includes("unauthorized") ||
		lower.includes("not signed in") ||
		lower.includes("token expired") ||
		lower.includes("session expired") ||
		lower.includes("re-authenticate") ||
		lower.includes("reauthenticate") ||
		lower.includes("invalid_grant") ||
		lower.includes("credentials") ||
		/\b401\b/.test(lower)
	) {
		return {
			kind: "auth",
			message: `Autenticazione richiesta in Antigravity CLI.\nApri l'app Antigravity (o esegui "agy" nel terminale) ed effettua l'accesso con il tuo account Google, poi clicca su Verifica CLI nelle impostazioni.`,
		};
	}

	if (
		lower.includes("resource_exhausted") ||
		lower.includes("quota") ||
		lower.includes("rate limit") ||
		lower.includes("too many requests") ||
		lower.includes("limit reached") ||
		/\b429\b/.test(lower)
	) {
		return {
			kind: "quota",
			message: `Quota raggiunta per il modello selezionato.\nProva a selezionare un altro modello dal menu in basso (es. Default o Hydrogen) oppure attendi il rinnovo della quota.\n\nDettaglio: ${cleaned}`,
		};
	}

	if (
		lower.includes("model") &&
		(lower.includes("not found") ||
			lower.includes("not supported") ||
			lower.includes("unavailable") ||
			lower.includes("not available") ||
			lower.includes("not allowed") ||
			lower.includes("invalid") ||
			lower.includes("plan") ||
			lower.includes("tier") ||
			lower.includes("subscription") ||
			lower.includes("entitlement") ||
			lower.includes("upgrade") ||
			lower.includes("permission") ||
			lower.includes("access denied"))
	) {
		return {
			kind: "model",
			message: `Il modello selezionato non è disponibile per il tuo piano o account attuale ed è stato nascosto dal menu.\nIl plugin è stato riportato su Default: clicca su "Riprova" per continuare.\n\nDettaglio: ${cleaned}`,
		};
	}

	if (
		lower.includes("enotfound") ||
		lower.includes("eai_again") ||
		lower.includes("econnrefused") ||
		lower.includes("econnreset") ||
		lower.includes("etimedout") ||
		lower.includes("enetunreach") ||
		lower.includes("ehostunreach") ||
		lower.includes("network is unreachable") ||
		lower.includes("network error") ||
		lower.includes("fetch failed") ||
		lower.includes("unable to resolve host") ||
		lower.includes("offline")
	) {
		return {
			kind: "network",
			message: `Connessione assente o instabile verso Antigravity.\nControlla la connessione Internet e riprova.\n\nDettaglio: ${cleaned}`,
		};
	}

	return {
		kind: "generic",
		message: cleaned || "Errore durante l'esecuzione di Antigravity CLI.",
	};
}
