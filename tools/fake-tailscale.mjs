// tailscale-mount.ps1 검사용 가짜 CLI. 1.106.6 소스의 serve/funnel 동작을 흉내 낸다.
//  - serve는 해당 포트의 AllowFunnel을 지우고, funnel은 켠다.
//  - --set-path와 off를 함께 쓰면 그 경로만 지우고, 남은 경로가 없을 때만 Funnel을 정리한다.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_TS_STATE;
const cfg = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
if (args[0] === 'serve' && args[1] === 'status') { console.log(JSON.stringify(cfg, null, 2)); process.exit(0); }
if (args[0] === 'status') { console.log(JSON.stringify({ Self: { DNSName: 'h.ts.net.' } })); process.exit(0); }
appendFileSync(`${file}.calls`, `${args.join(' ')}\n`);
const port = /--https=(\d+)/.exec(args.join(' '))[1];
const mount = /--set-path=(\S+)/.exec(args.join(' '))[1];
const hp = Object.keys(cfg.Web).find((k) => k.endsWith(`:${port}`)) ?? `h.ts.net:${port}`;
if (args.at(-1) !== 'off') { cfg.Web[hp] ??= { Handlers: {} }; cfg.TCP[port] ??= { HTTPS: true }; }
if (args.at(-1) === 'off') {
  delete cfg.Web[hp].Handlers[mount];
  if (!Object.keys(cfg.Web[hp].Handlers).length) { delete cfg.Web[hp]; delete cfg.TCP[port]; delete cfg.AllowFunnel[hp]; }
} else {
  cfg.Web[hp].Handlers[mount] = { Proxy: args.at(-1) };
  if (args[0] === 'funnel' && !process.env.FAKE_TS_BREAK) cfg.AllowFunnel[hp] = true; else delete cfg.AllowFunnel[hp];
}
writeFileSync(file, JSON.stringify(cfg));
