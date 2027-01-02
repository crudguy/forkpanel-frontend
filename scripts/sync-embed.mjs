import fs from 'node:fs';
import path from 'node:path';

const __dirname = import.meta.dirname;
const ROOT = path.join(__dirname, '..');
const FE_DIST = path.join(ROOT, 'dist');
const BE_DIST = path.join(ROOT, '../forkpanel-backend/web/dist');

function main() {
  if (!fs.existsSync(FE_DIST)) {
    console.error(`前端 dist 不存在：${FE_DIST}`);
    process.exit(1);
  }

  // 清空后端内嵌目录（避免僵尸 chunk）
  if (fs.existsSync(BE_DIST)) {
    fs.rmSync(BE_DIST, { recursive: true });
  }
  fs.mkdirSync(BE_DIST, { recursive: true });

  // 复制所有条目
  for (const entry of fs.readdirSync(FE_DIST, { withFileTypes: true })) {
    const src = path.join(FE_DIST, entry.name);
    const dst = path.join(BE_DIST, entry.name);
    if (entry.isDirectory()) {
      cpDir(src, dst);
    } else {
      fs.copyFileSync(src, dst);
    }
  }

  console.log(`已同步 ${FE_DIST} → ${BE_DIST}`);
}

function cpDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      cpDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

main();
