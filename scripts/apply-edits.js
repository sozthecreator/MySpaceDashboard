// Applies find/replace blocks from an edits file to src/dashboard.html.
// Format: @@FIND ... @@REPLACE ... @@END   or   @@RANGE (start) @@TO (end) @@REPLACE ... @@END
const fs = require('fs');
const [, , editsFile, target] = process.argv;
let src = fs.readFileSync(target, 'utf8');
const text = fs.readFileSync(editsFile, 'utf8');
const blocks = text.split(/^@@(?=FIND|RANGE)/m).slice(1);
let n = 0;
for (let b of blocks) {
  let find, to = null, rep;
  if (b.startsWith('FIND')) {
    const m = b.match(/^FIND\n([\s\S]*?)\n@@REPLACE\n([\s\S]*?)\n@@END/);
    if (!m) throw new Error('bad FIND block');
    find = m[1]; rep = m[2];
  } else {
    const m = b.match(/^RANGE\n([\s\S]*?)\n@@TO\n([\s\S]*?)\n@@REPLACE\n([\s\S]*?)\n@@END/);
    if (!m) throw new Error('bad RANGE block');
    find = m[1]; to = m[2]; rep = m[3];
  }
  const count = src.split(find).length - 1;
  if (count !== 1) throw new Error(`anchor found ${count} times: ${find.slice(0, 80)}`);
  if (to === null) {
    src = src.replace(find, () => rep);
  } else {
    const s = src.indexOf(find);
    const e = src.indexOf(to, s);
    if (e < 0) throw new Error('range end not found: ' + to);
    src = src.slice(0, s) + rep + '\n' + src.slice(e);
  }
  n++;
}
fs.writeFileSync(target, src);
console.log(`applied ${n} edits`);
