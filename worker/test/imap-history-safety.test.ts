// @ts-nocheck: synthetic inbox and D1; no live transport.
import {afterEach, describe, expect, it, vi} from 'vitest';
import {makeD1} from './helpers/d1';
import {historyCursorKey,ingest,pollMailboxes} from '../src/mail/triage';
import {ImapSession} from '../src/mail/imap';
import {smtpMailboxes} from '../src/mail/mailboxes';
const base={SITE_URL:'https://tb.test',OWNER_EMAIL:'owner@tb.test',APP_SECRET:'x'.repeat(32),DEV_MODE:'false',EMAIL_DAILY_CAP:'400',MAILBOXES:'[{"id":"gm1","host":"smtp.gmail.com","daily":20,"hourly":8}]',MAILBOX_GM1_USER:'tb@gmail.test',MAILBOX_GM1_PASS:'test'};
const message=(uid,from='stranger@example.test',text='hello')=>({uid,flags:[],header:`From: ${from}\r\nSubject: Re: report\r\nContent-Type: text/plain\r\n`,text:new TextEncoder().encode(text)});
async function setup(){const d=await makeD1(),env={DB:d.DB,...base};return {...d,env};}
afterEach(()=>vi.restoreAllMocks());

describe('partial historical IMAP backfill',()=>{
 it('starts at UID 1, resumes oldest pages, captures historical stop without sending old replies',async()=>{
  const {env,q}=await setup();
  q("INSERT INTO outbox(to_email,subject,body_text,class,status) VALUES ('old@example.test','s','b','cold','sent')");
  q("INSERT INTO outbox(to_email,subject,body_text,class,status) VALUES ('old@example.test','s','b','cold','pending')");
  const searches=[];let folder='';
  vi.spyOn(ImapSession,'open').mockImplementation(async()=>({
   async examine(f){folder=f;return {uidValidity:7,uidNext:11,exists:10}},
   async uidSearch(c){searches.push([folder,c]);const n=Number(c.match(/UID (\d+)/)[1]);return Array.from({length:11-n},(_,i)=>n+i)},
   async fetch(ids){return ids.map(uid=>uid===1?message(uid,'old@example.test','Please stop emailing me.'):message(uid))},async logout(){}
  }));
  const inbox=await historyCursorKey(smtpMailboxes(env)[0],'INBOX');
  await pollMailboxes(env,4);expect(searches[0]).toEqual(['INBOX','UID 1:*']);expect(JSON.parse(q('SELECT value FROM settings WHERE key=?',inbox)[0].value).u).toBe(4);
  expect(q("SELECT source FROM optouts WHERE email='old@example.test'")[0].source).toBe('historical-reply');
  expect(q("SELECT status FROM outbox WHERE to_email='old@example.test' AND status != 'sent'")[0].status).toBe('skipped');
  expect(q("SELECT COUNT(*) n FROM outbox WHERE class='reply'")[0].n).toBe(0);
  await pollMailboxes(env,4);expect(JSON.parse(q('SELECT value FROM settings WHERE key=?',inbox)[0].value).u).toBe(8);
  await pollMailboxes(env,4);expect(JSON.parse(q('SELECT value FROM settings WHERE key=?',inbox)[0].value).u).toBe(10);
 });
 it('an old positive reply holds the sequence for human review and does not enqueue an automatic reply',async()=>{
  const {env,q}=await setup();q("INSERT INTO contacts(id,email) VALUES (1,'known@example.test')");
  q("INSERT INTO outbox(to_email,subject,body_text,class,status) VALUES ('known@example.test','s','b','cold','pending')");
  await ingest(env,{key:'old',mailbox:'gm1',threadId:null,from:'known@example.test',subject:'Re: report',snippet:'Yes please',bounce:false,auto:false,kind:'reply'},[],true);
  expect(q("SELECT status FROM outbox")[0].status).toBe('skipped');expect(q("SELECT COUNT(*) n FROM outbox WHERE class='reply'")[0].n).toBe(0);
  expect(q("SELECT intent,status FROM email_threads")[0]).toEqual({intent:'link_request',status:'new'});
 });
 it('replays a known stop safely even if a previous run already inserted the thread',async()=>{
  const {env,q}=await setup();q("INSERT INTO contacts(id,email) VALUES (1,'known@example.test')");
  q("INSERT INTO email_threads(gmail_message_id,from_email,status) VALUES ('duplicate','known@example.test','new')");
  await ingest(env,{key:'duplicate',mailbox:'gm1',threadId:null,from:'known@example.test',subject:'Re',snippet:'stop',bounce:false,auto:false,kind:'stop'},[],true);
  expect(q("SELECT COUNT(*) n FROM optouts WHERE email='known@example.test'")[0].n).toBe(1);
 });
 it('a fetch omission, malformed search or changed UIDVALIDITY does not checkpoint',async()=>{
  for(const mode of ['missing','validity','malformed']){
   const {env,q}=await setup();let exams=0;
   vi.spyOn(ImapSession,'open').mockImplementation(async()=>({
    async examine(){return {uidValidity:mode==='validity'&&++exams===2?8:7,uidNext:4,exists:3}},
    async uidSearch(){return mode==='malformed'?[1,NaN,3]:[1,2,3]},async fetch(ids){return (mode==='missing'?ids.slice(1):ids).map(uid=>message(uid))},async logout(){}
   }));
   await pollMailboxes(env);expect(q("SELECT COUNT(*) n FROM settings WHERE key LIKE 'imap-history-v2:%'")[0].n).toBe(0);vi.restoreAllMocks();
  }
 });
 it('UIDVALIDITY reset and changed mailbox identity both restart from 1',async()=>{
  const {env,q}=await setup();let validity=7,searches=[];
  vi.spyOn(ImapSession,'open').mockImplementation(async()=>({async examine(){return {uidValidity:validity,uidNext:3,exists:2}},async uidSearch(c){searches.push(c);return [1,2]},async fetch(ids){return ids.map(uid=>message(uid))},async logout(){}}));
  await pollMailboxes(env);validity=8;await pollMailboxes(env);expect(searches[2]).toBe('UID 1:*');
  env.MAILBOX_GM1_USER='another@gmail.test';await pollMailboxes(env);expect(searches[4]).toBe('UID 1:*');
  expect(q("SELECT COUNT(*) n FROM settings WHERE key LIKE 'imap-history-v2:%'")[0].n).toBe(4);
 });
 it('a concurrent cursor update and mailbox pause are preserved',async()=>{
  const {env,q}=await setup();let change=false,exams=0;const key=await historyCursorKey(smtpMailboxes(env)[0],'INBOX');
  vi.spyOn(ImapSession,'open').mockImplementation(async()=>({
   async examine(){if(change&&++exams===2){q('UPDATE settings SET value=? WHERE key=?',JSON.stringify({v:7,u:5,historyThrough:6}),key);q("INSERT INTO settings(key,value) VALUES ('mbx:gm1',?)",JSON.stringify({status:'paused'}))}return {uidValidity:7,uidNext:7,exists:6}},
   async uidSearch(c){const n=Number(c.match(/UID (\d+)/)[1]);return Array.from({length:7-n},(_,i)=>i+n)},async fetch(ids){return ids.map(uid=>message(uid))},async logout(){}
  }));
  await pollMailboxes(env,4);change=true;exams=0;await pollMailboxes(env,4);
  expect(JSON.parse(q('SELECT value FROM settings WHERE key=?',key)[0].value).u).toBe(5);
  expect(JSON.parse(q("SELECT value FROM settings WHERE key='mbx:gm1'")[0].value).status).toBe('paused');
 });
 it('unexpected SEARCH responses are never treated as an empty folder',async()=>{
  const session=ImapSession.over({});
  for(const lines of [[],['* SEARCH 1 nope'],['* SEARCH 1 1'],['* SEARCH 0']]){
   session.cmd=async()=>({status:'OK',untagged:lines.map(line=>({line,literals:[]})),text:''});
   await expect(session.uidSearch('UID 1:*')).rejects.toThrow();
  }
 });
});
