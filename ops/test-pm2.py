import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('release',Path(__file__).with_name('pm2-release.py'))
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)

class Release(unittest.TestCase):
    def setUp(self):
        work=tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        r.LIVE=Path(work.name)/'original'
        self.new=Path(work.name)/'new'
        r.LIVE.mkdir()
        self.new.mkdir()
        (self.new/'.identity').write_text(json.dumps(dict(uid=os.getuid(),gid=os.getgid())))
        (r.LIVE/'old').touch()
        (r.LIVE/'data').mkdir()
        (r.LIVE/'data/secret.key').write_text('test-only')
        (r.LIVE/'.env').write_text('test-only')
        (self.new/'new').touch()

    def deploy(self,ok):
        with patch.object(r,'run') as pm, patch.object(r,'inspect_live'), patch.object(r,'healthy',return_value=ok), patch.object(r.subprocess,'run'):
            if ok:
                r.switch(self.new)
            else:
                with self.assertRaises(RuntimeError):
                    r.switch(self.new)
            self.assertEqual(pm.call_args_list[0].args,('pm2','stop','simpletv'))
            self.assertEqual(pm.call_args_list[-1].args,('pm2','restart','simpletv'))
        self.assertEqual((r.LIVE/'data/secret.key').read_text(),'test-only')
        self.assertEqual((r.LIVE/'.env').read_text(),'test-only')

    def test_switch(self):
        self.deploy(True)
        self.assertTrue((r.LIVE/'new').exists() and (self.new/'old').exists())

    def test_rollback(self):
        self.deploy(False)
        self.assertTrue((r.LIVE/'old').exists() and (self.new/'new').exists())

    def test_stage_never_restarts(self):
        with patch.object(r,'inspect_live',return_value=10), patch.object(r,'verify_source'), patch.object(r,'build'), patch.object(r.os,'chown'), patch.object(r,'switch') as swap, patch.object(r.shutil,'disk_usage') as disk:
            disk.return_value.free=10**10
            r.process('a'*40,False)
            swap.assert_not_called()

    def test_identity_matches_built_application(self):
        def answer(url):
            if url.endswith('/health'):
                return b'{"ok":true,"db":"ok"}'
            if url.endswith('/manifest.json'):
                return b'{"id":"community.debridcore"}'
            return (Path(__file__).resolve().parents[1]/'web/index.html').read_bytes()
        with patch.object(r,'fetch',side_effect=answer):
            self.assertTrue(r.healthy())
        with patch.object(r,'fetch',side_effect=lambda u: answer(u).replace(b'community.debridcore',b'community.wrong')), patch.object(r.time,'sleep'):
            self.assertFalse(r.healthy())

    def test_wrong_ci_revision(self):
        with patch.object(r,'api',return_value={'workflow_runs':[{'head_sha':'a'*40}]}):
            with self.assertRaises(RuntimeError):
                r.green('b'*40)

    def test_reviewed_overlay_only(self):
        live=r.LIVE
        (live/'.simpletv-release').write_text(r.OVERLAY_BASE)
        (live/'release/server').mkdir(parents=True)
        (live/'release/server/config.js').write_text('unchanged')
        (live/'.fingerprint').write_text(r.fingerprint(live/'release'))
        (live/'server').mkdir()
        entry=live/'server/index.js'
        entry.write_text(r.LAUNCHER)
        r.verify_source()
        entry.write_text('other app')
        with self.assertRaisesRegex(RuntimeError,'Unrecognized application'):
            r.verify_source()
        with patch.dict(r.OVERLAY,{'server/index.js':r.hashlib.sha256(entry.read_bytes()).hexdigest()}):
            local=live/'server/config.js'
            local.write_text('unchanged')
            r.verify_source()
            local.write_text('user edit')
            with self.assertRaisesRegex(RuntimeError,'Review local source'):
                r.verify_source()
            local.unlink()
            local.symlink_to(entry)
            with self.assertRaisesRegex(RuntimeError,'Linked source'):
                r.verify_source()
            (live/'.simpletv-release').write_text('a'*40)
            with self.assertRaisesRegex(RuntimeError,'Launcher changed'):
                r.verify_source()

    def test_changed_release(self):
        (r.LIVE/'.simpletv-release').touch()
        (r.LIVE/'release').mkdir()
        (r.LIVE/'.fingerprint').write_text(r.fingerprint(r.LIVE/'release'))
        (r.LIVE/'release/edit').touch()
        with self.assertRaisesRegex(RuntimeError,'Release files changed'):
            r.verify_source()

if __name__=='__main__':
    unittest.main()
