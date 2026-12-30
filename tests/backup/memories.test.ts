import { setDefaultTimeout, test } from "bun:test";
import { scenario, scenarioTimeoutMs } from "../storage/markdown-scenario.js";

setDefaultTimeout(scenarioTimeoutMs);

const setup = `
const {readMemories,validateMemory,applyMemory}=await import(${JSON.stringify(new URL("../../src/backup/memories.ts", import.meta.url).href)});
const {getUserTagInfo}=await import(${JSON.stringify(new URL("../../src/memory/tags.ts", import.meta.url).href)});
const sample={kind:'memory',id:'mem_test',data:{scope:'user',content:'Portable fact',tags:['one','two'],type:'fact',isPinned:true,createdAt:100,updatedAt:123,sessionId:initialCapture.sessionID,metadata:{...initialCapture,source:'auto-capture',nested:{value:42}}}};
`;
for (const backend of ["database", "markdown"])
  test(`${backend}: round trip content, pin, provenance and local user; guard stale updates and deletes`, () => {
    scenario(
      setup +
        `
 CONFIG.memoryBackend='${backend}';
 CONFIG.userEmailOverride='local@example.invalid';
 await applyMemory(null,sample);
 assert.deepEqual(await readMemories(),[sample]);
 await assert.rejects(applyMemory(null,sample),/Stale/);
 const [shard]=await tursoShardManager.getAllShards('user','');
 const db=await tursoConnectionManager.getConnection(shard.dbPath);
 const row=await tursoVectorSearch.getMemoryById(db,sample.id);
 assert.equal(row.container_tag,getUserTagInfo().tag);
 assert.equal(row.session_id,initialCapture.sessionID);
 assert.equal(row.is_pinned,1);
 if(CONFIG.memoryBackend==='markdown'){
   assertCapture(parseMemoryMarkdown(readFileSync(filePath(sample.id),'utf8')).frontmatter, initialCapture);
   assert.equal((await reconcileMarkdownVault()).unchanged,1);
 }
 const changed=structuredClone(sample); changed.data.isPinned=false;changed.data.content='New fact';changed.data.tags=[];
 CONFIG.userEmailOverride='other@example.invalid';
 await applyMemory(sample,changed);
 assert.deepEqual(await readMemories(),[changed]);
 assert.equal((await tursoVectorSearch.getMemoryById(db,sample.id)).container_tag,row.container_tag);
 await assert.rejects(applyMemory(sample,null),/Stale/);
 await applyMemory(changed,null);
 assert.deepEqual(await readMemories(),[]);
 assert.equal(existsSync(filePath(sample.id)),false);
 assert.equal((await tursoShardManager.getShardById(shard.id)).vectorCount,0);
 `
    );
  });
test("maps normalized Git origins to existing local project tags and preserves auxiliary fields", () =>
  scenario(
    setup +
      `
 CONFIG.memoryBackend='database';
 const id=await addCapture();const {db}=await indexed(id);
 await tursoVectorSearch.pinMemory(db,id);
 const [entry]=await readMemories();
 assert.equal(entry.data.scope,'project');assert.ok(entry.data.projectId);
 assert.equal(entry.data.metadata.customProvenance.importedFrom,'synthetic');
 assert.doesNotMatch(JSON.stringify(entry),/synthetic@example|synthetic\\/project|abcdef1234567890/);
 await db.run('UPDATE memories SET git_repo_url=?,project_path=?',['git@example.invalid:project.git','/different/checkout']);
 assert.deepEqual(await readMemories(),[entry]);
 const other={...entry,id:'mem_other'};
 await applyMemory(null,other);
 assert.equal((await indexed(other.id)).row.container_tag,tag);
 const next=structuredClone(entry);next.data.content='Rewritten';
 await applyMemory(entry,next);
 const updated=await indexed(id);assert.equal(updated.row.user_email,auxiliary.userEmail);assert.equal(updated.row.project_path,'/different/checkout');assert.equal(updated.row.is_pinned,1);
 await tursoVectorSearch.softDeleteVector(db,id);
 await assert.rejects(applyMemory(null,entry),/Stale/);
 `
  ));
test("rejects unsafe records locally and sanitizes nested secrets before embedding and serialization", () =>
  scenario(
    setup +
      `
 CONFIG.memoryBackend='database';
 for(const invalid of [{...sample,id:'../note'},{...sample,kind:'prompt'},{...sample,data:{...sample.data,tags:['a,b']}},{...sample,data:{...sample.data,scope:'project'}},{...sample,data:{...sample.data,metadata:{markdownRelPath:'victim.md'}}}]){
  assert.throws(()=>validateMemory(invalid));await assert.rejects(applyMemory(null,invalid));
 }
 const secret='ghp_'+'a'.repeat(40);
 sample.data.content+=' <private>hidden</private> '+secret;
 sample.data.metadata.nested={password:'hidden',url:'https://me:hidden@example.invalid/',values:[secret]}; sample.data.tags=[secret];
 embeddingService.embedWithTimeout=async input=>{assert.doesNotMatch(input,/hidden|ghp_/);return new Float32Array([1,0]);};
 await applyMemory(null,sample);
 const [entry]=await readMemories();assert.doesNotMatch(JSON.stringify(entry),/hidden|ghp_/);
 const [shard]=await tursoShardManager.getAllShards('user','');const db=await tursoConnectionManager.getConnection(shard.dbPath);
 await db.run('UPDATE memories SET content=?',[sample.data.content]);
 assert.deepEqual(await readMemories(),[entry]);await assert.rejects(applyMemory(entry,null),/redacted/);
 `
  ));
test("refuses a partial registry and a missing or truncated registered shard", () =>
  scenario(
    setup +
      `
 CONFIG.memoryBackend='database';
 await applyMemory(null,sample);
 await addCapture();
 const [shard]=await tursoShardManager.getAllShards('project','');
 const registry=await tursoConnectionManager.getConnection(join(CONFIG.storagePath,'metadata.db'));
 await registry.run("UPDATE shards SET scope='lost' WHERE id=?",[shard.id]);
 await assert.rejects(readMemories(),/Unregistered memory shard/);
 await registry.run("UPDATE shards SET scope='project' WHERE id=?",[shard.id]);
 assert.equal((await readMemories()).length,2);
 const {renameSync}=await import('node:fs');
 await tursoConnectionManager.closeAll();
 renameSync(shard.dbPath,shard.dbPath+'.saved');
 await assert.rejects(readMemories(),/Missing or invalid memory shard/);
 assert.equal(existsSync(shard.dbPath),false);
 writeFileSync(shard.dbPath,'');
 await assert.rejects(readMemories(),/Missing or invalid memory shard/);
 assert.equal(readFileSync(shard.dbPath).length,0);
 `
  ));

test("refuses an unavailable vault even with no indexed notes", () =>
  scenario(
    setup +
      `
 await assert.rejects(readMemories(),/Incomplete Markdown vault scan/);
 assert.equal(existsSync(CONFIG.markdownPath),false);
 writeFileSync(CONFIG.markdownPath,'not a directory');
 await assert.rejects(readMemories(),/Incomplete Markdown vault scan/);
 `
  ));

test("reconciled moves and damaged ownership markers cannot silently drop one plugin note", () =>
  scenario(
    setup +
      `
 const {renameSync}=await import('node:fs');
 await applyMemory(null,sample);
 const id=await addCapture();
 const {db,metadata}=await indexed(id);
 assert.equal((await readMemories()).length,2);
 const {markdownWriteHash,...incomplete}=metadata;
 await db.run('UPDATE memories SET metadata=? WHERE id=?',[JSON.stringify(incomplete),id]);
 await assert.rejects(readMemories(),/ownership/);
 await db.run('UPDATE memories SET metadata=? WHERE id=?',[JSON.stringify(metadata),id]);
 renameSync(filePath(id),filePath('moved'));
 await reconcileMarkdownVault();
 assert.equal((await indexed(id)).metadata.markdownPluginOwned,false);
 await assert.rejects(readMemories(),/ownership/);
 CONFIG.memoryBackend='database';
 await assert.rejects(readMemories(),/ownership/);
 `
  ));

test("guards edits during embedding and refuses foreign vault files", () =>
  scenario(
    setup +
      `
 await applyMemory(null,sample);
 const next=structuredClone(sample); next.data.content='New body';
 const file=filePath(sample.id);
 const old=readFileSync(file,'utf8');
 embeddingService.embedWithTimeout=async()=>{writeFileSync(file,old+' user edit');return new Float32Array([1,0]);};
 await assert.rejects(applyMemory(sample,next),/Stale/);
 assert.equal(readFileSync(file,'utf8'),old+' user edit');
 writeFileSync(file,old);assert.deepEqual(await readMemories(),[sample]);
 writeFileSync(filePath('other'),'personal');
 await assert.rejects(applyMemory(null,{...sample,id:'other'}));
 assert.equal(readFileSync(filePath('other'),'utf8'),'personal');
 `
  ));

test("a project restored before checkout is discoverable without changing existing local tags", () =>
  scenario(
    setup +
      `
 CONFIG.memoryBackend='database';
 const {getProjectTagInfo}=await import(${JSON.stringify(new URL("../../src/memory/tags.ts", import.meta.url).href)});
 const {portableProjectId}=await import(${JSON.stringify(new URL("../../src/backup/memory-identity.ts", import.meta.url).href)});
 const {mkdirSync}=await import('node:fs');
 const dir=join(baseDir,'checkout');mkdirSync(dir);
 const local=getProjectTagInfo(dir);
 const key=portableProjectId('https://example.invalid/team/project.git');
 assert.equal(portableProjectId(undefined),undefined);
 assert.equal(portableProjectId('/local/path'),undefined);
 assert.equal(portableProjectId('file:///local/path'),undefined);
 assert.equal(portableProjectId('C:/local/path'),undefined);
 const project={...sample,data:{...sample.data,scope:'project',projectId:key,projectName:'checkout'}};
 await applyMemory(null,project);
 assert.equal(getProjectTagInfo(dir).tag,local.tag);
 mkdirSync(join(dir,'.git','objects'),{recursive:true});mkdirSync(join(dir,'.git','refs'),{recursive:true});
 writeFileSync(join(dir,'.git','HEAD'),'ref: refs/heads/main\\n');
 writeFileSync(join(dir,'.git','config'),'[remote "origin"]\\n url = git@example.invalid:team/project.git\\n');
 assert.equal(getProjectTagInfo(dir).tag,'opencode_project_'+key);
 assert.deepEqual(await readMemories(),[project]);
 const {createHash}=await import('node:crypto');
 const {getProjectIdentity}=await import(${JSON.stringify(new URL("../../src/memory/tags.ts", import.meta.url).href)});
 const historical=createHash('sha256').update(getProjectIdentity(dir)).digest('hex').slice(0,16);
 await tursoShardManager.createShard('project',historical,0);
 assert.equal(getProjectTagInfo(dir).tag,'opencode_project_'+historical);
 assert.equal(portableProjectId('https://user:token@EXAMPLE.invalid/group/repo.git?token=abc'),portableProjectId('git@example.invalid:group/repo'));
 assert.notEqual(portableProjectId('https://example.invalid/team/repo.git'),portableProjectId('git@example.invalid:group/repo'));
 `
  ));

test("checks the full database snapshot after embedding even when updated_at is unchanged", () =>
  scenario(
    setup +
      `
 CONFIG.memoryBackend='database';
 await applyMemory(null,sample);
 const [shard]=await tursoShardManager.getAllShards('user','');
 const db=await tursoConnectionManager.getConnection(shard.dbPath);
 embeddingService.embedWithTimeout=async()=>{await tursoVectorSearch.unpinMemory(db,sample.id);return new Float32Array([1,0]);};
 const next=structuredClone(sample);next.data.content='Another version';
 await assert.rejects(applyMemory(sample,next),/Stale/);
 sample.data.isPinned=false;assert.deepEqual(await readMemories(),[sample]);
 `
  ));

test("ignores personal notes, even with plugin-like frontmatter, and refuses writes to them", () =>
  scenario(
    setup +
      `
 const {mkdirSync}=await import('node:fs');mkdirSync(CONFIG.markdownPath,{recursive:true});
 const personal=filePath('notes');writeFileSync(personal,'Personal notes');
 const other=filePath(sample.id);writeFileSync(other,'---\\nid: "mem_test"\\nsource: "manual"\\n---\\nPrivate');
 assert.deepEqual(await readMemories(),[]);
 await assert.rejects(applyMemory(null,sample));
 assert.equal((await reconcileMarkdownVault()).upserted,2);
 assert.deepEqual(await readMemories(),[]);
 await assert.rejects(applyMemory(sample,null),/unowned/);
 await assert.rejects(applyMemory(null,sample),/unowned/);
 assert.equal(readFileSync(personal,'utf8'),'Personal notes');
 assert.match(readFileSync(other,'utf8'),/Private/);
 CONFIG.memoryBackend='database';assert.deepEqual(await readMemories(),[]);
 `
  ));

test("same-name projects without portable remotes stay in their own local scope", () =>
  scenario(
    setup +
      `
 CONFIG.memoryBackend='database';
 for(const hash of ['1111111111111111','2222222222222222']){
   const projectTag='opencode_project_'+hash;
   const added=await memoryClient.addMemory('local '+hash,projectTag,{projectName:'same',projectPath:'/tmp/'+hash+'/same'});
   assert.equal(added.success,true);
 }
 const entries=await readMemories();assert.deepEqual(entries.map(e=>e.data.projectId).sort(),['1111111111111111','2222222222222222']);
 for(const e of entries){const copy={...e,id:'copy_'+e.id};await applyMemory(null,copy);assert.equal((await indexed(copy.id)).row.container_tag,'opencode_project_'+e.data.projectId);}
 `
  ));

test("Markdown inserts and updates retain exact content and metadata after reconciliation", () =>
  scenario(
    setup +
      `
 const project={...sample,data:{...sample.data,scope:'project',projectId:'1234567890abcdef',displayName:'Project note',content:'  first body  ',metadata:{...initialCapture,nested:{count:3}}}};
 await applyMemory(null,project);
 assert.equal((await reconcileMarkdownVault()).unchanged,1);
 assert.deepEqual(await readMemories(),[project]);
 const updated=structuredClone(project);updated.data.metadata.title='New title';updated.data.metadata.source='import';updated.data.content='\\nNew body\\n';updated.data.metadata.nested.count=4;
 await applyMemory(project,updated);
 assert.equal((await reconcileMarkdownVault()).unchanged,1);
 assert.deepEqual(await readMemories(),[updated]);
 const {db,metadata}=await indexed(updated.id);
 assert.equal(metadata.nested.count,4);
 await tursoVectorSearch.softDeleteVector(db,updated.id);
 assert.deepEqual(await readMemories(),[]);
 await assert.rejects(applyMemory(updated,null),/Stale/);
 await assert.rejects(applyMemory(null,updated),/Stale/);
 assert.equal(existsSync(filePath(updated.id)),true);
 await db.run('DELETE FROM memories WHERE id=?',[updated.id]);
 const {retirePurgedMarkdown}=await import(${JSON.stringify(new URL("../../src/storage/markdown/purge.ts", import.meta.url).href)});
 retirePurgedMarkdown(updated.id,metadata);
 assert.equal(existsSync(filePath(updated.id)),false);
 await assert.rejects(applyMemory(null,updated),/purged/);
 assert.deepEqual(await readMemories(),[]);
 `
  ));

test("refuses an unindexed ID at a different path and rolls back a purge during embedding", () =>
  scenario(
    setup +
      `
 const {mkdirSync,unlinkSync}=await import('node:fs');mkdirSync(CONFIG.markdownPath,{recursive:true});
 const personal=filePath('journal');
 writeFileSync(personal,'---\\nid: "mem_test"\\n---\\nDo not replace');
 await assert.rejects(applyMemory(null,sample),/already exists/);
 assert.equal(existsSync(filePath(sample.id)),false);
 assert.deepEqual(await readMemories(),[]);
 unlinkSync(personal);
 await applyMemory(null,sample);
 const original=readFileSync(filePath(sample.id),'utf8');
 const {retirePurgedMarkdown}=await import(${JSON.stringify(new URL("../../src/storage/markdown/purge.ts", import.meta.url).href)});
 const {contentHash}=await import(${JSON.stringify(new URL("../../src/storage/markdown/document.ts", import.meta.url).href)});
 const next=structuredClone(sample);next.data.content='Retired version';
 embeddingService.embedWithTimeout=async()=>{
   retirePurgedMarkdown(sample.id,{markdownRelPath:'old.md',markdownPluginOwned:false,markdownContentHash:contentHash(original.replace('Portable fact','Retired version'))});
   return new Float32Array([1,0]);
 };
 await assert.rejects(applyMemory(sample,next),/purged/);
 assert.deepEqual(await readMemories(),[sample]);
 assert.equal(readFileSync(filePath(sample.id),'utf8'),original);
 `
  ));
