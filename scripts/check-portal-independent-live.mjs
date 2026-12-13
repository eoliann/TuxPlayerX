// Only run against the explicitly created isolated fixture portal. No real account/device/provider is used.
import { readFile } from 'node:fs/promises';
const access=JSON.parse(await readFile(process.argv[2],'utf8'));
const base=new URL(access.url);
if(base.protocol!=='https:'||!/^\/__tpx_audit_[a-f0-9]{16}$/.test(base.pathname))throw Error('Requires the isolated audit fixture portal');
const cookies=new Map();let csrf='';
async function call(route,body,key){
 const url=new URL(access.url+'/api.php');url.searchParams.set('route',route);
 const headers={Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),Origin:base.origin};
 if(key)headers['X-Tux-Device-Key']=key;
 if(body!==undefined){headers['Content-Type']='application/json';headers['X-Portal-CSRF']=csrf;}
 const response=await fetch(url,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(30000)});
 for(const cookie of response.headers.getSetCookie()){const pair=cookie.split(';')[0],i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}
 const result=await response.json();if(!response.ok)throw Error('Independent check failed at '+route+': HTTP '+response.status);if(result.csrf)csrf=result.csrf;return result;
}
await call('session');await call('login',{username:access.username,password:access.password});
if((await call('devices')).devices.length)throw Error('Fixture unexpectedly has real devices');
const saved=await call('line/save',{subscription:{name:'Temporary server-side metadata check',type:'m3u',url:access.url+'/fixture.m3u',isDefault:false}});
let device;
try{
 const checked=await call('line/check',{id:saved.id,url:'http://127.0.0.1/ignored-injected-url'});
 if(checked.health.status!=='functional'||checked.health.channelCount!==1)throw Error('Metadata fixture did not pass the server-side check: '+checked.health.status);
 const row=(await call('lines')).lines.find(item=>item.id===saved.id);
 if(row?.healthStatus!=='functional'||!row.healthCheckedAt)throw Error('Independent result was not persisted');
 if((await call('devices')).devices.length)throw Error('A device was incorrectly required');
 console.log('Live independent check passed: HTTPS/DNS-pinned metadata fetch, result persistence and no paired device. Extra request URL ignored.');
 device=await call('device/register',{name:'Temporary saved-line validation',platform:'windows'});
 await call('pair',{code:device.pairCode});
 const send={id:saved.id,deviceId:device.deviceId};const first=await call('line/send',send);
 if(!(await call('line/send',send)).alreadySent)throw Error('Duplicate send was not deduplicated');
 const delivery=(await call('device/poll',{protocol:2},device.deviceKey)).commands;
 if(delivery.length!==1||delivery[0].id!==first.id)throw Error('Unexpected first saved-line delivery');
 await call('device/ack',{id:first.id,status:'applied'},device.deviceKey);
 const detail=await call('line/details',{id:saved.id});detail.subscription.name='Temporary edited saved line';detail.subscription.url=access.url+'/fixture.m3u?revision=2';
 await call('line/update',{id:saved.id,subscription:detail.subscription});
 if((await call('device/poll',{protocol:2},device.deviceKey)).commands.length)throw Error('Editing unexpectedly sent a command');
 const second=await call('line/send',send);const replacement=(await call('device/poll',{protocol:2},device.deviceKey)).commands;
 if(second.id===first.id||replacement.length!==2||replacement[0].action!=='delete'||replacement[0].targetId!==first.id||replacement[1].action!=='add')throw Error('Saved-line replacement ordering is incorrect');
 console.log('Live saved-line edit/send passed: owned source editing, explicit device selection, deduplication and delete-before-add replacement.');
}finally{if(device)await call('device/disconnect',{},device.deviceKey);await call('line/remove',{id:saved.id});await call('logout',{});}
