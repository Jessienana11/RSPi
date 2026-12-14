"""Prepare an opt-in RSPi workspace; never install models or change global settings."""
from __future__ import annotations
import argparse
import json
import os
import copy
from pathlib import Path

HERE = Path(__file__).resolve().parent


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')
    path.chmod(0o600)


def worker_launcher(path, python, threads):
    # The external WorkerManager overwrites OMP/MKL/ALI_WORKER_THREADS with 4.
    # Apply the workspace limit at the actual worker entry, after that overwrite.
    source = '''#!/usr/bin/env python3
import os, sys
env = dict(os.environ)
for name in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'NUMEXPR_NUM_THREADS', 'ALI_WORKER_THREADS'):
    env[name] = THREADS
env['CUDA_VISIBLE_DEVICES'] = ''
python = PYTHON
os.execve(python, [python, *sys.argv[1:]], env)
'''.replace('THREADS\n', repr(str(threads)) + '\n').replace('PYTHON\n', repr(str(python)) + '\n')
    path.write_text(source)
    path.chmod(0o700)


def prepare(workspace, service_root, python, config_path, data_roots, tool_names, threads=1,
            publish_evidence=False):
    workspace = Path(workspace).expanduser().resolve()
    service_root = Path(service_root).expanduser().resolve()
    # Keep the virtualenv executable path: resolving its symlink loses that environment.
    python = Path(os.path.abspath(Path(python).expanduser()))
    config_path = Path(config_path).expanduser().resolve()
    if not (service_root / 'active_inspect/mcp_runtime/server.py').is_file():
        raise ValueError('service_root must contain the deployed active_inspect MCP server')
    if not python.is_file() or not os.access(python, os.X_OK):
        raise ValueError('python must be the external service executable')
    if not 1 <= threads <= 4:
        raise ValueError('threads must be between 1 and 4')
    roots = [str(Path(p).expanduser().resolve(strict=True)) for p in data_roots]
    if not roots or any(not Path(p).is_dir() for p in roots):
        raise ValueError('provide at least one existing data directory')
    source = json.loads(config_path.read_text())
    names = list(dict.fromkeys(tool_names))
    if not names or any(n not in source.get('tools', {}) for n in names):
        raise ValueError('select explicit tools present in the external service configuration')
    config = {k: source[k] for k in ('pricing', 'closing', 'parameter_locks', 'tool_plugins') if k in source}
    # The service enforces these fields even when the caller supplies weaker constraints.
    # Never silently turn a bound source into a general-purpose workspace.
    if 'task_contract' in source:
        contract = copy.deepcopy(source['task_contract'])
        if not isinstance(contract, dict) or not all(contract.get(key) for key in
                ('image_uri', 'question', 'task_type', 'constraints', 'budgets')):
            raise ValueError('incomplete task_contract')
        image = Path(contract['image_uri'])
        if not image.is_absolute() or not image.is_file() or not any(
                image.resolve().is_relative_to(Path(root)) for root in roots):
            raise ValueError('task_contract image must be an existing file under a data root')
        budget = contract['budgets']
        if not isinstance(budget, dict) or not all(
                type(budget.get(key)) in (int, float) and 0 < budget[key] < float('inf')
                for key in ('max_steps', 'max_pixels', 'max_cu')):
            raise ValueError('invalid task_contract budget')
        if not isinstance(contract['constraints'], dict) or not contract['constraints'].get('region'):
            raise ValueError('missing task_contract region')
        config['task_contract'] = contract
    config['tools'] = {n: {**source['tools'][n], 'enabled': True} for n in names}
    for value in config['tools'].values():
        if 'device' in value:
            value['device'] = 'cpu'
    config['tool_providers'] = {n: p for n, p in source.get('tool_providers', {}).items() if n in names}
    providers = set(config['tool_providers'].values())
    config['providers'] = {p: copy.deepcopy(source['providers'][p]) for p in providers}
    for provider in config['providers'].values():
        if not Path(provider['python']).is_absolute() or not Path(provider['python']).is_file():
            raise ValueError('provider python paths must be absolute existing executables')
    config.update(session_root=str(workspace / 'outputs/local-inspection/sessions'),
                  allowed_image_roots=roots, worker_timeout_s=120,
                  require_answer_validation=True, response_mode='compact')
    # Exclusive creation prevents replacing another project's settings or outputs.
    workspace.mkdir(parents=True, exist_ok=False)
    agent_dir = workspace / '.rspi'
    agent_dir.mkdir(mode=0o700)
    launchers = agent_dir / 'workers'
    launchers.mkdir(mode=0o700)
    for index, provider in enumerate(config['providers'].values()):
        launcher = launchers / f'provider-{index}.py'
        worker_launcher(launcher, provider['python'], threads)
        provider['python'] = str(launcher)
    write_json(agent_dir / 'algorithm-service.json', config)
    write_json(agent_dir / 'mcp.json', {
        'autoEnableCodemode': False,
        'mcpServers': {'local-inspection': {
            'command': str(python),
            'args': [str(HERE / 'serve.py'), '--service-root', str(service_root),
                     '--python', str(python), '--config', str(agent_dir / 'algorithm-service.json'),
                     '--threads', str(threads)],
            'exposure': 'deferred',
            'toolExposure': {n: 'direct' for n in ('rs_algorithm_catalog', 'rs_inspection_start',
                                                'rs_inspection_status', 'rs_inspection_finish',
                                                'rs_inspection_validate_answer', 'rs_inspection_result')},
            'timeout': 150,
            'description': 'Optional local inspection algorithms; CPU only, explicit data roots and isolated receipts.',
        }}
    })
    settings = {'sessionDir': str(workspace / '.pi/sessions')}
    if publish_evidence:
        settings['extensions'] = [str(HERE / 'publish-evidence.mjs')]
    write_json(agent_dir / 'settings.json', settings)
    write_json(agent_dir / 'rspi.json', {'language': 'zh-CN', 'web': {'dataRoots': roots},
                                      'subagent': {'maxTasks': 1, 'maxConcurrency': 1}})
    (agent_dir / 'APPEND_SYSTEM.md').write_text((HERE / 'SCENARIO.md').read_text())
    write_json(workspace / 'integration.json', {
        'agent_dir': str(agent_dir), 'service_config': str(agent_dir / 'algorithm-service.json'),
        'service_root': str(service_root), 'selected_tools': names, 'threads': threads,
        'note': 'No model, data, credentials or global RSPi settings were copied. CPU only.',
    })
    return workspace


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workspace', required=True)
    parser.add_argument('--service-root', required=True)
    parser.add_argument('--python', required=True)
    parser.add_argument('--service-config', required=True)
    parser.add_argument('--data-root', action='append', required=True)
    parser.add_argument('--tools', required=True, help='Comma-separated configured tool names; core crop/overview/merge remain available')
    parser.add_argument('--threads', type=int, default=1)
    parser.add_argument('--publish-evidence', action='store_true',
                        help='Enable the optional RSPi evidence publishing extension')
    args = parser.parse_args()
    root = prepare(args.workspace, args.service_root, args.python, args.service_config,
                   args.data_root, args.tools.split(','), args.threads, args.publish_evidence)
    print(json.dumps({'workspace': str(root), 'agent_dir': str(root / '.rspi')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
