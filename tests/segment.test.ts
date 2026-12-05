
import {strict as a} from 'node:assert';
import test from 'node:test';
import {setUp,slot} from './support.js';
import {presenceReport} from '../src/show/presence.js';
import {segmentBoard} from '../src/show/segment.js';
import {gate} from '../src/show/readiness.js';

/**
 * 场景（题目原文的落地）：
 *  - 甲场 alpha（hall）：原操作员 tech 先做，身体不适要离岗；提示 lamp 已办、screen 在等现场口令。
 *  - 乙场 beta（side）：仍按原排班准备；tech2 答应同一时间在乙场试机。
 *  - tech3 可接甲场第一段；tech2 只能办甲场后段设备。
 *  - 甲场分两次交出（segment-1 给 tech3，segment-2 给 tech2），乙场先有人确认到岗。
 */
function alphaSlot() {
  const base=slot('alpha',120,'hall',['aud','tech']);
  base.equipment=[{cue:'lamp',device:'light'},{cue:'screen',device:'projector'}];
  return base;
}
function betaSlot() {
  const base=slot('beta',900,'side',['aud2','tech2'],2);
  base.admission=880;
  base.equipment=[{cue:'lamp',device:'other-light'},{cue:'screen',device:'amp'}];
  return base;
}

function planTwo(f:ReturnType<typeof setUp>) {
  f.run('sched',10,'propose',{id:'plan',base:0,title:'两场分段交接',slots:[alphaSlot(),betaSlot()]});
  f.run('chief',11,'activate',{id:'plan'});
}

function prepAlpha(f:ReturnType<typeof setUp>,openAt=100) {
  f.open('alpha',openAt);
  f.run('aud',openAt,'check',{kind:'crew',key:'aud'},'alpha');
  f.run('tech',openAt,'check',{kind:'crew',key:'tech'},'alpha');
  f.run('aud',openAt,'check',{kind:'audience',key:'alpha'},'alpha');
  f.run('chief',openAt,'check',{kind:'stage',key:'hall'},'alpha');
  f.run('tech',openAt,'check',{kind:'device',key:'light'},'alpha');
  f.run('tech',openAt,'check',{kind:'device',key:'projector'},'alpha');
  f.run('chief',openAt,'attest',{phase:'content',pack:'pack-1',edition:1,description:'核对素材'},'alpha');
  f.run('tech',openAt,'attest',{phase:'technician',pack:'pack-1',edition:1,description:'空台验证'},'alpha');
  f.run('chief',openAt+20,'start',{},'alpha');
  f.run('tech',openAt+20,'cue',{cue:'lamp',action:'run'},'alpha');
}

test('分段交接：口令锁定、两场在岗互斥与真实到离岗查询',t=>{
  const f=setUp();
  t.after(()=>f.store.close());
  planTwo(f);
  prepAlpha(f);

  // 乙场先有人确认到岗（tech2 按原约定留在乙场试机）。
  f.run('tech2',300,'arrive',{worker:'tech2',basis:'乙场试机提前到岗'},'beta');
  const betaAttendance=presenceReport(f.store.state(),'beta');
  a.equal(betaAttendance.attendance.find(r=>r.worker==='tech2')?.onDuty,true);

  // 规则 3：乙场实到且未离岗的 tech2，即使名义排班可改，也不能被甲场算作在岗。
  f.fails(()=>f.run('tech2',302,'arrive',{worker:'tech2'},'alpha'),'presence-conflict');

  // tech 身体不适，把第一段（含在等口令的 screen）交给 tech3，并写明做到哪一步。
  f.run('chief',310,'segment-handoff',{
    id:'seg-1',scopes:['screen'],receiver:'tech3',
    reason:'操作员身体不适，分段交接',
    progress:[{cue:'screen',step:'lamp 已亮，投影机已通电，等待现场口令'}],
  },'alpha');

  // 规则 2：交接未成立前，接班人不能确认该口令。
  f.fails(()=>f.run('tech3',311,'cue',{cue:'screen',action:'run'},'alpha'),'cue-pending');
  // 规则 1：待确认期间原操作员仍可继续现场工作（口令仍归原岗位，但本场景他选择离岗）。
  f.run('tech',312,'leave',{worker:'tech',basis:'身体不适离岗'},'alpha');

  // tech3 先被指定为接班人，再实到甲场，并以双方进度说明确认接收第一段。
  f.run('tech3',313,'arrive',{worker:'tech3',basis:'接替第一段'},'alpha');
  f.run('tech3',314,'segment-receive',{
    id:'seg-1',confirmation:'observed',
    progress:[{cue:'screen',step:'已核对投影机画面，口令前准备就绪'}],
  },'alpha');

  // 规则 2：移交成立后，交出一方不能再确认同一口令；只有接班人 tech3 能确认。
  f.fails(()=>f.run('tech',315,'cue',{cue:'screen',action:'run'},'alpha'),'cue-locked');

  // 规则 5：紧急换班改变待接人员，需重新发出的新证据，旧单不能直接换名确认。
  f.run('chief',320,'segment-handoff',{
    id:'seg-2a',scopes:['voice'],receiver:'tech3',
    reason:'先拟由 tech3 兼后段',progress:[{cue:'voice',step:'口述稿已交前台'}],
  },'alpha');
  f.run('chief',321,'segment-handoff',{
    id:'seg-2b',scopes:['voice'],receiver:'tech2',
    reason:'紧急换班，后段设备改由 tech2 接办',progress:[{cue:'voice',step:'口述稿位置不变'}],
  },'alpha');
  const boardAfterReshuffle=segmentBoard(f.store.state(),'alpha');
  a.equal(boardAfterReshuffle.transfers.find(x=>x.id==='seg-2a')?.state,'superseded');
  // tech2 仍在乙场在岗，不能同时在甲场接班。
  f.fails(()=>f.run('tech2',322,'segment-receive',{id:'seg-2b',confirmation:'observed',progress:[]},'alpha'),
    'presence-conflict');

  // tech2 在乙场登记离岗后到甲场实到。
  f.run('tech2',385,'leave',{worker:'tech2',basis:'乙场试机完成交回'},'beta');
  f.run('tech2',390,'arrive',{worker:'tech2',basis:'到甲场接后段设备'},'alpha');
  // 待接人员已变（seg-2b 写明 tech2），凭新证据确认。
  f.run('tech2',391,'segment-receive',{
    id:'seg-2b',confirmation:'observed',
    progress:[{cue:'voice',step:'已拿到口述稿并试音'}],
  },'alpha');

  // 规则 4/7：甲场仍有合格人员（tech3 已确认接班且在岗），可以继续；screen 口令由 tech3 确认。
  const state=f.store.state();
  const turn=state.turns.find(v=>v.id==='alpha')!;
  a.equal(gate(state,turn).ready,true);
  f.run('tech3',395,'cue',{cue:'screen',action:'run'},'alpha');
  // 后段 voice 由 tech2 办理（可选提示，现场口述改为略过）。
  f.run('tech2',396,'cue',{cue:'voice',action:'skip',note:'由场务现场口述'},'alpha');
  f.run('chief',400,'end',{kind:'complete'},'alpha');

  // 规则 6：查询区分名义排班与两场真实到/离岗时间。
  const alpha=presenceReport(f.store.state(),'alpha');
  const byWorker=Object.fromEntries(alpha.attendance.map(r=>[r.worker,r]));
  a.equal(byWorker.tech.arrivedAt,100);
  a.equal(byWorker.tech.leftAt,312);
  a.equal(byWorker.tech.onDuty,false);
  // tech2/tech3 不在名义排班，但作为分段接班人有实到记录。
  a.deepEqual(alpha.extraAttendance.map(r=>r.worker).sort(),['tech2','tech3']);
  const beta=presenceReport(f.store.state(),'beta');
  const t2=beta.attendance.find(r=>r.worker==='tech2')!;
  a.equal(t2.arrivedAt,300);
  a.equal(t2.leftAt,385);
  a.equal(t2.onDuty,false);

  // 看板：两段均确认，覆盖 screen 与 voice。
  const board=segmentBoard(f.store.state(),'alpha');
  a.deepEqual(board.confirmedScopes,['screen','voice']);
  a.deepEqual(board.confirmedReceivers,['tech2','tech3']);
  a.equal(board.transfers.filter(x=>x.state==='confirmed').length,2);
});

test('分段交接：甲乙两场谁能继续由真实在岗与合格人员决定',t=>{
  const f=setUp();
  t.after(()=>f.store.close());
  planTwo(f);
  prepAlpha(f);

  // 乙场 tech2 先实到（按原排班到乙场试机）。
  f.run('tech2',300,'arrive',{worker:'tech2',basis:'乙场试机'},'beta');

  // 甲场把唯一在等口令的关键提示 screen 交出，但没有合格接班人时不能继续。
  f.run('tech',305,'leave',{worker:'tech',basis:'身体不适'},'alpha');
  const stateBefore=f.store.state();
  const alphaTurn=stateBefore.turns.find(v=>v.id==='alpha')!;
  // 操作员已离岗、尚无接班确认 -> 甲场缺少合格操作员。
  a.equal(gate(stateBefore,alphaTurn).ready,false);
  a.ok(gate(stateBefore,alphaTurn).lacking.includes('operator'));

  // tech2 在乙场在岗期间不能接甲场（即使分段凭单写明他，确认仍被真实在岗拦截）。
  f.run('chief',306,'segment-handoff',{
    id:'seg-x',scopes:['screen'],receiver:'tech2',reason:'尝试调人',
    progress:[{cue:'screen',step:'等待口令'}],
  },'alpha');
  f.fails(()=>f.run('tech2',307,'segment-receive',{id:'seg-x',confirmation:'observed',progress:[]},'alpha'),
    'presence-conflict');

  // 改由可立即到甲场的 tech3 接班；换人后旧待确认单作废，需新证据。
  f.run('chief',308,'segment-handoff',{
    id:'seg-y',scopes:['screen'],receiver:'tech3',
    reason:'重定接班人的新证据',progress:[{cue:'screen',step:'等待口令'}],
  },'alpha');
  a.equal(segmentBoard(f.store.state(),'alpha').transfers.find(x=>x.id==='seg-x')?.state,'superseded');
  f.run('tech3',309,'arrive',{worker:'tech3',basis:'接替甲场'},'alpha');
  f.run('tech3',310,'segment-receive',{
    id:'seg-y',confirmation:'observed',progress:[{cue:'screen',step:'准备就绪'}],
  },'alpha');
  const stateAfter=f.store.state();
  const alphaAfter=stateAfter.turns.find(v=>v.id==='alpha')!;
  a.equal(gate(stateAfter,alphaAfter).ready,true);
  f.run('tech3',311,'cue',{cue:'screen',action:'run'},'alpha');

  // 乙场仍按原排班由 tech2 在岗，不受甲场调人影响。
  a.equal(presenceReport(f.store.state(),'beta').attendance.find(r=>r.worker==='tech2')?.onDuty,true);
});
