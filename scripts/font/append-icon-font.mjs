#!/usr/bin/env node
/**
 * Append-only ttf / woff glyph patcher for `assets/font/gravit-designer.ttf`
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");
const pako = createRequire(resolve(ROOT, "package.json"))("pako");

function computeCheckSum(buf) {
  let sum = 0;
  const len = Math.ceil(buf.length / 4) * 4;
  for (let i = 0; i < len; i += 4) {
    const b0 = i < buf.length ? buf[i] : 0;
    const b1 = i + 1 < buf.length ? buf[i + 1] : 0;
    const b2 = i + 2 < buf.length ? buf[i + 2] : 0;
    const b3 = i + 3 < buf.length ? buf[i + 3] : 0;
    sum = (sum + ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)) >>> 0;
  }
  return sum >>> 0;
}

function pad4(buf) {
  const rem = buf.length % 4;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem)]);
}

function pad2(buf) {
  return buf.length % 2 === 0 ? buf : Buffer.concat([buf, Buffer.alloc(1)]);
}

function parseFontContainer(buf) {
  const sig = buf.slice(0, 4).toString("ascii");
  if (sig === "wOFF") {
    const flavor = buf.readUInt32BE(4);
    const numTables = buf.readUInt16BE(12);
    const totalSfntSize = buf.readUInt32BE(16);
    const majorVersion = buf.readUInt16BE(20);
    const minorVersion = buf.readUInt16BE(22);
    const metaOffset = buf.readUInt32BE(24);
    const metaLength = buf.readUInt32BE(28);
    const metaOrigLength = buf.readUInt32BE(32);
    const privOffset = buf.readUInt32BE(36);
    const privLength = buf.readUInt32BE(40);
    const tables = [];
    for (let i = 0; i < numTables; i++) {
      const off = 44 + i * 20;
      const tag = buf.slice(off, off + 4).toString("ascii");
      const offset = buf.readUInt32BE(off + 4);
      const compLength = buf.readUInt32BE(off + 8);
      const origLength = buf.readUInt32BE(off + 12);
      const origChecksum = buf.readUInt32BE(off + 16);
      const raw = buf.slice(offset, offset + compLength);
      const compressed = compLength < origLength;
      const data = Buffer.from(compressed ? pako.inflate(raw) : raw);
      tables.push({ tag, data, origChecksum, compressed, offset });
    }
    return {
      kind: "woff",
      header: {
        flavor,
        totalSfntSize,
        majorVersion,
        minorVersion,
        metaOffset,
        metaLength,
        metaOrigLength,
        privOffset,
        privLength,
      },
      tables,
    };
  }
  const sfntVersion = buf.readUInt32BE(0);
  const numTables = buf.readUInt16BE(4);
  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    const tag = buf.slice(off, off + 4).toString("ascii");
    const checksum = buf.readUInt32BE(off + 4);
    const offset = buf.readUInt32BE(off + 8);
    const length = buf.readUInt32BE(off + 12);
    tables.push({
      tag,
      data: Buffer.from(buf.slice(offset, offset + length)),
      origChecksum: checksum,
      compressed: false,
      offset,
    });
  }
  return { kind: "ttf", sfntVersion, tables };
}

function getTableMap(container) {
  return new Map(container.tables.map((t) => [t.tag, t.data]));
}

function parseCmapFormat4(sub) {
  const format = sub.readUInt16BE(0);
  if (format !== 4) throw new Error(`Expected cmap format 4, got ${format}`);
  const length = sub.readUInt16BE(2);
  const language = sub.readUInt16BE(4);
  const segCountX2 = sub.readUInt16BE(6);
  const segCount = segCountX2 / 2;
  const endCodesOff = 14;
  const startCodesOff = endCodesOff + segCountX2 + 2;
  const idDeltasOff = startCodesOff + segCountX2;
  const idRangeOffsetsOff = idDeltasOff + segCountX2;

  const segments = [];
  for (let i = 0; i < segCount; i++) {
    const endCode = sub.readUInt16BE(endCodesOff + i * 2);
    const startCode = sub.readUInt16BE(startCodesOff + i * 2);
    const idDelta = sub.readInt16BE(idDeltasOff + i * 2);
    const idRangeOffPos = idRangeOffsetsOff + i * 2;
    const idRangeOffset = sub.readUInt16BE(idRangeOffPos);
    let glyphIds = null;
    if (idRangeOffset !== 0) {
      glyphIds = [];
      for (let c = startCode; c <= endCode; c++) {
        const ptr = idRangeOffPos + idRangeOffset + (c - startCode) * 2;
        const raw = sub.readUInt16BE(ptr);
        glyphIds.push(raw === 0 ? 0 : (raw + idDelta) & 0xffff);
      }
    }
    segments.push({ startCode, endCode, idDelta, idRangeOffset, glyphIds });
  }
  return { language, segments, length };
}

function segmentsToCodepointMap(segments) {
  const map = new Map();
  for (const seg of segments) {
    if (seg.startCode === 0xffff && seg.endCode === 0xffff) continue;
    for (let c = seg.startCode; c <= seg.endCode; c++) {
      let gid;
      if (seg.glyphIds) {
        gid = seg.glyphIds[c - seg.startCode];
      } else {
        gid = (c + seg.idDelta) & 0xffff;
      }
      if (gid !== 0) map.set(c, gid);
    }
  }
  return map;
}

function encodeCmapFormat4(language, segments) {
  const segCount = segments.length;
  const segCountX2 = segCount * 2;
  const entrySelector = Math.floor(Math.log2(segCount));
  const searchRange = 2 * (1 << entrySelector);
  const rangeShift = segCountX2 - searchRange;

  const glyphIdArray = [];
  const headerSize = 14 + segCount * 8 + 2;
  const outSegments = segments.map((seg, i) => {
    if (!seg.glyphIds) {
      return { ...seg, encodedIdRangeOffset: 0 };
    }
    const idRangeOffPos = 14 + segCountX2 + 2 + segCountX2 + segCountX2 + i * 2;
    const glyphArrayByteOffset = headerSize + glyphIdArray.length * 2;
    const encodedIdRangeOffset = glyphArrayByteOffset - idRangeOffPos;
    for (const gid of seg.glyphIds) {
      glyphIdArray.push(gid === 0 ? 0 : (gid - seg.idDelta) & 0xffff);
    }
    return { ...seg, encodedIdRangeOffset };
  });

  const totalLen = headerSize + glyphIdArray.length * 2;
  const buf = Buffer.alloc(totalLen);
  buf.writeUInt16BE(4, 0);
  buf.writeUInt16BE(totalLen, 2);
  buf.writeUInt16BE(language, 4);
  buf.writeUInt16BE(segCountX2, 6);
  buf.writeUInt16BE(searchRange, 8);
  buf.writeUInt16BE(entrySelector, 10);
  buf.writeUInt16BE(rangeShift, 12);

  const endCodesOff = 14;
  const reservedPadOff = endCodesOff + segCountX2;
  const startCodesOff = reservedPadOff + 2;
  const idDeltasOff = startCodesOff + segCountX2;
  const idRangeOffsetsOff = idDeltasOff + segCountX2;

  buf.writeUInt16BE(0, reservedPadOff);
  for (let i = 0; i < segCount; i++) {
    const seg = outSegments[i];
    buf.writeUInt16BE(seg.endCode, endCodesOff + i * 2);
    buf.writeUInt16BE(seg.startCode, startCodesOff + i * 2);
    buf.writeInt16BE(seg.idDelta, idDeltasOff + i * 2);
    buf.writeUInt16BE(seg.encodedIdRangeOffset, idRangeOffsetsOff + i * 2);
  }
  for (let i = 0; i < glyphIdArray.length; i++) {
    buf.writeUInt16BE(glyphIdArray[i], headerSize + i * 2);
  }
  return buf;
}

function readPostNames(postBuf) {
  const version = postBuf.readUInt32BE(0);
  if (version !== 0x00020000) throw new Error(`Expected post v2.0, got 0x${version.toString(16)}`);
  const numGlyphs = postBuf.readUInt16BE(32);
  const glyphNameIndex = [];
  for (let i = 0; i < numGlyphs; i++) {
    glyphNameIndex.push(postBuf.readUInt16BE(34 + i * 2));
  }
  const names = [];
  let pos = 34 + numGlyphs * 2;
  while (pos < postBuf.length) {
    const len = postBuf[pos++];
    names.push(postBuf.slice(pos, pos + len).toString("latin1"));
    pos += len;
  }
  return { header: postBuf.slice(0, 32), glyphNameIndex, names };
}

function encodePostV2(header, glyphNameIndex, names) {
  const stringChunks = names.map((name) => {
    const b = Buffer.from(name, "latin1");
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  const totalNames = Buffer.concat(stringChunks);
  const buf = Buffer.alloc(34 + glyphNameIndex.length * 2 + totalNames.length);
  header.copy(buf, 0);
  buf.writeUInt16BE(glyphNameIndex.length, 32);
  for (let i = 0; i < glyphNameIndex.length; i++) {
    buf.writeUInt16BE(glyphNameIndex[i], 34 + i * 2);
  }
  totalNames.copy(buf, 34 + glyphNameIndex.length * 2);
  return buf;
}

function readGlyphMetric(hmtxBuf, numberOfHMetrics, gid) {
  if (gid < numberOfHMetrics) {
    return {
      advanceWidth: hmtxBuf.readUInt16BE(gid * 4),
      lsb: hmtxBuf.readInt16BE(gid * 4 + 2),
    };
  }
  const lastAw = hmtxBuf.readUInt16BE((numberOfHMetrics - 1) * 4);
  const lsbOffset = numberOfHMetrics * 4 + (gid - numberOfHMetrics) * 2;
  return {
    advanceWidth: lastAw,
    lsb: hmtxBuf.readInt16BE(lsbOffset),
  };
}

function readGlyphBytes(glyfBuf, locaBuf, indexToLocFormat, gid) {
  const start =
    indexToLocFormat === 0 ? locaBuf.readUInt16BE(gid * 2) * 2 : locaBuf.readUInt32BE(gid * 4);
  const end =
    indexToLocFormat === 0
      ? locaBuf.readUInt16BE((gid + 1) * 2) * 2
      : locaBuf.readUInt32BE((gid + 1) * 4);
  return glyfBuf.slice(start, end);
}

function findPrimaryFormat4Subtable(cmapBuf) {
  const numSubtables = cmapBuf.readUInt16BE(2);
  const records = [];
  for (let i = 0; i < numSubtables; i++) {
    records.push({
      platformID: cmapBuf.readUInt16BE(4 + i * 8),
      encodingID: cmapBuf.readUInt16BE(6 + i * 8),
      offset: cmapBuf.readUInt32BE(8 + i * 8),
    });
  }
  const target = records.find(
    (r) => (r.platformID === 3 && r.encodingID === 1) || (r.platformID === 0 && r.encodingID === 3),
  );
  if (!target) throw new Error("No Unicode BMP cmap subtable found");
  const sub = cmapBuf.slice(target.offset);
  const parsed = parseCmapFormat4(sub);
  return { records, targetOffset: target.offset, parsed };
}

function insertSegment(segments, codepoint, gid) {
  const segs = segments.slice();
  // Remove trailing 0xFFFF sentinel, insert sorted, re-append sentinel
  const sentinelIdx = segs.findIndex((s) => s.startCode === 0xffff && s.endCode === 0xffff);
  const sentinel =
    sentinelIdx >= 0
      ? segs.splice(sentinelIdx, 1)[0]
      : { startCode: 0xffff, endCode: 0xffff, idDelta: 1, idRangeOffset: 0, glyphIds: null };

  const idDelta = (gid - codepoint) & 0xffff;
  // Convert to signed 16-bit
  const signedDelta = idDelta >= 0x8000 ? idDelta - 0x10000 : idDelta;
  const newSeg = {
    startCode: codepoint,
    endCode: codepoint,
    idDelta: signedDelta,
    idRangeOffset: 0,
    glyphIds: null,
  };

  let inserted = false;
  for (let i = 0; i < segs.length; i++) {
    if (codepoint < segs[i].startCode) {
      segs.splice(i, 0, newSeg);
      inserted = true;
      break;
    }
    if (codepoint >= segs[i].startCode && codepoint <= segs[i].endCode) {
      throw new Error(`Codepoint 0x${codepoint.toString(16)} overlaps an existing cmap segment`);
    }
  }
  if (!inserted) segs.push(newSeg);
  segs.push(sentinel);
  return segs;
}

function patchContainer(container, additions) {
  const tables = getTableMap(container);
  const headBuf = Buffer.from(tables.get("head"));
  const hheaBuf = Buffer.from(tables.get("hhea"));
  const maxpBuf = Buffer.from(tables.get("maxp"));
  const os2Buf = Buffer.from(tables.get("OS/2"));
  const hmtxOld = tables.get("hmtx");
  const locaOld = tables.get("loca");
  const glyfOld = tables.get("glyf");
  const cmapOld = tables.get("cmap");
  const postOld = tables.get("post");

  const indexToLocFormat = headBuf.readInt16BE(50);
  if (indexToLocFormat !== 0) {
    throw new Error(`Expected short loca (indexToLocFormat=0), got ${indexToLocFormat}`);
  }
  const numberOfHMetrics = hheaBuf.readUInt16BE(34);
  const oldNumGlyphs = maxpBuf.readUInt16BE(4);
  const lastAw = hmtxOld.readUInt16BE((numberOfHMetrics - 1) * 4);

  const postParsed = readPostNames(postOld);
  const cmapInfo = findPrimaryFormat4Subtable(cmapOld);
  let segments = cmapInfo.parsed.segments;

  const glyfChunks = [glyfOld];
  let curGlyfLen = glyfOld.length;
  const newLocaEntries = [];
  const hmtxExtras = [];
  let minCp = os2Buf.readUInt16BE(64);
  let maxCp = os2Buf.readUInt16BE(66);

  for (let i = 0; i < additions.length; i++) {
    const add = additions[i];
    const newGid = oldNumGlyphs + i;
    if (add.advanceWidth !== lastAw) {
      throw new Error(
        `Glyph ${add.name} (0x${add.codepoint.toString(16)}) has advanceWidth=${add.advanceWidth}, expected ${lastAw}`,
      );
    }
    const paddedGlyph = pad2(add.glyfBytes);
    glyfChunks.push(paddedGlyph);
    curGlyfLen += paddedGlyph.length;
    if (curGlyfLen / 2 > 0xffff) {
      throw new Error("glyf exceeds short loca limit");
    }
    newLocaEntries.push(curGlyfLen / 2);

    const lsbBuf = Buffer.alloc(2);
    lsbBuf.writeInt16BE(add.lsb, 0);
    hmtxExtras.push(lsbBuf);

    if (add.standardNameIdx !== null) {
      postParsed.glyphNameIndex.push(add.standardNameIdx);
    } else {
      const nameIdx = 258 + postParsed.names.length;
      postParsed.names.push(add.name);
      postParsed.glyphNameIndex.push(nameIdx);
    }

    segments = insertSegment(segments, add.codepoint, newGid);
    if (add.codepoint < minCp) minCp = add.codepoint;
    if (add.codepoint > maxCp) maxCp = add.codepoint;
  }

  // Keep glyf 4-byte aligned at end without moving existing offsets
  const glyfConcat = pad4(Buffer.concat(glyfChunks));
  const newNumGlyphs = oldNumGlyphs + additions.length;

  const locaNew = Buffer.alloc(locaOld.length + newLocaEntries.length * 2);
  locaOld.copy(locaNew, 0);
  for (let i = 0; i < newLocaEntries.length; i++) {
    locaNew.writeUInt16BE(newLocaEntries[i], locaOld.length + i * 2);
  }

  const hmtxNew = Buffer.concat([hmtxOld, ...hmtxExtras]);
  maxpBuf.writeUInt16BE(newNumGlyphs, 4);
  os2Buf.writeUInt16BE(minCp, 64);
  os2Buf.writeUInt16BE(maxCp, 66);

  const postNew = encodePostV2(postParsed.header, postParsed.glyphNameIndex, postParsed.names);

  // Rebuild cmap preserving any non-BMP/Mac subtables after the primary format-4 subtable
  const newFormat4 = encodeCmapFormat4(cmapInfo.parsed.language, segments);
  const oldSubLen = cmapInfo.parsed.length;
  const oldTailStart = cmapInfo.targetOffset + oldSubLen;
  const deltaSubLen = newFormat4.length - oldSubLen;
  const cmapHeaderAndPrefix = Buffer.from(cmapOld.slice(0, cmapInfo.targetOffset));
  const numSub = cmapHeaderAndPrefix.readUInt16BE(2);
  for (let i = 0; i < numSub; i++) {
    const off = cmapHeaderAndPrefix.readUInt32BE(8 + i * 8);
    if (off > cmapInfo.targetOffset) {
      cmapHeaderAndPrefix.writeUInt32BE(off + deltaSubLen, 8 + i * 8);
    }
  }
  const cmapNew = Buffer.concat([cmapHeaderAndPrefix, newFormat4, cmapOld.slice(oldTailStart)]);

  // Zero out head.checkSumAdjustment before computing checksums
  headBuf.writeUInt32BE(0, 8);

  tables.set("head", headBuf);
  tables.set("maxp", maxpBuf);
  tables.set("OS/2", os2Buf);
  tables.set("hmtx", hmtxNew);
  tables.set("loca", locaNew);
  tables.set("glyf", glyfConcat);
  tables.set("post", postNew);
  tables.set("cmap", cmapNew);

  if (container.kind === "ttf") {
    return buildTtf(container.sfntVersion, container.tables, tables);
  }
  return buildWoff(container.header, container.tables, tables);
}

function buildTtf(sfntVersion, origEntries, tableMap) {
  // Keep original table order in directory and original physical order of tables
  const dirEntries = origEntries.map((e) => ({ tag: e.tag }));
  const physicalOrder = [...origEntries].sort((a, b) => a.offset - b.offset).map((e) => e.tag);

  const numTables = dirEntries.length;
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = (1 << entrySelector) * 16;
  const rangeShift = numTables * 16 - searchRange;

  const headerSize = 12 + numTables * 16;
  let cursor = headerSize;
  const placed = new Map();
  for (const tag of physicalOrder) {
    const data = tableMap.get(tag);
    const padded = pad4(data);
    placed.set(tag, {
      tag,
      data,
      padded,
      offset: cursor,
      length: data.length,
      checksum: computeCheckSum(padded),
    });
    cursor += padded.length;
  }

  const out = Buffer.alloc(cursor);
  out.writeUInt32BE(sfntVersion, 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(searchRange, 6);
  out.writeUInt16BE(entrySelector, 8);
  out.writeUInt16BE(rangeShift, 10);

  for (let i = 0; i < numTables; i++) {
    const info = placed.get(dirEntries[i].tag);
    const off = 12 + i * 16;
    out.write(info.tag, off, 4, "ascii");
    out.writeUInt32BE(info.checksum, off + 4);
    out.writeUInt32BE(info.offset, off + 8);
    out.writeUInt32BE(info.length, off + 12);
    info.padded.copy(out, info.offset);
  }

  const wholeCheckSum = computeCheckSum(out);
  const adj = (0xb1b0afba - wholeCheckSum) >>> 0;
  const headInfo = placed.get("head");
  out.writeUInt32BE(adj, headInfo.offset + 8);
  return out;
}

function buildWoff(header, origEntries, tableMap) {
  // Compute sfnt head checkSumAdjustment first (as WOFF spec requires origChecksum to match sfnt)
  const sfntDirTags = origEntries.map((e) => e.tag);
  const sfntBody = [];
  const numTables = sfntDirTags.length;
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = (1 << entrySelector) * 16;
  const rangeShift = numTables * 16 - searchRange;
  const sfntHeader = Buffer.alloc(12 + numTables * 16);
  sfntHeader.writeUInt32BE(header.flavor, 0);
  sfntHeader.writeUInt16BE(numTables, 4);
  sfntHeader.writeUInt16BE(searchRange, 6);
  sfntHeader.writeUInt16BE(entrySelector, 8);
  sfntHeader.writeUInt16BE(rangeShift, 10);

  let sfntOffset = sfntHeader.length;
  for (let i = 0; i < numTables; i++) {
    const tag = sfntDirTags[i];
    const data = tableMap.get(tag);
    const padded = pad4(data);
    sfntHeader.write(tag, 12 + i * 16, 4, "ascii");
    sfntHeader.writeUInt32BE(computeCheckSum(padded), 12 + i * 16 + 4);
    sfntHeader.writeUInt32BE(sfntOffset, 12 + i * 16 + 8);
    sfntHeader.writeUInt32BE(data.length, 12 + i * 16 + 12);
    sfntBody.push(padded);
    sfntOffset += padded.length;
  }
  const fullSfnt = Buffer.concat([sfntHeader, ...sfntBody]);
  const adj = (0xb1b0afba - computeCheckSum(fullSfnt)) >>> 0;
  const headData = Buffer.from(tableMap.get("head"));
  headData.writeUInt32BE(adj, 8);
  tableMap.set("head", headData);

  const physicalOrder = [...origEntries].sort((a, b) => a.offset - b.offset);
  let cursor = 44 + numTables * 20;
  const placed = new Map();
  for (const entry of physicalOrder) {
    const orig = tableMap.get(entry.tag);
    const compCandidate = entry.compressed ? Buffer.from(pako.deflate(orig)) : orig;
    const stored = entry.compressed && compCandidate.length < orig.length ? compCandidate : orig;
    const padded = pad4(stored);
    placed.set(entry.tag, {
      tag: entry.tag,
      offset: cursor,
      compLength: stored.length,
      origLength: orig.length,
      origChecksum: computeCheckSum(pad4(orig)),
      padded,
    });
    cursor += padded.length;
  }

  const out = Buffer.alloc(cursor);
  out.write("wOFF", 0, 4, "ascii");
  out.writeUInt32BE(header.flavor, 4);
  out.writeUInt32BE(cursor, 8);
  out.writeUInt16BE(numTables, 12);
  out.writeUInt16BE(0, 14);
  out.writeUInt32BE(sfntOffset, 16);
  out.writeUInt16BE(header.majorVersion, 20);
  out.writeUInt16BE(header.minorVersion, 22);
  out.writeUInt32BE(0, 24);
  out.writeUInt32BE(0, 28);
  out.writeUInt32BE(0, 32);
  out.writeUInt32BE(0, 36);
  out.writeUInt32BE(0, 40);

  for (let i = 0; i < numTables; i++) {
    const info = placed.get(origEntries[i].tag);
    const off = 44 + i * 20;
    out.write(info.tag, off, 4, "ascii");
    out.writeUInt32BE(info.offset, off + 4);
    out.writeUInt32BE(info.compLength, off + 8);
    out.writeUInt32BE(info.origLength, off + 12);
    out.writeUInt32BE(info.origChecksum, off + 16);
    info.padded.copy(out, info.offset);
  }
  return out;
}

function extractNewGlyphs(baseContainer, donorContainer) {
  const baseTables = getTableMap(baseContainer);
  const donorTables = getTableMap(donorContainer);

  const baseCmap = segmentsToCodepointMap(
    findPrimaryFormat4Subtable(baseTables.get("cmap")).parsed.segments,
  );
  const donorCmap = segmentsToCodepointMap(
    findPrimaryFormat4Subtable(donorTables.get("cmap")).parsed.segments,
  );
  const donorPost = readPostNames(donorTables.get("post"));
  const donorHead = donorTables.get("head");
  const donorHhea = donorTables.get("hhea");
  const donorGlyf = donorTables.get("glyf");
  const donorLoca = donorTables.get("loca");
  const donorHmtx = donorTables.get("hmtx");
  const donorIndexToLocFormat = donorHead.readInt16BE(50);
  const donorNumHMetrics = donorHhea.readUInt16BE(34);

  const additions = [];
  const entries = [...donorCmap.entries()].sort((a, b) => a[0] - b[0]);
  for (const [codepoint, gid] of entries) {
    if (baseCmap.has(codepoint)) continue;
    const nameIdx = donorPost.glyphNameIndex[gid];
    const standardNameIdx = nameIdx < 258 ? nameIdx : null;
    const name =
      nameIdx >= 258
        ? donorPost.names[nameIdx - 258]
        : `std#${nameIdx} (0x${codepoint.toString(16)})`;
    const metric = readGlyphMetric(donorHmtx, donorNumHMetrics, gid);
    const glyfBytes = readGlyphBytes(donorGlyf, donorLoca, donorIndexToLocFormat, gid);
    additions.push({
      codepoint,
      name,
      standardNameIdx,
      advanceWidth: metric.advanceWidth,
      lsb: metric.lsb,
      glyfBytes,
    });
  }
  return additions;
}

// --- CLI ---
const args = process.argv.slice(2);
const donorPath = args.find((a) => !a.startsWith("--"));
if (!donorPath) {
  console.error(
    "Usage: node scripts/font/append-icon-font.mjs <donor.ttf> [--base-ref HEAD] [--dry-run]",
  );
  process.exit(1);
}
const baseRefIdx = args.indexOf("--base-ref");
const baseRef = baseRefIdx >= 0 ? args[baseRefIdx + 1] : "HEAD";
const dryRun = args.includes("--dry-run");

const donorBuf = readFileSync(resolve(ROOT, donorPath));
const donorContainer = parseFontContainer(donorBuf);

const targets = [
  {
    repoPath: "assets/font/gravit-designer.ttf",
    absPath: resolve(ROOT, "assets/font/gravit-designer.ttf"),
  },
  {
    repoPath: "assets/font/gravit-designer.woff",
    absPath: resolve(ROOT, "assets/font/gravit-designer.woff"),
  },
];

for (const target of targets) {
  const baseBuf = execSync(`git show ${baseRef}:${target.repoPath}`, { cwd: ROOT });
  const baseContainer = parseFontContainer(baseBuf);
  const additions = extractNewGlyphs(baseContainer, donorContainer);
  if (additions.length === 0) {
    console.log(`${target.repoPath}: no new glyphs to append.`);
    continue;
  }
  const patched = patchContainer(baseContainer, additions);
  console.log(
    `${target.repoPath}: appended ${additions.length} glyph(s): ` +
      additions
        .map((a) => `${a.name} (0x${a.codepoint.toString(16)}, ${a.glyfBytes.length}B)`)
        .join(", "),
  );
  if (!dryRun) {
    writeFileSync(target.absPath, patched);
  }
}
