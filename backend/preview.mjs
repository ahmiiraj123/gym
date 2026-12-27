import api from './index.mjs';
import html from '../web/index.html';
import styles from '../web/styles.css';
import code from '../web/app.txt';
const files=new Map([['/',[html,'text/html; charset=utf-8']],['/index.html',[html,'text/html; charset=utf-8']],['/styles.css',[styles,'text/css; charset=utf-8']],['/app.js',[code,'application/javascript; charset=utf-8']]]);
export default {async fetch(req){
 const p=new URL(req.url).pathname;
 if(req.method==='GET'&&p==='/config.json')return Response.json({authUrl:process.env.NEON_AUTH_BASE_URL,apiUrl:new URL(req.url).origin+'/'},{headers:{'Cache-Control':'no-store'}});
 if(req.method==='GET'&&files.has(p)){const [body,type]=files.get(p);return new Response(body,{headers:{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=()'}});}
 return api.fetch(req);
}};
