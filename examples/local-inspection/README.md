# 主动局部精查 · 可选 MCP 示例

在一张大图中定位指定区域内检测框最大的足球场，给出原图像素框，再用同一候选的分割轮廓核验。可以先用固定流程检查工具，也可以给已配置模型的工作台发送自然语言任务。两种运行要分开标记。

## 谁负责什么

| 位置 | 职责 |
| --- | --- |
| RSPi / Pi | 沿用原生工作台、工具发现、执行清单、任务账本与 `report_write` |
| `prepare.py`、`serve.py` | 为新工作区准备配置。由 Pi 通过 stdio 启动独立 CPU 服务，将数据访问限制在明确配置的根目录 |
| `SCENARIO.md` | 追加场景指引，说明区域坐标、候选标识、预算、补查和提交规则 |
| `inspect-image.mjs` | 可选扩展。校验 PNG 头和像素尺寸。规划模式只返回元数据，默认模式可登记源影像 |
| `publish-evidence.mjs`、`preview.mjs` | 可选扩展。核对已结束的 MCP 会话，绑定当前任务，登记证据和只供显示的掩膜。路网结果另核验 SHA-256 |
| `catalog.mjs`、`exercise.mjs` | 使用 Pi 的 MCP 客户端发现工具、跑固定样例，保存真实调用、失败和消耗 |

算法和六个会话管理接口走 MCP。影像登记、证据归档是两个可选 RSPi 扩展。工作台清单与报告沿用上游工具。外部服务需单独部署，仓库不提供权重、图像、密钥或完整算法后端。

## 一次可复跑的固定检查

从仓库根目录执行。按根 README 安装并构建，使用 Node 24。准备受信任的 `active_inspect.mcp_runtime.server`、其 Python 环境、模型权重和配置。服务需支持 compact 回执、候选 ID、提交前校验及本地会话文件。示例使用 FAIR1M 的 `2877.png`，需要原分辨率影像。配置文件内 provider 的 Python 和权重指向本机有效路径。

```bash
export REPO="$PWD"
export EX="$REPO/examples/local-inspection"
export WS="$REPO/eval/runs/inspection-example"
export SERVICE=/path/to/active-local-inspect
export CONFIG=/path/to/algorithm-service.json
export IMAGES=/path/to/FAIR1M/Images_png
python3 "$EX/prepare.py" --workspace "$WS" --service-root "$SERVICE" \
  --python "$SERVICE/mcp/environments/core/.venv/bin/python" \
  --service-config "$CONFIG" --data-root "$IMAGES" --publish-evidence \
  --tools grounding_dino_detector,spatial_object_select,sam2_segmenter
python3 -c 'import json,sys,pathlib; t=json.load(open(sys.argv[1])); t["image_uri"]=str(pathlib.Path(sys.argv[2]).resolve()/"2877.png"); print(json.dumps(t,ensure_ascii=False))' \
  "$EX/field.example.json" "$IMAGES" > "$WS/field.json"
node "$EX/catalog.mjs" "$WS"
node "$EX/exercise.mjs" "$WS" "$WS/field.json" field
```

工作区必须是新目录。以上示例使用未绑定任务的服务配置，复跑时只重复最后一条命令。若来源配置包含 `task_contract`，创建工作区时会保留目标点、范围、轮廓要求和预算。该模式只允许执行绑定任务，已结束的工作区不能用于第二个任务。裁剪来自服务基础工具。目录见 `$WS/catalog.json`，调用明细见 `$WS/exercises/run-*/result.json`，原始回执见 `$WS/outputs/local-inspection/sessions/<session_id>/`。检查 `passed`、`finish.answer` 和 `finish.cost`。工具检查通过只说明证据与提交格式满足约束，不能证明识别准确率。另支持 `count`、`search`、`ship`、`road`，需要分别准备对应的任务、工具与数据，路网还需输入粗图。

## 工作台演示

若使用在线模型，请先确认外发范围与费用授权。仅在该工作区的独立配置中选择获准使用的模型。运行下面的命令不会自动配置模型。已有演示端口占用时改用空闲端口。

```bash
cd "$WS"
PI_CODING_AGENT_DIR="$WS/.rspi" node "$REPO/packages/cli/dist/bin.js" web \
  --host 127.0.0.1 --port 18767 --no-open --max-sessions 1 \
  --data-root "$WS" --data-root "$IMAGES"
```

在浏览器添加并信任刚准备的工作区。保持默认模式。将下列影像路径换成本地绝对路径后发送任务。

> 在 /绝对路径/2877.png 的原图像素区域 [5650,5050,6000,5440] 中定位检测框最大的足球场，给出原图框及同一候选的非空 SAM2 轮廓，轮廓不能触及裁剪边缘。最多 22 步、60 CU、300 万处理像素。用独立 MCP 服务执行，先校验再提交，归档证据并写报告。只把结构化结果交给文字模型。

1. 展开清单，说明当前进度。规划模式适合先看方案，切回默认模式后执行。
2. 在工具回执中核对 `session_id`、候选、检测框、轮廓面积和预算。清单进度与算法计费步数独立。
3. 在文件与报告面板展示 `evidence.json`、掩膜和结论。使用归档返回的 `taskId`、`evidenceAssetId` 和可选的 `previewAssetId`。报告完成后原任务停止写入。

## 开发检查

在构建后的仓库根目录执行，无需影像或模型。

```bash
python3 -m unittest discover -s examples/local-inspection
node --test --test-isolation=none examples/local-inspection/*.test.mjs
```
