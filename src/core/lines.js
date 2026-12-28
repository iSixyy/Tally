'use strict';
// Lines of big text files, the wanted ones only. A chat can be over 100 MB, most of it in lines
// nobody needs: those are skipped as bytes and never become text, which is what takes the time.

const fs = require('fs');

const SLICE = 2 * 1024 * 1024; // read at once; the app answers between slices
const NEWLINE = 10;

// The lines that end inside `data` (a Buffer) and pass `wanted(line as bytes)`, as text.
// state.begun: the start of a line that goes on in the next piece; [] before the first one.
function takeLines(state, data, wanted) {
  const out = [];
  let from = 0;
  for (let end = data.indexOf(NEWLINE); end >= 0; end = data.indexOf(NEWLINE, from)) {
    let line = data.subarray(from, end);
    if (state.begun.length) { line = Buffer.concat([...state.begun, line]); state.begun = []; }
    if (wanted(line)) out.push(line.toString('utf8').replace(/\r$/, ''));
    from = end + 1;
  }
  if (from < data.length) state.begun.push(Buffer.from(data.subarray(from))); // a copy: the caller reads over `data`
  return out;
}

// Every line of a file with at least one of these marks, in order.
async function* linesWith(file, marks) {
  const bytes = marks.map((m) => Buffer.from(m));
  const wanted = (line) => bytes.some((m) => line.includes(m));
  const state = { begun: [] };
  const handle = await fs.promises.open(file, 'r');
  try {
    const slice = Buffer.allocUnsafe(SLICE);
    for (;;) {
      const { bytesRead } = await handle.read(slice, 0, SLICE, null);
      if (!bytesRead) break;
      yield* takeLines(state, slice.subarray(0, bytesRead), wanted);
    }
    if (state.begun.length) yield* takeLines(state, Buffer.from('\n'), wanted); // a last line without its end
  } finally { await handle.close(); }
}

module.exports = { linesWith, takeLines };
