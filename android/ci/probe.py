"""Temporary: says where the emulator crashed (module, offset, nearest exported name), from the crash data it keeps on the runner."""
import bisect
import struct
import subprocess
import sys
from pathlib import Path


def names(path: str, cache: dict = {}) -> tuple[list[int], list[str]]:
    if path not in cache:
        found = []
        if Path(path).is_file():
            for line in subprocess.run(["nm", "-DC", "--defined-only", path], capture_output=True, text=True).stdout.splitlines():
                parts = line.split(maxsplit=2)
                if len(parts) == 3 and parts[1] in "TtWw":
                    found.append((int(parts[0], 16), parts[2][:110]))
        found.sort()
        cache[path] = ([a for a, _ in found], [n for _, n in found])
    return cache[path]


def read(path: Path) -> None:
    data = path.read_bytes()
    u32 = lambda at: struct.unpack_from("<I", data, at)[0]
    u64 = lambda at: struct.unpack_from("<Q", data, at)[0]
    streams = {u32(u32(12) + 12 * i): u32(u32(12) + 12 * i + 8) for i in range(u32(8))}
    modules = []
    for i in range(u32(streams[4])):
        at = streams[4] + 4 + 108 * i
        name = data[u32(at + 20) + 4:][:u32(u32(at + 20))].decode("utf-16-le")
        modules.append((u64(at), u32(at + 8), name))

    def where(address: int) -> str | None:
        for base, size, name in modules:
            if base <= address < base + size:
                starts, labels = names(name)
                i = bisect.bisect_right(starts, address - base) - 1
                near = f"  {labels[i]} +{address - base - starts[i]:#x}" if i >= 0 and address - base - starts[i] < 0x4000 else ""
                return f"{Path(name).name} +{address - base:#x}{near}"
        return None

    crash = streams[6]
    thread = u32(crash)
    instruction = u64(u32(crash + 164) + 248)
    print(f"CRASH {path.name}: signal {u32(crash + 8)}, address {u64(crash + 24):#x}, in {where(instruction) or hex(instruction)}")
    for i in range(u32(streams[3])):
        at = streams[3] + 4 + 48 * i
        if u32(at) == thread:
            size, start, seen = u32(at + 32), u32(at + 36), 0
            for word in range(start, start + size - 7, 8):
                place = where(u64(word))
                if place and seen < 45:
                    seen += 1
                    print("CRASH   ", place)


for root in sys.argv[1:]:
    dumps = sorted(Path(root).rglob("*.dmp"))
    print(f"CRASH data in {root}: {len(dumps)} dumps, {sorted(p.name for p in Path(root).rglob('*') if p.is_file())[:12]}")
    for dump in dumps[-2:]:
        read(dump)
