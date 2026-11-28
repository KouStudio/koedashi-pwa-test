/* Additive project catalog. Existing v1 audio databases are never renamed or cleared. */
(function(root){
'use strict';
const S=root.SoraSafe, names=['takes','chunks','edits','meta','scenes','pads'];
const json=value=>JSON.stringify(value,(_key,v)=>v instanceof Blob?{size:v.size,type:v.type}:v);
const nameOf=name=>{if(typeof name!=='string'||!name.trim()||name.trim().length>80)throw Error('プロジェクト名は1〜80文字で入力してください。');return name.trim();};
class Projects{
 constructor(factory=root.indexedDB,catalog='koedashi-projects-v1',legacy='koedashi-local-v1'){this.factory=factory;this.catalog=catalog;this.legacy=legacy;this.current=null;this.db=null;this.ready=this.boot();}
 async boot(){
  this.db=await new Promise((resolve,reject)=>{const r=this.factory.open(this.catalog,1);r.onupgradeneeded=()=>{r.result.createObjectStore('projects',{keyPath:'id'});r.result.createObjectStore('meta',{keyPath:'key'});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('別タブのプロジェクト管理画面を閉じてください。'));});this.db.onversionchange=()=>this.db.close();
  const existing=await this.readCatalog();
  if(!existing.projects.length){
   const source=await new root.KoedashiData.PadStore(this.factory,this.legacy).open();let counts;try{counts=await this.validate(source);}finally{source.close();}
   await this.tx('readwrite',(tx,set)=>{const t=tx.objectStore('projects'),r=t.count();r.onsuccess=()=>{if(r.result)return;const now=Date.now();t.add({id:'legacy',name:'以前の作業',dbName:this.legacy,created:now,updated:now});tx.objectStore('meta').put({key:'migration-v1',value:{at:now,counts,method:'existing-database-reference'}});tx.objectStore('meta').put({key:'active',value:'legacy'});};});
  }
  const state=await this.readCatalog();this.current=state.projects.find(p=>p.id===state.active&&!p.archived)||state.projects.find(p=>!p.archived);
  if(!this.current)throw Error('使用可能なプロジェクトがありません。保存領域は初期化していません。');const check=await this.existing(this.current.dbName);check.close();return this;
 }
 tx(mode,fn){return new Promise((resolve,reject)=>{const tx=this.db.transaction(['projects','meta'],mode);let result;tx.oncomplete=()=>resolve(result);tx.onabort=()=>reject(tx.error||Error('プロジェクト管理の保存を中断しました。'));tx.onerror=()=>{};try{fn(tx,v=>result=v);}catch(e){tx.abort();reject(e);}});}
 readCatalog(){return this.tx('readonly',(tx,set)=>{const p=tx.objectStore('projects').getAll(),a=tx.objectStore('meta').get('active');let n=0;const done=()=>{if(++n===2)set({projects:p.result,active:a.result?.value});};p.onsuccess=a.onsuccess=done;});}
 owns(dbName){return dbName===this.current?.dbName||dbName.startsWith('koedashi-project-audio-');}
 async validate(store){
  const snapshot=await store.transaction(names,'readonly',(tx,set)=>{const data={};let n=0;for(const name of names){const r=tx.objectStore(name).getAll();r.onsuccess=()=>{data[name]=r.result;if(++n===names.length)set(data);};}});
  const takes=new Set(snapshot.takes.map(t=>t.id)),scenes=new Set(snapshot.scenes.map(s=>s.id));
  for(const row of snapshot.takes){const chunks=snapshot.chunks.filter(c=>c.takeId===row.id).sort((a,b)=>a.index-b.index);if(chunks.length!==row.chunkCount||chunks.some((c,i)=>c.index!==i||!(c.blob instanceof Blob)||c.blob.size!==c.size)||chunks.reduce((n,c)=>n+c.size,0)!==row.bytes)throw Error('素材「'+row.name+'」の保存件数・容量が一致しません。移行・切替を中断し元データを保持しました。');}
  for(const edit of snapshot.edits){if(!takes.has(edit.takeId))throw Error('編集元の素材が見つかりません。元データを保持しました。');S.PCM.validate(edit);}
  for(const pad of snapshot.pads){if(!scenes.has(pad.sceneId))throw Error('パッドのシーン参照が一致しません。元データを保持しました。');S.PCM.validate(pad.original);if(pad.edit)S.PCM.validate(pad.edit);}
  // sourceTakeId is provenance only: a pad owns its original PCM, even after source deletion.
  return {takes:snapshot.takes.length,scenes:snapshot.scenes.length,pads:snapshot.pads.length,chunks:snapshot.chunks.length,edits:snapshot.edits.length};
 }
 async existing(dbName){const store=new S.Store(this.factory,dbName);store.db=await new Promise((resolve,reject)=>{const r=this.factory.open(dbName);let absent=false;r.onupgradeneeded=()=>{absent=true;r.transaction.abort();};r.onerror=()=>reject(absent?Error('保存領域「'+dbName+'」が見つかりません。空データを作り直さず停止しました。バックアップを確認してください。'):r.error);r.onsuccess=()=>resolve(r.result);r.onblocked=()=>reject(Error('保存領域を確認できません。別タブを閉じてください。'));});if(names.some(n=>!store.db.objectStoreNames.contains(n))){store.close();throw Error('プロジェクトの保存構造が一致しません。既存データを保持しました。');}store.db.onversionchange=()=>store.close();return store;}
 async list(){await this.ready;const {projects}=await this.readCatalog();for(const p of projects){let s;try{s=await this.existing(p.dbName);p.stats=await s.transaction(['takes','scenes','pads','meta'],'readonly',(tx,set)=>{const data={};let n=0;for(const table of ['takes','scenes','pads']){const r=tx.objectStore(table).count();r.onsuccess=()=>{data[table]=r.result;done();};}const r=tx.objectStore('meta').get('project-updated');r.onsuccess=()=>{data.updated=r.result?.value||p.updated;done();};function done(){if(++n===4)set(data);}});p.updated=Math.max(p.updated,p.stats.updated);}catch(e){p.error=e.message;p.stats={takes:'?',scenes:'?',pads:'?'};}finally{s?.close();}}return projects.sort((a,b)=>b.updated-a.updated);}
 async discardProvisional(dbName){await new Promise(resolve=>{const r=this.factory.deleteDatabase(dbName);r.onsuccess=r.onerror=r.onblocked=()=>resolve();});}
 async register(project){await this.tx('readwrite',tx=>tx.objectStore('projects').add(project));return project;}
 async create(name){await this.ready;const now=Date.now(),id=S.uid(),project={id,name:nameOf(name),dbName:'koedashi-project-audio-'+id,created:now,updated:now};const store=await new root.KoedashiData.PadStore(this.factory,project.dbName).open();try{await store.ensureScene();await store.saveLayout({mode:'record',sceneId:(await store.layout()).scenes[0].id,editingPadId:null});await this.validate(store);await this.register(project);}catch(e){store.close();await this.discardProvisional(project.dbName);throw e;}finally{store.close();}return project;}
 async rename(id,name){await this.ready;name=nameOf(name);await this.tx('readwrite',(tx)=>{const t=tx.objectStore('projects'),r=t.get(id);r.onsuccess=()=>{if(!r.result){tx.abort();return;}t.put({...r.result,name,updated:Date.now()});};});if(this.current.id===id)this.current.name=name;}
 async activate(id){await this.ready;const {projects}=await this.readCatalog(),target=projects.find(p=>p.id===id&&!p.archived);if(!target)throw Error('切替先を確認できません。');const s=await this.existing(target.dbName);try{await this.validate(s);}finally{s.close();}await this.tx('readwrite',tx=>{const r=tx.objectStore('projects').get(id);r.onsuccess=()=>{if(!r.result||r.result.archived){tx.abort();return;}tx.objectStore('meta').put({key:'active',value:id});};});return target;}
 async archive(id,archived=true){await this.ready;if(id===this.current.id)throw Error('使用中のプロジェクトは削除できません。別のプロジェクトに切り替えてください。');await this.tx('readwrite',tx=>{const t=tx.objectStore('projects'),r=t.get(id);r.onsuccess=()=>{if(!r.result){tx.abort();return;}t.put({...r.result,archived,updated:Date.now()});};});}
 metadata(){return {name:this.current.name,created:this.current.created};}
 async importParsed(parsed,name,onProgress=()=>{}){
  await this.ready;const now=Date.now(),id=S.uid(),project={id,name:nameOf(name),dbName:'koedashi-project-audio-'+id,created:parsed.project?.created||now,updated:now};
  const s=await new root.KoedashiData.PadStore(this.factory,project.dbName).open();try{const mapping=await s.importBackup({...parsed,deduplicate:true},onProgress);await s.verifyImported(mapping);await s.ensureScene();await this.validate(s);if(parsed.transferSettings)await s.transaction(['meta'],'readwrite',tx=>tx.objectStore('meta').put({key:'project-settings',value:parsed.transferSettings}));await this.register(project);return project;}catch(e){s.close();await this.discardProvisional(project.dbName);throw e;}finally{s.close();}
 }
}
async function dedupKeys(parsed){const takeKeys=new Map(),sceneKeys=new Map();for(const row of parsed.rows)takeKeys.set(row.take.id,'project-import:take:'+await S.hash(new Blob([json(row)])));for(const scene of parsed.scenes||[])sceneKeys.set(scene.id,'project-import:scene:'+await S.hash(new Blob([json({scene,pads:(parsed.pads||[]).filter(p=>p.sceneId===scene.id)})])));return {takeKeys,sceneKeys};}
root.KoedashiProjectData={Projects,json,dedupKeys};if(typeof module!=='undefined')module.exports=root.KoedashiProjectData;
if(root.document){root.KoedashiProjects=new Projects();root.KoedashiProjects.ready.catch(e=>{root.KoedashiDiagnostics?.record('project-migration-failed',{name:e.name,message:e.message});});}
})(globalThis);
