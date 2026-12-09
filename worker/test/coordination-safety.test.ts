// @ts-nocheck: synthetic D1, gateway, Gmail and SMTP; no external mail.
import {afterEach, describe, expect, it, vi} from 'vitest';
import {makeD1} from './helpers/d1';
import {enqueue,optOut,processOutbox} from '../src/mail/outbox';
import {flushSuppressions} from '../src/mail/suppression-sync';
import {coordinationClient} from '../src/mail/coordination';
import {SmtpSession,SmtpError} from '../src/mail/smtp';
import * as gmail from '../src/mail/gmail';
const LANE={MAILBOXES:'[{"id":"gm1","host":"smtp.gmail.com","fromName":"TightBucket","daily":20,"hourly":8}]',MAILBOX_GM1_USER:'tb@gmail.test',MAILBOX_GM1_PASS:'test'};
const base={SITE_URL:'https://tb.test',OWNER_EMAIL:'owner@tb.test',APP_SECRET:'x'.repeat(32),DEV_MODE:'false',EMAIL_DAILY_CAP:'400'};
let delivered: string[]=[];
afterEach(()=>{delivered=[];vi.restoreAllMocks()});
async function setup(gmailApi=false){
 const d=await makeD1(),env={DB:d.DB,...base,...(gmailApi?{}:LANE),MAIL_COORDINATOR_TEST:async()=>true};
 d.q("INSERT INTO settings(key,value) VALUES ('postal_address','PO Box 1')");
 if(gmailApi)d.q("INSERT INTO settings(key,value) VALUES ('google_status','ok'),('google_email','synthetic@gmail.test')");
 vi.spyOn(SmtpSession,'open').mockImplementation(async()=>({send:async(_f,to)=>{delivered.push(to);return '250 ok'},quit:async()=>{}}));
 const id=await enqueue(env,{to:'person@example.test',subject:'s',text:'text',cls:'cold',mailbox:gmailApi?'gmail':'gm1'});
 return {...d,env,id};
}
describe('TightBucket shared-mailbox draft safety',()=>{
 it('missing coordinator, reserve denial and consume denial leave queue unchanged',async()=>{
  for(const deny of ['missing','reserve','consume']){
   const {env,q,id}=await setup();const before=q('SELECT * FROM outbox WHERE id=?',id)[0];
   if(deny==='missing')delete env.MAIL_COORDINATOR_TEST;else env.MAIL_COORDINATOR_TEST=async op=>op!==deny;
   await processOutbox(env);expect(q('SELECT * FROM outbox WHERE id=?',id)[0]).toEqual(before);expect(delivered).toHaveLength(0);
   vi.restoreAllMocks();
  }
 });
 it('historical opt-outs backfill and rerunning migration does not discard acknowledgement',async()=>{
  const d=await makeD1({upTo:'0018'});d.q("INSERT INTO optouts(email,source) VALUES ('old@example.test','bounce')");d.migrate('0019');
  const calls=[];expect(await flushSuppressions({DB:d.DB},async(op,data)=>{calls.push({op,...data});return true})).toBe(true);
  expect(calls).toEqual([{op:'suppress',recipient:'old@example.test',reason:'bounced'}]);
  d.migrate('0019');expect(d.q('SELECT revision-acknowledged_revision AS n FROM coordination_suppression_outbox')[0].n).toBe(0);
 });
 it('sync denial, migration absence, or backlog blocks sending and preserves queue',async()=>{
  for(const mode of ['denial','missing','backlog']){
   const {env,q,id}=await setup();const before=q('SELECT * FROM outbox WHERE id=?',id)[0];
   if(mode==='missing')q('DROP TABLE coordination_suppression_outbox');else for(let i=0;i<(mode==='backlog'?9:1);i++)q('INSERT INTO optouts(email,source) VALUES (?,?)',`u${i}@other.test`,'stop');
   env.MAIL_COORDINATOR_TEST=async op=>mode!=='denial'||op!=='suppress';
   await processOutbox(env);expect(q('SELECT * FROM outbox WHERE id=?',id)[0]).toEqual(before);expect(delivered).toHaveLength(0);vi.restoreAllMocks();
  }
 });
 it('a revision changed during sync stays pending',async()=>{
  const {env,q}=await setup();q("INSERT INTO optouts(email,source) VALUES ('old@example.test','stop')");
  expect(await flushSuppressions(env,async()=>{q("UPDATE optouts SET source='bounce' WHERE email='old@example.test'");return true})).toBe(false);
  expect(q('SELECT revision-acknowledged_revision n FROM coordination_suppression_outbox')[0].n).toBe(2);
  expect(await flushSuppressions(env,async()=>true)).toBe(true);
 });
 it('a stop, kill switch, or row change during consume prevents SMTP',async()=>{
  for(const action of ['stop','kill','row']){
   const {env,q,id}=await setup();env.MAIL_COORDINATOR_TEST=async op=>{if(op==='consume'){
    if(action==='stop')await optOut(env,'person@example.test','reply-stop');
    if(action==='kill')q("INSERT INTO settings(key,value) VALUES ('kill_email','1')");
    if(action==='row')q("UPDATE outbox SET status='skipped' WHERE id=?",id);
   }return true};
   await processOutbox(env);expect(delivered).toHaveLength(0);
   expect(q('SELECT status FROM outbox WHERE id=?',id)[0].status).toBe(action==='row'?'skipped':'pending');vi.restoreAllMocks();
  }
 });
 it('two attempts compete for one claim and cannot both send',async()=>{
  const {env}=await setup();let count=0,release;const gate=new Promise(r=>release=r);
  env.MAIL_COORDINATOR_TEST=async op=>{if(op==='reserve'){if(++count===2)release();await gate}return true};
  await Promise.all([processOutbox(env),processOutbox(env)]);expect(delivered).toHaveLength(1);
 });
 it('SMTP disconnect after DATA and old sending claims are not retried',async()=>{
  const {env,q,id}=await setup();vi.restoreAllMocks();let attempts=0;
  vi.spyOn(SmtpSession,'open').mockImplementation(async()=>({send:async()=>{attempts++;throw Error('lost after DATA')},quit:async()=>{}}));
  await processOutbox(env);expect(q('SELECT status FROM outbox WHERE id=?',id)[0].status).toBe('uncertain');
  await processOutbox(env);expect(attempts).toBe(1);
  q("UPDATE outbox SET status='sending',created_at='2000-01-01' WHERE id=?",id);await processOutbox(env);expect(attempts).toBe(1);
 });
 it('an SMTP recipient rejection adds an opt-out to the durable sync outbox',async()=>{
  const {env,q,id}=await setup();vi.restoreAllMocks();
  vi.spyOn(SmtpSession,'open').mockImplementation(async()=>({send:async()=>{throw new SmtpError('recipient',550,'550 5.1.1 no such user')},quit:async()=>{}}));
  await processOutbox(env);expect(q('SELECT status FROM outbox WHERE id=?',id)[0].status).toBe('failed');
  expect(q('SELECT reason FROM coordination_suppression_outbox WHERE email=?','person@example.test')[0].reason).toBe('bounce');
 });
 it('post-acceptance persistence failure quarantines the row and never retries',async()=>{
  const {env,q,id}=await setup(),old=env.DB.prepare;let once=true;
  env.DB.prepare=sql=>{if(once&&sql.startsWith("UPDATE outbox SET status = 'sent'")){once=false;throw Error('synthetic D1 failure')}return old(sql)};
  await processOutbox(env);expect(delivered).toHaveLength(1);expect(q('SELECT status FROM outbox WHERE id=?',id)[0].status).toBe('uncertain');
  await processOutbox(env);expect(delivered).toHaveLength(1);
 });
 it('a status changed during SMTP is not overwritten by a later acceptance',async()=>{
  const {env,q,id}=await setup();vi.restoreAllMocks();let sends=0;
  vi.spyOn(SmtpSession,'open').mockImplementation(async()=>({send:async()=>{sends++;q("UPDATE outbox SET status='skipped',error='stop' WHERE id=?",id);return '250 accepted'},quit:async()=>{}}));
  await processOutbox(env);expect(q('SELECT status,error FROM outbox WHERE id=?',id)[0]).toEqual({status:'skipped',error:'stop'});
  await processOutbox(env);expect(sends).toBe(1);
 });
 it('Gmail API uses the explicit mailbox identity and quarantines an unknown response',async()=>{
  const {env,q,id}=await setup(true),ops=[];let sends=0;
  env.MAIL_COORDINATOR_TEST=async(op,data)=>{ops.push({op,...data});return true};
  vi.spyOn(gmail,'sendMime').mockImplementation(async()=>{sends++;throw Error('network lost after submit')});
  await processOutbox(env);expect(ops.find(x=>x.op==='reserve').mailbox).toBe('synthetic@gmail.test');
  expect(q('SELECT status FROM outbox WHERE id=?',id)[0].status).toBe('uncertain');await processOutbox(env);expect(sends).toBe(1);
 });
 it('Gmail without an explicit account identity never falls back to owner email',async()=>{
  const {env,q,id}=await setup(true);q("DELETE FROM settings WHERE key='google_email'");const calls=[];
  env.MAIL_COORDINATOR_TEST=async(op,data)=>{calls.push(op);return true};const before=q('SELECT * FROM outbox WHERE id=?',id)[0];
  await processOutbox(env);expect(calls).not.toContain('reserve');expect(q('SELECT * FROM outbox WHERE id=?',id)[0]).toEqual(before);
 });
 it('coordinator rejects unsafe URL and transport failures',async()=>{
  const env={MAIL_COORDINATOR_URL:'https://coldcode-mail-coordinator.proofhand-test.workers.dev/',MAIL_COORDINATOR_TOKEN:'x'.repeat(64)};
  expect(coordinationClient({...env,MAIL_COORDINATOR_URL:'https://bad.test'})).toBeNull();
  for(const f of [async()=>{throw Error('timeout')},async()=>new Response('{}'),async()=>new Response('',{status:503})])
   expect(await coordinationClient(env,f)('reserve',{})).toBe(false);
 });
});
