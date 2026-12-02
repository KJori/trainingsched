// Builds the single-file page for publishing as a claude.ai artifact from app/index.html: the same app, with the
// runtime coming from claude.ai instead of this server. Usage: node scripts/build-page.mjs [output file]
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = path.resolve(process.argv[2] || path.join(root, "dist", "page.html"));
let html = fs.readFileSync(path.join(root, "app", "index.html"), "utf8");
const swap = (a, b) => { if (!html.includes(a)) throw new Error(`build-page: "${a}" not found in app/index.html`); html = html.replaceAll(a, b); };

swap("%%TITLE%%", "Training Week"); // the page sets the profile's name once it loads
swap('<link rel="stylesheet" href="fonts.css">',
  '<link rel="preconnect" href="https://fonts.googleapis.com">\n<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n' +
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Saira+Condensed:wght@600;700&family=IBM+Plex+Mono:wght@500&family=Source+Sans+3:wght@400;600;700&display=swap">');

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(`Wrote ${path.relative(process.cwd(), out)} (${Math.round(html.length / 1024)} KB). Publish it with the db, sample, user and downloads capabilities.`);
