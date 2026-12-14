"""Launch the existing external MCP implementation without inheriting model credentials."""
from __future__ import annotations
import argparse
import os
from pathlib import Path


def service_environment(source, service_root, threads):
    # Do not forward the Agent provider's credentials or unrelated project variables.
    allowed = ('PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'LD_LIBRARY_PATH', 'SYSTEMROOT')
    env = {key: source[key] for key in allowed if key in source}
    env.update(PYTHONPATH=str(service_root), PYTHONDONTWRITEBYTECODE='1',
               CUDA_VISIBLE_DEVICES='', TOKENIZERS_PARALLELISM='false',
               HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1')
    for name in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS',
                 'NUMEXPR_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS'):
        env[name] = str(threads)
    return env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--service-root', type=Path, required=True)
    parser.add_argument('--python', required=True)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--threads', type=int, choices=range(1, 5), default=1)
    args = parser.parse_args()
    root = args.service_root.resolve(strict=True)
    config = args.config.resolve(strict=True)
    os.chdir(root)
    if hasattr(os, 'nice'):
        os.nice(10)
    env = service_environment(os.environ, root, args.threads)
    os.execve(args.python, [args.python, '-m', 'active_inspect.mcp_runtime.server',
                           '--config', str(config)], env)


if __name__ == '__main__':
    main()
