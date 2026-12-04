"""Install the first-party read-only MCP using portable, workspace-relative entries."""
from pathlib import Path
import argparse, datetime, hashlib, json, shutil, subprocess, sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from mcp_profile import merge_servers, official_check, publish_profile
from portable_layout import Layout

def digest(value): return hashlib.sha256(value).hexdigest()

def main():
    source = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser()
    parser.add_argument('--release', type=Path, default=source.parent/'dsh-forge-workbench-build/release')
    parser.add_argument('--resume-staged', action='store_true')
    args = parser.parse_args()
    release = args.release.resolve()
    paths = Layout(release)
    node = paths.path('node')/'node.exe'
    npm = source.parent/'dsh-forge-workbench-build/build-tools/node-v24.22.3-win-x64/node_modules/npm/bin/npm-cli.js'
    profile = release/'data/engine/profiles/web/cordis.patch.yml'
    engine = paths.path('engine')/'node_modules/@deepseek-ai/dsh/lib/bin.js'
    for path in [node, npm, profile, engine, paths.path('workspace')]:
        if not path.exists(): raise RuntimeError('Required runtime/profile path is missing; nothing registered')
    original = profile.read_bytes()
    servers = {f'forge-{channel}': {'transport':'stdio','command':paths.command(node),'args':['--experimental-strip-types',paths.command(paths.path('message')/'integrations/message-mcp/server.mjs'),'--channel',channel,'--policy',paths.command(paths.path('message-policy')/'policies.json')],'cwd':'.','toolLoading':'eager','toolCallTimeoutMs':12000,'startupTimeoutMs':15000,'closeTimeoutMs':3000} for channel in ['wechat', 'qq']}
    if paths.version == 2:
        for server in servers.values():
            server['args'] += ['--sdk', paths.command(paths.path('sdk')/'package.json')]
    candidate, manager = merge_servers(original, servers)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    target = paths.path('message')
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
    policy_path=paths.path('message-policy')/'policies.json'
    policy_path.parent.mkdir(parents=True,exist_ok=True)
    if not policy_path.exists():
        empty={'version':1,'enabled':False,'rules':[],'isolated':[]}
        policy_path.write_text(json.dumps({'version':1,'channels':{'wechat':empty,'qq':empty}},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    backup=release/'data/backups/message-mcp'/stamp
    backup.mkdir(parents=True,exist_ok=False)
    (backup/'cordis.patch.yml').write_bytes(original)
    publish_profile(profile, original, candidate, lambda: official_check(release, manager))
    receipt={'schema':1,'installedAt':stamp,'package':'forge-message-mcp','version':'0.1.0','sdkVersion':'1.32.2','sdkLicense':'MIT','profile':'data/engine/profiles/web/cordis.patch.yml','profileBeforeSha256':digest(original),'profileAfterSha256':digest(candidate),'backup':str(backup.relative_to(release)).replace('\\','/'),'servers':['forge-wechat','forge-qq'],'workingDirectory':str(paths.path('workspace').relative_to(release)),'runtimeDirectory':str(target.relative_to(release)),'policy':str(policy_path.relative_to(release)),'officialConfigComposition':'passed','engineStarted':False,'exeUpdated':False,'defaultPolicy':'paused; deny all until explicit operator configuration','unrelatedProfileRowsPreserved':True}
    (target/'installation.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(receipt,ensure_ascii=True))

if __name__=='__main__': main()
