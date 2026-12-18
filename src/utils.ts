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
	const normalizedPath = filePath.replace(/\\/g, "/");
	for (const folder of excludedFolders) {
		if (normalizedPath === folder || normalizedPath.startsWith(`${folder}/`)) {
			return true;
		}
	}
	return false;
}

export function stripAnsi(text: string): string {
	const ansiRegex = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[a-zA-Z]`, "g");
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
