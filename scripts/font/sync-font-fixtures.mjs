#!/usr/bin/env node
/**
 * Updates `core.json` and `tables-fonts.json` font/gravit-designer.ttf
 * To keep original key order (mostly to keep diffs small)
 *
 * Usage:
 *   node scripts/font/sync-font-fixtures.mjs [--base-ref HEAD]
 */
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "../../node_modules/prettier/index.mjs";
import { createServer } from "../../node_modules/vite/dist/node/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");

const args = process.argv.slice(2);
const baseRefIdx = args.indexOf("--base-ref");
const baseRef = baseRefIdx >= 0 ? args[baseRefIdx + 1] : "HEAD";

const vite = await createServer({
  root: ROOT,
  server: { middlewareMode: true },
  appType: "custom",
  resolve: {
    alias: {
      pako: resolve(__dirname, "pako-shim.mjs"),
    },
  },
});

try {
  const { parse, parseTableEntries } = await vite.ssrLoadModule(
    "/src/engine/text/opentype/opentype.ts",
  );
  const { readTestFont } = await vite.ssrLoadModule("/src/engine/text/opentype/test-fonts.ts");

  const corePath = resolve(ROOT, "src/engine/text/opentype/__fixtures__/core.json");
  const tablesPath = resolve(ROOT, "src/engine/text/opentype/__fixtures__/tables-fonts.json");

  const sha = (s) => createHash("sha256").update(s).digest("hex");
  const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

  function matchKeyOrder(val, template) {
    if (Array.isArray(val) || typeof val !== "object" || val === null) return val;
    if (Array.isArray(template) || typeof template !== "object" || template === null) return val;
    const out = {};
    for (const k of Object.keys(template)) {
      if (Object.prototype.hasOwnProperty.call(val, k)) {
        out[k] = matchKeyOrder(val[k], template[k]);
      }
    }
    for (const k of Object.keys(val)) {
      if (!Object.prototype.hasOwnProperty.call(out, k)) {
        out[k] = val[k];
      }
    }
    return out;
  }

  function replaceJsonPropCompact(text, propName, newValue) {
    const keyToken = `"${propName}": `;
    const idx = text.indexOf(keyToken);
    if (idx < 0) throw new Error(`Property not found: ${propName}`);
    const valStart = idx + keyToken.length;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let valEnd = valStart;
    for (let i = valStart; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") {
          depth--;
          if (depth === 0) {
            valEnd = i + 1;
            break;
          }
        }
      }
    }
    return text.slice(0, valStart) + JSON.stringify(newValue) + text.slice(valEnd);
  }

  const prettierOpts = (await prettier.resolveConfig(corePath)) ?? {};

  // core.json
  const headCoreText = execSync(
    `git show ${baseRef}:src/engine/text/opentype/__fixtures__/core.json`,
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );
  const headCoreObj = JSON.parse(headCoreText);
  const woffEntries = plain(parseTableEntries(readTestFont("gravit-designer.woff")));
  const ttfEntries = plain(parseTableEntries(readTestFont("gravit-designer.ttf")));

  const buffer = readTestFont("gravit-designer.ttf");
  const view = new DataView(buffer);
  const maxp = parseTableEntries(buffer).find((entry) => entry.tag === "maxp");
  const count = view.getUint16(maxp.offset + 4);
  view.setUint16(maxp.offset + 4, count + 5);
  const clampedFont = parse(buffer);
  const numGlyphsClamp = {
    ok: { maxp: count + 5, numGlyphs: clampedFont.numGlyphs, glyphs: clampedFont.glyphs.length },
  };

  const woffFont = parse(readTestFont("gravit-designer.woff"));
  const woffInfo = {
    numGlyphs: woffFont.numGlyphs,
    outlinesFormat: woffFont.outlinesFormat,
    unitsPerEm: woffFont.unitsPerEm,
    family: woffFont.names.fontFamily,
    path: woffFont.glyphs.get(3).getPath(0, 0, 100).toPathData(3),
  };

  let nextCoreText = headCoreText;
  nextCoreText = replaceJsonPropCompact(
    nextCoreText,
    "gravit-designer.woff",
    matchKeyOrder({ ok: woffEntries }, headCoreObj.tableEntries["gravit-designer.woff"]),
  );
  nextCoreText = replaceJsonPropCompact(
    nextCoreText,
    "gravit-designer.ttf",
    matchKeyOrder({ ok: ttfEntries }, headCoreObj.tableEntries["gravit-designer.ttf"]),
  );
  nextCoreText = replaceJsonPropCompact(nextCoreText, "numGlyphsClamp", numGlyphsClamp);
  nextCoreText = replaceJsonPropCompact(nextCoreText, "woff", woffInfo);
  nextCoreText = await prettier.format(nextCoreText, { ...prettierOpts, filepath: corePath });
  writeFileSync(corePath, nextCoreText, "utf8");

  // tables-fonts.json
  const headTablesText = execSync(
    `git show ${baseRef}:src/engine/text/opentype/__fixtures__/tables-fonts.json`,
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );
  const headTablesObj = JSON.parse(headTablesText);
  const fixtureLookups = Object.keys(headTablesObj["OpenSans-Regular.ttf"].lookups);

  function dump(name) {
    const font = parse(readTestFont(name));
    const t = font.tables;
    const cmap = t.cmap;
    const lookups = {};
    for (const c of fixtureLookups) {
      lookups[c] = font.charToGlyphIndex(String.fromCodePoint(Number(c)));
    }
    const n = font.glyphs.length;
    const glyphs = {};
    const sample = [];
    for (let i = 0; i < Math.min(n, 40); i++) sample.push(i);
    for (let i = 40; i < n; i += Math.max(1, Math.floor(n / 40))) sample.push(i);
    sample.push(n - 1);
    for (const i of sample) {
      const g = font.glyphs.get(i);
      glyphs[i] = plain({
        name: g.name,
        unicode: g.unicode,
        unicodes: g.unicodes,
        advanceWidth: g.advanceWidth,
        leftSideBearing: g.leftSideBearing,
        glyphIndexToName: font.glyphIndexToName(i),
      });
    }
    const nameLookups = {};
    for (const nm of ["A", "a", "space", ".notdef", "uni0627", "fi", "nonexistent", "zero"]) {
      nameLookups[nm] = font.glyphNames && font.glyphNames.names ? font.nameToGlyphIndex(nm) : null;
    }
    const kernKeys = Object.keys(font.kerningPairs);
    const post = t.post;
    return {
      font: {
        supported: font.supported,
        outlinesFormat: font.outlinesFormat,
        unitsPerEm: font.unitsPerEm,
        ascender: font.ascender,
        descender: font.descender,
        numGlyphs: font.numGlyphs,
        numberOfHMetrics: font.numberOfHMetrics,
        glyphsLength: n,
        hasGHBTables: font.hasGHBTables,
        tableKeys: Object.keys(t),
      },
      head: plain(t.head),
      hhea: plain(t.hhea),
      maxp: plain(t.maxp),
      os2: plain(t.os2),
      post: post
        ? plain({
            ...post,
            names: undefined,
            glyphNameIndex: undefined,
            namesLength: post.names && post.names.length,
            namesHash: post.names && sha(JSON.stringify(post.names)),
            glyphNameIndexHash: post.glyphNameIndex && sha(JSON.stringify(post.glyphNameIndex)),
          })
        : null,
      name: plain(t.name),
      names: font.names === t.name,
      meta: plain(t.meta),
      fvar: plain(t.fvar),
      cvtLength: t.cvt && t.cvt.length,
      cvtHash: t.cvt && sha(JSON.stringify(t.cvt)),
      fpgmLength: t.fpgm && t.fpgm.length,
      prepLength: t.prep && t.prep.length,
      cmap: {
        version: cmap.version,
        numTables: cmap.numTables,
        format: cmap.format,
        length: cmap.length,
        language: cmap.language,
        segCount: cmap.segCount,
        groupCount: cmap.groupCount,
        mappedCount: Object.keys(cmap.glyphIndexMap).length,
        mapHash: sha(JSON.stringify(cmap.glyphIndexMap)),
      },
      lookups,
      glyphs,
      nameLookups,
      kerning: {
        count: kernKeys.length,
        hash: sha(JSON.stringify(font.kerningPairs)),
        sample: kernKeys.slice(0, 20).map((k) => [k, font.kerningPairs[k]]),
      },
    };
  }

  let nextTablesText = headTablesText;
  nextTablesText = replaceJsonPropCompact(
    nextTablesText,
    "gravit-designer.ttf",
    matchKeyOrder(plain(dump("gravit-designer.ttf")), headTablesObj["gravit-designer.ttf"]),
  );
  nextTablesText = replaceJsonPropCompact(
    nextTablesText,
    "gravit-designer.woff",
    matchKeyOrder(plain(dump("gravit-designer.woff")), headTablesObj["gravit-designer.woff"]),
  );
  nextTablesText = await prettier.format(nextTablesText, { ...prettierOpts, filepath: tablesPath });
  writeFileSync(tablesPath, nextTablesText, "utf8");
  console.log("Synced core.json and tables-fonts.json cleanly.");
} finally {
  await vite.close();
}
