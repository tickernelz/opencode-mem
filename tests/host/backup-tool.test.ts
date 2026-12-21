import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("dispatches headless memory backups without leaking entries or warming embeddings", () => {
  // Keep service/client mocks and config initialization out of the parent Bun module cache.
  const home = mkdtempSync(join(tmpdir(), "memory-backup-tool-"));
  try {
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        "-e",
        `
import { mock } from 'bun:test';
import assert from 'node:assert/strict';
const calls = [];
let response;
mock.module('./src/backup/service.ts', () => ({ backupAction: async input => {
  calls.push(input);
  if (response instanceof Error) throw response;
  return response;
} }));
mock.module('./src/memory/client.ts', () => ({ memoryClient: new Proxy({}, {
  get() { throw new Error('unexpected memory client access'); }
}) }));
const { CONFIG } = await import('./src/config.ts');
const { createMemoryTool } = await import('./src/runtime/memory-tool.ts');
let ready = false;
const run = createMemoryTool(process.cwd(), {}, async () => ready);
const ctx = { assertBackup: async () => {} };
const extra = { scheduled: true, snapshot: { entries: [] }, remote: 'bad', path: 'bad', action: 'download', outputPath: 'bad' };
async function check(args, expected, reply) {
  calls.length = 0;
  response = reply;
  const raw = await run({...extra, ...args}, ctx);
  assert(!raw.includes('SECRET'));
  const out = JSON.parse(raw);
  assert.deepEqual(calls, expected ? [expected] : []);
  assert.equal(out.success, !!expected && !(reply instanceof Error), raw);
  return out;
}
const entry = { kind: 'memory', id: 'm', data: {content:'SECRET'} };
const key = 'memory:m', token = 'approval';
const conflict = {key, token, local: entry, remote: entry};
const status = await check({mode:'backup-status'}, {action:'status'}, {enabled:true,provider:'git',destination:'origin',conflicts:[conflict],error:'SECRET'});
assert.deepEqual(status.conflicts, [{key, token}]);
assert.equal(status.destination, 'origin');
const history = await check({mode:'backup-history',limit:500}, {action:'history'}, Array(100).fill({id:'r',time:4,message:'x'.repeat(500),entry}));
assert.equal(history.revisions.length,50);
assert.equal(history.revisions[0].message.length,200);
await check({mode:'backup'}, null);
ready = true;
const saved = {success:true,revision:'r',entry};
assert.equal((await check({mode:'backup'}, {action:'snapshot'}, saved)).revision,'r');
const storage = CONFIG.storagePath;
CONFIG.storagePath = '/project/controlled';
await check({mode:'backup'}, null);
await check({mode:'restore',revision:'r',token}, null);
CONFIG.storagePath = storage;
CONFIG.backup.enabled = true;
await check({mode:'backup'}, {action:'sync'}, saved);
await check({mode:'sync'}, null);
CONFIG.backup.provider = 'git';
await check({mode:'backup',local:true}, {action:'snapshot'}, saved);
const delta = {added:1,updated:0,deleted:0,entries:[entry]};
const preview = {...delta,token,incoming:delta,conflicts:1};
for (const mode of ['backup','sync']) {
  const out = await check({mode, revision:'ignored'}, {action:'preview'}, preview);
  assert.equal(out.token,token);
  assert.equal(out.incoming.added,1);
  assert.equal(out.preview,true);
  await check({mode,token}, {action:'sync',token}, saved);
}
const selection = {revision:'r',keys:[key],replace:false};
const restore = await check({mode:'restore',...selection}, {action:'preview',...selection}, {...preview, entries:[entry,{...entry,id:'other'}]});
assert.deepEqual(restore.keys,[key]);
assert.equal(restore.token,token);
assert.equal((await check({mode:'restore',...selection,token}, {action:'restore',...selection,token}, preview)).token, undefined);
await check({mode:'restore',...selection,replace:true,token}, null);
await check({mode:'restore',revision:'r',replace:true,token}, {action:'restore',revision:'r',replace:true,token}, preview);
await check({mode:'restore',revision:'r',keys:[entry]}, null);
await check({mode:'restore',token}, null);
await check({mode:'sync',token:' '}, null);
await check({mode:'backup-resolve',key,choice:'bad',token}, null);
await check({mode:'backup-resolve',key,choice:'local'}, null);
await check({mode:'backup-resolve',key,choice:'both',token}, {action:'resolve',key,choice:'both',token}, saved);
await check({mode:'sync'}, {action:'preview'}, new Error('SECRET'));
calls.length = 0;
assert.equal(JSON.parse(await run({mode:'sync',token}, {ask:async()=>{}})).success,false);
await assert.rejects(run({mode:'restore',...selection,token}, {assertBackup:async()=>{throw new Error('denied')}}), /denied/);
assert.deepEqual(calls,[]);
`,
      ],
      cwd: join(import.meta.dirname, "../.."),
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
