/* Deduplication receipts commit with the imported data, never before it. */
(function(root){
'use strict';const S=root.SoraSafe,P=root.KoedashiProjectData,original=S.Store.prototype.importBackup;
function takeMatch(receipt,takes){const live=receipt&&takes.get(receipt.id);return live&&P.json(live)===receipt.signature?live:null;}
function sceneMatch(receipt,scenes,pads,takes){if(!receipt||!Array.isArray(receipt.pads)||!receipt.pads.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>typeof v==='string')))return null;const live=receipt&&scenes.get(receipt.id),items=receipt&&receipt.pads.map(([old,id])=>pads.get(id));return live&&items.every(p=>p&&(!p.sourceTakeId||takes.has(p.sourceTakeId)))&&[...pads.values()].filter(p=>p.sceneId===live.id).length===items.length&&P.json({scene:live,pads:items})===receipt.signature?live:null;}
S.Store.prototype.previewProjectImport=async function(parsed){const keys=await P.dedupKeys(parsed);return this.transaction(['takes','scenes','pads','meta'],'readonly',(tx,set)=>{const data={};let n=0;for(const table of ['takes','scenes','pads','meta']){const r=tx.objectStore(table).getAll();r.onsuccess=()=>{data[table]=r.result;if(++n!==4)return;const takes=new Map(data.takes.map(v=>[v.id,v])),scenes=new Map(data.scenes.map(v=>[v.id,v])),pads=new Map(data.pads.map(v=>[v.id,v])),receipts=new Map(data.meta.map(v=>[v.key,v.value]));let reusedTakes=0,reusedScenes=0,reusedPads=0;for(const row of parsed.rows)if(takeMatch(receipts.get(keys.takeKeys.get(row.take.id)),takes))reusedTakes++;for(const scene of parsed.scenes||[]){const receipt=receipts.get(keys.sceneKeys.get(scene.id));if(sceneMatch(receipt,scenes,pads,takes)){reusedScenes++;reusedPads+=receipt.pads.length;}}set({added:{takes:parsed.rows.length-reusedTakes,scenes:(parsed.scenes||[]).length-reusedScenes,pads:(parsed.pads||[]).length-reusedPads},reused:{takes:reusedTakes,scenes:reusedScenes,pads:reusedPads}});};}});};
S.Store.prototype.importBackup=async function(parsed,onProgress=()=>{}){
 if(!parsed.deduplicate)return original.call(this,parsed,onProgress);
 const keys=await P.dedupKeys(parsed),idMap=new Map(),sceneMap=new Map(),padMap=new Map();let saved=0,total=0;const report=v=>{try{onProgress(v);}catch{}};
 await this.transaction(['takes','chunks','edits','meta','scenes','pads'],'readwrite',(tx,set,abort)=>{
  const data={};let n=0;for(const table of ['takes','scenes','pads','meta']){const r=tx.objectStore(table).getAll();r.onsuccess=()=>{data[table]=r.result;if(++n===4)apply();};}
  function apply(){
   try{
    const takes=new Map(data.takes.map(v=>[v.id,v])),scenes=new Map(data.scenes.map(v=>[v.id,v])),pads=new Map(data.pads.map(v=>[v.id,v])),receipts=new Map(data.meta.map(v=>[v.key,v.value]));const newRows=[],newScenes=[],newPads=[],receiptWrites=[];
    for(const row of parsed.rows){const key=keys.takeKeys.get(row.take.id),receipt=receipts.get(key),live=takeMatch(receipt,takes);if(live){idMap.set(row.take.id,live.id);}else{const id=S.uid();idMap.set(row.take.id,id);const take={...row.take,id,restored:Date.now(),importedAt:Date.now(),importOrder:parsed.rows.indexOf(row)};newRows.push({row,take});receiptWrites.push({key,value:{id,signature:P.json(take)}});}}
    const offset=Math.max(-1,...data.scenes.map(v=>v.order))+1;
    for(const scene of [...(parsed.scenes||[])].sort((a,b)=>a.order-b.order)){
     const key=keys.sceneKeys.get(scene.id),receipt=receipts.get(key);const live=sceneMatch(receipt,scenes,pads,takes);
     const valid=!!live;
     if(valid){sceneMap.set(scene.id,live.id);for(const [old,id]of receipt.pads)padMap.set(old,id);continue;}
     const id=S.uid(),target={...scene,id,updatedAt:Date.now(),order:offset+newScenes.length},targetPads=[];sceneMap.set(scene.id,id);newScenes.push(target);const pairs=[];
     for(const p of (parsed.pads||[]).filter(p=>p.sceneId===scene.id)){const pid=S.uid(),value={...p,id:pid,updatedAt:Date.now(),importedAt:Date.now(),sceneId:id,sourceTakeId:idMap.get(p.sourceTakeId)||null};padMap.set(p.id,pid);pairs.push([p.id,pid]);targetPads.push(value);newPads.push(value);}
     receiptWrites.push({key,value:{id,pads:pairs,signature:P.json({scene:target,pads:targetPads})}});
    }
    if(data.pads.length+newPads.length>256)throw Error('現在のプロジェクトのパッド上限256件を超えます。新しいプロジェクトとして取り込んでください。');
    idMap.sceneMap=sceneMap;idMap.padMap=padMap;idMap.added={takes:newRows.length,scenes:newScenes.length,pads:newPads.length};idMap.skipped={takes:parsed.rows.length-newRows.length,scenes:(parsed.scenes||[]).length-newScenes.length,pads:(parsed.pads||[]).length-newPads.length};
    const changed=newRows.length||newScenes.length||newPads.length;total=newRows.reduce((n,{row})=>n+1+row.chunks.length+(row.edit?1:0),0)+newScenes.length+newPads.length+receiptWrites.length+(changed?1+(parsed.layout?1:0):0);
    function write(table,method,value){const r=tx.objectStore(table)[method](value);r.addEventListener('success',()=>{saved++;report({stage:'重複を確認して保存',doneFiles:saved,totalFiles:total});});}
    for(const {row,take}of newRows){write('takes','add',take);for(const c of row.chunks)write('chunks','add',{...c,takeId:take.id});if(row.edit)write('edits','add',{...row.edit,takeId:take.id});}
    for(const scene of newScenes)write('scenes','add',scene);for(const pad of newPads)write('pads','add',pad);for(const receipt of receiptWrites)write('meta','put',receipt);
    if(changed){write('meta','put',{key:'selection',value:idMap.get(parsed.selected)||null});if(parsed.layout)write('meta','put',{key:'pad-layout',value:{...parsed.layout,sceneId:sceneMap.get(parsed.layout.sceneId)||null,editingPadId:padMap.get(parsed.layout.editingPadId)||null}});}
    set(idMap);
   }catch(e){abort(e);}
  }
 });report({stage:'保存確定・重複照合完了',doneFiles:total,totalFiles:total});return idMap;
};
})(globalThis);
