/**
 * Pure-JS ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1-10).
 * Zero external dependencies so Antigravity's built-in Node runtime can render
 * crisp offline SVG QR codes inside the sidecar pairing panel.
 */

// Version 1..10 tables for ECC Level M:
// [totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCoords]
const VERSION_TABLE_M = [
  null,
  [26, 10, 1, 16, 0, 0, []],
  [44, 16, 1, 28, 0, 0, [6, 18]],
  [70, 26, 1, 44, 0, 0, [6, 22]],
  [100, 18, 2, 32, 0, 0, [6, 26]],
  [134, 24, 2, 43, 0, 0, [6, 30]],
  [172, 16, 4, 27, 0, 0, [6, 34]],
  [196, 18, 4, 31, 0, 0, [6, 22, 38]],
  [242, 22, 2, 38, 2, 39, [6, 24, 42]],
  [292, 22, 3, 36, 2, 37, [6, 26, 46]],
  [346, 26, 4, 43, 1, 44, [6, 28, 50]],
];

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function bchFormatBits(ecLevelBits, mask) {
  const data = (ecLevelBits << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function chooseVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const [, , g1b, g1d, g2b, g2d] = VERSION_TABLE_M[v];
    const dataCapBytes = g1b * g1d + g2b * g2d;
    const countBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= dataCapBytes * 8) return v;
  }
  throw new Error(`QR payload too long (${byteLen} bytes, max 213 bytes)`);
}

function encodeDataCodewords(bytes, version) {
  const [, , g1b, g1d, g2b, g2d] = VERSION_TABLE_M[version];
  const dataCapBytes = g1b * g1d + g2b * g2d;
  const totalBits = dataCapBytes * 8;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zeros)
  const termLen = Math.min(4, totalBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(dataCapBytes);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i + b];
    out[idx++] = val;
  }
  // Pad bytes alternating 0xEC, 0x11
  let padToggle = 0;
  while (idx < dataCapBytes) {
    out[idx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return out;
}

function interleaveBlocks(dataCodewords, version) {
  const [totalCw, ecPerBlock, g1b, g1d, g2b, g2d] = VERSION_TABLE_M[version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < g1b; i++) {
    const blk = dataCodewords.subarray(offset, offset + g1d);
    offset += g1d;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }
  for (let i = 0; i < g2b; i++) {
    const blk = dataCodewords.subarray(offset, offset + g2d);
    offset += g2d;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  const out = new Uint8Array(totalCw);
  let pos = 0;
  const maxDataLen = Math.max(g1d, g2d);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out[pos++] = blk[i];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      out[pos++] = ec[i];
    }
  }
  return out;
}

function createEmptyGrid(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Uint8Array(size)),
    isFunc: Array.from({ length: size }, () => new Uint8Array(size)),
  };
}

function setFunc(grid, r, c, val) {
  if (r < 0 || c < 0 || r >= grid.size || c >= grid.size) return;
  grid.modules[r][c] = val ? 1 : 0;
  grid.isFunc[r][c] = 1;
}

function drawFinder(grid, top, left) {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || c < 0 || r >= grid.size || c >= grid.size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunc(grid, r, c, inOuter && (onBorder || inInner));
    }
  }
}

function drawAlignment(grid, centerR, centerC) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunc(grid, centerR + dr, centerC + dc, dist !== 1);
    }
  }
}

function drawFunctionPatterns(grid, version) {
  const n = grid.size;
  // Timing patterns first (finders/alignments overwrite safely)
  for (let i = 0; i < n; i++) {
    setFunc(grid, 6, i, i % 2 === 0);
    setFunc(grid, i, 6, i % 2 === 0);
  }
  // 3 Finder patterns + separators
  drawFinder(grid, 0, 0);
  drawFinder(grid, 0, n - 7);
  drawFinder(grid, n - 7, 0);

  // Alignment patterns
  const coords = VERSION_TABLE_M[version][6];
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      const r = coords[i];
      const c = coords[j];
      // Skip corners overlapping finder patterns
      if ((i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)) {
        continue;
      }
      drawAlignment(grid, r, c);
    }
  }

  // Reserve format info strips + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(grid, 8, i, 0);
      setFunc(grid, i, 8, 0);
    }
  }
  for (let i = n - 8; i < n; i++) {
    setFunc(grid, 8, i, 0);
    setFunc(grid, i, 8, 0);
  }
  // Dark module at (4*version + 9, 8) = (n - 8, 8)
  setFunc(grid, n - 8, 8, 1);

  // Version info for v >= 7
  if (version >= 7) {
    const vbits = bchVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >>> i) & 1;
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(grid, b, a, bit);
      setFunc(grid, a, b, bit);
    }
  }
}

function drawFormatBits(grid, mask) {
  const n = grid.size;
  // ECC Level M indicator is 0b00
  const bits = bchFormatBits(0b00, mask);
  // First copy: around top-left finder (bit 0 at (8,0) .. bit 14 at (0,8))
  // Wait: ISO 18004 places MSB (bit 14) at (8,0) and LSB (bit 0) at (0,8)!
  // Let's place using standard bit indices 0..14 where bit 14 is MSB:
  const bitAt = (idx) => (bits >>> idx) & 1;

  // Top-left vertical (col 8, rows 0..5, 7, 8) gets bits 0..7
  for (let i = 0; i <= 5; i++) grid.modules[i][8] = bitAt(i);
  grid.modules[7][8] = bitAt(6);
  grid.modules[8][8] = bitAt(7);
  // Top-left horizontal (row 8, col 7, 5..0) gets bits 8..14
  grid.modules[8][7] = bitAt(8);
  for (let i = 9; i < 15; i++) grid.modules[8][14 - i] = bitAt(i);

  // Second copy:
  // Top-right horizontal (row 8, col n-1 .. n-8) gets bits 0..7
  for (let i = 0; i < 8; i++) grid.modules[8][n - 1 - i] = bitAt(i);
  // Bottom-left vertical (col 8, row n-7 .. n-1) gets bits 8..14
  for (let i = 8; i < 15; i++) grid.modules[n - 15 + i][8] = bitAt(i);
  // Dark module stays 1
  grid.modules[n - 8][8] = 1;
}

function placeCodewords(grid, codewords) {
  const n = grid.size;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    for (let vert = 0; vert < n; vert++) {
      const r = upward ? n - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (grid.isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        grid.modules[r][c] = bit;
      }
    }
    upward = !upward;
  }
}

function maskCondition(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(grid, mask) {
  const n = grid.size;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!grid.isFunc[r][c] && maskCondition(mask, r, c)) {
        grid.modules[r][c] ^= 1;
      }
    }
  }
}

function penaltyScore(grid) {
  const n = grid.size;
  const m = grid.modules;
  let score = 0;

  // Rule 1: adjacent modules in row/col in same color (5+ => 3 + (len - 5))
  for (let r = 0; r < n; r++) {
    let runColor = m[r][0], runLen = 1;
    for (let c = 1; c < n; c++) {
      if (m[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = m[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c++) {
    let runColor = m[0][c], runLen = 1;
    for (let r = 1; r < n; r++) {
      if (m[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = m[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }

  // Rule 3: finder-like pattern 1:1:3:1:1 with 4 light modules on either side
  const checkLine = (get, len) => {
    let p = 0;
    for (let i = 0; i <= len - 11; i++) {
      const a = get(i), b = get(i + 1), c = get(i + 2), d = get(i + 3), e = get(i + 4),
        f = get(i + 5), g = get(i + 6), h = get(i + 7), k = get(i + 8), l = get(i + 9), q = get(i + 10);
      if ((a === 1 && b === 0 && c === 1 && d === 1 && e === 1 && f === 0 && g === 1 && h === 0 && k === 0 && l === 0 && q === 0) ||
          (a === 0 && b === 0 && c === 0 && d === 0 && e === 1 && f === 0 && g === 1 && h === 1 && k === 1 && l === 0 && q === 1)) {
        p += 40;
      }
    }
    return p;
  };
  for (let r = 0; r < n; r++) score += checkLine((c) => m[r][c], n);
  for (let c = 0; c < n; c++) score += checkLine((r) => m[r][c], n);

  // Rule 4: balance of dark modules
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) dark += m[r][c];
  }
  const percent = (dark * 100) / (n * n);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  score += k * 10;

  return score;
}

export function encodeQR(text) {
  const bytes = Buffer.from(String(text), 'utf-8');
  const version = chooseVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, version);
  const finalCodewords = interleaveBlocks(dataCodewords, version);
  const size = version * 4 + 17;

  const grid = createEmptyGrid(size);
  drawFunctionPatterns(grid, version);
  placeCodewords(grid, finalCodewords);

  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(grid, mask);
    drawFormatBits(grid, mask);
    const sc = penaltyScore(grid);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
    }
    applyMask(grid, mask); // undo
  }

  applyMask(grid, bestMask);
  drawFormatBits(grid, bestMask);

  return {
    version,
    size,
    mask: bestMask,
    modules: grid.modules,
  };
}

export function qrToSvg(text, { margin = 4, dark = '#0f172a', light = '#ffffff' } = {}) {
  const { size, modules } = encodeQR(text);
  const total = size + margin * 2;
  const parts = [];
  for (let r = 0; r < size; r++) {
    let runStart = -1;
    for (let c = 0; c <= size; c++) {
      const bit = c < size ? modules[r][c] : 0;
      if (bit === 1 && runStart < 0) {
        runStart = c;
      } else if (bit === 0 && runStart >= 0) {
        parts.push(`M${runStart + margin},${r + margin}h${c - runStart}v1h-${c - runStart}z`);
        runStart = -1;
      }
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR Code">` +
    `<rect width="${total}" height="${total}" fill="${light}"/>` +
    `<path fill="${dark}" d="${parts.join('')}"/>` +
    `</svg>`
  );
}
