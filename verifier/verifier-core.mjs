/*
 * HousingLedger offline evidence-pack verifier: core logic.
 *
 * LICENCE: TODO (owner decision, DECISIONS.md D18). Until the owner picks a
 * licence, no licence is granted beyond reading and running this file to
 * check a HousingLedger evidence pack.
 *
 * This file has NO imports and makes NO network requests. It uses only
 * standard browser APIs that also exist in Node 22+: crypto.subtle (SHA-256),
 * TextEncoder/TextDecoder and DecompressionStream. `verifier/build.mjs`
 * inlines it into `verify.html`, which ships inside every evidence pack.
 *
 * What it checks (all recomputed from the pack's own bytes, trusting nothing
 * the pack says about itself):
 *   1. Every file listed in manifest.json is present and has the listed SHA-256.
 *   2. The ledger's hash chain: each event's hash is
 *      SHA-256( prev_hash as ASCII hex || UTF-8 of RFC 8785 JCS of
 *      {case_id, seq, event_type, actor_id, actor_role, at, payload} ),
 *      seq 0's prev_hash is 64 zeros, and each prev_hash is the previous
 *      event's hash. The first event that breaks is named.
 *   3. Each photo or document: its bytes hash to the SHA-256 sealed in the
 *      ledger's `attachment_added` event for it.
 *   4. Each written summary's text hashes to its sealed `contentHash`.
 *   5. Each daily anchor (HL-009): its Merkle root recomputes from its own
 *      `cases` list (leaf = SHA-256 of JCS({caseId, tailSeq, tailHash});
 *      node = SHA-256 of the two child hashes' raw bytes; an odd last node
 *      pairs with itself; empty = 64 zeros), and the ledger event at the
 *      anchored seq still hashes to the anchored tailHash.
 */

/*
 * Wording: every failure has a plain sentence (`failures`, shown first) and a
 * technical one (`checks[].detail`, shown under "Details for experts").
 * Pack layout (DECISIONS.md D21): READ-ME-FIRST.txt, timeline.pdf,
 * photos-and-documents/, technical-proof/ (manifest, ledger, duties,
 * anchors, this page). Manifest paths are from the ZIP root; older packs
 * (flat layout) still check, because paths are resolved flexibly.
 */

export const PACK_SCHEMA_VERSION = 'housingledger-evidence-pack-v2';
export const GENESIS_HASH = '0'.repeat(64);
const ANCHOR_SCHEMA_VERSION = 'housingledger-anchor-v1';
const ANCHOR_ALGORITHM = 'sha256-merkle-v1';
const HEX64 = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------------------
// RFC 8785 JSON Canonicalization Scheme. Mirrors backend/src/ledger/jcs.ts.
// ---------------------------------------------------------------------------

const JCS_ESCAPES = { 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r' };

function jcsString(value) {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (code <= 0x1f) out += JCS_ESCAPES[code] || '\\u' + code.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

export function canonicalize(value) {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('JCS cannot represent ' + value);
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string') return jcsString(value);
  if (Array.isArray(value)) return '[' + value.map((v) => canonicalize(v)).join(',') + ']';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => jcsString(k) + ':' + canonicalize(value[k])).join(',') + '}';
}

// ---------------------------------------------------------------------------
// Hashing (WebCrypto)
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function toHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export async function sha256Hex(bytes) {
  return toHex(await crypto.subtle.digest('SHA-256', bytes));
}

export async function sha256HexOfText(text) {
  return sha256Hex(encoder.encode(text));
}

/** The frozen "event without hash" field list (backend/src/ledger/hash-chain.ts). */
export async function computeEventHash(event, prevHash) {
  const body = {
    case_id: event.case_id,
    seq: event.seq,
    event_type: event.event_type,
    actor_id: event.actor_id,
    actor_role: event.actor_role,
    at: event.at,
    payload: event.payload,
  };
  return sha256Hex(concatBytes(encoder.encode(prevHash), encoder.encode(canonicalize(body))));
}

export async function merkleRoot(leafHexes) {
  if (leafHexes.length === 0) return GENESIS_HASH;
  let level = leafHexes.slice();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(await sha256Hex(concatBytes(fromHex(left), fromHex(right))));
    }
    level = next;
  }
  return level[0];
}

// ---------------------------------------------------------------------------
// ZIP reading (stored and deflated entries; no library)
// ---------------------------------------------------------------------------

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress ZIP files. Unzip the pack and choose its files instead.');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads a ZIP archive into a Map of path -> bytes. Directories are skipped. */
export async function readZip(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This is not a ZIP file (no end-of-archive record found).');
  const entryCount = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');
  const files = new Map();
  for (let n = 0; n < entryCount; n++) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error('The ZIP central directory is damaged.');
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('The ZIP entry for ' + name + ' is damaged.');
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) files.set(name, data.slice());
    else if (method === 8) files.set(name, await inflateRaw(data));
    else throw new Error('The ZIP entry ' + name + ' uses an unsupported compression method (' + method + ').');
  }
  return files;
}

/**
 * Packs unzipped by hand (or picked as loose files) may have a top folder,
 * or lose folders entirely. Finds a manifest path by exact path, then by
 * the path under any single top folder, then by unique file name.
 */
function makeResolver(files) {
  const names = Array.from(files.keys()).filter((n) => !n.startsWith('__MACOSX/') && !n.endsWith('.DS_Store'));
  return function resolve(path) {
    if (files.has(path)) return path;
    const suffix = names.filter((n) => n.endsWith('/' + path));
    if (suffix.length === 1) return suffix[0];
    const base = path.split('/').pop();
    const byBase = names.filter((n) => n.split('/').pop() === base);
    return byBase.length === 1 ? byBase[0] : undefined;
  };
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

function parseJson(bytes, label) {
  try {
    return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch (err) {
    return { ok: false, reason: label + ' is not valid JSON, so it has been changed or damaged (' + (err && err.message ? err.message : err) + ').' };
  }
}

function whenOf(e) {
  return e && typeof e.at === 'string' ? e.at.replace('T', ' ').slice(0, 16) + ' UTC' : 'unknown date';
}

function leaf(path) {
  return String(path).split('/').pop();
}

function plainChanged(f) {
  if (f.role === 'ledger') return 'The case record (' + leaf(f.path) + ') has been changed.';
  if (f.role === 'attachment') return 'The photo or document "' + leaf(f.path) + '" has been changed since it was uploaded.';
  if (f.role === 'anchor') return 'A daily independent record (' + leaf(f.path) + ') has been changed.';
  if (f.role === 'pdf') return 'The case history (' + leaf(f.path) + ') has been changed.';
  return 'The file "' + leaf(f.path) + '" has been changed.';
}

function describeEvent(e) {
  return 'event ' + e.seq + (e.event_type ? ' (' + e.event_type + (e.at ? ', ' + e.at : '') + ')' : '');
}

/** Recomputes the chain. Returns { ok, recomputed: [{seq, hash}], failure? }. */
export async function verifyLedgerChain(events) {
  const recomputed = [];
  let expectedPrev = GENESIS_HASH;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || typeof e !== 'object' || e.seq !== i) {
      return { ok: false, recomputed, brokenSeq: i, failure: 'Entry ' + i + ' of the ledger is missing or out of order (expected seq ' + i + ').', plain: 'A step is missing from the case record: one or more steps were removed or moved' + (i > 0 ? ' after the step dated ' + whenOf(events[i - 1]) : '') + '.' };
    }
    if (e.prev_hash !== expectedPrev) {
      return { ok: false, recomputed, brokenSeq: e.seq, failure: describeEvent(e) + ': its prev_hash does not match the hash of the event before it, so an event was removed, added or reordered.', plain: 'A step is missing from the case record, or steps were added or moved, around the step dated ' + whenOf(e) + '.' };
    }
    let hash;
    try {
      hash = await computeEventHash(e, e.prev_hash);
    } catch (err) {
      return { ok: false, recomputed, brokenSeq: e.seq, failure: describeEvent(e) + ': could not be hashed (' + err.message + ').', plain: 'The step dated ' + whenOf(e) + ' in the case record is damaged.' };
    }
    recomputed.push({ seq: e.seq, hash });
    if (hash !== e.hash) {
      return { ok: false, recomputed, brokenSeq: e.seq, failure: describeEvent(e) + ': its contents no longer match its seal (recomputed ' + hash + ', sealed ' + e.hash + '). The event was changed after it was recorded.', plain: 'The step dated ' + whenOf(e) + ' was changed after it was recorded.' };
    }
    expectedPrev = e.hash;
  }
  return { ok: true, recomputed };
}

/** Self-consistency of one anchor, plus the case's anchored tail against the recomputed chain. */
export async function verifyAnchor(doc, caseId, orgId, recomputed, label, chainComplete = true) {
  if (!doc || doc.schemaVersion !== ANCHOR_SCHEMA_VERSION || doc.algorithm !== ANCHOR_ALGORITHM) {
    return { ok: false, failure: label + ': not a recognised HousingLedger anchor (schemaVersion/algorithm).', plain: 'A daily independent record in the pack is not in a format this checker recognises.' };
  }
  if (!Array.isArray(doc.cases) || doc.leafCount !== doc.cases.length) {
    return { ok: false, failure: label + ': leafCount does not match the number of cases listed.', plain: 'A daily independent record in the pack has been changed.' };
  }
  if (orgId && doc.orgId !== orgId) {
    return { ok: false, failure: label + ': it is for organisation ' + doc.orgId + ', not this case\'s organisation ' + orgId + '.', plain: 'A daily independent record in the pack belongs to a different organisation.' };
  }
  // The listed order IS the leaf order (the anchor writer stores `cases` sorted by caseId).
  const leaves = [];
  for (const c of doc.cases) {
    if (!c || typeof c.caseId !== 'string' || typeof c.tailSeq !== 'number' || !HEX64.test(String(c.tailHash))) {
      return { ok: false, failure: label + ': a case entry is malformed.', plain: 'A daily independent record in the pack has been changed.' };
    }
    leaves.push(await sha256HexOfText(canonicalize({ caseId: c.caseId, tailSeq: c.tailSeq, tailHash: c.tailHash })));
  }
  const root = await merkleRoot(leaves);
  if (root !== doc.merkleRoot) {
    return { ok: false, failure: label + ': its Merkle root does not recompute from its own case list (recomputed ' + root + ', file says ' + doc.merkleRoot + '). The anchor was changed.', plain: 'A daily independent record in the pack (dated ' + (doc.anchorDate || 'unknown') + ') has been changed.' };
  }
  const entry = doc.cases.find((c) => c.caseId === caseId);
  if (!entry) return { ok: true, checked: false, detail: label + ': self-consistent; this case was not in it.' };
  const at = recomputed.find((r) => r.seq === entry.tailSeq);
  if (!at && !chainComplete) {
    return { ok: true, checked: false, skipped: true, detail: label + ': self-consistent, but the ledger breaks before event ' + entry.tailSeq + ', so the case could not be compared with it.' };
  }
  if (!at) {
    return { ok: false, failure: label + ': it recorded the case at event ' + entry.tailSeq + ', but the ledger has no such event, so events were removed.', plain: 'Steps were removed from the case record: an independent record made on ' + doc.anchorDate + ' shows more steps than this record now has.' };
  }
  if (at.hash !== entry.tailHash) {
    return { ok: false, failure: label + ': event ' + entry.tailSeq + ' now hashes to ' + at.hash + ', but on ' + doc.anchorDate + ' the anchor recorded ' + entry.tailHash + '. The record was rewritten after that date.', plain: 'The case record no longer matches the independent record made on ' + doc.anchorDate + ', so it was rewritten after that date.' };
  }
  return { ok: true, checked: true, detail: label + ': matches the ledger at event ' + entry.tailSeq + ' (anchored ' + doc.anchorDate + ').' };
}

/**
 * Verifies a whole pack. `files` is a Map of path -> Uint8Array (from
 * readZip, or from loose files). Returns
 * { ok, checks: [{ name, ok, detail }], failures: string[], warnings: string[], info }.
 */
export async function verifyPack(files) {
  const checks = [];
  const failures = [];
  const warnings = [];
  const add = (name, ok, detail, plain) => {
    checks.push({ name, ok, detail, plain: plain || detail });
    if (!ok) failures.push(plain || detail);
  };
  const resolve = makeResolver(files);

  const manifestPath = resolve('technical-proof/manifest.json') || resolve('manifest.json');
  if (!manifestPath) {
    add('Manifest', false, 'manifest.json is missing, so this is not a complete HousingLedger evidence pack.', 'The pack\'s list of files (technical-proof/manifest.json) is missing, so it cannot be checked. Choose the whole ZIP file, or the whole unzipped folder.');
    return { ok: false, checks, failures, warnings, info: {} };
  }
  const manifestParsed = parseJson(files.get(manifestPath), 'manifest.json');
  if (!manifestParsed.ok) {
    add('Manifest', false, manifestParsed.reason, 'The pack\'s list of files has been changed or damaged.');
    return { ok: false, checks, failures, warnings, info: {} };
  }
  const manifest = manifestParsed.value;
  if (manifest.schemaVersion !== PACK_SCHEMA_VERSION) {
    add('Manifest', false, 'manifest.json has schemaVersion ' + manifest.schemaVersion + '; this checker reads ' + PACK_SCHEMA_VERSION + '.', 'This pack was made in a format this checker does not recognise.');
    return { ok: false, checks, failures, warnings, info: {} };
  }
  const info = { caseId: manifest.caseId, caseRef: manifest.caseRef, orgId: manifest.orgId, generatedAt: manifest.generatedAt };
  const listed = Array.isArray(manifest.files) ? manifest.files : [];

  // 1. File hashes against the manifest.
  let fileProblems = 0;
  const seen = new Set([manifestPath]);
  for (const f of listed) {
    const path = resolve(f.path);
    if (!path) {
      fileProblems++;
      add('File ' + f.path, false, f.path + ' is listed in manifest.json but is not in the pack.', 'Missing from the pack: ' + leaf(f.path) + '.');
      continue;
    }
    seen.add(path);
    const hash = await sha256Hex(files.get(path));
    if (hash !== f.sha256) {
      fileProblems++;
      add('File ' + f.path, false, f.path + ' does not match the SHA-256 in manifest.json (now ' + hash + ', listed ' + f.sha256 + ').', plainChanged(f));
    }
  }
  if (fileProblems === 0) add('Files', true, 'All ' + listed.length + ' files match the SHA-256 values in manifest.json.');
  for (const name of files.keys()) {
    if (!seen.has(name) && !name.startsWith('__MACOSX/') && !name.endsWith('.DS_Store')) {
      warnings.push(name + ' is in the pack but not listed in manifest.json. It is not part of the evidence and was not checked.');
    }
  }

  // 2. The ledger chain.
  const ledgerPath = resolve('technical-proof/ledger.json') || resolve('ledger.json');
  let events = [];
  let chain = { ok: false, recomputed: [] };
  if (!ledgerPath) {
    add('Ledger chain', false, 'ledger.json is missing.', 'The case record (ledger.json) is missing from the pack.');
  } else {
    const ledger = parseJson(files.get(ledgerPath), 'ledger.json');
    if (!ledger.ok) {
      add('Ledger chain', false, ledger.reason, 'The case record (ledger.json) has been changed or damaged.');
    } else if (!ledger.value || !Array.isArray(ledger.value.events)) {
      add('Ledger chain', false, 'ledger.json has no events list.', 'The case record (ledger.json) has been changed or damaged.');
    } else {
      events = ledger.value.events;
      if (ledger.value.caseId !== manifest.caseId || events.some((e) => e && e.case_id !== manifest.caseId)) {
        add('Ledger case', false, 'ledger.json contains events for a different case than manifest.json (' + manifest.caseId + ').', 'The case record in the pack belongs to a different case.');
      }
      chain = await verifyLedgerChain(events);
      if (chain.ok) {
        const tail = events[events.length - 1];
        add('Ledger chain', true, 'All ' + events.length + ' events recompute to their seals' + (tail ? '; the last is event ' + tail.seq + ', hash ' + tail.hash + '.' : '.'));
      } else {
        info.firstBrokenSeq = chain.brokenSeq;
        add('Ledger chain', false, 'The record breaks at ' + chain.failure, chain.plain);
      }
    }
  }

  // 3. Photos and documents against the hashes sealed in the ledger.
  const sealedAttachments = new Map();
  for (const e of events) {
    if (e && e.event_type === 'attachment_added' && e.payload && typeof e.payload.attachmentId === 'string') {
      sealedAttachments.set(e.payload.attachmentId, { seq: e.seq, sha256: e.payload.sha256 });
    }
  }
  const attachmentFiles = listed.filter((f) => f.role === 'attachment');
  let attachmentProblems = 0;
  for (const f of attachmentFiles) {
    const sealed = sealedAttachments.get(f.attachmentId);
    if (!sealed) {
      attachmentProblems++;
      add('Attachment ' + f.path, false, f.path + ' is not recorded in the ledger (no attachment_added event for ' + f.attachmentId + ').', 'The photo or document "' + leaf(f.path) + '" is in the pack but the case record does not show it was ever added.');
      continue;
    }
    const path = resolve(f.path);
    if (!path) continue; // already reported as missing above
    const hash = await sha256Hex(files.get(path));
    if (hash !== sealed.sha256) {
      attachmentProblems++;
      add('Attachment ' + f.path, false, f.path + ' does not match the SHA-256 sealed in the ledger at event ' + sealed.seq + ' (now ' + hash + ', sealed ' + sealed.sha256 + '). The file was changed after upload.', 'The photo or document "' + leaf(f.path) + '" has been changed since it was uploaded.');
    }
  }
  for (const [attachmentId, sealed] of sealedAttachments) {
    if (!attachmentFiles.some((f) => f.attachmentId === attachmentId)) {
      attachmentProblems++;
      add('Attachment ' + attachmentId, false, 'The file added at event ' + sealed.seq + ' (' + attachmentId + ') is not in this pack.', 'A photo or document that was added on ' + whenOf(events[sealed.seq]) + ' is missing from the pack.');
    }
  }
  if (attachmentProblems === 0) add('Photos and documents', true, sealedAttachments.size + ' file(s) match the hashes sealed in the ledger.');

  // 4. Written summaries (HL-005).
  let summaryCount = 0;
  for (const e of events) {
    if (e && (e.event_type === 'summary_sent' || e.event_type === 'works_completed_notice') && e.payload && typeof e.payload.contentHash === 'string') {
      summaryCount++;
      const ok = typeof e.payload.summary === 'string' && (await sha256HexOfText(e.payload.summary)) === e.payload.contentHash;
      if (!ok) add('Written summary ' + e.seq, false, 'The letter text in event ' + e.seq + ' does not match its sealed contentHash.', 'A letter given to the tenant (step dated ' + whenOf(e) + ') has been changed.');
    }
  }
  if (summaryCount > 0 && !checks.some((c) => !c.ok && c.name.startsWith('Written summary '))) add('Written summaries', true, summaryCount + ' letter(s) match their sealed text hash.');

  // 5. Anchors (HL-009).
  const anchorFiles = listed.filter((f) => f.role === 'anchor');
  let anchorsChecked = 0;
  let anchorProblems = 0;
  for (const f of anchorFiles) {
    const path = resolve(f.path);
    if (!path) continue; // already reported as missing above
    const parsed = parseJson(files.get(path), f.path);
    const result = parsed.ok
      ? await verifyAnchor(parsed.value, manifest.caseId, manifest.orgId, chain.recomputed, 'Anchor ' + f.path, chain.ok)
      : { ok: false, failure: parsed.reason, plain: plainChanged(f) };
    if (result.skipped) warnings.push(result.detail);
    if (!result.ok) {
      anchorProblems++;
      add('Anchor ' + f.path, false, result.failure, result.plain || plainChanged(f));
    } else if (result.checked) {
      anchorsChecked++;
    }
  }
  if (anchorFiles.length === 0) {
    warnings.push('This pack has no daily anchors' + (manifest.anchors && manifest.anchors.note ? ': ' + manifest.anchors.note : '.') + ' The chain can still be checked, but not against an outside record.');
  } else if (anchorProblems === 0) {
    add('Daily anchors', true, anchorFiles.length + ' anchor(s) recompute correctly; ' + anchorsChecked + ' of them match this case\'s ledger.');
  }

  return { ok: failures.length === 0, checks, failures, warnings, info };
}
