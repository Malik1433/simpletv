// Parse only complete track tables from a bounded prefix. Do not infer the
// language of an untagged track from the default Matroska language or a filename.
const display = new Intl.DisplayNames(['en'], {type:'language', fallback:'none'});
function language(tag) {
  const code = String(tag || '').split(/[-_]/)[0].toLowerCase();
  if (!/^[a-z]{2,3}$/.test(code) || ['und','mul','zxx','mis'].includes(code)) return null;
  try { return display.of(code)?.toLowerCase() || null; } catch { return null; }
}
function result(tracks) {
  const audio = tracks.filter(t => t.type === 'audio');
  if (!audio.length) return null;
  const langs = type => [...new Set(tracks.filter(t => t.type === type).map(t => language(t.lang)).filter(Boolean))];
  return { audio: langs('audio'), subtitles: langs('sub'), count: audio.length,
    unknown: audio.filter(t => !language(t.lang)).length };
}

function vint(b, pos, id) {
  const n = Math.clz32(b[pos]) - 23;
  if (n > (id ? 4 : 8) || pos + n > b.length) throw Error();
  let v = id ? b[pos] : b[pos] & (255 >> n);
  for (let i=1;i<n;i++) v = v * 256 + b[pos+i];
  return [v, pos+n];
}
function* elements(b, start, end) {
  for (let i=start;i<end;) {
    const [id,p] = vint(b,i,true);
    const [size,a] = vint(b,p,false);
    const z = a + size;
    if (a>end || (z>end && id!==0x18538067)) throw Error();
    yield [id,a,Math.min(z,end)];
    i=z;
  }
}
function matroska(b) {
  for (const [id,start,end] of elements(b,0,b.length)) {
    if (id!==0x18538067) continue;
    for (const [kind,a,z] of elements(b,start,end)) {
      if (kind!==0x1654ae6b) continue;
      const tracks=[];
      for (const [entry,x,y] of elements(b,a,z)) {
        if (entry!==0xae) continue;
        let type, iso, ietf;
        for (const [field,i,j] of elements(b,x,y)) {
          if (field===0x83 && j-i===1) type=b[i];
          if (field===0x22b59c && j-i<=40) iso=b.toString('utf8',i,j);
          if (field===0x22b59d && j-i<=40) ietf=b.toString('utf8',i,j);
        }
        if (type===2 || type===17) tracks.push({type:type===2?'audio':'sub',lang:ietf||iso});
      }
      return result(tracks);
    }
  }
  return null;
}
function* boxes(b,start,end) {
  for(let i=start;i<end;) {
    if (i+8>end) throw Error();
    let size=b.readUInt32BE(i), a=i+8;
    const type=b.toString('latin1',i+4,a);
    if (size===1) { size=Number(b.readBigUInt64BE(a)); a+=8; }
    if (size<a-i || i+size>end) throw Error();
    yield [type,a,i+size];
    i+=size;
  }
}
function mp4(b) {
  for(const [kind,x,y] of boxes(b,0,b.length)) {
    if(kind!=='moov') continue;
    const tracks=[];
    for(const [trak,u,v] of boxes(b,x,y)) {
      if(trak!=='trak') continue;
      for(const [mdia,m,n] of boxes(b,u,v)) {
        if(mdia!=='mdia') continue;
        let handler,lang;
        for(const [field,i,j] of boxes(b,m,n)) {
          if(field==='hdlr' && i+12<=j) handler=b.toString('latin1',i+8,i+12);
          if(field==='mdhd' && b[i]<=1) {
            const offset=i+(b[i]===1?32:20);
            if(offset+2>j) throw Error();
            const value=b.readUInt16BE(offset);
            lang=String.fromCharCode(...[10,5,0].map(k=>96+((value>>k)&31)));
          }
        }
        if(handler==='soun'||['subt','sbtl','text'].includes(handler)) tracks.push({type:handler==='soun'?'audio':'sub',lang});
      }
    }
    return result(tracks);
  }
  return null;
}
export function readTracks(prefix) {
  try {
    const b=prefix.subarray(0,262144);
    if(b.readUInt32BE(0)===0x1a45dfa3) return matroska(b);
    if(b.toString('latin1',4,8)==='ftyp') return mp4(b);
  } catch { /* incomplete, malformed or unsupported header */ }
  return null;
}
