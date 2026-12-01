import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,chmod,symlink,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readQuotaKey} from './key-file.js';

test('private quota configuration is absent or readable without logging',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'unattended-key-test-'));
  try{
    const file=join(dir,'key');
    assert.equal(await readQuotaKey(file),null);
    await writeFile(file,'fixture-not-a-real-key\n',{mode:0o600});
    assert.equal(await readQuotaKey(file),'fixture-not-a-real-key');
    await chmod(file,0o644);
    await assert.rejects(readQuotaKey(file),/unsafe/);
    await chmod(file,0o600);
    await symlink(file,join(dir,'link'));
    await assert.rejects(readQuotaKey(join(dir,'link')));
    await chmod(dir,0o755);
    await assert.rejects(readQuotaKey(file),/unsafe/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
