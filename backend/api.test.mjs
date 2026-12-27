import test from 'node:test';
import assert from 'node:assert/strict';
import {createApi} from './api.mjs';
const user='d7ef8a10-0000-4000-8000-000000000001',workspace='d7ef8a10-0000-4000-8000-000000000002';
const origin='https://example.test';
function harness({verified=true,role=null}={}){
 const calls=[];
 const db={async query(q,args){calls.push([q,args]);return {rows:q.includes('neon_auth')?[{id:user,name:'QA',email:'qa@example.test',emailVerified:verified}]:q.includes('SELECT u.role')?(role?[{role}]:[]):q.includes('SELECT (SELECT')?[{members:'3'}]:[]}},release(){}};
 const api=createApi({pool:{connect:async()=>db},verify:async t=>{if(t!=='valid')throw Error();return user},allowedOrigins:[origin]});
 const req=(path,token='valid',opts={})=>api.fetch(new Request('https://api.test'+path,{headers:{origin,...(token?{authorization:'Bearer '+token}:{}),...opts.headers},method:opts.method||'GET',body:opts.body}));
 return {calls,req};
}
test('public health without database access',async()=>{const h=harness();assert.equal((await h.req('/health',null)).status,200);assert.equal(h.calls.length,0)});
test('signed-out and invalid JWT rejected before DB',async()=>{const h=harness();assert.equal((await h.req('/me',null)).status,401);assert.equal((await h.req('/me','invalid')).status,401);assert.equal(h.calls.length,0)});
test('unverified accounts cannot read any workspace',async()=>{const h=harness({verified:false});assert.equal((await h.req('/me')).status,403);assert(!h.calls.some(([q])=>q.includes('gym.workspace_users')));});
test('unrelated tenant denied before reading dashboard',async()=>{const h=harness();assert.equal((await h.req('/workspaces/'+workspace+'/dashboard')).status,404);assert(!h.calls.some(([q])=>q.includes('gym.members WHERE')));});
test('member cannot use staff dashboard',async()=>{const h=harness({role:'member'});assert.equal((await h.req('/workspaces/'+workspace+'/dashboard')).status,403)});
test('receptionist cannot create branch',async()=>{const h=harness({role:'receptionist'});assert.equal((await h.req('/workspaces/'+workspace+'/branches','valid',{method:'POST',body:'{"name":"QA"}',headers:{'content-type':'application/json'}})).status,403);assert(!h.calls.some(([q])=>q.includes('INSERT INTO gym.branches')))});
test('owner dashboard scoped to requested verified workspace',async()=>{const h=harness({role:'owner'});assert.equal((await h.req('/workspaces/'+workspace+'/dashboard')).status,200);assert(h.calls.some(([q,a])=>q.includes('SELECT (SELECT')&&a[0]===workspace))});
test('untrusted browser origin denied',async()=>{const h=harness();assert.equal((await h.req('/me','valid',{headers:{origin:'https://wrong.test'}})).status,403);assert.equal(h.calls.length,0)});
