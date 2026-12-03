"""Install the first-party read-only MCP using portable, workspace-relative entries."""
from pathlib import Path
import argparse, datetime, hashlib, json, os, shutil, subprocess, sys
import yaml

def digest(value): return hashlib.sha256(value).hexdigest()

def main():
    source = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser()
    parser.add_argument('--release', type=Path, default=source.parent/'dsh-forge-workbench-build/release')
    parser.add_argument('--resume-staged', action='store_true')
    args = parser.parse_args()
    release = args.release.resolve()
    node = release/'bundled-runtime/node/node.exe'
    npm = source.parent/'dsh-forge-workbench-build/build-tools/node-v24.22.3-win-x64/node_modules/npm/bin/npm-cli.js'
    profile = release/'data/engine/profiles/web/cordis.patch.yml'
    engine = release/'bundled-runtime/engine/node_modules/@deepseek-ai/dsh/lib/bin.js'
    for path in [node, npm, profile, engine, release/'程序工作区']:
        if not path.exists(): raise RuntimeError('Required runtime/profile path is missing; nothing registered')
    original = profile.read_bytes()
    previous = yaml.load(original.decode('utf-8-sig'), Loader=yaml.BaseLoader)
    if not isinstance(previous, list): raise RuntimeError('Profile patch is not a list')
    ids = {row.get('id') for row in previous if isinstance(row, dict)}
    owned = {'forge-wechat', 'forge-qq'}
    if any(isinstance(row,dict) and owned & set((row.get('config') or {}).get('servers',{})) for row in previous): raise RuntimeError('MCP entries already exist. Refuse duplicate install; inspect current installation first.')
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    target = release/'extensions/forge-message-mcp'
    if target.exists() and (not args.resume_staged or (target/'installation.json').exists()): raise RuntimeError('Runtime extension directory exists; refuse an unreviewed overwrite')
    package = target/'integrations/message-mcp'
    package.mkdir(parents=True,exist_ok=args.resume_staged)
    for name in ['package.json', 'package-lock.json', 'server.mjs', 'core.mjs', 'policy.mjs', 'README.md']:
        origin=source/'integrations/message-mcp'/name
        if (package/name).exists() and (package/name).read_bytes()!=origin.read_bytes(): raise RuntimeError('Staged package differs from source; refuse overwrite')
        shutil.copy2(origin, package/name)
    for name in ['src/features/operations/wechat-watch-model.ts', 'src-tauri/src/wechat_watch.ps1']:
        dest=target/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(source/name,dest)
    subprocess.run([str(node), str(npm), 'ci', '--ignore-scripts', '--no-fund', '--no-audit', '--registry=https://registry.npmjs.org'], cwd=package, check=True)
    policy_path=release/'data/message-mcp/policies.json'
    policy_path.parent.mkdir(parents=True,exist_ok=True)
    if not policy_path.exists():
        empty={'version':1,'enabled':False,'rules':[],'isolated':[]}
        policy_path.write_text(json.dumps({'version':1,'channels':{'wechat':empty,'qq':empty}},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    servers={}
    for channel in ['wechat','qq']:
        servers[f'forge-{channel}']={'transport':'stdio','command':'../bundled-runtime/node/node.exe','args':['--experimental-strip-types','../extensions/forge-message-mcp/integrations/message-mcp/server.mjs','--channel',channel,'--policy','../data/message-mcp/policies.json'],'cwd':'.','toolLoading':'eager','toolCallTimeoutMs':12000,'startupTimeoutMs':15000,'closeTimeoutMs':3000}
    rows=[{'id':'mcp-manager','config':{'servers':servers}}]
    block='\n# BEGIN FORGE MESSAGE MCP (operator-installed, read-only)\n'+yaml.safe_dump(rows,allow_unicode=True,sort_keys=False)+'# END FORGE MESSAGE MCP\n'
    candidate=original+block.encode('utf-8')
    parsed=yaml.load(candidate.decode('utf-8-sig'),Loader=yaml.BaseLoader)
    if len(parsed)!=len(previous)+1 or parsed[:len(previous)]!=previous: raise RuntimeError('Profile preservation check failed')
    backup=release/'data/backups/message-mcp'/stamp
    backup.mkdir(parents=True,exist_ok=False)
    (backup/'cordis.patch.yml').write_bytes(original)
    if profile.read_bytes()!=original: raise RuntimeError('Profile changed concurrently; registration stopped')
    temp=profile.with_name('cordis.patch.message-mcp.tmp')
    with temp.open('xb') as handle: handle.write(candidate)
    os.replace(temp,profile)
    env=dict(os.environ);env['DSH_HOME']=str(release/'data/engine')
    check=subprocess.run([str(node),str(engine),'web','--dump-config'],cwd=release/'程序工作区',env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=40)
    if check.returncode:
        if profile.read_bytes()==candidate: profile.write_bytes(original)
        raise RuntimeError('Official config composition rejected registration; own profile change reverted')
    # Verify our rows only. Do not emit or save composed user settings.
    tree=yaml.load(check.stdout.decode('utf-8-sig'),Loader=yaml.BaseLoader)
    def find(value):
        if isinstance(value,dict):
            if value.get('id')=='mcp-manager': yield from set((value.get('config')or{}).get('servers',{})) & owned
            for child in value.values(): yield from find(child)
        elif isinstance(value,list):
            for child in value: yield from find(child)
    found=set(find(tree))
    if found!=owned:
        if profile.read_bytes()==candidate: profile.write_bytes(original)
        raise RuntimeError('Official composed config did not contain both MCP rows; own change reverted')
    receipt={'schema':1,'installedAt':stamp,'package':'forge-message-mcp','version':'0.1.0','sdkVersion':'1.32.2','sdkLicense':'MIT','profile':'data/engine/profiles/web/cordis.patch.yml','profileBeforeSha256':digest(original),'profileAfterSha256':digest(candidate),'backup':str(backup.relative_to(release)).replace('\\','/'),'servers':['forge-wechat','forge-qq'],'workingDirectory':'程序工作区','runtimeDirectory':'extensions/forge-message-mcp','policy':'data/message-mcp/policies.json','officialConfigComposition':'passed','engineStarted':False,'exeUpdated':False,'defaultPolicy':'paused; deny all until explicit operator configuration','unrelatedProfileRowsPreserved':True}
    (target/'installation.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(receipt,ensure_ascii=True))

if __name__=='__main__': main()
