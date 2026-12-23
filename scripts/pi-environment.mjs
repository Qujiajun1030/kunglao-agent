import {existsSync, readFileSync} from 'node:fs';
import {delimiter, dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = JSON.parse(readFileSync(join(root, 'config/pi-baseline.json'), 'utf8'));
const semver = /^\d+\.\d+\.\d+$/;

// Inspect the first matching launcher without running Pi or loading extensions.
export function piVersion(paths, windows, exists=existsSync, read=readFileSync) {
  for (const dir of paths) {
    if (!dir || !(windows ? ['pi.cmd','pi.ps1','pi.exe'] : ['pi']).some(name=>exists(join(dir,name)))) continue;
    for (const base of [dir,join(dirname(dir),'lib'),dirname(dir)]) {
      const file=join(base,'node_modules','@earendil-works','pi-coding-agent','package.json');
      if(!exists(file)) continue;
      try {
        const pkg=JSON.parse(read(file,'utf8'));
        if(pkg.name==='@earendil-works/pi-coding-agent' && semver.test(pkg.version)) return pkg.version;
      } catch { return null; }
    }
    return null;
  }
  return null;
}

function probe(exe, args, name) {
  const result=spawnSync(exe,args,{cwd:root,encoding:'utf8',timeout:4000,windowsHide:true});
  if(result.status!==0) return null;
  return result.stdout.match(new RegExp(`^${name} (\\d+\\.\\d+\\.\\d+)(?:\\s|$)`))?.[1] ?? null;
}

export function inspectEnvironment(workspace) {
  const windows=process.platform==='win32';
  const python=join(root,'.venv',...(windows?['Scripts','python.exe']:['bin','python']));
  const actual={
    pi:piVersion((process.env.PATH||'').split(delimiter),windows),
    node:process.versions.node,
    python:existsSync(python)?probe(python,['-I','-S','--version'],'Python'):null,
    uv:probe('uv',['--version'],'uv')
  };
  const settings=join(workspace,'.pi','settings.json');
  let config='missing', absolute=false;
  if(existsSync(settings)){
    try {
      const value=JSON.parse(readFileSync(settings,'utf8').replace(/^\uFEFF/,''));
      if(!value||typeof value!=='object'||Array.isArray(value)) throw Error();
      const walk=v=>typeof v==='string'?/^(?:[a-z]:[\\/]|\/|\\\\|file:)/i.test(v):
        !!v&&typeof v==='object'&&Object.values(v).some(walk);
      absolute=walk(value);
      config='present';
    } catch {config='invalid'}
  }
  return {schema:1,time:Date.now(),platform:process.platform,baseline,actual,config,absolute,
    pythonLock:existsSync(join(root,'uv.lock')),npmLock:existsSync(join(root,'package-lock.json'))};
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const report=inspectEnvironment(process.cwd());
  console.log(JSON.stringify(report,null,2));
  if(process.argv.includes('--strict')&&Object.keys(baseline).some(k=>report.actual[k]!==baseline[k])) process.exitCode=1;
}
