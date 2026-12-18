import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const tempDir = mkdtempSync(join(tmpdir(), "ag-utils-test-"));
const outFile = join(tempDir, "utils.mjs");

after(() => {
	rmSync(tempDir, { recursive: true, force: true });
});

buildSync({
	entryPoints: ["src/utils.ts"],
	outfile: outFile,
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node20",
});

const utils = await import(pathToFileURL(outFile).href);

describe("parseExcludedFolders", () => {
	it("gestisce stringa vuota e soli spazi/virgole", () => {
		assert.deepEqual(utils.parseExcludedFolders(""), []);
		assert.deepEqual(utils.parseExcludedFolders("   ,  , \n  "), []);
	});

	it("normalizza separatori Windows/Unix, slash iniziali/finali e spazi", () => {
		const res = utils.parseExcludedFolders("  Archive/ , \\temp\\sub\\ , /docs/old/ ");
		assert.deepEqual(res, ["Archive", "temp/sub", "docs/old"]);
	});

	it("rimuove duplicati ignorando maiuscole/minuscole", () => {
		const res = utils.parseExcludedFolders("Archive, Archive/, archive");
		assert.deepEqual(res, ["Archive"]);
	});
});

describe("isUserExcludedPath", () => {
	it("restituisce false se non ci sono cartelle escluse", () => {
		assert.equal(utils.isUserExcludedPath("Studio/note.md", []), false);
	});

	it("blocca file diretti e annidati (anche case-insensitive)", () => {
		const excluded = utils.parseExcludedFolders("Archive, private/notes");
		assert.equal(utils.isUserExcludedPath("Archive/vecchio.md", excluded), true);
		assert.equal(utils.isUserExcludedPath("archive/2025/gennaio.md", excluded), true);
		assert.equal(utils.isUserExcludedPath("Private/Notes/segreto.md", excluded), true);
	});

	it("non blocca cartelle con prefisso simile ma nome diverso", () => {
		const excluded = utils.parseExcludedFolders("Archive");
		assert.equal(utils.isUserExcludedPath("Archive2/note.md", excluded), false);
		assert.equal(utils.isUserExcludedPath("Studio/Archive.md", excluded), false);
	});

	it("gestisce percorsi Windows con backslash", () => {
		const excluded = utils.parseExcludedFolders("private/notes");
		assert.equal(utils.isUserExcludedPath("private\\notes\\file.md", excluded), true);
	});
});

describe("stripAnsi", () => {
	it("gestisce stringa vuota e testo normale", () => {
		assert.equal(utils.stripAnsi(""), "");
		assert.equal(utils.stripAnsi("testo pulito"), "testo pulito");
	});

	it("rimuove sequenze ANSI CSI, cursore (?) e OSC", () => {
		const raw = "\u001b[?25l\u001b[1;31mErrore:\u001b[0m \u001b]0;WinTitle\u0007\u001b[33mdettaglio\u001b[39m\u001b[?25h";
		assert.equal(utils.stripAnsi(raw), "Errore: dettaglio");
	});
});

describe("compareSemverDesc", () => {
	it("ordina versioni Node NVM numericamente in ordine decrescente", () => {
		const sorted = ["v9.11.2", "v22.2.0", "v18.19.0", "v22.12.0"].sort(utils.compareSemverDesc);
		assert.deepEqual(sorted, ["v22.12.0", "v22.2.0", "v18.19.0", "v9.11.2"]);
	});
});

describe("escapePowerShellSingleQuoted", () => {
	it("quota stringa vuota, apici interni e caratteri speciali di shell", () => {
		assert.equal(utils.escapePowerShellSingleQuoted(""), "''");
		assert.equal(utils.escapePowerShellSingleQuoted("it's ok"), "'it''s ok'");
		assert.equal(utils.escapePowerShellSingleQuoted("$(whoami); &"), "'$(whoami); &'");
	});
});

describe("escapeXmlClosingTag e escapeXmlAttr", () => {
	it("neutralizza tag di chiusura e attributi speciali", () => {
		const out = utils.escapeXmlClosingTag("a </attached_file> b </attached_file>", "attached_file");
		assert.equal(out.includes("</attached_file>"), false);
		assert.equal(
			utils.escapeXmlAttr('appunti "esame" & <test>.md'),
			"appunti &quot;esame&quot; &amp; &lt;test&gt;.md"
		);
	});
});

describe("parseModelsOutput e filterVisibleModels", () => {
	it("mantiene solo Gemini, esclude claude/orchestrator e ordina Low->Medium->High->XHigh", () => {
		const sample = [
			"gemini-4-neon-high\tGemini 4 Neon (High)",
			"gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
			"gemini-4-neon-low\tGemini 4 Neon (Low)",
			"gemini-4-neon-medium\tGemini 4 Neon (Medium)",
			"gemini-4-carbon-high\tGemini 4 Carbon (High)",
			"gemini-4-carbon-low\tGemini 4 Carbon (Low)",
			"gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
			"claude-opus-5-5-high\tClaude Opus 5.5 (High)",
			"other-vendor-1\tOther Vendor",
		].join("\r\n");

		const parsed = utils.parseModelsOutput(sample);
		assert.deepEqual(parsed.map((m) => m.id), [
			"gemini-4-neon-low",
			"gemini-4-neon-medium",
			"gemini-4-neon-high",
			"gemini-4-neon-xhigh",
			"gemini-4-carbon-low",
			"gemini-4-carbon-high",
		]);

		const visible = utils.filterVisibleModels(
			[{ id: "", label: "Default" }, ...parsed],
			["gemini-4-neon-xhigh"],
			"neon"
		);
		assert.deepEqual(visible.map((m) => m.id), [
			"",
			"gemini-4-carbon-low",
			"gemini-4-carbon-high",
		]);
	});
});

describe("formatRelativeDate e extractAgyErrorLine", () => {
	it("formatta date relative ed estrae AGY_ERROR", () => {
		const now = Date.now();
		assert.equal(utils.formatRelativeDate(now), "adesso");
		assert.equal(utils.formatRelativeDate(now - 5 * 60_000), "5m fa");
		assert.equal(
			utils.extractAgyErrorLine('AGY_ERROR: {"short_error":"Auth failed","error":"Long"}'),
			"Auth failed"
		);
		assert.equal(utils.extractAgyErrorLine("AGY_ERROR: raw failure"), "raw failure");
	});
});

describe("computeLineDiff", () => {
	it("calcola aggiunte e rimozioni (incluso CRLF) e gestisce file identici", () => {
		const diff = utils.computeLineDiff("a\r\nb\r\nc", "a\nb2\nc");
		assert.ok(diff.some((l) => l.kind === "del" && l.text === "- b"));
		assert.ok(diff.some((l) => l.kind === "add" && l.text === "+ b2"));

		const same = utils.computeLineDiff("uguale\nlinea2", "uguale\nlinea2");
		assert.equal(same.length, 1);
		assert.equal(same[0].kind, "ctx");
	});
});

describe("classifyCliError", () => {
	it("distingue CLI mancante, conversazione scaduta, auth, quota, modello/piano e rete", () => {
		assert.equal(utils.classifyCliError("spawn agy ENOENT", "agy", true).kind, "not_found");
		assert.equal(utils.classifyCliError("file not found", "agy", true).kind, "not_found");
		assert.equal(utils.classifyCliError("file not found", "agy", false).kind, "generic");
		assert.equal(utils.classifyCliError("conversation id not found", "agy").kind, "conversation");
		assert.equal(utils.classifyCliError("HTTP 401 unauthorized", "agy").kind, "auth");
		assert.equal(utils.classifyCliError("RESOURCE_EXHAUSTED 429", "agy").kind, "quota");
		assert.equal(utils.classifyCliError("model requires Ultra plan", "agy").kind, "model");
		assert.equal(utils.classifyCliError("getaddrinfo ENOTFOUND", "agy").kind, "network");
	});
});
