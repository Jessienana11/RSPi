import json
import os
from pathlib import Path
import tempfile
import unittest
import subprocess
from prepare import prepare
from serve import service_environment

class PreparationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.service = self.root / 'external'
        server = self.service / 'active_inspect/mcp_runtime/server.py'
        server.parent.mkdir(parents=True)
        server.write_text('# external fixture only')
        self.data = self.root / 'data'
        self.data.mkdir()
        self.python = self.root / 'python'
        self.python.symlink_to('/usr/bin/python3')
        self.config = self.root / 'service.json'
        self.source = {'tools': {'detector': {'enabled': True, 'device': 'cuda'}, 'vlm': {'enabled': True}},
                       'providers': {'det': {'python': str(self.python)}}, 'tool_providers': {'detector': 'det'},
                       'session_root': '/old/output', 'allowed_image_roots': ['/old/data'], 'api_key': 'must-not-copy'}
        self.config.write_text(json.dumps(self.source))
        self.workspace = self.root / 'workspace'
    def run_prepare(self, **kw):
        return prepare(self.workspace, self.service, self.python, self.config, [self.data], ['detector'], **kw)
    def test_isolated_paths_and_cpu_no_credentials(self):
        self.run_prepare()
        cfg = json.loads((self.workspace / '.rspi/algorithm-service.json').read_text())
        self.assertEqual(cfg['tools'], {'detector': {'enabled': True, 'device': 'cpu'}})
        self.assertEqual(cfg['allowed_image_roots'], [str(self.data)])
        self.assertTrue(cfg['session_root'].startswith(str(self.workspace)))
        self.assertNotIn('api_key', cfg)
        self.assertEqual(json.loads(self.config.read_text()), self.source)
    def bound_source(self, image):
        task = dict(image_uri=str(image), question='Locate the aircraft at the target point',
                    task_type='single_object_box', target_point=[4, 6],
                    constraints=dict(region=[0, 0, 20, 30], mask_must_not_touch_boundary=True),
                    budgets=dict(max_steps=16, max_pixels=3000000, max_cu=60))
        self.config.write_text(json.dumps(dict(self.source, task_contract=task)))
        return task
    def test_bound_service_preserves_target_constraints_and_budget(self):
        image = self.data / 'input.png'
        image.touch()
        task = self.bound_source(image)
        self.run_prepare()
        cfg = json.loads((self.workspace / '.rspi/algorithm-service.json').read_text())
        self.assertEqual(cfg['task_contract'], task)
        self.assertTrue(cfg['require_answer_validation'])
    def test_bound_service_rejects_indirect_path_outside_data_roots(self):
        image = self.data / 'outside'
        image.symlink_to(self.config)
        self.bound_source(image)
        with self.assertRaisesRegex(ValueError, 'data root'):
            self.run_prepare()
        self.assertFalse(self.workspace.exists())
    def test_missing_or_bad_contract_cannot_enable_unbound_runs(self):
        image = self.data / 'input.png'
        image.touch()
        task = self.bound_source(image)
        task['budgets']['max_cu'] = 0
        for contract in ({}, task):
            self.config.write_text(json.dumps(dict(self.source, task_contract=contract)))
            with self.assertRaisesRegex(ValueError, 'task_contract'):
                self.run_prepare()
        self.assertFalse(self.workspace.exists())
    def test_evidence_publishing_is_opt_in(self):
        self.run_prepare(publish_evidence=True)
        settings = json.loads((self.workspace / '.rspi/settings.json').read_text())
        self.assertEqual(Path(settings['extensions'][0]).name, 'publish-evidence.mjs')
        self.assertTrue(Path(settings['extensions'][0]).is_file())
    def test_existing_workspace_refused(self):
        self.workspace.mkdir()
        marker = self.workspace / 'keep'
        marker.write_text('original')
        with self.assertRaises(FileExistsError):self.run_prepare()
        self.assertEqual(marker.read_text(), 'original')
    def test_venv_python_symlink_is_preserved(self):
        self.run_prepare()
        cfg = json.loads((self.workspace / '.rspi/mcp.json').read_text())
        self.assertEqual(cfg['mcpServers']['local-inspection']['command'], str(self.python))
    def test_worker_limit_survives_dispatcher_override(self):
        self.run_prepare()
        cfg = json.loads((self.workspace / '.rspi/algorithm-service.json').read_text())
        env = dict(os.environ, ALI_WORKER_THREADS='4', OMP_NUM_THREADS='4', CUDA_VISIBLE_DEVICES='0')
        command = [cfg['providers']['det']['python'], '-c',
                   "import os,json;print(json.dumps([os.environ[k] for k in ('ALI_WORKER_THREADS','OMP_NUM_THREADS','CUDA_VISIBLE_DEVICES')]))"]
        result = subprocess.run(command, env=env, check=True, capture_output=True, text=True)
        self.assertEqual(json.loads(result.stdout), ['1', '1', ''])
    def test_bad_resources_rejected_before_writing(self):
        with self.assertRaises(ValueError):self.run_prepare(threads=8)
        self.assertFalse(self.workspace.exists())
    def test_environment_contains_no_provider_credentials(self):
        env = service_environment({'HOME': '/home/test', 'PATH': '/bin', 'DEEPSEEK_API_KEY': 'secret',
                                   'CUSTOM_PROVIDER_TOKEN': 'secret', 'PYTHONPATH': '/another/project',
                                   'CUDA_VISIBLE_DEVICES': '0'}, self.service, 1)
        self.assertNotIn('DEEPSEEK_API_KEY', env)
        self.assertNotIn('CUSTOM_PROVIDER_TOKEN', env)
        self.assertEqual(env['PYTHONPATH'], str(self.service))
        self.assertEqual(env['CUDA_VISIBLE_DEVICES'], '')
        self.assertEqual(env['OMP_NUM_THREADS'], '1')
        self.assertEqual(env['HF_HUB_OFFLINE'], '1')

if __name__ == '__main__':unittest.main()
