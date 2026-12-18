import { readFileSync } from "node:fs";

const errors = [];

const mainTs = readFileSync("src/main.ts", "utf8");
const utilsTs = readFileSync("src/utils.ts", "utf8");
const stylesCss = readFileSync("styles.css", "utf8");
const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const versions = JSON.parse(readFileSync("versions.json", "utf8"));

const sourceFiles = [
	{ name: "src/main.ts", content: mainTs },
	{ name: "src/utils.ts", content: utilsTs },
];

const forbiddenPatterns = [
	{ regex: /\bglobalThis\b/, msg: "Uso di 'globalThis' vietato dalle regole Obsidian (usa 'window')." },
	{ regex: /\brevealLeaf\b/, msg: "Uso di 'revealLeaf' non compatibile con minAppVersion 1.5.0." },
	{ regex: /\b(innerHTML|outerHTML)\b/, msg: "Uso di innerHTML/outerHTML vietato (rischio XSS / review Obsidian)." },
	{ regex: /\beval\s*\(/, msg: "Uso di eval() vietato." },
	{ regex: /\bnew\s+Function\s*\(/, msg: "Uso di new Function() vietato." },
	{ regex: /\bisPreparingTurn\b/, msg: "Residuo isPreparingTurn trovato (usa preparingTurnId)." },
	{ regex: /\[[^\]\n]*\\\/[^\]\n]*\]/, msg: "Escape inutile '\\/' dentro character class regex." },
];

for (const file of sourceFiles) {
	for (const rule of forbiddenPatterns) {
		if (rule.regex.test(file.content)) {
			errors.push(`${file.name}: ${rule.msg}`);
		}
	}
}

if (manifest.isDesktopOnly !== true) {
	errors.push("manifest.json: isDesktopOnly deve essere true (il plugin usa fs e child_process).");
}
if (manifest.version !== pkg.version) {
	errors.push(`Versione disallineata: manifest.json (${manifest.version}) != package.json (${pkg.version}).`);
}
if (lock.version !== manifest.version || lock.packages?.[""]?.version !== manifest.version) {
	errors.push(`package-lock.json non allineato a ${manifest.version}.`);
}
if (versions[manifest.version] !== manifest.minAppVersion) {
	errors.push(`versions.json manca o ha minAppVersion diversa per ${manifest.version}.`);
}

const usedClasses = new Set([...mainTs.matchAll(/\bag-[a-z0-9-]+\b/g)].map((m) => m[0]));
const definedClasses = new Set([...stylesCss.matchAll(/\.(ag-[a-z0-9-]+)\b/g)].map((m) => m[1]));
const missingInCss = [...usedClasses].filter((c) => !definedClasses.has(c) && c !== "ag-obsidian-uploads");
const unusedInTs = [...definedClasses].filter((c) => !usedClasses.has(c));

if (missingInCss.length > 0) {
	errors.push(`Classi CSS usate in src/main.ts ma assenti in styles.css: ${missingInCss.join(", ")}`);
}
if (unusedInTs.length > 0) {
	errors.push(`Classi CSS definite in styles.css ma inutilizzate in src/main.ts: ${unusedInTs.join(", ")}`);
}

if (errors.length > 0) {
	console.error("Controlli statici Obsidian FALLITI:");
	for (const e of errors) console.error(`  - ${e}`);
	process.exit(1);
}

console.log(`OK — Tutti i controlli statici Obsidian superati (v${manifest.version}).`);
