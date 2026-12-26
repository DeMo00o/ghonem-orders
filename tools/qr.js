// Minimal QR encoder (byte mode, ECC level M, versions 1-6) -> SVG files for the invoice.
// Usage: node tools/qr.js   (regenerates qr-*.svg from LINKS below)
// shortcut: fixed mask 0 and max version 6 (~106 bytes), enough for these URLs; use a full library if links get longer.
const fs = require("fs"), path = require("path");
const LINKS = {
  web: "https://ghonemgroup.com",
  instagram: "https://www.instagram.com/ghonem_group",
  facebook: "https://www.facebook.com/share/16QBsrcTxQ/",
};
const ECC = [0, 10, 16, 26, 18, 24, 16], BLOCKS = [0, 1, 1, 1, 2, 2, 4]; // level M, by version

const gmul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z & 255; };
function rsDivisor(deg){ const r = Array(deg).fill(0); r[deg - 1] = 1; let root = 1;
  for (let i = 0; i < deg; i++){ for (let j = 0; j < deg; j++){ r[j] = gmul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; } root = gmul(root, 2); } return r; }
function rsRemainder(data, div){ const r = div.map(() => 0);
  for (const b of data){ const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => r[i] ^= gmul(c, f)); } return r; }
const rawModules = v => { let r = (16 * v + 128) * v + 64; if (v >= 2){ const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; } return r; };
const dataCodewords = v => Math.floor(rawModules(v) / 8) - ECC[v] * BLOCKS[v];
function alignPos(v, size){ if (v === 1) return []; const n = Math.floor(v / 7) + 2, step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
  const r = [6]; for (let p = size - 7; r.length < n; p -= step) r.splice(1, 0, p); return r; }

function encode(text){
  const bytes = [...Buffer.from(text, "utf8")];
  let v = 1; while (v <= 6 && 4 + 8 + bytes.length * 8 > dataCodewords(v) * 8) v++;
  if (v > 6) throw new Error("text too long for this encoder: " + text);
  const cap = dataCodewords(v) * 8, bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach(b => put(b, 8));
  put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
  for (let p = 0xec; bits.length < cap; p ^= 0xec ^ 0x11) put(p, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  // split into blocks, add ECC, interleave
  const nb = BLOCKS[v], el = ECC[v], raw = Math.floor(rawModules(v) / 8), nShort = nb - raw % nb, shortLen = Math.floor(raw / nb), div = rsDivisor(el);
  const blocks = []; for (let i = 0, k = 0; i < nb; i++){ const d = data.slice(k, k + shortLen - el + (i < nShort ? 0 : 1)); k += d.length;
    const e = rsRemainder(d, div); if (i < nShort) d.push(0); blocks.push(d.concat(e)); }
  const cw = []; for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - el || j >= nShort) cw.push(b[i]); });
  // modules
  const size = v * 4 + 17, M = [...Array(size)].map(() => Array(size).fill(false)), F = [...Array(size)].map(() => Array(size).fill(false));
  const set = (x, y, on) => { M[y][x] = on; F[y][x] = true; };
  for (let i = 0; i < size; i++){ set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++){ const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4); }
  const ap = alignPos(v, size), last = ap.length - 1;
  ap.forEach((ax, i) => ap.forEach((ay, j) => { if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  // format bits: level M (00), mask 0
  let rem = 0; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const fb = ((0 << 10) | rem) ^ 0x5412, bit = i => ((fb >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(8, i, bit(i));
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
  // data, zigzag, with mask 0 applied
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2){ if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++){ const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;
      if (F[y][x]) continue;
      let on = i < cw.length * 8 ? ((cw[i >>> 3] >>> (7 - (i & 7))) & 1) === 1 : false; i++;
      if ((x + y) % 2 === 0) on = !on;
      M[y][x] = on; } }
  return M;
}

function svg(M){ const q = 4, n = M.length + q * 2; let d = "";
  M.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x + q} ${y + q}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#12121F"/></svg>`; }

// self-check: RS remainder of the ISO 18004 "01234567" example (version 1-M)
const ex = [16, 32, 12, 86, 97, 128, 236, 17, 236, 17, 236, 17, 236, 17, 236, 17];
console.assert(rsRemainder(ex, rsDivisor(10)).join() === "165,36,212,193,237,54,199,135,44,85", "Reed-Solomon matches the spec example");

for (const [name, url] of Object.entries(LINKS)) fs.writeFileSync(path.join(__dirname, "..", `qr-${name}.svg`), svg(encode(url)));
console.log("wrote", Object.keys(LINKS).map(n => `qr-${n}.svg`).join(", "));
