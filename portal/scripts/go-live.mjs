// One-command deploy: npm run go-live
// Logs in to Cloudflare if needed, then deploys. The D1 database is created automatically on first deploy.
import { execSync } from 'node:child_process';
const run = (cmd, capture) => execSync(cmd, { stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8' });
console.log('\n1/2  Checking Cloudflare login…');
try { run('npx wrangler whoami', true); } catch { run('npx wrangler login'); }
console.log('\n2/2  Deploying…');
run('npx wrangler deploy');
console.log('\nDone. Your live address is the https://….workers.dev link printed above (add /staff.html for staff).');
