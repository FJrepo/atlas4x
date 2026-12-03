"""Isolate the opted-in NVIDIA GPU and supervise the suite from the host PID namespace.

Why Python and not Bash (the repository's usual script language): this supervisor reads three monitoring
streams while the suite runs, detects a stalled monitor, stops only this run's process group and returns the
suite's exit code. Those concurrent, failure-sensitive steps are fragile in Bash; the standard library handles
them cleanly. scripts/e2e-gpu.sh stays the Bash entry point.
"""

import csv
import json
import os
from pathlib import Path
import re
import selectors
import signal
import stat
import subprocess
import sys
import time
from contextlib import ExitStack, suppress


SETTINGS = ("ATLAS_E2E_GPU_PCI", "ATLAS_E2E_GPU_UUID", "ATLAS_E2E_BLOCKED_GPU_PCI")
# Read by scripts/e2e-gpu.sh before this supervisor starts; allowed in the same file.
WRAPPER_SETTINGS = ("ATLAS_E2E_LIMITER",)
PCI = re.compile(r"(?:[0-9a-f]{4})?([0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7])")
UUID = re.compile(r"GPU-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
SHARED = ("nvidiactl", "nvidia-uvm", "nvidia-uvm-tools", "nvidia-modeset")
ICD = Path("/usr/share/vulkan/icd.d/nvidia_icd.json")
RESERVE_MIB = 6 * 1024


class GuardError(RuntimeError):
    pass


def notice(message):
    print(message, flush=True)


def pci_address(value):
    match = PCI.fullmatch(value.lower())
    if not match:
        raise GuardError(f"Invalid PCI address: {value!r}")
    return match[1]


def lock_held(path):
    """True if any process holds a lock on path, read from /proc/locks without locking."""
    try:
        info = path.stat()
    except FileNotFoundError:
        return False
    wanted = (os.major(info.st_dev), os.minor(info.st_dev), info.st_ino)
    try:
        lines = Path("/proc/locks").read_text().splitlines()
    except OSError as error:
        raise GuardError(f"Cannot read /proc/locks: {error}") from error
    for line in lines:
        fields = line.split()
        for field in fields:
            parts = field.split(":")
            if len(parts) == 3:
                try:
                    if (int(parts[0], 16), int(parts[1], 16), int(parts[2])) == wanted:
                        return True
                except ValueError:
                    pass
                break
    return False


def settings(path):
    values = {}
    if path.exists():
        for number, line in enumerate(path.read_text().splitlines(), 1):
            line = line.strip()
            if line and not line.startswith("#"):
                key, _, value = line.partition("=")
                if key in WRAPPER_SETTINGS:
                    continue
                if key not in SETTINGS or not value:
                    raise GuardError(f"Invalid GPU setting in {path}:{number}")
                values[key] = value
    values.update({key: os.environ[key] for key in SETTINGS if key in os.environ})
    if any(not values.get(key) for key in SETTINGS):
        raise GuardError(f"Set {', '.join(SETTINGS)} in the environment or {path}")
    target, uuid, blocked = (values[key] for key in SETTINGS)
    if not UUID.fullmatch(uuid):
        raise GuardError("Invalid ATLAS_E2E_GPU_UUID")
    return pci_address(target), uuid, pci_address(blocked)


def resolve_devices(config, inventory, dev=Path("/dev"), driver=Path("/proc/driver/nvidia/gpus")):
    target, uuid, blocked = config
    gpus = {pci_address(bus): (int(index), found_uuid) for index, bus, found_uuid in inventory}
    if target == blocked or target not in gpus or gpus[target][1] != uuid or blocked not in gpus:
        raise GuardError("Cannot match the configured target PCI/UUID and distinct blocked NVIDIA PCI")
    devices = [dev / name for name in SHARED]
    for bus in (target, blocked):
        try:
            info = (driver / bus / "information").read_text()
            minor = re.search(r"^Device Minor:\s+(\d+)$", info, re.M)[1]
            render = (dev / "dri/by-path" / f"pci-{bus}-render").resolve(strict=True)
        except (OSError, TypeError) as error:
            raise GuardError(f"Cannot resolve NVIDIA and DRM render nodes for PCI {bus}") from error
        if render.parent != dev / "dri" or not re.fullmatch(r"renderD[0-9]+", render.name):
            raise GuardError(f"Invalid DRM render node for PCI {bus}: {render}")
        devices.extend((dev / f"nvidia{minor}", render))
    allowed = devices[:-2]
    ids = []
    for device in devices:
        device_stat = device.stat()
        if not stat.S_ISCHR(device_stat.st_mode):
            raise GuardError(f"Expected a character device at {device}")
        ids.append(device_stat.st_rdev)
    if len(set(ids)) != len(ids):
        raise GuardError("Target and blocked GPU device identities must be distinct")
    return gpus[target][0], gpus[blocked][0], allowed


def sandbox_command(root, allowed, suite):
    if not ICD.is_file():
        raise GuardError(f"Missing NVIDIA Vulkan ICD at {ICD}")
    args = ["bwrap", "--dev-bind", "/", "/", "--dev", "/dev", "--dir", "/dev/dri",
            "--unshare-pid", "--proc", "/proc", "--die-with-parent"]
    for device in allowed:
        args += ["--dev-bind", str(device), str(device)]
    for name in ("releases", "voice-packs", "site"):
        store = root / "data" / name
        if store.is_symlink() and store.exists():
            resolved = str(store.resolve(strict=True))
            args += ["--ro-bind", resolved, resolved]
    args += ["--setenv", "ATLAS_E2E_NVIDIA_ICD", str(ICD),
             "--unsetenv", "VK_DRIVER_FILES", "--unsetenv", "VK_ICD_FILENAMES",
             "--unsetenv", "DISPLAY", "--unsetenv", "WAYLAND_DISPLAY",
             "--chdir", str(root / "web"), "--"]
    # Recheck the live mount before any browser starts, including nodes with unexpected aliases.
    manifest = json.dumps({str(device): device.stat().st_rdev for device in allowed})
    return args + ["python3", str(Path(__file__).resolve()), "--sandbox", manifest, *suite]


def enter_sandbox(manifest, suite):
    expected = json.loads(manifest)
    actual = {
        str(path): path.stat().st_rdev
        for path in [*Path("/dev").glob("nvidia*"), *Path("/dev/dri").iterdir()]
    }
    if expected != actual or any(not stat.S_ISCHR(Path(path).stat().st_mode) for path in actual):
        raise GuardError("Sandbox GPU nodes differ from the allowlist. Refusing to start Chromium")
    os.environ["ATLAS_E2E_DEVICE_SANDBOX"] = "1"
    os.execvp(suite[0], suite)


def owned(pid, leader):
    # Detached Chromium processes remain descendants of the sandbox's PID namespace init.
    while pid > 1 and pid != leader:
        try:
            status = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        except (FileNotFoundError, ProcessLookupError):
            return False
        pid = int(status[1])
    return pid == leader


def stop(process, group=False):
    if process.poll() is not None:
        return
    try:
        if group:
            os.killpg(process.pid, signal.SIGTERM)
        else:
            process.terminate()
        process.wait(timeout=3)
    except ProcessLookupError:
        process.wait()
    except subprocess.TimeoutExpired:
        with suppress(ProcessLookupError):
            if group:
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
        process.wait()


class Monitor:
    def __init__(self, resources, selector, name, args, folder):
        self.name = name
        self.process = subprocess.Popen(
            ["stdbuf", "-oL", "nvidia-smi", *args], stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        resources.callback(stop, self.process)
        resources.enter_context(self.process.stdout)
        self.log = resources.enter_context((folder / f"{name}.log").open("wb"))
        selector.register(self.process.stdout, selectors.EVENT_READ, self)
        self.pending = b""
        self.last = time.monotonic()
        self.ready = False

    def read(self):
        chunk = os.read(self.process.stdout.fileno(), 65536)
        if not chunk:
            raise GuardError(f"{self.name} monitor exited. See {self.log.name}")
        self.log.write(chunk)
        self.log.flush()
        self.pending += chunk
        while b"\n" in self.pending:
            row, self.pending = self.pending.split(b"\n", 1)
            row = row.decode().strip()
            if row and not row.startswith("#"):
                self.ready = True
                self.last = time.monotonic()
                yield row


def supervise(command, target, blocked, folder):
    minimum = None
    peak = sample_total = 0
    sample_time = None
    suite = None
    warned = False
    completed = False
    start = time.monotonic()
    try:
        with ExitStack() as resources:
            selector = resources.enter_context(selectors.DefaultSelector())
            gpu0 = Monitor(resources, selector, "gpu0-pmon",
                           ["pmon", "-i", str(blocked), "-s", "m", "-d", "1", "-o", "T"], folder)
            gpu1 = Monitor(resources, selector, "gpu1-pmon",
                           ["pmon", "-i", str(target), "-s", "m", "-d", "1", "-o", "T"], folder)
            free = Monitor(resources, selector, "gpu1-free",
                           ["--query-gpu=memory.free", "-i", str(target),
                            "--format=csv,noheader,nounits", "-l", "2"], folder)
            monitors = (gpu0, gpu1, free)
            while True:
                for key, _ in selector.select(timeout=0.2):
                    monitor = key.data
                    for row in monitor.read():
                        fields = row.split()
                        if monitor is free and row.isdecimal():
                            sample = int(row)
                            minimum = sample if minimum is None else min(minimum, sample)
                            if sample < RESERVE_MIB and not warned:
                                notice(f"WARNING: GPU 1 free memory is below 6 GiB ({sample} MiB)")
                                warned = True
                            continue
                        index = blocked if monitor is gpu0 else target
                        if (monitor is free or len(fields) < 6
                                or not re.fullmatch(r"\d\d:\d\d:\d\d", fields[0])
                                or fields[1] != str(index)
                                or not (fields[2] == "-" or fields[2].isdecimal())):
                            raise GuardError(f"Invalid {monitor.name} monitor output: {row}")
                        if monitor is gpu1 and fields[0] != sample_time:
                            sample_time, sample_total = fields[0], 0
                        if suite and fields[2].isdecimal() and owned(int(fields[2]), suite.pid):
                            if monitor is gpu0:
                                raise GuardError(f"Test process {fields[2]} detected on GPU 0")
                            if not fields[4].isdecimal():
                                raise GuardError(f"GPU 1 framebuffer reading unavailable for PID {fields[2]}")
                            sample_total += int(fields[4])
                            peak = max(peak, sample_total)
                for monitor in monitors:
                    if monitor.process.poll() is not None or time.monotonic() - monitor.last > 6:
                        raise GuardError(f"{monitor.name} monitor stopped reporting. See {monitor.log.name}")
                if suite is None and all(monitor.ready for monitor in monitors):
                    suite = subprocess.Popen(command, start_new_session=True)
                    resources.callback(stop, suite, group=True)
                if suite is not None and suite.poll() is not None:
                    completed = True
                    return suite.returncode if suite.returncode >= 0 else 128 - suite.returncode
    finally:
        if completed:
            notice("GPU 0: no test browser on GPU 0")
        notice(f"GPU 1 minimum free memory: {minimum if minimum is not None else 'unavailable'} MiB")
        notice(f"GPU 1 peak sampled framebuffer (sum of run processes): {peak} MiB")
        notice(f"GPU E2E wall time: {time.monotonic() - start:.1f} s")


def main():
    if sys.argv[1:2] == ["--sandbox"]:
        enter_sandbox(sys.argv[2], sys.argv[3:])
    if os.environ.get("ATLAS_E2E_PUBLIC") == "1":
        raise GuardError("Use ATLAS_E2E_PUBLIC=1 make e2e for the software release gate")
    root = Path(__file__).resolve().parent.parent
    suite = ["../scripts/e2e.sh", *sys.argv[1:]]
    lock = Path.home() / ".cache/gpu1.lock"
    # Read /proc/locks only, never flock: even a brief non-blocking probe could make an exclusive
    # job's own acquire fail. Exclusive GPU users (Blender, ML) hold the lock; this suite does not.
    if lock_held(lock):
        notice(f"{lock} is held. Running E2E with SwiftShader")
        os.chdir(root / "web")
        os.execvp(suite[0], suite)
    config = settings(root / "data/local/gpu.env")
    result = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=index,pci.bus_id,uuid", "--format=csv,noheader"],
        text=True, timeout=5,
    )
    target, blocked, allowed = resolve_devices(config, csv.reader(result.splitlines(), skipinitialspace=True))
    command = sandbox_command(root, allowed, suite + ["--config=playwright.gpu.config.ts", "--workers=2"])
    folder = root / "data/evidence/e2e-gpu" / f"run-{time.time_ns()}"
    folder.mkdir(parents=True)
    notice(f"GPU 1 target: index {target}, PCI {config[0]}, {allowed[-1]}; GPU 0: index {blocked}")
    notice(f"GPU monitor logs: {folder}")
    return supervise(command, target, blocked, folder)


def interrupt(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, interrupt)
    try:
        sys.exit(main())
    except (GuardError, OSError, subprocess.SubprocessError, ValueError) as error:
        print(f"E2E GPU: {error}", file=sys.stderr)
        sys.exit(1)
