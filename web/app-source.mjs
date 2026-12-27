import {createAuthClient} from '@neon/auth';
const el=document.querySelector('#app');
const conf=await fetch('./config.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error('Configuration unavailable');return r.json()}).catch(()=>null);
if(!conf){el.textContent='Application configuration is unavailable.';throw Error('Configuration unavailable');}
const auth=createAuthClient(conf.authUrl);
let me=null,selected=null,mode='signin',verificationEmail='';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const brand='<div class="brand"><span class="mark">F</span> Forge<span class="muted" style="font-weight:500;font-size:14px;letter-spacing:0">by Softqira</span></div>';
function notice(msg){const n=document.querySelector('.notice');if(n)n.textContent=msg||'';}
async function api(path,opts={}){
 const {data,error}=await auth.token();if(error||!data?.token)throw Error('Please sign in again.');
 const r=await fetch(new URL(path.replace(/^\//,''),conf.apiUrl),{method:opts.method||'GET',headers:{'Authorization':'Bearer '+data.token,...(opts.body?{'Content-Type':'application/json'}:{})},...(opts.body?{body:JSON.stringify(opts.body)}:{})});
 const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed');return j;
}
const input=(label,name,type='text',attrs='')=>'<label>'+label+'<input name="'+name+'" type="'+type+'" required '+attrs+'></label>';
function authView(){
 el.innerHTML='<main class="auth"><section class="hero">'+brand+'<h1>Run your gym.<br><strong>Move stronger.</strong></h1><p>Manage membership, attendance and branches in one secure workspace.</p></section><section class="card"><h2>'+ (mode==='verify'?'Verify your email':mode==='signup'?'Create your account':'Welcome back')+'</h2><div class="notice" role="alert"></div>'+(mode==='verify'?'': '<div class="tabs"><button data-mode="signin" class="'+(mode==='signin'?'':'secondary')+'">Sign in</button><button data-mode="signup" class="'+(mode==='signup'?'':'secondary')+'">Create account</button></div>')+'<form id="authform">'+(mode==='signup'?input('Full name','name','text','maxlength="100" autocomplete="name"'):'')+(mode==='verify'?input('Verification code','otp','text','inputmode="numeric" autocomplete="one-time-code" maxlength="8"'):input('Email','email','email','autocomplete="email"')+input('Password','password','password','minlength="12" autocomplete="'+(mode==='signup'?'new-password':'current-password')+'"'))+'<button type="submit">'+(mode==='verify'?'Verify email':mode==='signup'?'Create account':'Sign in')+'</button></form>'+(mode==='verify'?'<div class="actions" style="margin-top:20px"><button class="secondary" id="resend">Resend code</button><button class="secondary" data-mode="signin">Back to sign in</button></div>':'')+'</section></main>';
 document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.mode;authView()});
 const f=document.querySelector('#authform');f.onsubmit=async e=>{e.preventDefault();const btn=f.querySelector('[type=submit]');btn.disabled=true;notice('');const v=Object.fromEntries(new FormData(f));try{
 if(mode==='signup'){const {error}=await auth.signUp.email({email:v.email,password:v.password,name:v.name});if(error)throw Error(error.message);verificationEmail=v.email;mode='verify';authView();notice('Check your inbox for a verification code.');}
 else if(mode==='verify'){const {error}=await auth.emailOtp.verifyEmail({email:verificationEmail,otp:v.otp});if(error)throw Error(error.message);await start();}
 else {const {error}=await auth.signIn.email({email:v.email,password:v.password});if(error){if(error.code==='EMAIL_NOT_VERIFIED'){verificationEmail=v.email;mode='verify';authView();notice('Verify your email first.');return;}throw Error(error.message)}await start();}
 }catch(ex){notice(ex.message||'Try again');}finally{btn.disabled=false;}};
 const resend=document.querySelector('#resend');if(resend)resend.onclick=async()=>{resend.disabled=true;try{const {error}=await auth.emailOtp.sendVerificationOtp({email:verificationEmail,type:'email-verification'});if(error)throw Error(error.message);notice('Verification code requested.');}catch(e){notice(e.message)}finally{resend.disabled=false;}};
}
function shell(content){
 el.innerHTML='<main class="layout"><header class="header">'+brand+'<div class="actions">'+(me.workspaces.length?'<select aria-label="Switch gym" id="switch">'+me.workspaces.map(w=>'<option value="'+esc(w.id)+'" '+(w.id===selected?'selected':'')+'>'+esc(w.name)+'</option>').join('')+'</select>':'')+'<button id="out" class="secondary">Sign out</button></div></header>'+content+'</main>';
 document.querySelector('#out').onclick=async()=>{await auth.signOut();me=null;selected=null;mode='signin';authView()};
 const sw=document.querySelector('#switch');if(sw)sw.onchange=()=>{selected=sw.value;dashboard()};
}
function onboarding(){
 shell('<section class="card onboarding"><div class="badge">Workspace setup</div><h1>Create your gym</h1><p class="muted">Your staff and members will belong to this gym.</p><div class="notice" role="alert"></div><form id="newgym">'+input('Gym name','name','text','maxlength="100"')+input('First branch','branchName','text','maxlength="100" value="Main branch"')+'<label>Currency<select name="currency"><option>GBP</option><option>PKR</option><option>USD</option><option>EUR</option></select></label><button>Create workspace</button></form></section>');
 document.querySelector('#newgym').onsubmit=async e=>{e.preventDefault();const f=e.currentTarget,b=f.querySelector('button');b.disabled=true;try{const {workspace}=await api('/workspaces',{method:'POST',body:Object.fromEntries(new FormData(f))});selected=workspace.id;await start()}catch(err){notice(err.message)}finally{b.disabled=false}};
}
async function dashboard(){
 const wid=selected,w=me.workspaces.find(x=>x.id===wid);if(!w)return onboarding();
 if(w.role==='member'){shell('<section class="card"><h2>Member workspace</h2><p class="muted">Your member portal is not yet available.</p></section>');return}
 shell('<div class="loading">Loading your gym…</div>');
 try{
 const [d,b,m,p]=await Promise.all(['dashboard','branches','members','plans'].map(x=>api('/workspaces/'+wid+'/'+x)));
 if(selected!==wid)return;
 const cards=[['Members',d.stats.members],['Active memberships',d.stats.active_memberships],['In gym now',d.stats.checked_in],['Branches',d.stats.branches]];
 const rows=(items,render,empty)=>items.length?items.map(render).join(''):'<div class="empty">'+empty+'</div>';
 shell('<section class="dashboard-title"><div><span class="badge">'+esc(w.role)+'</span><h1>'+esc(w.name)+'</h1><p class="muted">Gym overview</p></div><button id="newworkspace" class="secondary">New gym</button></section><div class="notice" role="alert"></div><section class="kpis">'+cards.map(x=>'<article class="kpi"><small>'+x[0]+'</small><b>'+esc(x[1])+'</b></article>').join('')+'</section><div class="dashboard-grid"><section class="card"><h2>Branches</h2>'+rows(b.items,x=>'<div class="row"><div><strong>'+esc(x.name)+'</strong><small>'+esc(x.address||'No address')+'</small></div><span class="badge">'+(x.active?'Active':'Inactive')+'</span></div>','No branches')+(['owner','manager'].includes(w.role)?'<form id="branchform" style="margin-top:15px">'+input('Branch name','name','text','maxlength="100"')+'<label>Address<input name="address" maxlength="300"></label><button>Add branch</button></form>':'')+'</section><section class="card"><h2>Members</h2>'+rows(m.items,x=>'<div class="row"><strong>'+esc(x.display_name)+'</strong><small>'+esc(x.member_number)+'</small></div>','No members registered')+'</section><section class="card"><h2>Membership plans</h2>'+rows(p.items,x=>'<div class="row"><strong>'+esc(x.name)+'</strong><small>'+esc(w.currency)+' '+(Number(x.price_minor)/100).toFixed(2)+'</small></div>','No plans configured')+'</section></div>');
 document.querySelector('#newworkspace').onclick=onboarding;
 const f=document.querySelector('#branchform');if(f)f.onsubmit=async e=>{e.preventDefault();let btn=f.querySelector('button');btn.disabled=true;try{await api('/workspaces/'+wid+'/branches',{method:'POST',body:Object.fromEntries(new FormData(f))});await dashboard()}catch(err){notice(err.message)}finally{btn.disabled=false}};
 }catch(e){if(selected!==wid)return;shell('<div class="card"><h2>Could not load dashboard</h2><p>'+esc(e.message)+'</p><button id="retry">Try again</button></div>');document.querySelector('#retry').onclick=dashboard;}
}
async function start(){
 try{const {data,error}=await auth.getSession();if(error||!data?.user){authView();return}me=await api('/me');if(!me.workspaces.length){onboarding();return}if(!me.workspaces.some(w=>w.id===selected))selected=me.workspaces[0].id;await dashboard();}
 catch(e){authView();notice(e.message);}
}
await start();
