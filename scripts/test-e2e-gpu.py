#!/usr/bin/env python3
"""Exercise the hardware guard with synthetic devices and NVIDIA monitor output."""

import fcntl
import os
from pathlib import Path
import runpy
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from types import SimpleNamespace
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("e2e-gpu.py").resolve()
GUARD = SimpleNamespace(**runpy.run_path(str(SCRIPT)))
TARGET = "0000:03:00.0"
BLOCKED = "0000:02:00.0"
UUID = "GPU-12345678-1234-1234-1234-123456789abc"
INVENTORY = [("3", "0000" + TARGET, UUID), ("5", "0000" + BLOCKED, "other-uuid")]

PMON = """#!/usr/bin/env python3
import os
from pathlib import Path
import sys
import time

cfg = os.environ.get("TEST_MONITOR")
if sys.argv[1] != "pmon":
    print(6400, flush=True)
    time.sleep(0.1)
    print(6100, flush=True)
    time.sleep(20)
elif sys.argv[3] == "5":
    if cfg == "before":
        sys.exit(70)
    while True:
        marker = Path("suite.pid")
        if marker.exists():
            if cfg == "during":
                sys.exit(71)
            if cfg == "leak":
                print(f"12:00:01 5 {marker.read_text()} G 200 0 chrome", flush=True)
        print(f"12:00:01 5 {os.environ['TEST_FOREIGN_PID']} G 200 0 chrome", flush=True)
        time.sleep(0.06)
else:
    sample = 0
    while True:
        stamp = time.strftime("%H:%M:%S", time.gmtime(sample))
        print(f"{stamp} 3 {os.environ['TEST_FOREIGN_PID']} G 900 0 chrome", flush=True)
        marker = Path("gpu-processes")
        if marker.exists():
            owner, child = marker.read_text().split()
            print(f"{stamp} 3 {owner} G 100 0 chrome", flush=True)
            print(f"{stamp} 3 {child} G 120 0 chrome", flush=True)
        sample += 1
        time.sleep(0.06)
"""

SUITE = """
from pathlib import Path
import os, signal, subprocess, sys, time
def term(*_):
    Path("suite.stopped").touch()
    sys.exit(143)
signal.signal(signal.SIGTERM, term)
Path("suite.pid").write_text(str(os.getpid()))
if os.environ["TEST_MONITOR"] == "success":
    with subprocess.Popen(["sleep", "2"]) as child:
        Path("gpu-processes.tmp").write_text(f"{os.getpid()} {child.pid}")
        Path("gpu-processes.tmp").rename("gpu-processes")
        time.sleep(float(sys.argv[1]))
        child.terminate()
else:
    time.sleep(float(sys.argv[1]))
sys.exit(37)
"""


class GuardTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        for key in GUARD.SETTINGS:
            os.environ.pop(key, None)

    def test_requires_explicit_pci_and_uuid(self):
        with self.assertRaisesRegex(GUARD.GuardError, "ATLAS_E2E_GPU_UUID"):
            GUARD.settings(self.root / "missing")
        with self.assertRaisesRegex(GUARD.GuardError, "Invalid PCI"):
            GUARD.pci_address("invalid")
        for config in [(TARGET, "different", BLOCKED), (TARGET, UUID, TARGET), (BLOCKED, UUID, TARGET)]:
            with self.subTest(config=config), self.assertRaisesRegex(GUARD.GuardError, "PCI/UUID"):
                GUARD.resolve_devices(config, INVENTORY)
        with self.assertRaisesRegex(GUARD.GuardError, "distinct blocked NVIDIA PCI"):
            GUARD.resolve_devices((TARGET, UUID, BLOCKED), INVENTORY[:1])

    def test_resolves_render_nodes_and_nvidia_minors_independent_of_index(self):
        dev = self.root / "dev"
        driver = self.root / "driver"
        (dev / "dri/by-path").mkdir(parents=True)
        for pci, minor, render in [(TARGET, 8, 151), (BLOCKED, 6, 148)]:
            (driver / pci).mkdir(parents=True)
            (driver / pci / "information").write_text(f"Device Minor: \t{minor}\n")
            (dev / f"nvidia{minor}").touch()
            (dev / f"dri/renderD{render}").touch()
            (dev / f"dri/by-path/pci-{pci}-render").symlink_to(f"../renderD{render}")
        allowed = [dev / name for name in GUARD.SHARED] + [dev / "nvidia8", dev / "dri/renderD151"]
        nodes = allowed + [dev / "nvidia6", dev / "dri/renderD148"]
        ids = {node: number for number, node in enumerate(nodes, 1)}
        real_stat = Path.stat

        def device_stat(path, *args, **kwargs):
            if path in ids:
                return SimpleNamespace(st_mode=stat.S_IFCHR, st_rdev=ids[path])
            return real_stat(path, *args, **kwargs)

        config = (TARGET, UUID, BLOCKED)
        with patch.object(Path, "stat", device_stat):
            self.assertEqual(GUARD.resolve_devices(config, INVENTORY, dev, driver), (3, 5, allowed))
            ids[dev / "nvidia8"] = ids[dev / "nvidia6"]
            with self.assertRaisesRegex(GUARD.GuardError, "must be distinct"):
                GUARD.resolve_devices(config, INVENTORY, dev, driver)
            (dev / f"dri/by-path/pci-{TARGET}-render").unlink()
            with self.assertRaisesRegex(GUARD.GuardError, "Cannot resolve NVIDIA and DRM"):
                GUARD.resolve_devices(config, INVENTORY, dev, driver)

    def test_unexpected_visible_node_refuses_suite(self):
        with patch.object(Path, "glob", return_value=[]), patch.object(
            Path, "iterdir", return_value=[Path("/dev/null")]
        ), patch("os.execvp") as execute:
            with self.assertRaisesRegex(GUARD.GuardError, "differ from the allowlist"):
                GUARD.enter_sandbox("{}", ["suite"])
            execute.assert_not_called()

    def test_held_lock_runs_software_and_preserves_exit_code(self):
        (self.root / "scripts").mkdir()
        (self.root / "web").mkdir()
        (self.root / ".cache").mkdir()
        shutil.copy(SCRIPT, self.root / "scripts")
        suite = self.root / "scripts/e2e.sh"
        suite.write_text("#!/bin/sh\nprintf '%s\\n' \"$*\"\nexit 37\n")
        suite.chmod(0o755)
        os.environ["HOME"] = str(self.root)
        with (self.root / ".cache/gpu1.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            result = subprocess.run(
                [sys.executable, self.root / "scripts/e2e-gpu.py", "sample.spec.ts"],
                capture_output=True, text=True, timeout=5,
            )
        self.assertEqual(result.returncode, 37, result.stderr)
        self.assertIn("is held. Running E2E with SwiftShader", result.stdout)
        self.assertEqual(result.stdout.splitlines()[-1], "sample.spec.ts")

    def monitor_run(self, scenario, duration, error=None):
        nvidia = self.root / "nvidia-smi"
        nvidia.write_text(PMON)
        nvidia.chmod(0o755)
        os.environ["PATH"] = f"{self.root}:{os.environ['PATH']}"
        os.environ["TEST_MONITOR"] = scenario
        cwd = Path.cwd()
        self.addCleanup(os.chdir, cwd)
        os.chdir(self.root)
        foreign = subprocess.Popen(["sleep", "20"], start_new_session=True)
        self.addCleanup(GUARD.stop, foreign, group=True)
        os.environ["TEST_FOREIGN_PID"] = str(foreign.pid)
        output = StringIO()
        with redirect_stdout(output):
            command = [sys.executable, "-c", SUITE, str(duration)]
            if error is not None:
                with self.assertRaisesRegex(GUARD.GuardError, error):
                    GUARD.supervise(command, 3, 5, self.root)
                self.assertNotIn("no test browser", output.getvalue())
            else:
                self.assertEqual(GUARD.supervise(command, 3, 5, self.root), 37)
                self.assertIn("no test browser on GPU 0", output.getvalue())
                self.assertIn("below 6 GiB (6100 MiB)", output.getvalue())
                self.assertIn("minimum free memory: 6100 MiB", output.getvalue())
                self.assertIn("peak sampled framebuffer (sum of run processes): 220 MiB",
                              output.getvalue())
        self.assertIsNone(foreign.poll(), "an unrelated process was stopped")

    def test_suite_exit_survives_summary(self):
        self.monitor_run("success", 0.25)

    def test_monitor_must_be_live_before_suite(self):
        self.monitor_run("before", 0.25, "gpu0-pmon monitor")
        self.assertFalse((self.root / "suite.pid").exists())

    def test_dead_monitor_stops_owned_group(self):
        self.monitor_run("during", 5, "gpu0-pmon monitor")
        self.assertTrue((self.root / "suite.stopped").exists())

    def test_gpu_zero_leak_stops_only_owned_group(self):
        self.monitor_run("leak", 5, "detected on GPU 0")
        self.assertTrue((self.root / "suite.stopped").exists())


if __name__ == "__main__":
    unittest.main()
