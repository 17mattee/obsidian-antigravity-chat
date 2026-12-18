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

	it("blocca file diretti e annidati dentro le cartelle escluse", () => {
		const excluded = utils.parseExcludedFolders("Archive, private/notes");
		assert.equal(utils.isUserExcludedPath("Archive/vecchio.md", excluded), true);
		assert.equal(utils.isUserExcludedPath("Archive/2025/gennaio.md", excluded), true);
		assert.equal(utils.isUserExcludedPath("private/notes/segreto.md", excluded), true);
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

	it("rimuove sequenze ANSI multiple e reset", () => {
		const raw = "\u001b[1;31mErrore:\u001b[0m \u001b[33mdettaglio\u001b[39m";
		assert.equal(utils.stripAnsi(raw), "Errore: dettaglio");
	});
});

describe("escapePowerShellSingleQuoted", () => {
	it("quota stringa vuota e stringa semplice", () => {
		assert.equal(utils.escapePowerShellSingleQuoted(""), "''");
		assert.equal(utils.escapePowerShellSingleQuoted("semplice"), "'semplice'");
	});

	it("raddoppia uno o più apici singoli interni", () => {
		assert.equal(utils.escapePowerShellSingleQuoted("it's ok"), "'it''s ok'");
		assert.equal(utils.escapePowerShellSingleQuoted("a'b'c"), "'a''b''c'");
	});

	it("mantiene letterali caratteri speciali di shell", () => {
		assert.equal(utils.escapePowerShellSingleQuoted("$(whoami); &"), "'$(whoami); &'");
	});
});

describe("escapeXmlClosingTag", () => {
	it("neutralizza tag di chiusura singoli e multipli", () => {
		const input = "a </attached_file> b </attached_file> c";
		const out = utils.escapeXmlClosingTag(input, "attached_file");
		assert.equal(out.includes("</attached_file>"), false);
		assert.equal(out.split("<\\/attached_file>").length - 1, 2);
	});

	it("lascia invariato il testo senza tag di chiusura", () => {
		assert.equal(utils.escapeXmlClosingTag("ciao mondo", "attached_file"), "ciao mondo");
		assert.equal(utils.escapeXmlClosingTag("<attached_file>", "attached_file"), "<attached_file>");
	});
});

describe("escapeXmlAttr", () => {
	it("esegue l'escape dei caratteri speciali negli attributi XML", () => {
		assert.equal(
			utils.escapeXmlAttr('appunti "esame" & <test>.md'),
			"appunti &quot;esame&quot; &amp; &lt;test&gt;.md"
		);
	});
});

describe("formatModelLabel", () => {
	it("formatta gli ID modello standard e gestisce stringhe vuote", () => {
		assert.equal(utils.formatModelLabel(""), "Default");
		assert.equal(utils.formatModelLabel("gemini-2.5-pro"), "Gemini (2.5 Pro)");
		assert.equal(utils.formatModelLabel("gemini-3-flash-xhigh"), "Flash (XHigh)");
		assert.equal(utils.formatModelLabel("custom"), "custom");
	});
});

describe("parseModelsOutput", () => {
	it("filtra righe fetching, modelli claude/orchestrator e rimuove duplicati", () => {
		const sample = [
			"\u001b[90mFetching available models...\u001b[0m",
			"gemini-3-flash Gemini 3 Flash",
			"gemini-2.5-pro Gemini 2.5 Pro",
			"gemini-3-flash Gemini 3 Flash",
			"claude-sonnet Claude Sonnet",
			"internal-orchestrator Orchestrator Mode",
		].join("\n");
		assert.deepEqual(utils.parseModelsOutput(sample), [
			{ id: "gemini-3-flash", label: "Flash" },
			{ id: "gemini-2.5-pro", label: "Pro" },
		]);
	});
});

describe("formatRelativeDate", () => {
	it("formatta intervalli recenti correttamente", () => {
		const now = Date.now();
		assert.equal(utils.formatRelativeDate(now), "adesso");
		assert.equal(utils.formatRelativeDate(now - 5 * 60_000), "5m fa");
		assert.equal(utils.formatRelativeDate(now - 2 * 3_600_000), "2h fa");
		assert.equal(utils.formatRelativeDate(now - 3 * 86_400_000), "3g fa");
	});
});

describe("extractAgyErrorLine", () => {
	it("restituisce stringa vuota su output senza prefisso AGY_ERROR:", () => {
		assert.equal(utils.extractAgyErrorLine(""), "");
		assert.equal(utils.extractAgyErrorLine("Error: generic log"), "");
	});

	it("estrae short_error con priorità su error dal JSON", () => {
		assert.equal(
			utils.extractAgyErrorLine('AGY_ERROR: {"short_error":"Auth failed","error":"Longer msg"}'),
			"Auth failed"
		);
		assert.equal(
			utils.extractAgyErrorLine('AGY_ERROR: {"error":"Only error"}'),
			"Only error"
		);
	});

	it("restituisce il testo grezzo se dopo AGY_ERROR: non c'è JSON valido", () => {
		assert.equal(utils.extractAgyErrorLine("AGY_ERROR: raw failure"), "raw failure");
	});
});
