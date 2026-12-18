// Utility pure e tipi StreamJson estratti da src/main.ts (zero dipendenze DOM/Obsidian/Node)

export interface StreamJsonStepUpdate {
	conversation_id?: unknown;
	step_type?: unknown;
	tool_name?: unknown;
	step_index?: unknown;
	text_delta?: unknown;
}

export interface StreamJsonResult {
	conversation_id?: unknown;
	response?: unknown;
	status?: unknown;
	error?: unknown;
}

export interface StreamJsonPayload {
	conversation_id?: unknown;
	error?: unknown;
	short_error?: unknown;
	event?: unknown;
	step_update?: StreamJsonStepUpdate;
	result?: StreamJsonResult;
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

export function parseModelsOutput(stdout: string): ParsedModelOption[] {
	const parsedModels: ParsedModelOption[] = [];
	const seen = new Set<string>();
	for (const rawLine of stripAnsi(stdout).split("\n")) {
		const line = rawLine.trim();
		if (!line || /^fetching\b/i.test(line)) continue;
		const match = line.match(/^(\S+)\s+(.+)$/);
		if (!match) continue;
		const id = match[1];
		const label = match[2].replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, "").trim() || match[2].trim();
		if (/(claude|orchestrator)/i.test(id) || /(claude|orchestrator)/i.test(label)) {
			continue;
		}
		if (seen.has(id)) continue;
		seen.add(id);
		parsedModels.push({ id, label });
	}
	return parsedModels;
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
		if (typeof parsed.short_error === "string" && parsed.short_error.trim()) {
			return parsed.short_error.trim();
		}
		if (typeof parsed.error === "string" && parsed.error.trim()) {
			return parsed.error.trim();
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
			lower.includes("invalid"))
	) {
		return {
			kind: "model",
			message: `Il modello selezionato non è disponibile per il tuo account attuale.\nClicca su "Usa modello Default" qui sotto per ripristinare il modello predefinito.\n\nDettaglio: ${cleaned}`,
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
