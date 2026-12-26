// For song-test: makes the tokens that the Timbre app gives its engine, with Timbre's own code.
//   electron timbre-tokens.cjs TIMBRE_FOLDER
// Reads questions as lines of JSON, and answers each with one line.
const { app } = require('electron');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { NzikTokens } = require(path.join(path.resolve(process.argv.at(-1)), 'src/nzik-tokens.cjs'));

app.on('window-all-closed', () => {}); // its hidden window comes and goes
app.whenReady().then(() => {
  const tokens = new NzikTokens(path.resolve(process.argv.at(-1)));
  const lines = createInterface({ input: process.stdin });
  lines.on('line', async line => {
    const question = JSON.parse(line);
    if (question.type === 'invalidateTokens') return tokens.invalidate();
    const value = await tokens.get(question.videoId, question.visitorData).catch(() => null);
    process.stdout.write(`${JSON.stringify({ id: question.id, made: value })}\n`);
  });
  lines.on('close', () => { tokens.close(); app.quit(); });
});
