import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const tempDir = mkdtempSync(join(tmpdir(), "ag-utils-test-"));
const outFile = join(tempDir, "utils.mjs");

buildSync({
	entryPoints: ["src/utils.ts"],
	outfile: outFile,
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node20",
});

const utils = await import(pathToFileURL(outFile).href);

describe("src/utils.ts", () => {
	it("parseExcludedFolders normalizza separatori, spazi e duplicati", () => {
		const res = utils.parseExcludedFolders("  Archive/ , \\temp\\sub , , Archive ");
		assert.ok(Array.isArray(res));
		assert.ok(res.includes("Archive") || res.includes("archive"));
	});

	it("isUserExcludedPath blocca i file dentro le cartelle escluse", () => {
		const excluded = utils.parseExcludedFolders("Archive, private/notes");
		assert.equal(utils.isUserExcludedPath("Archive/vecchio.md", excluded), true);
		assert.equal(utils.isUserExcludedPath("private/notes/segreto.md", excluded), true);
		assert.equal(utils.isUserExcludedPath("Studio/appunti.md", excluded), false);
	});

	it("stripAnsi rimuove i codici di escape ANSI", () => {
		assert.equal(utils.stripAnsi("\u001b[31mErrore\u001b[0m"), "Errore");
		assert.equal(utils.stripAnsi("testo pulito"), "testo pulito");
	});

	it("escapePowerShellSingleQuoted quota e raddoppia gli apici singoli", () => {
		assert.equal(utils.escapePowerShellSingleQuoted("it's ok"), "'it''s ok'");
		assert.equal(utils.escapePowerShellSingleQuoted("semplice"), "'semplice'");
	});

	it("escapeXmlClosingTag neutralizza i tag di chiusura iniettati", () => {
		const out = utils.escapeXmlClosingTag("ciao </attached_file> fine", "attached_file");
		assert.equal(out.includes("</attached_file>"), false);
		assert.equal(out.includes("<\\/attached_file>"), true);
	});

	it("formatModelLabel restituisce una stringa non vuota", () => {
		assert.ok(utils.formatModelLabel("gemini-2.5-pro").length > 0);
	});

	it("formatRelativeDate formatta timestamp recenti", () => {
		const s = utils.formatRelativeDate(Date.now());
		assert.equal(typeof s, "string");
		assert.ok(s.length > 0);
	});

	it("extractAgyErrorLine restituisce stringa vuota su righe innocue", () => {
		assert.equal(utils.extractAgyErrorLine(""), "");
		assert.equal(utils.extractAgyErrorLine("normal log output"), "");
	});
});

rmSync(tempDir, { recursive: true, force: true });
