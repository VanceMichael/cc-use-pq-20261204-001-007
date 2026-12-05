
import {strict as a} from 'node:assert';
import test from 'node:test';
import {apiFixture,slot} from './support.js';

test('分段交接与实到离岗通过真实 HTTP 办理，查询区分排班与真实到离岗',async t=>{
  const service=await apiFixture();
  t.after(service.close);
  const d=service.command;
  const alpha=slot('alpha',120,'hall',['aud','tech']);
  alpha.equipment=[{cue:'lamp',device:'light'},{cue:'screen',device:'projector'}];
  const beta=slot('beta',900,'side',['aud2','tech2'],2);
  beta.admission=880;
  beta.equipment=[{cue:'lamp',device:'other-light'},{cue:'screen',device:'amp'}];

  await d('sched',10,'propose',{id:'plan',base:0,title:'两场',slots:[alpha,beta]});
  await d('chief',11,'activate',{id:'plan'});
  await d('chief',100,'open',{slot:'alpha',programme:1});
  for (const [actor,kind,key] of [
    ['aud','crew','aud'],['tech','crew','tech'],['aud','audience','alpha'],
    ['chief','stage','hall'],['tech','device','light'],['tech','device','projector'],
  ]) await d(actor,100,'check',{kind,key},'alpha');
  await d('chief',100,'attest',{phase:'content',pack:'pack-1',edition:1,description:'素材'},'alpha');
  await d('tech',100,'attest',{phase:'technician',pack:'pack-1',edition:1,description:'空台'},'alpha');
  await d('chief',120,'start',{},'alpha');
  await d('tech',120,'cue',{cue:'lamp',action:'run'},'alpha');

  // 乙场先实到。
  await d('tech2',300,'arrive',{worker:'tech2',basis:'乙场试机'},'beta');
  const attendance=await (await service.get('/ops/attendance?slot=beta','chief')).json();
  a.equal(attendance.opened,false);
  a.equal(attendance.attendance.find((r:any)=>r.worker==='tech2').onDuty,true);
  a.equal(attendance.attendance.find((r:any)=>r.worker==='tech2').scheduled.starts,900);

  // 甲场分段交出并由 tech3 接班。
  await d('chief',310,'segment-handoff',{
    id:'seg-1',scopes:['screen'],receiver:'tech3',reason:'身体不适',
    progress:[{cue:'screen',step:'等待现场口令'}],
  },'alpha');
  await d('tech3',313,'arrive',{worker:'tech3',basis:'接替'},'alpha');
  await d('tech3',314,'segment-receive',{
    id:'seg-1',confirmation:'observed',progress:[{cue:'screen',step:'就绪'}],
  },'alpha');
  const board=await (await service.get('/ops/segments?slot=alpha','chief')).json();
  a.deepEqual(board.confirmedScopes,['screen']);
  a.deepEqual(board.confirmedReceivers,['tech3']);
  a.equal(board.transfers[0].outgoingProgress[0].step,'等待现场口令');
  a.equal(board.transfers[0].incomingProgress[0].step,'就绪');

  // 观察员无权查看看板。
  a.equal((await service.get('/ops/segments?slot=alpha','screen')).status,403);
});
