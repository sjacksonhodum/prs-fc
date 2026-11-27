// Vite 6 needs Node 18+. Fail early with a useful message instead of a crypto stack trace.
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) {
  console.error(`\n  PRS-FC needs Node 18 or newer. This shell is using Node ${process.versions.node}.\n`);
  console.error('  If you use nvm:   nvm use system      (Homebrew Node)  or  nvm install 22');
  console.error('  Otherwise:        brew install node\n');
  process.exit(1);
}
