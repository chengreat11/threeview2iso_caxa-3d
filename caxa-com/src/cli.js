#!/usr/bin/env node
// 兼容旧入口：CLI 已收拢到主库 `tvi caxa ...`（src/cli/index.js）。
// 旧写法 `node caxa-com/src/cli.js build ...` / `host-status` 仍然可用。
import { runCli } from '../../src/cli/index.js';

const args = process.argv.slice(2);
if (args[0] === 'build') args.unshift('caxa');
else if (args[0] === 'host-status') args.splice(0, 1, 'caxa', 'status');

const code = await runCli(args);
process.exitCode = code;
