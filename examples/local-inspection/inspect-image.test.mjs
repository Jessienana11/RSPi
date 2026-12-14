import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grayscalePng } from './preview.mjs';
import { inspectPng } from './inspect-image.mjs';

test('reads actual PNG size without returning pixels; rejects corrupt header and non-PNG', t => {
  const root = mkdtempSync(join(tmpdir(), 'rspi-png-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'source.png'), bytes=grayscalePng(Buffer.alloc(17*23),17,23); writeFileSync(file,bytes);
  const info=inspectPng(root,file); assert.equal(info.width,17); assert.equal(info.height,23);
  assert.equal(info.format,'PNG'); assert.equal(info.data,undefined);
  bytes[20]^=1;writeFileSync(file,bytes);assert.throws(()=>inspectPng(root,file),/IHDR/);
  writeFileSync(file,'not a PNG');assert.throws(()=>inspectPng(root,file),/IHDR/);
});
test('rejects symlink escape unless the destination directory is explicitly allowed', t => {
  const root=mkdtempSync(join(tmpdir(),'rspi-png-')), outside=mkdtempSync(join(tmpdir(),'rspi-data-'));
  t.after(()=>{rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});});
  const target=join(outside,'source.png');writeFileSync(target,grayscalePng(Buffer.alloc(6),2,3));
  symlinkSync(target,join(root,'link.png'));
  assert.throws(()=>inspectPng(root,'link.png'),/允许/);
  assert.equal(inspectPng(root,'link.png',[outside]).height,3);
});

test('planning mode returns dimensions without registering the source as an asset', async t => {
  const { default: register } = await import('./inspect-image.mjs');
  const { setSessionCollaborationMode } = await import('../../packages/core/dist/index.js');
  const cwd = mkdtempSync(join(tmpdir(), 'rspi-png-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'source.png'), grayscalePng(Buffer.alloc(6), 2, 3));
  const ctx = { cwd, isProjectTrusted: () => true, sessionManager: { getBranch: () => [] } };
  setSessionCollaborationMode(ctx.sessionManager, 'plan');
  let tool;
  register({ registerTool: v => { tool = v; }, appendEntry: () => assert.fail('unexpected asset') });
  const { details } = await tool.execute('inspect', { path: 'source.png' }, null, null, ctx);
  assert.equal(details.height, 3);
  assert.equal(details.assetId, undefined);
});
