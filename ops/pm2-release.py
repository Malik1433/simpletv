#!/usr/bin/env python3
"""SimpleTV only. Run --stage SHA before enabling any production changes."""
import hashlib, pwd
import argparse, ctypes, fcntl, json, os, re, shutil, subprocess, sys
import tempfile, time, urllib.request
from pathlib import Path

LIVE = Path('/opt/simpletv')
STATE = Path('/opt/.simpletv-releases')
REPO = 'Malik1433/simpletv'
BASE = '1cb9f72ed6b471a61ca20917ee4d1721ff9acc18'
KNOWN = '48ac0900a6cbb4e92aeffc28b1b3d72ccc2bb1b7'
SCRIPT = Path(__file__).resolve()
CHECK = 'ops/pm2-release.py'
LOCAL = 'http://127.0.0.1:7000'
def require(ok, message):
    if not ok:
        raise RuntimeError(message)

def run(*args, cwd='/', **kw):
    return subprocess.check_output(args, cwd=cwd, text=True, **kw).strip()

def fetch(url):
    req = urllib.request.Request(url, headers={'Cache-Control':'no-cache','User-Agent':'SimpleTV-release'})
    with urllib.request.urlopen(req, timeout=10) as r:
        require(r.status == 200 and r.url == url, 'Unexpected HTTP response')
        return r.read(1000000)

def api(path):
    return json.loads(fetch('https://api.github.com/repos/' + REPO + '/' + path))

def main_sha():
    sha = api('branches/main')['commit']['sha']
    require(re.fullmatch('[a-f0-9]{40}', sha), 'Invalid revision')
    return sha

def green(sha):
    runs = api('actions/workflows/blank.yml/runs?event=push&branch=main&head_sha='+sha+'&per_page=1')['workflow_runs']
    require(runs and runs[0]['head_sha'] == sha and runs[0]['head_branch'] == 'main' and
            runs[0]['event'] == 'push' and runs[0]['head_repository']['full_name'] == REPO and
            runs[0]['status'] == 'completed' and runs[0]['conclusion'] == 'success', 'Waiting for successful main CI')

def inspect_live():
    apps = [a for a in json.loads(run('pm2','jlist')) if a['name']=='simpletv']
    require(len(apps)==1, 'Expected one simpletv process')
    p = apps[0]['pm2_env']
    require(p['status']=='online' and p['exec_mode']=='fork_mode' and not p.get('watch') and
            p['pm_cwd']==str(LIVE) and p['pm_exec_path']==str(LIVE/'server/index.js') and
            p.get('DB_PATH','data/simpletv.db') in ('data/simpletv.db',str(LIVE/'data/simpletv.db')),
            'Unexpected PM2 setup or external database')
    require(json.loads(fetch(LOCAL+'/health')).get('ok') is True, 'Current health check failed')
    require(not LIVE.is_symlink() and LIVE.stat().st_uid==0 and not (LIVE.stat().st_mode & 0o022),
            'Check live folder ownership')
    for f in ('data','.env'):
        require(not (LIVE/f).is_symlink(), 'Review linked data or environment')
    return apps[0]['pid']

# Git blob IDs for commit 48ac090
FILES = {
    ".dockerignore": "928423e21369cb309ff9eece02fc2b7c6b181c9f",
    ".github/workflows/blank.yml": "bb007d8aaae67a9705796ca401d850bcb1ec99ca",
    ".gitignore": "6b424cbfb1f6018fb416bb6e484821eb47c808a0",
    "Caddyfile": "f5d686901f1bd8b17fea6d9687c9f4b336e8558b",
    "Dockerfile": "b97a25f6be616a3ecbc6e197e356e9734b59f4f2",
    "README.md": "6d4c698db5fa9008697a202a68885fe846e89824",
    "docker-compose.yml": "a621fb9b9792e717f4cdb5ddb99dbdc3a94c678d",
    "package-lock.json": "4256d6e9e0cb764758710dd52e12acc7806d5c34",
    "package.json": "8cd795255d31192dd71f8bfc79e42d08110ca587",
    "render.yaml": "ba50ac6ca488116e405f42a5de42235884874b51",
    "server/addon.js": "0363420b4ca7909261b4dbfd7d5c07b7ff820d36",
    "server/addon.test.js": "aa812b5d965bf4f5ff8eda14273e5ac94ffdabeb",
    "server/config.js": "5136dec908281f739c074c94e71c6f8067d4d254",
    "server/debrid.js": "ada00e0996c65a9e628ad1fd704c487c40ebb118",
    "server/http.js": "3d66fc34a4125c5c9b23191496998e905bc28d88",
    "server/index.js": "154327e9f2fed7ddbc5d994ee65ed06814d4e57b",
    "server/parse.js": "17289212f8a4773d1f272c5f0df93262afcbbfb4",
    "server/scrapers.js": "3d5eef60fa2adc0801b9e5c15de8612ea7ec62b7",
    "web/.gitignore": "a547bf36d8d11a4f89c59c144f24795749086dd1",
    "web/.oxlintrc.json": "1255078235d0ce4e80ac34866d5ce2af89aa6220",
    "web/index.html": "a7f13db0e3e409dda6cc4c3faa3c39c5afe40b89",
    "web/package-lock.json": "81e9a9140e5ef27f19e138716e83eb9465a68b55",
    "web/package.json": "043e08637206e9f29cebefff1475674f08523131",
    "web/public/logo.svg": "812959ee99f4f9a72a97211ef049fdae7970dfd2",
    "web/src/App.jsx": "f3a72b9259457a965b6fd7be8328fcf3d1dbc0f9",
    "web/src/index.css": "fafe0a001b91227ebe645051c553775e27e94556",
    "web/src/main.jsx": "b9a1a6deac8775b5598874b2bc3c7971d82cf211",
    "web/src/options.js": "db7d2f1b6651290ca8b0ac3efeb6ba78d6f0aa4b",
    "web/vite.config.js": "9982072c14949379a05b48f656856691a6f0ab86"
}

def fingerprint(tree):
    h=hashlib.sha256()
    for path in sorted(tree.rglob('*')):
        if path.is_symlink():
            value=os.readlink(path).encode()
        elif path.is_file():
            value=hashlib.sha256(path.read_bytes()).digest()
        else:
            continue
        h.update(str(path.relative_to(tree)).encode()+b'\0'+value+b'\0')
    return h.hexdigest()

# A single known installation has the DebridCore source tree overlaid on
# the PM2 launcher. Its original 6500e218 release remains fingerprinted.
# Only the reviewed rebrand and UI changes from 0eac0ba0 may differ.
OVERLAY_BASE = '6500e2182e2419f1f0c8eaef1774ad19d44ba682'
OVERLAY = {
    'server/index.js': 'ada750beaa59b4d9dc698b4dd0215ae11b07ae1dee3d8f78cbd727a6514c67e3',
    'server/pipeline/format.js': '5c457cc032ef58dec55db677f3d0205e03a8abe34d94d6668e7f3d65ae0f902d',
    'server/routes.test.js': 'c6bb6d38dc3987bcf7d3ab78a7608b9f6c9b88bf04587b9ac973b4f9c3954ae6',
    'server/streams.test.js': '837d998a33d2213d03619cdcb569757f9b88f96320eb2eb73df5a26744ed31d4',
    'web/index.html': '801b22b48bee960d7c468b25b93a27375a4bc1a052a6fffe7e180a6bfd33bdd0',
    'web/src/App.jsx': '6ead253e6678afd3e2658638f71e782534e94a275ae413f3634dcd96f901c3fc',
    'web/src/index.css': '89ba0a78d8e0ac1bfbdf183b9a58780838d86060e6def647ccb6882e3e11d3a0',
}

def verify_overlay():
    require((LIVE/'.simpletv-release').read_text().strip()==OVERLAY_BASE, 'Launcher changed')
    entry=LIVE/'server/index.js'
    require(entry.is_file() and not entry.is_symlink() and
            hashlib.sha256(entry.read_bytes()).hexdigest()==OVERLAY['server/index.js'],
            'Unrecognized application entry point')
    for folder in ('server','web','web/src','web/public'):
        require(not (LIVE/folder).is_symlink(), 'Linked source folder: '+folder)
    paths=[LIVE/name for name in ('package.json','package-lock.json')]
    for folder in ('server','web/src','web/public'):
        paths.extend((LIVE/folder).rglob('*'))
    if (LIVE/'web').is_dir():
        paths.extend((LIVE/'web').glob('*'))
    for path in paths:
        name=path.relative_to(LIVE).as_posix()
        if name in ('web/node_modules','web/dist'):
            continue
        require(not path.is_symlink(), 'Linked source: '+name)
        if path.is_dir() or not path.exists():
            continue
        require(path.is_file(), 'Unexpected source type: '+name)
        old=LIVE/'release'/name
        content=path.read_bytes()
        if old.is_file() and not old.is_symlink() and old.read_bytes()==content:
            continue
        require(hashlib.sha256(content).hexdigest()==OVERLAY.get(name),
                'Review local source before deployment: '+name)
    print('Verified DebridCore overlay. The original directory is retained on switch.')

def verify_source():
    # Compare every tracked live file byte-for-byte, including unstaged edits.
    managed = (LIVE/'.simpletv-release').exists()
    if managed:
        require(fingerprint(LIVE/'release')==(LIVE/'.fingerprint').read_text(),'Release files changed')
        entry=LIVE/'server/index.js'
        require(not (LIVE/'server').is_symlink() and not entry.is_symlink(), 'Linked launcher')
        if entry.read_text()!=LAUNCHER:
            verify_overlay()
        return
    require(run('git','rev-parse','HEAD',cwd=LIVE)==BASE,'Unexpected live revision')
    require(not run('git','ls-files','--others','--exclude-standard',cwd=LIVE),'Review untracked files')
    require(set(run('git','ls-files',cwd=LIVE).splitlines())==set(FILES),'Unexpected tracked paths')
    for name,expected in FILES.items():
        file = LIVE/name
        require(file.is_file() and not file.is_symlink(),'Missing or linked '+name)
        actual = run('git','hash-object','--no-filters',file,cwd=LIVE)
        if name=='web/package-lock.json' and actual.startswith('6d53bf320c'):
            print('Preserving original lockfile in existing tree. Testing clean upstream lockfile.')
        else:
            require(actual==expected, 'Unreviewed local file: '+name)


def build(src, sha):
    # Build without any PM2 environment or production database.
    env = dict(PATH='/usr/local/bin:/usr/bin:/bin', HOME=str(src.parent/'home'),
               CI='true', GIT_TERMINAL_PROMPT='0', npm_config_audit='false', npm_config_fund='false')
    def task(*args, cwd=src):
        subprocess.run(args,cwd=cwd,env=env,check=True,timeout=420,
                       user=65534,group=65534,extra_groups=[],umask=0o077)
    task('git','clone','-q','--no-checkout','https://github.com/'+REPO+'.git',src,cwd=src.parent)
    task('git','checkout','-q','--detach',sha)
    require((src/CHECK).read_bytes()==SCRIPT.read_bytes(),'Updater changed. Review before installing.')
    task('npm','install','--prefix',str(src.parent/'runtime'),'--ignore-scripts','--no-save','node-linux-x64@22')
    node = src.parent/'runtime/node_modules/node-linux-x64/bin/node'
    env['PATH']=str(node.parent)+':'+env['PATH']
    task(node,'-e','require("node:sqlite");console.log(process.version)')
    task('npm','ci','--ignore-scripts')
    task('npm','ci','--ignore-scripts',cwd=src/'web')
    if shutil.which('jq',path=env['PATH']):
        task('npm','test')
    else:
        print('jq absent. Skipping Docker-only simulation.')
        task(node,'--test',*[str(f) for f in sorted((src/'server').rglob('*.test.js')) if f.name!='deployment.test.js'])
    task('npm','run','build',cwd=src/'web')
    # Bind an ephemeral loopback socket. No real user data, refresh jobs or upstream playback.
    task(node,'--input-type=module','-e',"""
      process.env.DB_PATH=':memory:';
      const {app}=await import('./server/index.js');
      const s=app.listen(0,'127.0.0.1',async()=>{
        const get=path=>fetch('http://127.0.0.1:'+s.address().port+path);
        const h=await (await get('/health')).json();
        const m=await (await get('/manifest.json')).json();
        const ui=await (await get('/configure')).text();
        if(!h.ok||h.db!=='ok'||m.id!=='community.debridcore'||!ui.includes('DebridCore'))process.exit(1);
        console.log('SQLite, health, manifest and UI passed on loopback');
        s.close();process.exit(0);
      });
    """)
    require(node.is_file() and node.resolve()==node and src.resolve()==src, 'Unexpected build paths')
    for item in src.rglob('*'):
        if item.is_symlink():
            require(item.resolve().is_relative_to(src), 'External build link')
        else:
            require(item.is_dir() or item.is_file(), 'Unexpected build output')
    return node

def exchange(a,b):
    # Atomic directory exchange on one Linux filesystem. Neither path disappears.
    fn=ctypes.CDLL(None,use_errno=True).renameat2
    if fn(-100,os.fsencode(a),-100,os.fsencode(b),2)!=0:
        raise OSError(ctypes.get_errno(),'Directory exchange failed')

def healthy():
    for _ in range(20):
        try:
            h=json.loads(fetch(LOCAL+'/health'))
            if (h.get('ok') and h.get('db')=='ok' and
                json.loads(fetch(LOCAL+'/manifest.json'))['id']=='community.debridcore' and
                b'DebridCore' in fetch(LOCAL+'/configure')):
                return True
        except (OSError,ValueError,KeyError):
            pass
        time.sleep(1)
    return False

def switch(candidate):
    switched=False
    try:
        run('pm2','stop','simpletv')
        for name in ('data','.env'):
            source=LIVE/name
            if source.is_dir():
                shutil.copytree(source,candidate/name,symlinks=True)
            elif source.is_file():
                shutil.copy2(source,candidate/name)
        data=candidate/'data'
        data.mkdir(exist_ok=True)
        account=json.loads((candidate/'.identity').read_text())
        for path in [data,*list(data.rglob('*'))]:
            require(not path.is_symlink(),'Review linked app data')
            os.chown(path,account['uid'],account['gid'])
        exchange(LIVE,candidate)
        switched=True
        run('pm2','restart','simpletv')
        require(healthy(),'New service failed health checks')
        inspect_live()
    except BaseException:
        if switched:
            subprocess.run(['pm2','stop','simpletv'],check=False)
            exchange(LIVE,candidate)
        run('pm2','restart','simpletv')
        inspect_live()
        print('Previous SimpleTV service restored')
        raise

# Keep PM2's stored entry point and system interpreter untouched. Only this
# app's child uses the private runtime. PM2 restart/stop signals are forwarded.
LAUNCHER = """const {spawn}=require('node:child_process');
const path=require('node:path');
const root=path.dirname(__dirname);
const {uid,gid}=JSON.parse(require('node:fs').readFileSync(path.join(root,'.identity'),'utf8'));
if(!uid||!gid)throw Error('Missing service account');
const allowed=['PORT','DB_PATH','PUBLIC_URL','CONFIG_SECRET','REFRESH','ACCESS_CODE','ALLOW_LEGACY_CONFIG',
  'ALLOW_HTTP_ADDONS','KITSU_META_URL','TZ','LANG','NODE_ENV'];
const env=Object.fromEntries(allowed.filter(k=>process.env[k]!=null).map(k=>[k,process.env[k]]));
const child=spawn(path.join(root,'node22'),[path.join(root,'release/server/index.js')],
  {cwd:root,stdio:'inherit',env,uid,gid});
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>child.kill(sig));
child.on('exit',code=>process.exit(code??1));
"""

def prepare(src, node, sha):
    candidate=Path(tempfile.mkdtemp(prefix='previous-',dir=STATE))
    # Keep a complete snapshot of the previous directory after the swap.
    (candidate/'server').mkdir()
    (candidate/'server/index.js').write_text(LAUNCHER)
    (candidate/'.simpletv-release').write_text(sha)
    shutil.copyfile(node,candidate/'node22')
    (candidate/'node22').chmod(0o700)
    shutil.copytree(src,candidate/'release',symlinks=True,ignore=shutil.ignore_patterns('.git'))
    (candidate/'.fingerprint').write_text(fingerprint(candidate/'release'))
    account=pwd.getpwnam('simpletv-run')
    require(account.pw_uid>0 and account.pw_gid>0,'Invalid service account')
    identity=dict(uid=account.pw_uid,gid=account.pw_gid)
    (candidate/'.identity').write_text(json.dumps(identity))
    for f in [candidate,candidate/'node22',*list((candidate/'release').rglob('*')),candidate/'release']:
        if f.is_symlink():
            continue
        os.chown(f,0,account.pw_gid)
        f.chmod(0o750 if f.is_dir() or f==candidate/'node22' else 0o640)
    return candidate

def process(sha,apply):
    pid=inspect_live()
    verify_source()
    require(shutil.disk_usage('/opt').free>3*1024**3,'Need 3 GiB free under /opt')
    if apply:
        require(not (LIVE/'data').exists() or shutil.disk_usage('/opt').free >
                3*1024**3 + sum(p.lstat().st_size for p in (LIVE/'data').rglob('*')), 'Insufficient snapshot space')
        green(sha)
        require(not (STATE/('failed-'+sha)).exists(),'Failed revision held for review')
    with tempfile.TemporaryDirectory(prefix='simpletv-stage-',dir='/var/tmp') as temp:
        root=Path(temp)
        os.chown(root,65534,65534)
        src=root/'src'
        node=build(src,sha)
        # Freeze the build area before root checks/copies it.
        os.chown(root,0,0)
        root.chmod(0o700)
        verify_source()
        require(inspect_live()==pid,'Live process changed')
        if not apply:
            print('STAGE PASS',sha,'Production unchanged')
            return
        candidate=prepare(src,node,sha)
        require(main_sha()==sha,'Branch changed')
        green(sha)
        verify_source()
        require(inspect_live()==pid,'Live process changed')
        marker=STATE/('failed-'+sha)
        marker.touch()
        switch(candidate)
        marker.unlink()
        print('Deployed',sha,'Previous directory:',candidate)

def main():
    parser=argparse.ArgumentParser()
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--stage',metavar='COMMIT')
    group.add_argument('--apply',action='store_true')
    group.add_argument('--install',action='store_true')
    args=parser.parse_args()
    require(os.geteuid()==0 and os.uname().machine=='x86_64','Expected root on Linux x86_64')
    os.umask(0o077)
    os.chdir('/')
    lock=open('/run/simpletv-release.lock','w')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    sha=args.stage or main_sha()
    if args.stage:
        print('Checking PM2 and existing files. No live changes.',flush=True)
    require(re.fullmatch('[a-f0-9]{40}',sha),'Use a full commit SHA')
    if args.stage:
        return process(sha,False)
    if args.install:
        green(sha)
        process(sha,False)
        require(main_sha()==sha,'Branch changed')
        try:
            pwd.getpwnam('simpletv-run')
        except KeyError:
            run('useradd','--system','--user-group','--no-create-home','--shell','/usr/sbin/nologin','simpletv-run')
        dest=Path('/usr/local/sbin/simpletv-pm2-release')
        shutil.copyfile(SCRIPT,dest)
        dest.chmod(0o700)
        units=Path('/etc/systemd/system')
        (units/'simpletv-pm2-release.service').write_text("""[Unit]
Description=SimpleTV verified main update
After=network-online.target pm2-root.service
Requires=pm2-root.service
[Service]
Type=oneshot
Environment=HOME=/root PM2_HOME=/root/.pm2 PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/usr/bin/python3 /usr/local/sbin/simpletv-pm2-release --apply
TimeoutStartSec=45min
""")
        (units/'simpletv-pm2-release.timer').write_text("""[Unit]
Description=Check SimpleTV main CI
[Timer]
OnActiveSec=1min
OnUnitInactiveSec=5min
[Install]
WantedBy=timers.target
""")
        run('systemctl','daemon-reload')
        run('systemctl','enable','--now','simpletv-pm2-release.timer')
        print('Timer enabled')
        return
    STATE.mkdir(mode=0o700,exist_ok=True)
    require(not STATE.is_symlink() and STATE.stat().st_uid==0 and STATE.stat().st_mode & 0o077==0,'Check release storage')
    if (LIVE/'.simpletv-release').exists() and (LIVE/'.simpletv-release').read_text()==sha:
        return
    process(sha,True)

if __name__=='__main__':
    try:
        main()
    except Exception as err:
        sys.exit('STOP: '+str(err))
