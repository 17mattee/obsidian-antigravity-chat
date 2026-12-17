import assert from "node:assert/strict";
import fs from "node:fs";

const src = fs.readFileSync("src/main.ts", "utf8");
assert.equal(src.includes("fsRaw."), false, "Trovato residuo fsRaw.");
assert.equal(src.includes("osRaw."), false, "Trovato residuo osRaw.");
assert.equal(src.includes("pathRaw."), false, "Trovato residuo pathRaw.");
assert.equal(src.includes("TextDecoder"), true, "TextDecoder mancante");
assert.equal(src.includes("isPreparingTurn"), true, "Guardia anti-race-condition mancante");
assert.equal(src.includes("SIGKILL"), true, "Fallback SIGKILL mancante");
assert.equal(src.includes("snapshotCache"), true, "Cache incrementale snapshot mancante");
assert.equal(src.includes("escapeXmlClosingTag"), true, "Escaping XML mancante");
console.log("Sanity checks OK");
