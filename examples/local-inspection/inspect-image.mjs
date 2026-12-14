// Optional PNG metadata bridge for pixel-coordinate MCP tasks. No image leaves the host.
import { closeSync, readSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { createRequire } from 'node:module';
import { getAsset, loadConfig, resolveAssetFile, upsertAssetAsync, openAssetFd, isDisplayOnlyRef, sessionCollaborationMode } from '../../packages/core/dist/index.js';

const { Type } = createRequire(new URL('../../packages/core/package.json', import.meta.url))('typebox');

export function inspectPng(cwd, file, roots = []) {
  const path = resolveAssetFile(cwd, file, roots);
  const fd = openAssetFd(cwd, file, roots);
  try {
    const header = Buffer.alloc(33);
    if (readSync(fd, header, 0, 33, 0) !== 33 ||
        !header.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
        header.readUInt32BE(8) !== 13 || header.toString('ascii', 12, 16) !== 'IHDR' ||
        crc32(header.subarray(12, 29)) !== header.readUInt32BE(29)) throw new Error('需要有效的PNG IHDR文件头；GeoTIFF请使用geo_inspect');
    const width = header.readUInt32BE(16), height = header.readUInt32BE(20);
    const depth = header[24], colorType = header[25];
    const depths = { 0: [1,2,4,8,16], 2: [8,16], 3: [1,2,4,8], 4: [8,16], 6: [8,16] };
    if (!width || !height || width > 0x7fffffff || height > 0x7fffffff ||
        !depths[colorType]?.includes(depth) || header[26] !== 0 || header[27] !== 0 || header[28] > 1)
      throw new Error('PNG尺寸或编码字段无效');
    return { path, width, height, bitDepth: depth, colorType, format: 'PNG',
      note: '只校验PNG文件头，不证明完整像素可解码；MCP推理时再读取实际像素。无地理参考，坐标仅为原图像素。' };
  } finally { closeSync(fd); }
}

export default function registerImageInspection(pi) {
  pi.registerTool({
    name: 'asset_inspect_star_image', label: '登记精查影像',
    description: 'Inspect local PNG header and register original pixel dimensions as pixel metadata. Does not decode or send pixels to the model. GeoTIFF uses geo_inspect instead.',
    parameters: Type.Object({ path: Type.String({ minLength: 1 }) }),
    executionMode: 'sequential',
    async execute(toolCallId, args, _signal, _update, ctx) {
      if (!ctx.isProjectTrusted()) throw new Error('请先信任精查工作区');
      const roots = loadConfig({ workspace: ctx.cwd, trusted: true }).config.web.dataRoots;
      const old = getAsset(ctx.cwd, args.path);
      if (isDisplayOnlyRef(ctx.cwd, args.path, roots)) throw new Error('显示预览不能改成原始精查影像');
      const info = inspectPng(ctx.cwd, old?.localPath ?? args.path, roots);
      if (sessionCollaborationMode(ctx.sessionManager) === 'plan') {
        return { content: [{ type: 'text', text: JSON.stringify(info) }], details: info };
      }
      const asset = await upsertAssetAsync(ctx.cwd, { localPath: info.path, kind: 'image',
        spatial: { frame: 'pixel', crs: null, width: info.width, height: info.height, bbox: [0,0,info.width,info.height] },
        producedBy: { tool: 'asset_inspect_star_image', toolCallId } }, roots);
      pi.appendEntry('rspi-asset', asset);
      const details = { ...info, assetId: asset.assetId, spatial: asset.spatial };
      return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
    },
  });
}
