import {randomBytes,createHash} from 'node:crypto';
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
 if(req.method==='GET'&&path==='/health')return reply(200,{ok:true,service:'gym-api',version:4});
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
 const {rows:platform}=await db.query('SELECT 1 FROM gym.platform_admins WHERE user_id=$1 AND revoked_at IS NULL',[uid]);
 result={user:{id:account.id,name:account.name,email:account.email},workspaces:rows,platformAdmin:platform.length>0};
 }else if(req.method==='GET'&&path==='/invitations'){
 const {rows}=await db.query("SELECT * FROM (SELECT i.id,w.name AS gym_name,i.role,i.expires_at,i.created_at FROM gym.staff_invitations i JOIN gym.workspaces w ON w.id=i.workspace_id WHERE i.email=lower($1) AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND w.archived_at IS NULL UNION ALL SELECT i.id,w.name,'member',i.expires_at,i.created_at FROM gym.member_invitations i JOIN gym.workspaces w ON w.id=i.workspace_id WHERE i.email=lower($1) AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND w.archived_at IS NULL) q ORDER BY created_at DESC LIMIT 50",[account.email]);result={items:rows};
 }else if(req.method==='POST'&&/^\/invitations\/[0-9a-f-]+\/accept$/i.test(path)){
 const iid=path.split('/')[2];if(!idPattern.test(iid))throw new HttpError(404,'Invitation not found');
 const {rows:[inv]}=await db.query("SELECT i.workspace_id,i.role FROM gym.staff_invitations i JOIN gym.workspaces w ON w.id=i.workspace_id WHERE i.id=$1 AND i.email=lower($2) AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND w.archived_at IS NULL FOR UPDATE OF i",[iid,account.email]);
 if(inv){
 const added=await db.query("INSERT INTO gym.workspace_users(workspace_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING user_id",[inv.workspace_id,uid,inv.role]);
 if(!added.rows.length)throw new HttpError(409,'You already have a workspace role');
 await db.query('UPDATE gym.staff_invitations SET accepted_at=now(),accepted_by=$1 WHERE id=$2',[uid,iid]);await audit(inv.workspace_id,'staff.invitation_accepted',iid);result={ok:true,workspaceId:inv.workspace_id};
 }else{
 const {rows:[mi]}=await db.query("SELECT i.workspace_id,i.member_id FROM gym.member_invitations i JOIN gym.workspaces w ON w.id=i.workspace_id WHERE i.id=$1 AND i.email=lower($2) AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND w.archived_at IS NULL FOR UPDATE OF i",[iid,account.email]);
 if(!mi)throw new HttpError(404,'Invitation not found or expired');
 const {rows:[member]}=await db.query("SELECT linked_user_id,status FROM gym.members WHERE workspace_id=$1 AND id=$2 FOR UPDATE",[mi.workspace_id,mi.member_id]);if(!member||member.linked_user_id||member.status!=='active')throw new HttpError(409,'Member account unavailable');
 const added=await db.query("INSERT INTO gym.workspace_users(workspace_id,user_id,role) VALUES($1,$2,'member') ON CONFLICT DO NOTHING RETURNING user_id",[mi.workspace_id,uid]);if(!added.rows.length)throw new HttpError(409,'You already have a workspace role');
 await db.query('UPDATE gym.members SET linked_user_id=$3 WHERE workspace_id=$1 AND id=$2',[mi.workspace_id,mi.member_id,uid]);await db.query('UPDATE gym.member_invitations SET accepted_at=now(),accepted_by=$1 WHERE id=$2',[uid,iid]);await audit(mi.workspace_id,'member.invitation_accepted',iid);result={ok:true,workspaceId:mi.workspace_id};
 }
 }else if(path==='/platform'||path==='/platform/workspace-status'){
 const {rows:admin}=await db.query('SELECT 1 FROM gym.platform_admins WHERE user_id=$1 AND revoked_at IS NULL FOR SHARE',[uid]);if(!admin.length)throw new HttpError(403,'Platform admin permission required');
 if(req.method==='GET'&&path==='/platform'){
 const {rows}=await db.query("SELECT w.id,w.name,w.currency,w.created_at,w.archived_at,(SELECT count(*) FROM gym.workspace_users u WHERE u.workspace_id=w.id AND u.status='active') AS accounts,(SELECT count(*) FROM gym.members m WHERE m.workspace_id=w.id AND m.status='active') AS members FROM gym.workspaces w ORDER BY w.created_at DESC LIMIT 200");result={workspaces:rows};
 }else if(req.method==='POST'&&path==='/platform/workspace-status'){
 const b=await readJson(req);if(!idPattern.test(b.workspaceId||'')||!['suspend','restore'].includes(b.action)||!validText(b.reason,300,5))throw new HttpError(400,'Workspace action and reason required');
 const {rows:[item]}=await db.query("UPDATE gym.workspaces SET archived_at=CASE WHEN $2='suspend' THEN COALESCE(archived_at,now()) ELSE NULL END WHERE id=$1 RETURNING id,name,archived_at",[b.workspaceId,b.action]);if(!item)throw new HttpError(404,'Workspace not found');
 await db.query('INSERT INTO gym.platform_audit(actor_user_id,workspace_id,action,reason) VALUES($1,$2,$3,$4)',[uid,b.workspaceId,'workspace.'+b.action,b.reason.trim()]);result={item};
 }else throw new HttpError(405,'Method not allowed');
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
 const m=path.match(/^\/workspaces\/([^/]+)\/(dashboard|branches|members|plans|staff|staff-invitations|staff-status|memberships|payments|checkins|member-invitations|member-home|qr-pass|qr-redeem|classes|class-booking|workouts|progress|preferences|trainer-assignments|reports)$/);
 if(!m||!idPattern.test(m[1]))throw new HttpError(404,'Not found');
 const wid=m[1],section=m[2];
 const {rows:[access]}=await db.query("SELECT u.role FROM gym.workspace_users u JOIN gym.workspaces w ON w.id=u.workspace_id WHERE u.workspace_id=$1 AND u.user_id=$2 AND u.status='active' AND w.archived_at IS NULL FOR SHARE OF u,w",[wid,uid]);
 if(!access)throw new HttpError(404,'Workspace not found');
 if(access.role==='member'){
 const {rows:[member]}=await db.query("SELECT id,display_name,member_number,status,branch_id FROM gym.members WHERE workspace_id=$1 AND linked_user_id=$2 FOR SHARE",[wid,uid]);if(!member||member.status!=='active')throw new HttpError(403,'Membership unavailable');
 if(req.method==='GET'&&section==='member-home'){
 const {rows:memberships}=await db.query("SELECT s.id,s.starts_on::text,s.ends_on::text,s.status,p.name AS plan_name,s.agreed_price_minor,COALESCE((SELECT sum(t.amount_minor) FROM gym.payments t WHERE t.workspace_id=s.workspace_id AND t.membership_id=s.id),0) AS paid_minor FROM gym.memberships s JOIN gym.plans p ON p.workspace_id=s.workspace_id AND p.id=s.plan_id WHERE s.workspace_id=$1 AND s.member_id=$2 ORDER BY starts_on DESC LIMIT 50",[wid,member.id]);
 const {rows:branches}=await db.query('SELECT id,name,address FROM gym.branches WHERE workspace_id=$1 AND active ORDER BY name',[wid]);
 const {rows:visits}=await db.query("SELECT c.checked_in_at,c.checked_out_at,b.name AS branch_name FROM gym.checkins c JOIN gym.branches b ON b.workspace_id=c.workspace_id AND b.id=c.branch_id WHERE c.workspace_id=$1 AND c.member_id=$2 ORDER BY c.checked_in_at DESC LIMIT 50",[wid,member.id]);const {rows:workouts}=await db.query("SELECT id,title,program,created_at FROM gym.workout_plans WHERE workspace_id=$1 AND member_id=$2 AND active ORDER BY created_at DESC LIMIT 50",[wid,member.id]);
 const {rows:progress}=await db.query("SELECT id,exercise,sets,reps,load_kg,performed_on::text FROM gym.progress_logs WHERE workspace_id=$1 AND member_id=$2 ORDER BY performed_on DESC,created_at DESC LIMIT 100",[wid,member.id]);
 const {rows:[prefs]}=await db.query('SELECT renewal_reminders,class_reminders FROM gym.notification_preferences WHERE workspace_id=$1 AND user_id=$2',[wid,uid]);
 const preferences=prefs||{renewal_reminders:true,class_reminders:true};const notifications=[];
 if(preferences.renewal_reminders){const {rows:[due]}=await db.query("SELECT s.ends_on::text FROM gym.memberships s JOIN gym.workspaces w ON w.id=s.workspace_id WHERE s.workspace_id=$1 AND s.member_id=$2 AND s.status='active' AND (now() AT TIME ZONE w.timezone)::date BETWEEN s.starts_on AND s.ends_on AND s.ends_on<=(now() AT TIME ZONE w.timezone)::date+7 AND NOT EXISTS(SELECT 1 FROM gym.memberships n WHERE n.workspace_id=s.workspace_id AND n.member_id=s.member_id AND n.status='active' AND n.starts_on=s.ends_on+1) ORDER BY s.ends_on LIMIT 1",[wid,member.id]);if(due)notifications.push({type:'renewal',text:'Your membership ends on '+due.ends_on+'.'});}
 if(preferences.class_reminders){const {rows:upcoming}=await db.query("SELECT c.name,c.starts_at FROM gym.class_bookings b JOIN gym.classes c ON c.workspace_id=b.workspace_id AND c.id=b.class_id WHERE b.workspace_id=$1 AND b.member_id=$2 AND b.status='booked' AND c.cancelled_at IS NULL AND c.starts_at BETWEEN now() AND now()+interval '24 hours' ORDER BY c.starts_at LIMIT 10",[wid,member.id]);for(const c of upcoming)notifications.push({type:'class',text:'Upcoming class: '+c.name,startsAt:c.starts_at});}
 result={member,memberships,branches,visits,workouts,progress,preferences,notifications};
 }else if(req.method==='POST'&&section==='progress'){
 const b=await readJson(req);if(!validText(b.exercise,100)||!int(b.sets,1,100)||!int(b.reps,1,1000)||!(b.loadKg===null||typeof b.loadKg==='number'&&Number.isFinite(b.loadKg)&&b.loadKg>=0&&b.loadKg<=2000)||!dateOk(b.performedOn))throw new HttpError(400,'Enter valid exercise details');
 const {rows:[item]}=await db.query('INSERT INTO gym.progress_logs(workspace_id,member_id,exercise,sets,reps,load_kg,performed_on) VALUES($1,$2,$3,$4,$5,$6,$7::date) RETURNING id,exercise,sets,reps,load_kg,performed_on::text',[wid,member.id,b.exercise.trim(),b.sets,b.reps,b.loadKg,b.performedOn]);result={item};status=201;
 }else if(req.method==='POST'&&section==='preferences'){
 const b=await readJson(req);if(typeof b.renewalReminders!=='boolean'||typeof b.classReminders!=='boolean')throw new HttpError(400,'Invalid preference');
 await db.query('INSERT INTO gym.notification_preferences(workspace_id,user_id,renewal_reminders,class_reminders) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,user_id) DO UPDATE SET renewal_reminders=excluded.renewal_reminders,class_reminders=excluded.class_reminders',[wid,uid,b.renewalReminders,b.classReminders]);result={ok:true};
 }else if(req.method==='POST'&&section==='qr-pass'){
 const b=await readJson(req);if(!idPattern.test(b.branchId||''))throw new HttpError(400,'Invalid branch');
 await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[wid+':qr:'+member.id]);
 const {rows:branch}=await db.query('SELECT 1 FROM gym.branches WHERE workspace_id=$1 AND id=$2 AND active',[wid,b.branchId]);if(!branch.length)throw new HttpError(404,'Branch not found');
 const {rows:active}=await db.query("SELECT 1 FROM gym.memberships s JOIN gym.workspaces w ON w.id=s.workspace_id WHERE s.workspace_id=$1 AND s.member_id=$2 AND s.status='active' AND (now() AT TIME ZONE w.timezone)::date BETWEEN s.starts_on AND s.ends_on",[wid,member.id]);if(!active.length)throw new HttpError(409,'No active membership today');
 await db.query('UPDATE gym.qr_passes SET expires_at=now() WHERE workspace_id=$1 AND member_id=$2 AND used_at IS NULL AND expires_at>now()',[wid,member.id]);
 const token=randomBytes(32).toString('hex');const {rows:[pass]}=await db.query('INSERT INTO gym.qr_passes(workspace_id,member_id,branch_id,token_hash) VALUES($1,$2,$3,$4) RETURNING expires_at',[wid,member.id,b.branchId,createHash('sha256').update(token).digest('hex')]);result={token:'FORGE:'+token,expiresAt:pass.expires_at};
 }else if(req.method==='GET'&&section==='classes'){
 const {rows}=await db.query("SELECT c.id,c.name,c.starts_at,c.ends_at,c.capacity,b.name AS branch_name,(SELECT count(*) FROM gym.class_bookings s WHERE s.workspace_id=c.workspace_id AND s.class_id=c.id AND s.status='booked') AS booked,(SELECT status FROM gym.class_bookings o WHERE o.workspace_id=c.workspace_id AND o.class_id=c.id AND o.member_id=$2) AS my_status FROM gym.classes c JOIN gym.branches b ON b.workspace_id=c.workspace_id AND b.id=c.branch_id WHERE c.workspace_id=$1 AND c.cancelled_at IS NULL AND c.starts_at>now() AND b.active ORDER BY c.starts_at LIMIT 100",[wid,member.id]);result={items:rows};
 }else if(req.method==='POST'&&section==='class-booking'){
 const b=await readJson(req);if(!idPattern.test(b.classId||'')||!['book','cancel'].includes(b.action))throw new HttpError(400,'Invalid class booking');
 const {rows:[cls]}=await db.query("SELECT c.capacity,c.starts_at,w.timezone FROM gym.classes c JOIN gym.workspaces w ON w.id=c.workspace_id WHERE c.workspace_id=$1 AND c.id=$2 AND c.cancelled_at IS NULL AND c.starts_at>now() FOR UPDATE OF c",[wid,b.classId]);if(!cls)throw new HttpError(404,'Class unavailable');
 if(b.action==='cancel'){const q=await db.query("UPDATE gym.class_bookings SET status='cancelled' WHERE workspace_id=$1 AND class_id=$2 AND member_id=$3 AND status='booked' RETURNING member_id",[wid,b.classId,member.id]);if(!q.rows.length)throw new HttpError(409,'No active booking');await audit(wid,'class.cancelled',b.classId);result={ok:true};}
 else{
 const {rows:active}=await db.query("SELECT 1 FROM gym.memberships WHERE workspace_id=$1 AND member_id=$2 AND status='active' AND ($3::timestamptz AT TIME ZONE $4)::date BETWEEN starts_on AND ends_on",[wid,member.id,cls.starts_at,cls.timezone]);if(!active.length)throw new HttpError(409,'No membership covering class date');
 const {rows:[current]}=await db.query("SELECT status FROM gym.class_bookings WHERE workspace_id=$1 AND class_id=$2 AND member_id=$3",[wid,b.classId,member.id]);if(current?.status==='booked')throw new HttpError(409,'Already booked');
 const {rows:[count]}=await db.query("SELECT count(*) AS n FROM gym.class_bookings WHERE workspace_id=$1 AND class_id=$2 AND status='booked'",[wid,b.classId]);if(Number(count.n)>=cls.capacity)throw new HttpError(409,'Class full');
 await db.query("INSERT INTO gym.class_bookings(workspace_id,class_id,member_id) VALUES($1,$2,$3) ON CONFLICT (workspace_id,class_id,member_id) DO UPDATE SET status='booked',booked_at=now()",[wid,b.classId,member.id]);await audit(wid,'class.booked',b.classId);result={ok:true};status=201;}
 }else throw new HttpError(403,'Member access only');
 }else{
 if(!staff(access.role))throw new HttpError(403,'Staff permission required');
 if(['trainer-assignments','reports'].includes(section)&&!canManage(access.role))throw new HttpError(403,'Manager permission required');
 if(['staff','staff-invitations','staff-status'].includes(section)&&access.role!=='owner')throw new HttpError(403,'Owner permission required');
 if(['payments','memberships','member-invitations','qr-redeem'].includes(section)&&!canRecord(access.role))throw new HttpError(403,'Reception or manager permission required');
 if(req.method==='GET'&&section==='dashboard'){
 const {rows:[stats]}=await db.query("SELECT (SELECT count(*) FROM gym.members WHERE workspace_id=$1 AND status='active') AS members,(SELECT count(*) FROM gym.memberships WHERE workspace_id=$1 AND status='active' AND (now() AT TIME ZONE (SELECT timezone FROM gym.workspaces WHERE id=$1))::date BETWEEN starts_on AND ends_on) AS active_memberships,(SELECT count(*) FROM gym.checkins WHERE workspace_id=$1 AND checked_out_at IS NULL) AS checked_in,(SELECT count(*) FROM gym.branches WHERE workspace_id=$1 AND active) AS branches",[wid]); result={stats};
 }else if(req.method==='GET'&&section==='workouts'){
 if(!canManage(access.role)&&access.role!=='trainer')throw new HttpError(403,'Trainer or manager permission required');
 const {rows}=await db.query("SELECT p.id,p.member_id,p.title,p.program,p.active,p.created_at,m.display_name FROM gym.workout_plans p JOIN gym.members m ON m.workspace_id=p.workspace_id AND m.id=p.member_id WHERE p.workspace_id=$1 AND ($2 OR EXISTS(SELECT 1 FROM gym.member_trainers t WHERE t.workspace_id=p.workspace_id AND t.member_id=p.member_id AND t.trainer_id=$3)) ORDER BY p.created_at DESC LIMIT 100",[wid,canManage(access.role),uid]);result={items:rows};
 }else if(req.method==='GET'&&section==='reports'){
 const {rows:[summary]}=await db.query("SELECT w.currency,(SELECT count(*) FROM gym.members m WHERE m.workspace_id=w.id AND m.status='active') AS members,(SELECT count(*) FROM gym.checkins c WHERE c.workspace_id=w.id AND c.checked_in_at>=now()-interval '30 days') AS visits_30d,(SELECT COALESCE(sum(p.amount_minor),0) FROM gym.payments p WHERE p.workspace_id=w.id AND p.received_at>=now()-interval '30 days') AS received_30d,(SELECT COALESCE(sum(GREATEST(s.agreed_price_minor-COALESCE((SELECT sum(p.amount_minor) FROM gym.payments p WHERE p.workspace_id=s.workspace_id AND p.membership_id=s.id),0),0)),0) FROM gym.memberships s WHERE s.workspace_id=w.id AND s.status<>'cancelled') AS outstanding_minor,(SELECT count(*) FROM gym.memberships s WHERE s.workspace_id=w.id AND s.status='active' AND s.ends_on BETWEEN (now() AT TIME ZONE w.timezone)::date AND (now() AT TIME ZONE w.timezone)::date+7) AS expiring_7d FROM gym.workspaces w WHERE w.id=$1",[wid]);result={summary};
 }else if(req.method==='GET'){
 const queries={branches:'SELECT id,name,address,active FROM gym.branches WHERE workspace_id=$1 ORDER BY name LIMIT 200',members:'SELECT id,branch_id,display_name,member_number,status FROM gym.members WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100',plans:'SELECT id,name,price_minor,term_days,active FROM gym.plans WHERE workspace_id=$1 ORDER BY name LIMIT 100',
 staff:"SELECT u.user_id,u.role,u.status,a.name,a.email FROM gym.workspace_users u JOIN neon_auth.\"user\" a ON a.id=u.user_id WHERE u.workspace_id=$1 AND u.role<>'member' ORDER BY u.created_at LIMIT 100",
 'staff-invitations':"SELECT id,email,role,created_at,expires_at,accepted_at,revoked_at FROM gym.staff_invitations WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100",
 memberships:"SELECT s.id,s.member_id,s.plan_id,s.starts_on::text,s.ends_on::text,s.agreed_price_minor,s.status,m.display_name,m.member_number,p.name AS plan_name,COALESCE((SELECT sum(amount_minor) FROM gym.payments t WHERE t.workspace_id=s.workspace_id AND t.membership_id=s.id),0) AS paid_minor FROM gym.memberships s JOIN gym.members m ON m.workspace_id=s.workspace_id AND m.id=s.member_id JOIN gym.plans p ON p.workspace_id=s.workspace_id AND p.id=s.plan_id WHERE s.workspace_id=$1 ORDER BY s.starts_on DESC,s.created_at DESC LIMIT 100",
 payments:"SELECT t.id,t.membership_id,t.amount_minor,t.method,t.reference,t.received_at,m.display_name FROM gym.payments t JOIN gym.memberships s ON s.workspace_id=t.workspace_id AND s.id=t.membership_id JOIN gym.members m ON m.workspace_id=s.workspace_id AND m.id=s.member_id WHERE t.workspace_id=$1 ORDER BY received_at DESC LIMIT 100",
 'trainer-assignments':"SELECT t.member_id,t.trainer_id,m.display_name,a.name AS trainer_name FROM gym.member_trainers t JOIN gym.members m ON m.workspace_id=t.workspace_id AND m.id=t.member_id JOIN neon_auth.\"user\" a ON a.id=t.trainer_id WHERE t.workspace_id=$1 ORDER BY t.assigned_at DESC LIMIT 200",
 'member-invitations':"SELECT i.id,i.member_id,i.email,i.expires_at,i.accepted_at,m.display_name FROM gym.member_invitations i JOIN gym.members m ON m.workspace_id=i.workspace_id AND m.id=i.member_id WHERE i.workspace_id=$1 ORDER BY i.created_at DESC LIMIT 100",
 classes:"SELECT c.id,c.name,c.starts_at,c.ends_at,c.capacity,c.trainer_id,b.name AS branch_name,(SELECT count(*) FROM gym.class_bookings s WHERE s.workspace_id=c.workspace_id AND s.class_id=c.id AND s.status='booked') AS booked FROM gym.classes c JOIN gym.branches b ON b.workspace_id=c.workspace_id AND b.id=c.branch_id WHERE c.workspace_id=$1 AND c.cancelled_at IS NULL ORDER BY c.starts_at DESC LIMIT 100",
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
 }else if(req.method==='POST'&&section==='member-invitations'){
 const b=await readJson(req),email=String(b.email||'').trim().toLowerCase();if(!idPattern.test(b.memberId||'')||!validEmail(email))throw new HttpError(400,'Member and email required');
 const {rows:[m]}=await db.query("SELECT linked_user_id,status FROM gym.members WHERE workspace_id=$1 AND id=$2 FOR UPDATE",[wid,b.memberId]);if(!m||m.status!=='active'||m.linked_user_id)throw new HttpError(409,'Member unavailable or already linked');
 const {rows:pending}=await db.query('SELECT 1 FROM gym.member_invitations WHERE workspace_id=$1 AND member_id=$2 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()',[wid,b.memberId]);if(pending.length)throw new HttpError(409,'Pending invitation exists');
 const {rows:[item]}=await db.query('INSERT INTO gym.member_invitations(workspace_id,member_id,email,invited_by) VALUES($1,$2,$3,$4) RETURNING id,email,expires_at',[wid,b.memberId,email,uid]);await audit(wid,'member.invited',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='qr-redeem'){
 const b=await readJson(req);if(typeof b.token!=='string'||!/^FORGE:[a-f0-9]{64}$/.test(b.token))throw new HttpError(400,'Invalid check-in pass');
 const hash=createHash('sha256').update(b.token.slice(6)).digest('hex');
 const {rows:[pass]}=await db.query("SELECT id,member_id,branch_id FROM gym.qr_passes WHERE workspace_id=$1 AND token_hash=$2 AND expires_at>now() AND used_at IS NULL FOR UPDATE",[wid,hash]);if(!pass)throw new HttpError(404,'Pass expired or invalid');
 const {rows:[m]}=await db.query('SELECT status FROM gym.members WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[wid,pass.member_id]);if(!m||m.status!=='active')throw new HttpError(409,'Member inactive');
 const {rows:active}=await db.query("SELECT 1 FROM gym.memberships s JOIN gym.workspaces w ON w.id=s.workspace_id JOIN gym.branches b ON b.workspace_id=s.workspace_id AND b.id=$3 AND b.active WHERE s.workspace_id=$1 AND s.member_id=$2 AND s.status='active' AND (now() AT TIME ZONE w.timezone)::date BETWEEN s.starts_on AND s.ends_on",[wid,pass.member_id,pass.branch_id]);if(!active.length)throw new HttpError(409,'No active membership or branch unavailable');
 const {rows:[item]}=await db.query('INSERT INTO gym.checkins(workspace_id,member_id,branch_id) VALUES($1,$2,$3) RETURNING id,checked_in_at',[wid,pass.member_id,pass.branch_id]);await db.query('UPDATE gym.qr_passes SET used_at=now() WHERE workspace_id=$1 AND id=$2',[wid,pass.id]);await audit(wid,'visit.qr_checkin',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='classes'){
 if(!canManage(access.role))throw new HttpError(403,'Manager permission required');
 const b=await readJson(req);if(!validText(b.name)||!idPattern.test(b.branchId||'')||!int(b.capacity,1,250)||typeof b.startsAt!=='string'||typeof b.endsAt!=='string'||!Number.isFinite(Date.parse(b.startsAt))||!Number.isFinite(Date.parse(b.endsAt))||Date.parse(b.startsAt)<=Date.now()||Date.parse(b.endsAt)<=Date.parse(b.startsAt)||Date.parse(b.endsAt)-Date.parse(b.startsAt)>86400000)throw new HttpError(400,'Invalid class details');
 const {rows:branch}=await db.query('SELECT 1 FROM gym.branches WHERE workspace_id=$1 AND id=$2 AND active FOR SHARE',[wid,b.branchId]);if(!branch.length)throw new HttpError(404,'Branch not found');
 let trainer=null;if(b.trainerId){if(!idPattern.test(b.trainerId))throw new HttpError(400,'Invalid trainer');const {rows:t}=await db.query("SELECT user_id FROM gym.workspace_users WHERE workspace_id=$1 AND user_id=$2 AND role='trainer' AND status='active' FOR SHARE",[wid,b.trainerId]);if(!t.length)throw new HttpError(404,'Trainer unavailable');trainer=b.trainerId;await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[wid+':class:'+trainer]);const {rows:conflict}=await db.query("SELECT 1 FROM gym.classes WHERE workspace_id=$1 AND trainer_id=$2 AND cancelled_at IS NULL AND tstzrange(starts_at,ends_at,'[)') && tstzrange($3::timestamptz,$4::timestamptz,'[)')",[wid,trainer,b.startsAt,b.endsAt]);if(conflict.length)throw new HttpError(409,'Trainer already has a class at that time');}
 const {rows:[item]}=await db.query('INSERT INTO gym.classes(workspace_id,branch_id,trainer_id,name,starts_at,ends_at,capacity) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,name,starts_at,ends_at,capacity',[wid,b.branchId,trainer,b.name.trim(),b.startsAt,b.endsAt,b.capacity]);await audit(wid,'class.created',item.id);result={item};status=201;
 }else if(req.method==='POST'&&section==='trainer-assignments'){
 const b=await readJson(req);if(!idPattern.test(b.memberId||'')||!idPattern.test(b.trainerId||''))throw new HttpError(400,'Member and trainer required');
 const {rows:m}=await db.query("SELECT id FROM gym.members WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE",[wid,b.memberId]);const {rows:t}=await db.query("SELECT user_id FROM gym.workspace_users WHERE workspace_id=$1 AND user_id=$2 AND role='trainer' AND status='active' FOR SHARE",[wid,b.trainerId]);if(!m.length||!t.length)throw new HttpError(404,'Member or trainer unavailable');
 await db.query('INSERT INTO gym.member_trainers(workspace_id,member_id,trainer_id,assigned_by) VALUES($1,$2,$3,$4)',[wid,b.memberId,b.trainerId,uid]);await audit(wid,'trainer.assigned',b.memberId);result={ok:true};status=201;
 }else if(req.method==='POST'&&section==='workouts'){
 if(!canManage(access.role)&&access.role!=='trainer')throw new HttpError(403,'Trainer or manager permission required');
 const b=await readJson(req);if(!idPattern.test(b.memberId||'')||!validText(b.title,120)||!validText(b.program,2000))throw new HttpError(400,'Invalid workout plan');
 const {rows:m}=await db.query("SELECT id FROM gym.members WHERE workspace_id=$1 AND id=$2 AND status='active' FOR SHARE",[wid,b.memberId]);if(!m.length)throw new HttpError(404,'Member unavailable');
 if(!canManage(access.role)){const {rows:assignment}=await db.query('SELECT 1 FROM gym.member_trainers WHERE workspace_id=$1 AND member_id=$2 AND trainer_id=$3 FOR SHARE',[wid,b.memberId,uid]);if(!assignment.length)throw new HttpError(403,'Member not assigned to trainer');}
 const {rows:[item]}=await db.query('INSERT INTO gym.workout_plans(workspace_id,member_id,assigned_by,title,program) VALUES($1,$2,$3,$4,$5) RETURNING id,title,program,created_at',[wid,b.memberId,uid,b.title.trim(),b.program.trim()]);await audit(wid,'workout.assigned',item.id);result={item};status=201;
 }else throw new HttpError(405,'Method not allowed');
 }
 }
 await db.query('COMMIT');return reply(status,result);
 }catch(e){if(db)await db.query('ROLLBACK').catch(()=>{});if(e instanceof HttpError)return reply(e.status,{error:e.message});if(e.code==='23505')return reply(409,{error:'Already exists'});return reply(500,{error:'Request failed'});}
 finally{db?.release();}
 }};
}
