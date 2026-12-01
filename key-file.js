import {open, lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {homedir} from 'node:os';
import {join, dirname} from 'node:path';

export function quotaKeyPath(){
  return join(process.env.XDG_CONFIG_HOME || join(homedir(),'.config'),'opencode-unattended','go-api-key');
}

// No key contents are logged or stored in checkpoints. Reject unsafe paths.
export async function readQuotaKey(path=quotaKeyPath()){
  const uid=process.getuid?.();
  let dir;
  try{dir=await lstat(dirname(path));}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!dir.isDirectory()||dir.uid!==uid||(dir.mode&0o077)!==0)throw new Error('Private quota directory permissions are unsafe');
  let file;
  try{file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.uid!==uid||(stat.mode&0o077)!==0||stat.size>8192||stat.nlink!==1)throw new Error('Private quota file permissions or type are unsafe');
    const value=(await file.readFile('utf8')).trim();
    if(!value||/\s/.test(value))throw new Error('Invalid quota key format');
    return value;
  }finally{await file.close();}
}
