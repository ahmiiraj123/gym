const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validText=(s,max=100,min=2)=>typeof s==='string'&&s.trim().length>=min&&s.trim().length<=max;
const canManage=role=>['owner','manager'].includes(role);
const canRecord=role=>['owner','manager','receptionist'].includes(role);
const inviteRoles=['manager','receptionist','trainer'];
const validEmail=s=>typeof s==='string'&&s.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const int=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const dateOk=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const staff=role=>['owner','manager','receptionist','trainer'].includes(role);
class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}
async function readJson(req){
 if(!req.headers.get('content-type')?.startsWith('application/json'))throw new HttpError(415,'JSON required');
 if(Number(req.headers.get('content-length')||0)>8192)throw new HttpError(413,'Request too large');
 const reader=req.body?.getReader();if(!reader)throw new HttpError(400,'Missing request body');
 const chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8192){await reader.cancel();throw new HttpError(413,'Request too large');}chunks.push(value);}}
 finally{reader.releaseLock();}
 try{const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!data||typeof data!=='object'||Array.isArray(data))throw Error();return data;}catch{throw new HttpError(400,'Invalid JSON');}
}
export function createApi({pool,verify,allowedOrigins=[]}){
 const rates=new Map();
 function limited(user){const now=Date.now();if(rates.size>5000)for(const [key,v]of rates)if(v.until<now)rates.delete(key);if(rates.size>10000&&!rates.has(user))return true;let v=rates.get(user);if(!v||v.until<now){v={until:now+60000,count:0};rates.set(user,v);}return ++v.count>90;}
 return {async fetch(req){
 const origin=req.headers.get('origin');const headers={'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'};
 if(origin&&allowedOrigins.includes(origin))Object.assign(headers,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Max-Age':'600'});
 const reply=(code,data)=>new Response(JSON.stringify(data),{status:code,headers});
 if(origin&&!allowedOrigins.includes(origin))return reply(403,{error:'Origin not allowed'});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 const path=new URL(req.url).pathname.replace(/\/$/,'')||'/';
 if(req.method==='GET'&&path==='/health')return reply(200,{ok:true,service:'gym-api',version:2});
 const auth=req.headers.get('authorization');if(!auth?.startsWith('Bearer ')||auth.length>8192)return reply(401,{error:'Sign in required'});
 let uid;try{uid=await verify(auth.slice(7));if(!idPattern.test(uid))throw Error();}catch{return reply(401,{error:'Invalid session'});}
 if(limited(uid))return reply(429,{error:'Too many requests; try again shortly'});
 let db;
 try{
 db=await pool.connect();await db.query('BEGIN');
 const account=(await db.query('SELECT id,name,email,"emailVerified",banned FROM neon_auth."user" WHERE id=$1 FOR SHARE',[uid])).rows[0];
 if(!account||account.banned)throw new HttpError(401,'Account unavailable');
 if(!account.emailVerified)throw new HttpError(403,'Verify your email first');
 let result,status=200;
 const audit=async(wid,action,id)=>db.query('INSERT INTO gym.audit_events(workspace_id,actor_user_id,action,object_id) VALUES($1,$2,$3,$4)',[wid,uid,action,id]);
 if(req.method==='GET'&&path==='/me'){
 const {rows}=await db.query('SELECT w.id,w.name,w.currency,w.timezone,u.role FROM gym.workspace_users u JOIN gym.workspaces w ON w.id=u.workspace_id WHERE u.user_id=$1 AND u.status=\'active\' AND w.archived_at IS NULL ORDER BY w.name',[uid]);
 result={user:{id:account.id,name:account.name,email:account.email},workspaces:rows};
 }else if(req.method==='GET'&&path==='/invitations'){
 const {rows}=await db.query("SELECT i.id,w.name AS gym_name,i.role,i.expires_at FROM gym.staff_invitations i JOIN gym.workspaces w ON w.id=i.workspace_id WHERE i.email=lower($1) AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND w.archived_at IS NULL ORDER BY i.created_at DESC LIMIT 50",[account.email]);result={items:rows};
 }else if(req.method==='POST'&&/^\/invitations\/[0-9a-f-]+\/accept$/i.test(path)){
 const iid=path.split('/')[2];if(!idPattern.test(iid))throw new HttpError(404,'Invitation not found');
 const {rows:[inv]}=await db.query("SELECT i.workspace_id,i.role FROM gym.staff_invitations i JOIN gym.workspaces w ON w.id=i.workspace_id WHERE i.id=$1 AND i.email=lower($2) AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND w.archived_at IS NULL FOR UPDATE OF i",[iid,account.email]);
 if(!inv)throw new HttpError(404,'Invitation not found or expired');
 const added=await db.query("INSERT INTO gym.workspace_users(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING user_id",[inv.workspace_id,uid,inv.role]);
 if(!added.rows.length)throw new HttpError(409,'You already have a workspace role');
 await db.query('UPDATE gym.staff_invitations SET accepted_at=now(),accepted_by=$1 WHERE id=$2',[uid,iid]);await audit(inv.workspace_id,'staff.invitation_accepted',iid);result={ok:true,workspaceId:inv.workspace_id};
 }else if(req.method==='POST'&&path==='/workspaces'){
 const body=await readJson(req);if(!validText(body.name)||!validText(body.branchName||'Main branch'))throw new HttpError(400,'Enter a gym and branch name');
 // Transaction-scoped advisory lock prevents parallel owner-workspace abuse.
 await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[uid]);
 const {rows:[count]}=await db.query("SELECT count(*) AS n FROM gym.workspace_users WHERE user_id=$1 AND role='owner'",[uid]);
 if(Number(count.n)>=5)throw new HttpError(409,'Workspace limit reached');
 const currency=body.currency||'GBP';if(!['GBP','PKR','USD','EUR'].includes(currency))throw new HttpError(400,'Unsupported currency');
 const {rows:[workspace]}=await db.query('INSERT INTO gym.workspaces(name,currency) VALUES($1,$2) RETURNING id,name,currency,timezone',[body.name.trim(),currency]);
 await db.query("INSERT INTO gym.workspace_users(workspace_id,user_id,role) VALUES($1,$2,'owner')",[workspace.id,uid]);
 await db.query('INSERT INTO gym.branches(workspace_id,name) VALUES($1,$2)',[workspace.id,(body.branchName||'Main branch').trim()]);
 await db.query("INSERT INTO gym.audit_events(workspace_id,actor_user_id,action,object_id) VALUES($1,$2,'workspace.created',$1)",[workspace.id,uid]);
 result={workspace:{...workspace,role:'owner'}};status=201;
 }else {
 const m=path.match(/^\/workspaces\/([^/]+)\/(dashboard|branches|members|plans|staff|staff-invitations|staff-status|memberships|payments|checkins)$/);
 if(!m||!idPattern.test(m[1]))throw new HttpError(404,'Not found');
 const wid=m[1],section=m[2];
 const {rows:[access]}=await db.query("SELECT u.role FROM gym.workspace_users u JOIN gym.workspaces w ON w.id=u.workspace_id WHERE u.workspace_id=$1 AND u.user_id=$2 AND u.status='active' AND w.archived_at IS NULL FOR SHARE OF u,w",[wid,uid]);
 if(!access)throw new HttpError(404,'Workspace not found');
 if(!staff(access.role))throw new HttpError(403,'Staff permission required');
 if(['staff','staff-invitations','staff-status'].includes(section)&&access.role!=='owner')throw new HttpError(403,'Owner permission required');
 if(['payments','memberships'].includes(section)&&!canRecord(access.role))throw new HttpError(403,'Reception or manager permission required');
 if(req.method==='GET'&&section==='dashboard'){
 const {rows:[stats]}=await db.query("SELECT (SELECT count(*) FROM gym.members WHERE workspace_id=$1 AND status='active') AS members,(SELECT count(*) FROM gym.memberships WHERE workspace_id=$1 AND status='active' AND (now() AT TIME ZONE (SELECT timezone FROM gym.workspaces WHERE id=$1))::date BETWEEN starts_on AND ends_on) AS active_memberships,(SELECT count(*) FROM gym.checkins WHERE workspace_id=$1 AND checked_out_at IS NULL) AS checked_in,(SELECT count(*) FROM gym.branches WHERE workspace_id=$1 AND active) AS branches",[wid]); result={stats};
 }else if(req.method==='GET'){
 const queries={branches:'SELECT id,name,address,active FROM gym.branches WHERE workspace_id=$1 ORDER BY name LIMIT 200',members:'SELECT id,branch_id,display_name,member_number,status FROM gym.members WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100',plans:'SELECT id,name,price_minor,term_days,active FROM gym.plans WHERE workspace_id=$1 ORDER BY name LIMIT 100',
 staff:"SELECT u.user_id,u.role,u.status,a.name,a.email FROM gym.workspace_users u JOIN neon_auth.\"user\" a ON a.id=u.user_id WHERE u.workspace_id=$1 AND u.role<>'member' ORDER BY u.created_at LIMIT 100",
 'staff-invitations':"SELECT id,email,role,created_at,expires_at,accepted_at,revoked_at FROM gym.staff_invitations WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100",
 memberships:"SELECT s.id,s.member_id,s.plan_id,s.starts_on::text,s.ends_on::text,s.agreed_price_minor,s.status,m.display_name,m.member_number,p.name AS plan_name,COALESCE((SELECT sum(amount_minor) FROM gym.payments t WHERE t.workspace_id=s.workspace_id AND t.membership_id=s.id),0) AS paid_minor FROM gym.memberships s JOIN gym.members m ON m.workspace_id=s.workspace_id AND m.id=s.member_id JOIN gym.plans p ON p.workspace_id=s.workspace_id AND p.id=s.plan_id WHERE s.workspace_id=$1 ORDER BY s.starts_on DESC,s.created_at DESC LIMIT 100",
 payments:"SELECT t.id,t.membership_id,t.amount_minor,t.method,t.reference,t.received_at,m.display_name FROM gym.payments t JOIN gym.memberships s ON s.workspace_id=t.workspace_id AND s.id=t.membership_id JOIN gym.members m ON m.workspace_id=s.workspace_id AND m.id=s.member_id WHERE t.workspace_id=$1 ORDER BY received_at DESC LIMIT 100",
 checkins:"SELECT c.id,c.member_id,c.branch_id,c.checked_in_at,c.checked_out_at,m.display_name,m.member_number,b.name AS branch_name FROM gym.checkins c JOIN gym.members m ON m.workspace_id=c.workspace_id AND m.id=c.member_id JOIN gym.branches b ON b.workspace_id=c.workspace_id AND b.id=c.branch_id WHERE c.workspace_id=$1 ORDER BY c.checked_in_at DESC LIMIT 100"};
 if(!queries[section])throw new HttpError(405,'Method not allowed');
 result={items:(await db.query(queries[section],[wid])).rows};
 }else if(req.method==='POST'&&section==='branches'){
 if(!canManage(access.role))throw new HttpError(403,'Manager permission required');
 const body=await readJson(req);
 if(!validText(body.name)||typeof (body.address??'')!=='string'||(body.address??'').length>300)throw new HttpError(400,'Invalid branch details');
 const {rows:[item]}=await db.query('INSERT INTO gym.branches(workspace_id,name,address) VALUES($1,$2,$3) RETURNING id,name,address,active',[wid,body.name.trim(),body.address??'']);
 await db.query("INSERT INTO gym.audit_events(workspace_id,actor_user_id,action,object_id) VALUES($1,$2,'branch.created',$3)",[wid,uid,item.id]);result={item};status=201;
 }else if(req.method==='POST'&&section==='staff-invitations'){
 const body=await readJson(req),email=String(body.email||'').trim().toLowerCase();
 if(!validEmail(email)||!inviteRoles.includes(body.role))throw new HttpError(400,'Valid email and staff role required');
 await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[wid+':'+email]);
 const {rows:existing}=await db.query("SELECT 1 FROM gym.workspace_users u JOIN neon_auth.\"user\" a ON a.id=u.user_id WHERE u.workspace_id=$1 AND lower(a.email)=$2",[wid,email]);
 if(existing.length)throw new HttpError(409,'This email already belongs to the gym');
 const {rows:pending}=await db.query('SELECT 1 FROM gym.staff_invitations WHERE workspace_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()',[wid,email]);
 if(pending.length)throw new HttpError(409,'A pending invitation already exists');
 const {rows:[item]}=await db.query('INSERT INTO gym.staff_invitations(workspace_id,email,role,invited_by) VALUES($1,$2,$3,$4) RETURNING id,email,role,expires_at',[wid,email,body.role,uid]);
 await audit(wid,'staff.invited',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='staff-status'){
 const b=await readJson(req);if(!idPattern.test(b.userId||'')||b.userId===uid||!['active','suspended'].includes(b.status)||!inviteRoles.includes(b.role))throw new HttpError(400,'Invalid staff role or status');
 const {rows:[item]}=await db.query("UPDATE gym.workspace_users SET role=$3,status=$4 WHERE workspace_id=$1 AND user_id=$2 AND role IN ('manager','trainer','receptionist') RETURNING user_id,role,status",[wid,b.userId,b.role,b.status]);
 if(!item)throw new HttpError(404,'Staff member not found');await audit(wid,'staff.updated',item.user_id);result={item};
 }else if(req.method==='POST'&&section==='members'){
 if(!canRecord(access.role))throw new HttpError(403,'Reception or manager permission required');
 const b=await readJson(req);if(!validText(b.displayName,120)||!idPattern.test(b.branchId||'')||!validText(b.memberNumber,32,1))throw new HttpError(400,'Invalid member details');
 const branch=await db.query('SELECT 1 FROM gym.branches WHERE workspace_id=$1 AND id=$2 AND active FOR SHARE',[wid,b.branchId]);if(!branch.rows.length)throw new HttpError(404,'Branch not found');
 const {rows:[item]}=await db.query('INSERT INTO gym.members(workspace_id,branch_id,display_name,member_number) VALUES($1,$2,$3,$4) RETURNING id,display_name,member_number,branch_id,status',[wid,b.branchId,b.displayName.trim(),b.memberNumber.trim()]);await audit(wid,'member.created',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='plans'){
 if(!canManage(access.role))throw new HttpError(403,'Manager permission required');
 const b=await readJson(req);if(!validText(b.name)||!int(b.priceMinor,0,100000000)||!int(b.termDays,1,3660))throw new HttpError(400,'Invalid plan details');
 const {rows:[item]}=await db.query('INSERT INTO gym.plans(workspace_id,name,price_minor,term_days) VALUES($1,$2,$3,$4) RETURNING id,name,price_minor,term_days,active',[wid,b.name.trim(),b.priceMinor,b.termDays]);await audit(wid,'plan.created',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='memberships'){
 const b=await readJson(req);if(!idPattern.test(b.memberId||'')||!idPattern.test(b.planId||'')||!dateOk(b.startsOn))throw new HttpError(400,'Invalid membership details');
 const {rows:[member]}=await db.query("SELECT id FROM gym.members WHERE workspace_id=$1 AND id=$2 AND status='active' FOR UPDATE",[wid,b.memberId]);if(!member)throw new HttpError(404,'Member not found');
 const {rows:[plan]}=await db.query('SELECT price_minor,term_days FROM gym.plans WHERE workspace_id=$1 AND id=$2 AND active FOR SHARE',[wid,b.planId]);if(!plan)throw new HttpError(404,'Plan not found');
 const {rows:overlap}=await db.query("SELECT 1 FROM gym.memberships WHERE workspace_id=$1 AND member_id=$2 AND status IN ('active','paused') AND daterange(starts_on,ends_on,'[]') && daterange($3::date,$3::date+($4::integer-1),'[]')",[wid,b.memberId,b.startsOn,plan.term_days]);if(overlap.length)throw new HttpError(409,'Membership dates overlap');
 const {rows:[item]}=await db.query('INSERT INTO gym.memberships(workspace_id,member_id,plan_id,starts_on,ends_on,agreed_price_minor) VALUES($1,$2,$3,$4::date,$4::date+($5::integer-1),$6) RETURNING id,member_id,plan_id,starts_on::text,ends_on::text,agreed_price_minor,status',[wid,b.memberId,b.planId,b.startsOn,plan.term_days,plan.price_minor]);await audit(wid,'membership.created',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='payments'){
 const b=await readJson(req);if(!idPattern.test(b.membershipId||'')||!idPattern.test(b.requestId||'')||!int(b.amountMinor,1,100000000)||!['cash','card_external','bank_transfer','other'].includes(b.method)||typeof(b.reference??'')!=='string'||(b.reference||'').length>120)throw new HttpError(400,'Invalid payment details');
 const {rows:[membership]}=await db.query("SELECT agreed_price_minor FROM gym.memberships WHERE workspace_id=$1 AND id=$2 AND status<>'cancelled' FOR UPDATE",[wid,b.membershipId]);if(!membership)throw new HttpError(404,'Membership not found');
 const {rows:seen}=await db.query('SELECT id FROM gym.payments WHERE workspace_id=$1 AND request_id=$2',[wid,b.requestId]);if(seen.length)throw new HttpError(409,'Payment already recorded');
 const {rows:[sum]}=await db.query('SELECT COALESCE(sum(amount_minor),0) AS paid FROM gym.payments WHERE workspace_id=$1 AND membership_id=$2',[wid,b.membershipId]);if(b.amountMinor>Number(membership.agreed_price_minor)-Number(sum.paid))throw new HttpError(409,'Amount exceeds outstanding balance');
 const {rows:[item]}=await db.query('INSERT INTO gym.payments(workspace_id,membership_id,amount_minor,method,reference,recorded_by,request_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,amount_minor,method,received_at',[wid,b.membershipId,b.amountMinor,b.method,b.reference||null,uid,b.requestId]);await audit(wid,'payment.recorded',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='checkins'){
 if(!canRecord(access.role))throw new HttpError(403,'Reception or manager permission required');
 const b=await readJson(req);if(!idPattern.test(b.memberId||'')||!idPattern.test(b.branchId||'')||!['in','out'].includes(b.direction))throw new HttpError(400,'Invalid visit');
 const {rows:[member]}=await db.query('SELECT status FROM gym.members WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[wid,b.memberId]);if(!member)throw new HttpError(404,'Member not found');
 if(b.direction==='out'){
 const {rows:[item]}=await db.query('UPDATE gym.checkins SET checked_out_at=now() WHERE workspace_id=$1 AND member_id=$2 AND branch_id=$3 AND checked_out_at IS NULL RETURNING id,checked_out_at',[wid,b.memberId,b.branchId]);if(!item)throw new HttpError(409,'No open visit at this branch');await audit(wid,'visit.checkout',item.id);result={item};
 }else{
 if(member.status!=='active')throw new HttpError(409,'Member is not active');const {rows:branch}=await db.query('SELECT 1 FROM gym.branches WHERE workspace_id=$1 AND id=$2 AND active FOR SHARE',[wid,b.branchId]);if(!branch.length)throw new HttpError(404,'Branch not found');
 const {rows:membership}=await db.query("SELECT 1 FROM gym.memberships s JOIN gym.workspaces w ON w.id=s.workspace_id WHERE s.workspace_id=$1 AND s.member_id=$2 AND s.status='active' AND (now() AT TIME ZONE w.timezone)::date BETWEEN s.starts_on AND s.ends_on",[wid,b.memberId]);if(!membership.length)throw new HttpError(409,'No active membership today');
 const {rows:[item]}=await db.query('INSERT INTO gym.checkins(workspace_id,member_id,branch_id) VALUES($1,$2,$3) RETURNING id,checked_in_at',[wid,b.memberId,b.branchId]);await audit(wid,'visit.checkin',item.id);result={item};status=201;
 }
 }else throw new HttpError(405,'Method not allowed');
 }
 await db.query('COMMIT');return reply(status,result);
 }catch(e){if(db)await db.query('ROLLBACK').catch(()=>{});if(e instanceof HttpError)return reply(e.status,{error:e.message});if(e.code==='23505')return reply(409,{error:'Already exists'});return reply(500,{error:'Request failed'});}
 finally{db?.release();}
 }};
}
