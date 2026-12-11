import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const __dirname = import.meta.dirname;
const ROOT = path.join(__dirname, '..');
const OPENAPI_YAML = path.join(ROOT, 'src/api/openapi.yaml');
const OUT_TS = path.join(ROOT, 'src/api/gen/types.ts');

function main() {
  if (!fs.existsSync(OPENAPI_YAML)) {
    console.error(`找不到契约文件：${OPENAPI_YAML}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(OUT_TS), { recursive: true });
  execSync(`npx openapi-typescript "${OPENAPI_YAML}" -o "${OUT_TS}"`, {
    stdio: 'inherit',
    cwd: ROOT,
  });
  console.log(`已生成 ${OUT_TS}`);
}

main();
