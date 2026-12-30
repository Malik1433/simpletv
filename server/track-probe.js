import https from 'node:https';
import dns from 'node:dns';
import { isPrivateIp } from './ssrf.js';
import { inc } from './metrics.js';
import { readTracks } from './tracks.js';

const limit = 256 * 1024;
const memory = new Map();
let busy = 0;
const keyOf = (tag, hash, id) => JSON.stringify([tag, hash, String(id)]);

export function allowedCDN(url) {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    /^[a-z0-9.-]+\.tb-cdn\.(io|st)$/i.test(url.hostname);
}

// Pin the address used by the socket and refuse redirects and full-file replies.
function prefix(url) {
  return new Promise((resolve,reject) => {
    const req = https.get(url, {
      agent:false, family:4, signal:AbortSignal.timeout(3500),
      headers:{Range:'bytes=0-262143','Accept-Encoding':'identity'},
      lookup(host, opts, callback) {
        dns.lookup(host, {family:4}, (err,ip) => {
          if (err || isPrivateIp(ip)) return callback(Error());
          callback(null,ip,4);
        });
      }
    }, res => {
      const match = /^bytes 0-(\d+)\/(\d+)$/.exec(res.headers['content-range'] || '');
      const len = Number(match?.[1])+1;
      if (res.statusCode!==206 || !match || len>limit || len>Number(match[2]) ||
          (res.headers['content-encoding'] && res.headers['content-encoding']!=='identity')) {
        res.destroy(); return reject(Error());
      }
      const chunks=[];
      let n=0;
      res.on('error',reject);
      res.on('aborted',()=>reject(Error()));
      res.on('data',chunk=>{
        n+=chunk.length;
        if(n>len) {res.destroy();reject(Error());return;}
        chunks.push(chunk);
      });
      res.on('end',()=>n===len ? resolve(Buffer.concat(chunks)) : reject(Error()));
    });
    req.on('error',reject);
  });
}

let defaultReader = prefix;
/** Tests only: replace bounded prefix reader while preserving allowedCDN validation (pass nothing to restore). */
export function _setTrackReader(fn) {
  if (fn && process.env.NODE_ENV !== 'test') throw new Error('_setTrackReader is test-only');
  defaultReader = fn || prefix;
}

export function knownTracks(tag, hash, id) {
  const item=memory.get(keyOf(tag,hash,id));
  return item?.until>Date.now() ? item.info : undefined;
}

export async function inspectTracks(tag, hash, id, rawUrl, read=defaultReader) {
  if (id==null || busy>=3) return;
  const key=keyOf(tag,hash,id);
  if (memory.get(key)?.until>Date.now()) return;
  if (memory.size>=3000) memory.delete(memory.keys().next().value);
  memory.set(key,{until:Date.now()+300000});
  busy++;
  try {
    const url=new URL(rawUrl);
    if (!allowedCDN(url)) return;
    const info=readTracks(await read(url));
    if (!info) {inc('tracks.unavailable');return;}
    memory.set(key,{info,until:Date.now()+6*3600000});
    inc('tracks.read');
  } catch { inc('tracks.unavailable'); }
  finally {busy--;}
}
