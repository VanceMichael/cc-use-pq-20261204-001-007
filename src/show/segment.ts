
import {check,choice,distinct,find,key,keys,list,shape,string} from '../domain/input.js';
import {note,type Context,type State,type Turn} from '../domain/model.js';
import {fingerprint} from '../store/json.js';
import {activeElsewhere} from './presence.js';
import {pendingCues} from './readiness.js';

export interface SegmentProgress {
  cue:string;
  step:string;
}

export interface SegmentHandover {
  id:string;
  slot:string;
  state:'pending'|'confirmed'|'superseded';
  scopes:string[];
  offeredBy:string;
  offeredAt:number;
  reason:string;
  receiver:string|null;
  confirmedAt:number|null;
  outgoingProgress:SegmentProgress[];
  incomingProgress:SegmentProgress[]|null;
  deltaHash:string;
}

export function segmentForTurn(s:State,slot:string):SegmentHandover[] {
  return s.segmentHandovers.filter(h=>h.slot===slot);
}

export function confirmedReceivers(s:State,slot:string):Set<string> {
  return new Set(segmentForTurn(s,slot)
    .filter(h=>h.state==='confirmed').map(h=>h.receiver!));
}

/** 已确认分段覆盖的提示，移交成立后原操作员不得再确认同一口令。 */
export function confirmedScopes(s:State,slot:string):Set<string> {
  return new Set(segmentForTurn(s,slot)
    .filter(h=>h.state==='confirmed').flatMap(h=>h.scopes));
}

export function pendingScopes(s:State,slot:string):Set<string> {
  return new Set(segmentForTurn(s,slot)
    .filter(h=>h.state==='pending').flatMap(h=>h.scopes));
}

function snapshot(s:State,t:Turn,scopes:string[],receiver:string|null) {
  const cueMap=new Map(t.edition.cues.map(c=>[c.id,c]));
  check(scopes.every(id=>cueMap.has(id)),'scope','分段提示不属于本场节目');
  const executed=new Map(t.execution.map(r=>[r.cue,r]));
  check(scopes.every(id=>!executed.has(id)),'scope-done','所交提示已经办结，不能再次移交');
  // 指纹只覆盖交接内容（提示进度相关的现场状态）；真实到离岗由 presence 规则独立核对，
  // 接班人自身签到不应让交接单过期。
  const pending=pendingCues(t).map(c=>c.id);
  return {
    slot:t.id,status:t.status,scopes:[...scopes].sort(),receiver,
    execution:t.execution.map(r=>({cue:r.cue,action:r.action,at:r.at,operator:r.operator})),
    pending,
  };
}

const hash=(d:ReturnType<typeof snapshot>)=>fingerprint(d);

function progress(raw:unknown,label:string):SegmentProgress[] {
  check(Array.isArray(raw),'list',label+'进度须为列表',400);
  const items=list(raw,label+'进度',0,60,(item:unknown)=>{
    const row=shape(item,['cue','step']);
    return {cue:key(row.cue,'提示'),step:string(row.step,label+'进度说明',380)};
  });
  return distinct(items,v=>v.cue,'进度提示');
}

export function offerSegment(s:State,c:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id','scopes','reason','progress'],['receiver']);
  const id=key(d.id,'分段交接编号');
  check(!s.segmentHandovers.some(h=>h.id===id),'segment','分段交接编号已经使用');
  const scopes=keys(d.scopes,'分段提示',1,60);
  distinct(scopes,v=>v,'分段提示');
  const reason=string(d.reason,'交接说明',380);
  const outgoing=progress(d.progress,'交出');
  check(outgoing.map(p=>p.cue).every(cue=>scopes.includes(cue)),'scope','进度说明只能针对本分段提示');
  const receiver=d.receiver===undefined?null:key(d.receiver,'接班人');
  if (receiver!==null) {
    const worker=find(s.workers,receiver,'接班人');
    check(worker.role==='operator','segment-role','分段接班人须具备操作员资格');
    check(receiver!==c.actor.id,'segment-review','同一人不能代办交接两侧');
    // 接班人若在另一场实际在岗，凭单仍可先建；确认时按真实到离岗再次拦截。
  }
  // 同一提示只允许一张待确认分段；新证据发出后旧待确认单作废。
  for (const cue of scopes) {
    const prior=s.segmentHandovers.find(h=>h.slot===t.id&&h.state==='pending'&&h.scopes.includes(cue));
    if (prior) prior.state='superseded';
  }
  const current=snapshot(s,t,scopes,receiver);
  const entry:SegmentHandover={
    id,slot:t.id,state:'pending',scopes:[...scopes].sort(),
    offeredBy:c.actor.id,offeredAt:c.at,reason,
    receiver,confirmedAt:null,outgoingProgress:outgoing,incomingProgress:null,
    deltaHash:hash(current),
  };
  s.segmentHandovers.push(entry);
  note(c,'segment-offer',t.id,{id,scopes:entry.scopes,receiver});
  return {entry,current};
}

export function receiveSegment(s:State,c:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id','confirmation','progress'],['receiver']);
  const entry=find(s.segmentHandovers,key(d.id,'分段交接'),'分段交接');
  check(entry.slot===t.id,'segment-slot','该凭单属于另一场次');
  check(entry.state==='pending','segment-state','分段交接已不可确认（可能已被新证据替换）');
  const confirmation=choice(d.confirmation,['observed'],'确认方式');
  const incoming=progress(d.progress,'接班');
  check(incoming.map(p=>p.cue).every(cue=>entry.scopes.includes(cue)),'scope','进度说明只能针对本分段提示');
  let receiver=entry.receiver;
  if (d.receiver!==undefined) {
    const next=key(d.receiver,'接班人');
    // 紧急换班实际改变待接人员：后场需要重新发出的新证据。
    check(receiver===null||receiver===next,'segment-stale','待接人员已变化，需由交出方重新发出交接');
    receiver=next;
  }
  check(receiver!==null,'segment-receiver','该分段未指定接班人，需先由交出方写明接办人员');
  const worker=find(s.workers,receiver,'接班人');
  check(worker.role==='operator','segment-role','分段接班人须具备操作员资格');
  check(c.actor.id===receiver,'segment-actor','只能由指定的接班人确认');
  check(entry.offeredBy!==receiver,'segment-review','同一人不能代办交接两侧');
  const elsewhere=activeElsewhere(s,receiver,c.at,t.id);
  check(!elsewhere,'presence-conflict','接班人在另一场实际在岗或需留守：'+(elsewhere?.slot??''));
  const current=snapshot(s,t,entry.scopes,receiver);
  check(hash(current)===entry.deltaHash,'handover-stale','现场状态已变化，请要求重新发出交接');
  entry.state='confirmed';
  entry.confirmedAt=c.at;
  entry.incomingProgress=incoming;
  note(c,'segment-confirm',t.id,{id:entry.id,confirmation,receiver,scopes:entry.scopes});
  return {entry,current};
}

/**
 * 提示口令归属：
 * - 已确认分段覆盖的提示，仅接班的操作员可确认口令，原操作员被锁定；
 * - 待确认分段覆盖的提示，原操作员仍可继续现场工作，接班人尚不能确认；
 * - 其余提示按本场计划人员办理。
 */
export function cueAuthority(s:State,t:Turn,cue:string,actor:string) {
  const slot=t.id;
  const confirmed=confirmedScopes(s,slot);
  if (confirmed.has(cue)) {
    const owner=s.segmentHandovers
      .find(h=>h.slot===slot&&h.state==='confirmed'&&h.scopes.includes(cue))!.receiver!;
    check(actor===owner,'cue-locked','该口令已随分段移交，仅接班人可确认');
    return owner;
  }
  check(!pendingScopes(s,slot).has(cue)||t.slot.crew.includes(actor),
    'cue-pending','分段交接尚未成立，仅本场人员可继续该口令，接班人暂不能确认');
  return null;
}

export function segmentBoard(s:State,slot:string) {
  const t=find(s.turns,slot,'场次');
  const transfers=segmentForTurn(s,slot).map(h=>{
    let valid=true;
    try {
      valid=hash(snapshot(s,t,h.scopes,h.receiver))===h.deltaHash;
    } catch {
      valid=false;
    }
    return {
      id:h.id,state:h.state,scopes:h.scopes,receiver:h.receiver,
      offeredBy:h.offeredBy,offeredAt:h.offeredAt,confirmedAt:h.confirmedAt,
      reason:h.reason,outgoingProgress:h.outgoingProgress,
      incomingProgress:h.incomingProgress,stale:h.state==='pending'&&!valid,
    };
  });
  return {
    slot,status:t.status,
    transfers,
    confirmedScopes:[...confirmedScopes(s,slot)].sort(),
    pendingScopes:[...pendingScopes(s,slot)].sort(),
    confirmedReceivers:[...confirmedReceivers(s,slot)].sort(),
  };
}
