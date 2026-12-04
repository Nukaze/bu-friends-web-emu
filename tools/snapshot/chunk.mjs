#!/usr/bin/env node
// Split a file into fixed-size parts: node chunk.mjs <file> [chunkMiB=20]  ->  <file>.000, <file>.001, ...
// The page fetches all parts, concatenates into one ArrayBuffer and passes initial_state: { buffer } (see restore.html).
import fs from 'node:fs';
const f = process.argv[2], size = (+process.argv[3] || 20) * 1048576;
const b = fs.readFileSync(f); let n = 0;
for (let o = 0; o < b.length; o += size, n++) fs.writeFileSync(`${f}.${String(n).padStart(3, '0')}`, b.subarray(o, o + size));
console.log(`${f}: ${b.length} bytes -> ${n} parts of <= ${size / 1048576} MiB`);
