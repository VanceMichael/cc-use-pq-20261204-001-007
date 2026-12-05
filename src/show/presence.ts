
import {check,find,key,shape,string} from '../domain/input.js';
import {note,recent,type Context,type Presence,type State,type Turn} from '../domain/model.js';
import {confirmedReceivers,segmentForTurn} from './segment.js';

export function presenceFor(s:State,slot:string):Presence[] {
  return s.presence.filter(p=>p.slot===slot);
}

export function openPresence(s:State,slot:string,worker:string):Presence|undefined {
  return s.presence.find(p=>p.slot===slot&&p.worker===worker&&p.leftAt===null);
}

/**
 * 某名场务在另一场次的实际在岗区间：已实到且尚未登记离岗（含需要留守）。
 * 名义排班可改，但真实到离岗记录不会被排班改写。
 */
export function activeElsewhere(s:State,worker:string,at:number,slot:string):Presence|undefined {
  return s.presence.find(p=>p.worker===worker&&p.slot!==slot
    &&p.arrivedAt<=at&&(p.leftAt===null||p.leftAt>at));
}

export function isOnDuty(s:State,t:Turn,worker:string):boolean {
  const record=openPresence(s,t.id,worker);
  return Boolean(record);
}

export function arrive(s:State,c:Context,target:string,raw:unknown) {
  const slot=find(recent(s).slots,target,'场次');
  const d=shape(raw,['worker'],['basis']);
  const worker=key(d.worker,'场务编号');
  // 先核对真实在岗冲突：已在另一场实到或留守的人，即使名义排班可改也不能重复算在岗。
  const elsewhere=activeElsewhere(s,worker,c.at,slot.id);
  check(!elsewhere,'presence-conflict','该人员在另一场仍实际在岗或需留守：'+(elsewhere?.slot??''));
  const designated=segmentForTurn(s,slot.id).some(h=>h.receiver===worker&&h.state!=='superseded');
  check(slot.crew.includes(worker)||confirmedReceivers(s,slot.id).has(worker)||designated,
    'staff','此人不在本场计划，也不是已指定的分段接班人');
  check(c.actor.id===worker||c.actor.role==='manager','staff-role','场务本人或值班负责人可签到');
  check(!openPresence(s,slot.id,worker),'presence-open','本场已登记实到且尚未离岗');
  const basis=d.basis===undefined?undefined:string(d.basis,'到岗说明',380);
  const record:Presence={slot:slot.id,worker,arrivedAt:c.at,leftAt:null,basis:basis??'现场签到'};
  s.presence.push(record);
  note(c,'arrive',slot.id,{worker,at:c.at,basis:record.basis});
  return record;
}

export function leave(s:State,c:Context,target:string,raw:unknown) {
  const slot=find(recent(s).slots,target,'场次');
  const d=shape(raw,['worker'],['basis']);
  const worker=key(d.worker,'场务编号');
  check(c.actor.id===worker||c.actor.role==='manager','staff-role','场务本人或值班负责人可登记离岗');
  const record=openPresence(s,slot.id,worker);
  check(record,'presence','该人员没有本场未离岗的到岗记录');
  record.leftAt=c.at;
  record.basis=d.basis===undefined?record.basis:record.basis+'；离岗：'+string(d.basis,'离岗说明',380);
  note(c,'leave',slot.id,{worker,at:c.at});
  return record;
}

export function presenceReport(s:State,slot:string) {
  const t=s.turns.find(v=>v.id===slot);
  const scheduled=find(recent(s).slots,slot,'场次');
  const actual=new Map(presenceFor(s,slot).map(p=>[p.worker,p]));
  const rows=scheduled.crew.map(id=>{
    const worker=find(s.workers,id,'场务');
    const record=actual.get(id)??null;
    return {
      worker:id,role:worker.role,
      scheduled:{admission:scheduled.admission,starts:scheduled.starts},
      arrivedAt:record?.arrivedAt??null,
      leftAt:record?.leftAt??null,
      onDuty:record!==null&&record.leftAt===null,
      basis:record?.basis??null,
    };
  });
  const extras=presenceFor(s,slot).filter(p=>!scheduled.crew.includes(p.worker))
    .map(p=>({worker:p.worker,arrivedAt:p.arrivedAt,leftAt:p.leftAt,onDuty:p.leftAt===null,basis:p.basis}));
  return {
    slot,programme:t?.programme??recent(s).revision,
    opened:Boolean(t),
    plannedCrew:scheduled.crew,
    attendance:rows,
    extraAttendance:extras,
  };
}
