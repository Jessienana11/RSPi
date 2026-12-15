"""Launch the existing external MCP implementation without inheriting model credentials."""
from __future__ import annotations

import argparse
import os
from pathlib import Path

THREAD_ENV_VARS = (
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
    "ALI_WORKER_THREADS",
)


def service_environment(source, service_root, threads):
    # Do not forward the Agent provider's credentials or unrelated project variables.
    allowed = ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "LD_LIBRARY_PATH", "SYSTEMROOT")
    env = {key: source[key] for key in allowed if key in source}
    env.update(
        PYTHONPATH=str(service_root),
        PYTHONDONTWRITEBYTECODE="1",
        CUDA_VISIBLE_DEVICES="",
        TOKENIZERS_PARALLELISM="false",
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
    )
    for name in THREAD_ENV_VARS:
        env[name] = str(threads)
    return env


def resolve_python_executable(python_arg: str) -> str:
    # Keep symlinked virtualenv executables intact while normalizing relative paths before chdir.
    python_path = os.path.abspath(os.path.expanduser(python_arg))
    if not os.path.isfile(python_path) or not os.access(python_path, os.X_OK):
        raise ValueError("python must be an existing executable")
    return python_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--service-root", type=Path, required=True)
    parser.add_argument("--python", required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--threads", type=int, choices=range(1, 5), default=1)
    args = parser.parse_args()
    root = args.service_root.resolve(strict=True)
    config = args.config.resolve(strict=True)
    python_bin = resolve_python_executable(args.python)
    os.chdir(root)
    if hasattr(os, "nice"):
        try:
            os.nice(10)
        except OSError:
            pass
    env = service_environment(os.environ, root, args.threads)
    os.execve(
        python_bin,
        [python_bin, "-m", "active_inspect.mcp_runtime.server", "--config", str(config)],
        env,
    )


if __name__ == "__main__":
    main()
