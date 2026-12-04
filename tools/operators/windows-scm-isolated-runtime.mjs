// Isolated SCM test runtime. Built-ins only; never installs into the source checkout.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import { isAuthorizedScmLabBranch } from './scm-lab-path-policy.mjs';

export const serviceSid='S-1-5-80-2399233179-3901739178-3110492099-2767556519-659945569';
/** Control scripts copied beside READY and loaded from attempt/control. Snapshot is source of truth. */
export const ISOLATED_RUNTIME_CONTROL_FILES=Object.freeze([
 'tools/operators/windows-scm-isolated-runtime.mjs',
 'tools/operators/windows-scm-isolated-runtime.ps1',
 'tools/operators/windows-scm-junction-acl.ps1',
 // Imported by windows-scm-isolated-runtime.mjs; must live next to it under control/.
 'tools/operators/scm-lab-path-policy.mjs',
]);
export function must(ok,code){if(!ok)throw Error(code);}
export function inside(root,value){
 const rel=path.relative(path.resolve(root),path.resolve(value));
 return rel!==''&&!rel.split(path.sep).includes('..')&&!path.isAbsolute(rel);
}
export function digest(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
export function digestBytes(bytes){return crypto.createHash('sha256').update(bytes).digest('hex');}
export function controlBasename(relativePath){return path.posix.basename(relativePath.split(path.sep).join('/'));}
export function noLinks(value){
 let cursor=path.resolve(value);
 while(true){
  must(!fs.lstatSync(cursor).isSymbolicLink(),'RUNTIME_ANCESTOR_REPARSE');
  const next=path.dirname(cursor);if(next===cursor)break;cursor=next;
 }
}
export function writeNew(file,data){fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});}
export function event(attempt,state,detail={}){
 const dir=path.join(attempt,'journal');fs.mkdirSync(dir,{recursive:true});
 const number=fs.readdirSync(dir).length+1;
 writeNew(path.join(dir,String(number).padStart(6,'0')+'-'+state+'.json'),
  {schema:1,state,time:new Date().toISOString(),...detail});
}
export function inventory(root){
 noLinks(root);
 const rows=[];
 function walk(dir){
  for(const name of fs.readdirSync(dir).sort()){
   const file=path.join(dir,name),stat=fs.lstatSync(file);
   const relative=path.relative(root,file).split(path.sep).join('/');
   if(stat.isSymbolicLink()){
    const target=fs.realpathSync.native(file);
    must(inside(root,target),'RUNTIME_EXTERNAL_OR_DANGLING_LINK');
    // The lexical target must also stay inside; reject an external hop back in.
    const lexical=path.resolve(path.dirname(file),fs.readlinkSync(file));
    must(inside(root,lexical),'RUNTIME_EXTERNAL_LINK_HOP');
    noLinks(target);
    rows.push({path:relative,type:'link',target:path.relative(root,target).split(path.sep).join('/'),linkText:path.relative(root,lexical).split(path.sep).join('/')});
   }else if(stat.isDirectory()){
    rows.push({path:relative,type:'directory'});walk(file);
   }else{
    must(stat.isFile()&&stat.nlink===1,'RUNTIME_SPECIAL_OR_SHARED_FILE');
    rows.push({path:relative,type:'file',size:stat.size,sha256:digest(file)});
   }
  }
 }
 walk(root);return rows;
}
// PS 5.1 Get-Acl/Set-Acl need \\?\ for paths near MAX_PATH. Lab roots under
// C:\CamachoPosScmLab\<32hex>\runtimes\<32hex>\payload plus pnpm virtual-store
// (max-length 32) still reach ~280 with packages such as @opentelemetry/*.
// Keep a hard ceiling, but allow the observed lab envelope; RuntimeWin32Path
// in windows-scm-isolated-runtime.ps1 prefixes \\?\ before ACL sealing.
export const ACL_PATH_LENGTH_LIMIT=320;
export function assertAclPathLengths(root,files){
 must(files.every(file=>path.join(root,file.path).length<ACL_PATH_LENGTH_LIMIT),'RUNTIME_PATH_TOO_LONG_FOR_PS51');
}
export function verifyTree(root,expected){
 const actual=inventory(root);
 must(JSON.stringify(actual)===JSON.stringify(expected),'RUNTIME_MANIFEST_MISMATCH');
 return actual;
}
export function command(exe,args,cwd,log,env=process.env){
 const result=spawnSync(exe,args,{cwd,env,encoding:'utf8',windowsHide:true,
  shell:false,timeout:600_000,maxBuffer:32*1024*1024});
 if(log)fs.writeFileSync(log,(result.stdout||'')+'\n'+(result.stderr||''),{flag:'wx'});
 must(!result.error&&result.status===0,'RUNTIME_COMMAND_FAILED:'+path.basename(log||exe));
 return (result.stdout||'').trim();
}
export function sterileEnvironment(attempt,role='operator'){
 const env={...process.env};
 for(const key of Object.keys(env)){
  if(/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|CAMACHO_SCM_|POS_|npm_config_|PNPM_)/i.test(key))delete env[key];
 }
 const work=path.join(attempt,'work',role);
 return {...env,TEMP:work,TMP:work,TMPDIR:work,CI:'true',
  COREPACK_HOME:path.join(attempt,'downloads','corepack'),
  ELECTRON_CACHE:path.join(attempt,'downloads','electron')};
}
function packageAt(importer,name){
 let dir=importer;
 while(true){
  const candidate=path.join(dir,'node_modules',name,'package.json');
  if(fs.existsSync(candidate))return fs.realpathSync.native(path.dirname(candidate));
  const up=path.dirname(dir);if(up===dir)return null;dir=up;
 }
}
export function dependencyGraph(payload){
 // Inventory whole packages, including dynamic chunks, workers, JSON and WASM.
 const store=path.join(payload,'node_modules','.pnpm'),packages=[],edges=[],roots=[];
 for(const virtual of fs.readdirSync(store,{withFileTypes:true})){
  if(!virtual.isDirectory()||virtual.name==='node_modules')continue;
  const nm=path.join(store,virtual.name,'node_modules');
  if(!fs.existsSync(nm))continue;
  for(const entry of fs.readdirSync(nm,{withFileTypes:true})){
   if(entry.isSymbolicLink())continue;
   const candidates=entry.name.startsWith('@')?fs.readdirSync(path.join(nm,entry.name))
    .map(name=>path.join(nm,entry.name,name)):[path.join(nm,entry.name)];
   for(const root of candidates){
    if(!fs.lstatSync(root).isSymbolicLink()&&fs.existsSync(path.join(root,'package.json')))roots.push([root,false]);
   }
  }
 }
 // Audit workspace resolution too: an absent local dependency must not fall
 // back to node_modules of a parent directory outside the snapshot.
 const workspaces=new Map();
 for(const parent of ['apps','packages']){
  const base=path.join(payload,parent);if(!fs.existsSync(base))continue;
  for(const name of fs.readdirSync(base)){
   const root=path.join(base,name),file=path.join(root,'package.json');
   if(fs.existsSync(file)){
    const p=JSON.parse(fs.readFileSync(file,'utf8'));workspaces.set(p.name,{root,manifest:p});
   }
  }
 }
 const queue=['@pos-platform/pos-local-service','@pos-platform/pos-desktop'],seen=new Set();
 while(queue.length){
  const name=queue.pop(),workspace=workspaces.get(name);if(!workspace||seen.has(name))continue;
  seen.add(name);roots.push([workspace.root,true]);
  for(const section of ['dependencies','devDependencies','optionalDependencies']){
   for(const [dependency,range]of Object.entries(workspace.manifest[section]||{})){
    if(range.startsWith('workspace:')){
     must(workspaces.has(dependency),'RUNTIME_WORKSPACE_MISSING:'+dependency);queue.push(dependency);
    }
   }
  }
 }
 for(const [root,workspace]of roots){
  const p=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
  packages.push({name:p.name,version:p.version,workspace,path:path.relative(payload,root),
   os:p.os,cpu:p.cpu,engines:p.engines,exports:p.exports,scripts:p.scripts});
  const sections=['dependencies','optionalDependencies','peerDependencies',...(workspace?['devDependencies']:[])];
  for(const section of sections){
   for(const name of Object.keys(p[section]||{})){
    const target=packageAt(root,name);
    const optional=section==='optionalDependencies'||(section==='peerDependencies'&&p.peerDependenciesMeta?.[name]?.optional===true);
    must(target||optional,'RUNTIME_REQUIRED_DEPENDENCY_MISSING:'+p.name+':'+name);
    if(target)must(inside(payload,target),'RUNTIME_DEPENDENCY_OUTSIDE_PAYLOAD');
    edges.push({from:p.name,section,name,optional,target:target?path.relative(payload,target):null});
   }
  }
 }
 return {packages,edges,nativeFiles:inventory(payload).filter(f=>f.type==='file'&&/\.(node|exe|dll|wasm)$/i.test(f.path))};
}
export function planSource(repo){
 noLinks(repo);
 const git=(...args)=>command('git',['-C',repo,...args],repo);
 must(isAuthorizedScmLabBranch(git('branch','--show-current')),'RUNTIME_WRONG_BRANCH');
 must(git('status','--porcelain')==='','RUNTIME_DIRTY_CHECKOUT');
 const commit=git('rev-parse','HEAD');
 const modes=git('ls-tree','-r',commit);
 must(!/^120000 /m.test(modes),'RUNTIME_TRACKED_SYMLINK_REJECTED');
 const manifest=JSON.parse(fs.readFileSync(path.join(repo,'package.json'),'utf8'));
 must(process.arch==='x64','RUNTIME_NODE_X64_REQUIRED');
 must(manifest.packageManager==='pnpm@9.15.0','RUNTIME_PNPM_VERSION_UNREVIEWED');
 const locked=spawnSync('git',['-C',repo,'show',commit+':pnpm-lock.yaml'],{shell:false,windowsHide:true});
 must(locked.status===0&&!locked.error,'RUNTIME_LOCK_BLOB_MISSING');
 return {commit,lockSha256:crypto.createHash('sha256').update(locked.stdout).digest('hex'),
  node:process.version,arch:process.arch,platform:process.platform,packageManager:manifest.packageManager};
}
export function installationSteps(payload,attempt,pnpm){
 const store=path.join(attempt,'store');
 return [
  [process.execPath,[pnpm,'--version']],
  [process.execPath,[pnpm,'install','--frozen-lockfile','--ignore-scripts',
   '--filter','@pos-platform/pos-local-service...','--filter','@pos-platform/pos-desktop...',
   '--store-dir',store,'--package-import-method=copy','--config.side-effects-cache=false',
   '--config.virtual-store-dir-max-length=32']]
 ];
}
function fileInPackage(payload,importer,name,relative){
 const root=packageAt(path.join(payload,importer),name);
 must(root&&inside(payload,root),'RUNTIME_PACKAGE_MISSING:'+name);
 const file=path.join(root,relative);
 must(fs.existsSync(file),'RUNTIME_PACKAGE_FILE_MISSING:'+name+':'+relative);
 return file;
}
export function smoke(attempt,runtime='NODE',probe=false){
 must(['NODE','ELECTRON'].includes(runtime),'RUNTIME_SMOKE_RUNTIME_REJECTED');
 const payload=path.join(attempt,'payload'),env=sterileEnvironment(attempt,probe?'service':'operator');
 const work=path.join(attempt,'work',probe?'service':'operator');
 const node=path.join(payload,'.scm-runtime','node.exe');
 const vitest=fileInPackage(payload,'apps/pos-local-service','vitest','vitest.mjs');
 const executable=runtime==='NODE'?node:fileInPackage(payload,'apps/pos-desktop','electron','dist/electron.exe');
 if(runtime==='ELECTRON')env.ELECTRON_RUN_AS_NODE='1';
 const id=crypto.randomUUID(),log=path.join(work,'smoke-'+id+'.log');
 // No SCM, DPAPI, enrollment or valid native listen/connect operations here.
 const nativeCode=[
  "const {createRequire}=require('node:module');const req=createRequire(process.argv[1]);",
  runtime==='NODE'?"const DB=req('better-sqlite3');const db=new DB(':memory:');db.close();":"",
  "const pipe=req(process.argv[2]);for(const key of ['listen','accept','connect','adopt','release','recheck','stop'])if(typeof pipe[key]!=='function')throw Error('NATIVE_API_MISSING');"
 ].join('');
 command(executable,['-e',nativeCode,path.join(payload,'apps/pos-local-service/package.json'),
  path.join(payload,'.scm-runtime/camacho_windows_pipe.node')],payload,log,env);
 const report=path.join(work,'smoke-'+id+'.json');
 command(executable,[vitest,'run','--root',path.join(payload,'apps/pos-local-service'),
  '--config',path.join(payload,'.scm-runtime',probe?'vitest.config.mjs':'vitest-operator.config.mjs'),'--configLoader','native',
  'tests/windows-scm-physical.test.ts','tests/windows-scm-enrollment.operator.test.ts',
  '--no-file-parallelism','--reporter=json','--outputFile='+report],
 payload,path.join(work,'vitest-'+id+'.log'),env);
 const data=JSON.parse(fs.readFileSync(report,'utf8'));
 must(data.numTotalTests===2&&data.numPendingTests===2&&data.numFailedTests===0&&data.numPassedTests===0,
  'RUNTIME_SMOKE_MUST_SKIP_PHYSICAL_AND_ENROLLMENT');
 return {runtime,probe,status:'DEPENDENCY_LOAD_ONLY',report};
}
/** Bytes as produced by `git archive` for one tracked path (export filters applied). */
export function readGitArchiveFile(repo,commit,relativePath){
 const posix=relativePath.split(path.sep).join('/');
 const packed=spawnSync('git',['-C',repo,'-c','core.autocrlf=false','-c','core.eol=lf',
  'archive','--format=tar',commit,posix],{shell:false,windowsHide:true,maxBuffer:32*1024*1024});
 must(!packed.error&&packed.status===0&&packed.stdout&&packed.stdout.length>0,
  'RUNTIME_ARCHIVE_CONTROL_MISSING:'+posix);
 return extractTarMember(packed.stdout,posix);
}
export function extractTarMember(tarBytes,posixPath){
 const buf=Buffer.isBuffer(tarBytes)?tarBytes:Buffer.from(tarBytes);
 for(let offset=0;offset+512<=buf.length;){
  const header=buf.subarray(offset,offset+512);
  if(header.every((b)=>b===0))break;
  const name=header.subarray(0,100).toString('utf8').replace(/\0+$/,'');
  const prefix=header.subarray(345,500).toString('utf8').replace(/\0+$/,'');
  const full=prefix?`${prefix}/${name}`:name;
  const sizeText=header.subarray(124,136).toString('utf8').replace(/\0+$/,'').trim();
  const size=parseInt(sizeText,8)||0;
  const dataOffset=offset+512;
  const next=dataOffset+Math.ceil(size/512)*512;
  if(full===posixPath||full.replace(/^\.\//,'')===posixPath){
   must(size>0,'RUNTIME_ARCHIVE_CONTROL_EMPTY:'+posixPath);
   return buf.subarray(dataOffset,dataOffset+size);
  }
  offset=next;
 }
 throw Error('RUNTIME_ARCHIVE_CONTROL_MISSING:'+posixPath);
}
/** Index/blob id after clean filters — compares operator working tree to HEAD without raw CRLF false negatives. */
export function gitCleanHashObject(repo,relativePath,filePath){
 const posix=relativePath.split(path.sep).join('/');
 const result=spawnSync('git',['-C',repo,'hash-object','--path',posix,filePath],
  {encoding:'utf8',shell:false,windowsHide:true});
 must(!result.error&&result.status===0&&/^[0-9a-f]{40}$/.test((result.stdout||'').trim()),
  'RUNTIME_CONTROL_HASHOBJECT_FAILED:'+posix);
 return result.stdout.trim();
}
export function gitRevParseBlob(repo,commit,relativePath){
 const posix=relativePath.split(path.sep).join('/');
 const result=spawnSync('git',['-C',repo,'rev-parse',`${commit}:${posix}`],
  {encoding:'utf8',shell:false,windowsHide:true});
 must(!result.error&&result.status===0&&/^[0-9a-f]{40}$/.test((result.stdout||'').trim()),
  'RUNTIME_CONTROL_BLOB_MISSING:'+posix);
 return result.stdout.trim();
}
/**
 * After bulk `git archive | tar -xf`, force every required control into payload
 * from a per-path `git archive` member. Windows bsdtar has omitted members from
 * large ustar extracts while leaving neighbouring tools/operators files intact;
 * per-path rematerialization makes the payload match the commit tree.
 */
export function rematerializePayloadControlsFromGitArchive(repo,commit,payload){
 const report=[];
 for(const relative of ISOLATED_RUNTIME_CONTROL_FILES){
  const posix=relative.split(path.sep).join('/');
  const payloadFile=path.join(payload,...posix.split('/'));
  const archived=readGitArchiveFile(repo,commit,posix);
  fs.mkdirSync(path.dirname(payloadFile),{recursive:true});
  const before=fs.existsSync(payloadFile)?digest(payloadFile):null;
  fs.writeFileSync(payloadFile,archived);
  const after=digest(payloadFile);
  must(after===digestBytes(archived),'RUNTIME_CONTROL_PAYLOAD_ARCHIVE_MISMATCH:'+posix);
  report.push({path:posix,before,after,restored:before!==after});
 }
 return Object.freeze(report);
}
/**
 * Ensure every isolated-runtime control is in the git archive export and payload,
 * that the operator scripts match HEAD after clean filters, then copy snapshot
 * bytes into attempt/control (never CRLF working-tree bytes).
 */
export function assertAndMaterializeIsolatedRuntimeControls(repo,attempt,operatorDir=path.dirname(fileURLToPath(import.meta.url))){
 const commit=command('git',['-C',repo,'rev-parse','HEAD'],repo);
 const payload=path.join(attempt,'payload');
 const control=path.join(attempt,'control');
 fs.mkdirSync(control,{recursive:true});
 rematerializePayloadControlsFromGitArchive(repo,commit,payload);
 const pending=[];
 for(const relative of ISOLATED_RUNTIME_CONTROL_FILES){
  const posix=relative.split(path.sep).join('/');
  const base=controlBasename(posix);
  const payloadFile=path.join(payload,...posix.split('/'));
  const operatorFile=path.join(operatorDir,base);
  must(fs.existsSync(payloadFile),'RUNTIME_CONTROL_NOT_IN_PAYLOAD:'+posix);
  must(fs.existsSync(operatorFile),'RUNTIME_CONTROL_OPERATOR_MISSING:'+posix);
  const archived=readGitArchiveFile(repo,commit,posix);
  const payloadBytes=fs.readFileSync(payloadFile);
  must(digestBytes(payloadBytes)===digestBytes(archived),'RUNTIME_CONTROL_PAYLOAD_ARCHIVE_MISMATCH:'+posix);
  must(gitCleanHashObject(repo,posix,operatorFile)===gitRevParseBlob(repo,commit,posix),
   'RUNTIME_CONTROL_OPERATOR_BLOB_MISMATCH:'+posix);
  pending.push({posix,base,archived});
 }
 const materialized=[];
 for(const item of pending){
  const destination=path.join(control,item.base);
  fs.writeFileSync(destination,item.archived,{flag:'wx'});
  must(digest(destination)===digestBytes(item.archived),'RUNTIME_CONTROL_COPY_MISMATCH:'+item.posix);
  materialized.push({path:item.posix,basename:item.base,sha256:digestBytes(item.archived)});
 }
 return Object.freeze({commit,controls:materialized});
}
/** Real git ls-tree / check-attr / archive / extract probe used by Windows CI. */
export function probeIsolatedRuntimeGitArchive(repo,attempt){
 const commit=command('git',['-C',repo,'rev-parse','HEAD'],repo);
 const payload=path.join(attempt,'payload');
 fs.mkdirSync(payload,{recursive:true});
 const tree=[];
 for(const relative of ISOLATED_RUNTIME_CONTROL_FILES){
  const posix=relative.split(path.sep).join('/');
  const ls=spawnSync('git',['-C',repo,'ls-tree',commit,'--',posix],{encoding:'utf8',windowsHide:true,shell:false});
  must(!ls.error&&ls.status===0&&ls.stdout.includes(posix),'RUNTIME_CONTROL_BLOB_MISSING:'+posix);
  const attr=spawnSync('git',['-C',repo,'check-attr','-a','--',posix],{encoding:'utf8',windowsHide:true,shell:false});
  tree.push({path:posix,lsTree:(ls.stdout||'').trim(),attrs:(attr.stdout||'').trim()});
 }
 const archive=path.join(attempt,'source.tar');
 const packed=spawnSync('git',['-C',repo,'-c','core.autocrlf=false','-c','core.eol=lf','archive','--format=tar',commit],
  {shell:false,windowsHide:true,maxBuffer:128*1024*1024});
 must(!packed.error&&packed.status===0&&packed.stdout?.length,'RUNTIME_ARCHIVE_FAILED');
 fs.writeFileSync(archive,packed.stdout,{flag:'wx'});
 const list=spawnSync('tar',['-tf',archive],{encoding:'utf8',windowsHide:true,shell:false,maxBuffer:32*1024*1024});
 must(!list.error&&list.status===0,'RUNTIME_COMMAND_FAILED:tar-list');
 const members=new Set((list.stdout||'').split(/\r?\n/).map((line)=>line.trim()).filter(Boolean));
 const env=sterileEnvironment(attempt);
 command('tar',['-xf',archive,'-C',payload],attempt,path.join(attempt,'extract.log'),env);
 const afterBulk=[];
 for(const relative of ISOLATED_RUNTIME_CONTROL_FILES){
  const posix=relative.split(path.sep).join('/');
  const payloadFile=path.join(payload,...posix.split('/'));
  afterBulk.push({
   path:posix,
   archivedMember:members.has(posix)||members.has('./'+posix),
   existsAfterBulkTar:fs.existsSync(payloadFile),
  });
 }
 const restored=rematerializePayloadControlsFromGitArchive(repo,commit,payload);
 const afterRestore=ISOLATED_RUNTIME_CONTROL_FILES.map((relative)=>{
  const posix=relative.split(path.sep).join('/');
  return {path:posix,exists:fs.existsSync(path.join(payload,...posix.split('/')))};
 });
 must(afterRestore.every((row)=>row.exists),'RUNTIME_CONTROL_NOT_IN_PAYLOAD');
 // Synthetic clean operator dir from archive bytes (LF), independent of a dirty WT.
 const operatorDir=path.join(attempt,'operator-from-archive');
 fs.mkdirSync(operatorDir,{recursive:true});
 const workingTree=[];
 for(const relative of ISOLATED_RUNTIME_CONTROL_FILES){
  const posix=relative.split(path.sep).join('/');
  const base=controlBasename(posix);
  const archived=readGitArchiveFile(repo,commit,posix);
  fs.writeFileSync(path.join(operatorDir,base),archived,{flag:'wx'});
  const wt=path.join(repo,...posix.split('/'));
  workingTree.push({
   path:posix,
   workingTreeExists:fs.existsSync(wt),
   matchesBlob:fs.existsSync(wt)&&gitCleanHashObject(repo,posix,wt)===gitRevParseBlob(repo,commit,posix),
  });
 }
 const control=assertAndMaterializeIsolatedRuntimeControls(repo,attempt,operatorDir);
 return Object.freeze({
  commit,
  tree,
  tarMemberCount:members.size,
  afterBulk,
  restored,
  workingTree,
  controls:control.controls,
  commercial_ready:false,
  commercial_gate:'SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN',
 });
}
export function stage(repo,attempt,pnpm,addon,addonHash){
 must(path.relative(repo,attempt)!==''&&!inside(repo,attempt)&&!inside(attempt,repo),'RUNTIME_ATTEMPT_OVERLAPS_SOURCE');
 noLinks(attempt);
 const source=planSource(repo),payload=path.join(attempt,'payload');
 const env=sterileEnvironment(attempt);
 must(digest(addon)===addonHash.toLowerCase(),'RUNTIME_ADDON_HASH_MISMATCH');
 noLinks(addon);
 fs.mkdirSync(payload);
 fs.mkdirSync(path.join(attempt,'work','operator'),{recursive:true});
 fs.mkdirSync(path.join(attempt,'work','service'));
 event(attempt,'SNAPSHOT',source);
 const archive=path.join(attempt,'source.tar');
 const packed=spawnSync('git',['-C',repo,'-c','core.autocrlf=false','-c','core.eol=lf','archive','--format=tar',source.commit],
  {shell:false,windowsHide:true,maxBuffer:128*1024*1024});
 must(packed.status===0&&!packed.error,'RUNTIME_ARCHIVE_FAILED');
 fs.writeFileSync(archive,packed.stdout,{flag:'wx'});
 command('tar',['-xf',archive,'-C',payload],attempt,path.join(attempt,'extract.log'),env);
 // Bulk tar on Windows may omit individual ustar members under tools/operators
 // even when `git archive` lists them; rematerialize each control from a
 // per-path archive member before any install/smoke work.
 const afterBulk=ISOLATED_RUNTIME_CONTROL_FILES.map((relative)=>{
  const posix=relative.split(path.sep).join('/');
  return {path:posix,existsAfterBulkTar:fs.existsSync(path.join(payload,...posix.split('/')))};
 });
 writeNew(path.join(attempt,'control-bulk-extract.json'),{
  schema:1,commit:source.commit,afterBulk,
  note:'existsAfterBulkTar=false for a listed archive member is the Windows bulk-tar omission signature',
 });
 rematerializePayloadControlsFromGitArchive(repo,source.commit,payload);
 must(digest(path.join(payload,'pnpm-lock.yaml'))===source.lockSha256,'RUNTIME_LOCK_CHANGED');
 const steps=installationSteps(payload,attempt,pnpm);
 must(command(steps[0][0],steps[0][1],payload,path.join(attempt,'pnpm-version.log'),env)==='9.15.0','RUNTIME_PNPM_MISMATCH');
 event(attempt,'INSTALLING');
 command(steps[1][0],steps[1][1],payload,path.join(attempt,'install.log'),env);
 must(digest(path.join(payload,'pnpm-lock.yaml'))===source.lockSha256,'RUNTIME_LOCK_CHANGED');
 // Only Electron's pinned installer is executed; SQLite 13 needs no install script.
 const electronInstall=fileInPackage(payload,'apps/pos-desktop','electron','install.js');
 command(process.execPath,[electronInstall],path.dirname(electronInstall),path.join(attempt,'electron-install.log'),env);
 const sqliteRoot=packageAt(path.join(payload,'packages/database-sqlite'),'better-sqlite3');
 must(sqliteRoot,'RUNTIME_SQLITE_MISSING');
 // better-sqlite3 13 ships N-API prebuilds in its integrity-pinned package.
 must(fs.existsSync(path.join(sqliteRoot,'prebuilds','win32-x64.node')),'RUNTIME_SQLITE_PREBUILD_MISSING');
 const bin=path.join(payload,'.scm-runtime');fs.mkdirSync(bin);
 fs.copyFileSync(process.execPath,path.join(bin,'node.exe'),fs.constants.COPYFILE_EXCL);
 fs.copyFileSync(addon,path.join(bin,'camacho_windows_pipe.node'),fs.constants.COPYFILE_EXCL);
 must(digest(path.join(bin,'camacho_windows_pipe.node'))===addonHash.toLowerCase(),'RUNTIME_ADDON_COPY_MISMATCH');
 for(const [role,name]of [['service','vitest.config.mjs'],['operator','vitest-operator.config.mjs']]){
  fs.writeFileSync(path.join(bin,name),
   'export default '+JSON.stringify({cacheDir:path.join(attempt,'work',role,'vite-cache'),
    test:{pool:'forks',maxWorkers:1}})+';\n',{flag:'wx'});
 }
 const graph=dependencyGraph(payload);
 writeNew(path.join(attempt,'dependencies.json'),graph);
 event(attempt,'SMOKE_NODE',smoke(attempt));
 event(attempt,'SMOKE_ELECTRON',smoke(attempt,'ELECTRON'));
 const files=inventory(payload);
 assertAclPathLengths(payload,files);
 writeNew(path.join(attempt,'manifest.json'),{schema:2,source,pnpmCliSha256:digest(pnpm),addonHash,files});
 event(attempt,'STAGED',{files:files.length,packages:graph.packages.length});
}
export function runnerCandidates(attempt){
 const lab=path.dirname(path.dirname(attempt));
 const common=[
  "#requires -Version 5.1","$ErrorActionPreference='Stop'","Set-StrictMode -Version Latest",
  "$attempt="+JSON.stringify(attempt).replaceAll('\\\\','\\'),
  "$lab="+JSON.stringify(lab).replaceAll('\\\\','\\'),
  "$id=[Security.Principal.WindowsIdentity]::GetCurrent()",
  "if($id.User.Value -ne '"+serviceSid+"' -or [Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0){throw 'REAL_SCM_SESSION_REQUIRED'}",
  "$node=Join-Path $attempt 'payload\\.scm-runtime\\node.exe'",
  "$checker=Join-Path $attempt 'control\\windows-scm-isolated-runtime.ps1'"
 ];
 const probe=[...common,
  "& powershell.exe -NoProfile -File $checker -Mode Probe -PreferVerifyReceipt -LabRoot $lab -Attempt $attempt -Node $node",
  "exit $LASTEXITCODE"].join('\r\n')+'\r\n';
 const physical=[...common,
  "& powershell.exe -NoProfile -File $checker -Mode Verify -RequireScmProbe -PreferVerifyReceipt -LabRoot $lab -Attempt $attempt -Node $node",
  "if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}",
  "$env:CAMACHO_SCM_PHYSICAL_PROVISION=Join-Path $lab 'service\\service-provision.json'",
  "$env:TEMP=Join-Path $attempt 'work\\service';$env:TMP=$env:TEMP",
  "$repo=Join-Path $attempt 'payload'",
  "& $node (Join-Path $repo 'apps\\pos-local-service\\node_modules\\vitest\\vitest.mjs') run --root (Join-Path $repo 'apps\\pos-local-service') --config (Join-Path $repo '.scm-runtime\\vitest.config.mjs') --configLoader native 'tests/windows-scm-physical.test.ts' --no-file-parallelism --reporter=json ('--outputFile='+(Join-Path $lab 'results\\service-physical.json'))",
  "exit $LASTEXITCODE"].join('\r\n')+'\r\n';
 return {probe,physical};
}
export function verifyStaged(attempt){
 noLinks(attempt);
 const manifest=JSON.parse(fs.readFileSync(path.join(attempt,'manifest.json'),'utf8'));
 must(manifest.schema===2,'RUNTIME_MANIFEST_SCHEMA_REQUIRES_NEW_ATTEMPT');
 verifyTree(path.join(attempt,'payload'),manifest.files);
 return manifest;
}
export function verify(attempt){
 noLinks(attempt);
 must(!fs.readdirSync(attempt).some(name=>name.startsWith('FAILED-')),'RUNTIME_FAILED_ATTEMPT_REJECTED');
 must(fs.existsSync(path.join(attempt,'READY.json')),'RUNTIME_NOT_READY');
 const ready=JSON.parse(fs.readFileSync(path.join(attempt,'READY.json'),'utf8'));
 must(ready.manifestSha256===digest(path.join(attempt,'manifest.json')),'RUNTIME_READY_HASH_MISMATCH');
 return verifyStaged(attempt);
}
export function writeIsolationProbe(payload,existingFile='package.json'){
 const candidate=path.join(payload,'write-probe-'+crypto.randomUUID());
 let denied=false;
 try{const fd=fs.openSync(candidate,'wx');fs.closeSync(fd);}
 catch(error){denied=['EACCES','EPERM'].includes(error.code);}
 must(denied,'RUNTIME_CODE_WRITABLE');
 if(existingFile===null)return;
 // Also open an existing code file for writing without modifying its bytes.
 denied=false;
 try{const fd=fs.openSync(path.join(payload,existingFile),'r+');fs.closeSync(fd);}
 catch(error){denied=['EACCES','EPERM'].includes(error.code);}
 must(denied,'RUNTIME_EXISTING_CODE_WRITABLE');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [mode,...args]=process.argv.slice(2);
 try{
  if(mode==='stage')stage(...args);
  else if(mode==='assert-controls'){
   const result=assertAndMaterializeIsolatedRuntimeControls(args[0],args[1],args[2]?path.resolve(args[2]):undefined);
   console.log(JSON.stringify({
    result:'ISOLATED_RUNTIME_CONTROLS_MATERIALIZED',
    commit:result.commit,
    controls:result.controls,
    commercial_ready:false,
    commercial_gate:'SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN',
   }));
  }
  else if(mode==='probe-archive'){
   const result=probeIsolatedRuntimeGitArchive(args[0],args[1]);
   console.log(JSON.stringify(result,null,2));
   console.log('ISOLATED_RUNTIME_ARCHIVE_PROBE=PASS');
  }
  else if(mode==='runners'){
   const scripts=runnerCandidates(args[0]);
   for(const [kind,body] of Object.entries(scripts))fs.writeFileSync(path.join(args[0],'control','service-'+kind+'-runner.ps1'),body,{flag:'wx'});
  }
  else if(mode==='plan')console.log(JSON.stringify(planSource(args[0])));
  else if(mode==='check-tree'){verifyStaged(args[0]);console.log('ISOLATED_STAGED_TREE=PASS');}
  else if(mode==='verify'){verify(args[0]);console.log('ISOLATED_RUNTIME_HASHES=PASS');}
  else if(mode==='smoke'){verify(args[0]);console.log(JSON.stringify(smoke(args[0],args[1]||'NODE')));}
  else if(mode==='probe'){
   must(process.platform==='win32','WINDOWS_REQUIRED');
   const who=command('whoami.exe',['/user','/fo','csv','/nh'],args[0]);
   must(who.includes(serviceSid),'REAL_SCM_TOKEN_REQUIRED');
   verify(args[0]);writeIsolationProbe(path.join(args[0],'payload'));
   writeIsolationProbe(path.join(args[0],'work','operator'),null);
   const result=smoke(args[0],'NODE',true);
   const receipt={...result,serviceSid,manifestSha256:digest(path.join(args[0],'manifest.json')),timestamp:new Date().toISOString()};
   const file=path.join(args[0],'work','service','scm-probe-'+crypto.randomUUID()+'.json');
   writeNew(file,receipt);console.log('SCM_DEPENDENCY_PROBE='+file);
  }else throw Error('RUNTIME_MODE_REJECTED');
 }catch(error){console.error(error.message);process.exitCode=2;}
}
