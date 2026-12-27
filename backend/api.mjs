const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validText=(s,max=100,min=2)=>typeof s==='string'&&s.trim().length>=min&&s.trim().length<=max;
const canManage=role=>['owner','manager'].includes(role);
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
 if(req.method==='GET'&&path==='/health')return reply(200,{ok:true,service:'gym-api',version:1});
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
 if(req.method==='GET'&&path==='/me'){
 const {rows}=await db.query('SELECT w.id,w.name,w.currency,w.timezone,u.role FROM gym.workspace_users u JOIN gym.workspaces w ON w.id=u.workspace_id WHERE u.user_id=$1 AND u.status=\'active\' AND w.archived_at IS NULL ORDER BY w.name',[uid]);
 result={user:{id:account.id,name:account.name,email:account.email},workspaces:rows};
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
 const m=path.match(/^\/workspaces\/([^/]+)\/(dashboard|branches|members|plans)$/);
 if(!m||!idPattern.test(m[1]))throw new HttpError(404,'Not found');
 const wid=m[1],section=m[2];
 const {rows:[access]}=await db.query("SELECT u.role FROM gym.workspace_users u JOIN gym.workspaces w ON w.id=u.workspace_id WHERE u.workspace_id=$1 AND u.user_id=$2 AND u.status='active' AND w.archived_at IS NULL FOR SHARE OF u,w",[wid,uid]);
 if(!access)throw new HttpError(404,'Workspace not found');
 if(!staff(access.role))throw new HttpError(403,'Staff permission required');
 if(req.method==='GET'&&section==='dashboard'){
 const {rows:[stats]}=await db.query("SELECT (SELECT count(*) FROM gym.members WHERE workspace_id=$1 AND status='active') AS members,(SELECT count(*) FROM gym.memberships WHERE workspace_id=$1 AND status='active' AND current_date BETWEEN starts_on AND ends_on) AS active_memberships,(SELECT count(*) FROM gym.checkins WHERE workspace_id=$1 AND checked_out_at IS NULL) AS checked_in,(SELECT count(*) FROM gym.branches WHERE workspace_id=$1 AND active) AS branches",[wid]); result={stats};
 }else if(req.method==='GET'){
 const queries={branches:'SELECT id,name,address,active FROM gym.branches WHERE workspace_id=$1 ORDER BY name LIMIT 200',members:'SELECT id,branch_id,display_name,member_number,status FROM gym.members WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 100',plans:'SELECT id,name,price_minor,term_days,active FROM gym.plans WHERE workspace_id=$1 ORDER BY name LIMIT 100'};
 result={items:(await db.query(queries[section],[wid])).rows};
 }else if(req.method==='POST'&&section==='branches'){
 if(!canManage(access.role))throw new HttpError(403,'Manager permission required');
 const body=await readJson(req);
 if(!validText(body.name)||typeof (body.address??'')!=='string'||(body.address??'').length>300)throw new HttpError(400,'Invalid branch details');
 const {rows:[item]}=await db.query('INSERT INTO gym.branches(workspace_id,name,address) VALUES($1,$2,$3) RETURNING id,name,address,active',[wid,body.name.trim(),body.address??'']);
 await db.query("INSERT INTO gym.audit_events(workspace_id,actor_user_id,action,object_id) VALUES($1,$2,'branch.created',$3)",[wid,uid,item.id]);result={item};status=201;
 }else throw new HttpError(405,'Method not allowed');
 }
 await db.query('COMMIT');return reply(status,result);
 }catch(e){if(db)await db.query('ROLLBACK').catch(()=>{});if(e instanceof HttpError)return reply(e.status,{error:e.message});if(e.code==='23505')return reply(409,{error:'Already exists'});return reply(500,{error:'Request failed'});}
 finally{db?.release();}
 }};
}
