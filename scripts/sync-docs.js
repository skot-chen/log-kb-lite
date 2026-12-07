// Copy the web app into docs/ (GitHub Pages serves docs/). Run: npm run sync
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
for (const f of ['index.html', 'core.js']) fs.copyFileSync(path.join(root, 'web', f), path.join(root, 'docs', f));
console.log('docs/ updated');
