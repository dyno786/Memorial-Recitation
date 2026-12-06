// Copies the website (repo root) into app/www for the native app.
// SQL, notes and the app folder itself are left out.
const fs = require("fs"), path = require("path");
const root = path.resolve(__dirname, "..", "..");
const out = path.resolve(__dirname, "..", "www");
const skip = new Set(["app", "worker", ".git", ".github", "node_modules", ".wrangler", "README.md", "CHANGELOG.md", "wrangler.jsonc", "_headers", "_redirects", "404.html"]);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
function copy(src, dst) {
  for (const name of fs.readdirSync(src)) {
    if (skip.has(name) || name.endsWith(".sql") || name.startsWith(".")) continue;
    const s = path.join(src, name), d = path.join(dst, name);
    if (fs.statSync(s).isDirectory()) { fs.mkdirSync(d, { recursive: true }); copy(s, d); }
    else fs.copyFileSync(s, d);
  }
}
copy(root, out);
console.log("www built from", root);
